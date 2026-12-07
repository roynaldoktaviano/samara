import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { centralDb } from '@/lib/central-db'
import bcrypt from 'bcryptjs'
import { logActivity } from '@/lib/activity'
import { chatRole, HR_PRIVILEGED_ROLES, isOwnerAccount } from '@/lib/role-utils'

const ALLOWED_ROLES = ['SALES', 'FINANCE', 'MARKETING', 'MARKETING_DIRECTOR', 'ADMIN', 'OWNER', 'PURCHASING', 'WAREHOUSE', 'HR', 'SALES_MARKETING', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR', 'BOT']

export async function GET() {
  const session = await getServerSession(authOptions)
  const role = session?.user.role ?? ''
  // Chat-admin roles (e.g. MARKETING_DIRECTOR, see chatRole) need the SALES reps for the
  // inbox's assignee filter / reassign picker — they get only those, not the full user list.
  const salesOnly = !['ADMIN', 'SUPER_ADMIN'].includes(role) && chatRole(role) === 'ADMIN'
  if (!['ADMIN', 'SUPER_ADMIN'].includes(role) && !salesOnly) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const tenantDb = await getDb(session)
  const users = await tenantDb.user.findMany({
    where: salesOnly ? { role: 'SALES' } : undefined,
    select: {
      id: true, name: true, email: true, emailSendAs: true, role: true, createdAt: true, purchasingDivision: true, assignedYachtId: true,
      employeeProfile: { select: { id: true, fullName: true, employeeNumber: true } },
    },
    orderBy: { createdAt: 'asc' },
  })
  return NextResponse.json(users)
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!['ADMIN', 'SUPER_ADMIN'].includes(session?.user.role ?? '')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { name, email, password, role, employeeId, purchasingDivision, assignedYachtId } = await req.json()
  if (!email || !password || !role) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
  }
  if (password.length < 8) {
    return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
  }

  // Only developer can create SUPER_ADMIN — never through this UI
  if (!ALLOWED_ROLES.includes(role)) {
    return NextResponse.json({ error: 'Cannot assign SUPER_ADMIN role through this interface' }, { status: 403 })
  }
  // Roles that can open People & HR (salaries) are handed out by an Owner only.
  if ((HR_PRIVILEGED_ROLES as readonly string[]).includes(role) && !isOwnerAccount(session?.user)) {
    return NextResponse.json({ error: 'Only an Owner can create an account with this role' }, { status: 403 })
  }
  if (purchasingDivision && !['BOAT_OPERATION', 'BUILDING_MATERIAL'].includes(purchasingDivision)) {
    return NextResponse.json({ error: 'Invalid purchasing division' }, { status: 400 })
  }

  const tenantDb = await getDb(session)

  if (assignedYachtId && !(await tenantDb.yacht.findUnique({ where: { id: assignedYachtId }, select: { id: true } }))) {
    return NextResponse.json({ error: 'Selected yacht was not found' }, { status: 400 })
  }

  const normalizedEmail = email.toLowerCase().trim()
  const existing = await tenantDb.user.findUnique({ where: { email: normalizedEmail } })
  if (existing) {
    return NextResponse.json({ error: 'Email already in use' }, { status: 409 })
  }

  const hashed = await bcrypt.hash(password, 12)

  // Create in tenant DB first
  let user: { id: string; name: string | null; email: string; role: string; createdAt: Date }
  try {
    user = await tenantDb.user.create({
      data: { name: name || null, email: normalizedEmail, password: hashed, role, purchasingDivision: purchasingDivision || null, assignedYachtId: assignedYachtId || null },
      select: { id: true, name: true, email: true, role: true, createdAt: true },
    })
  } catch {
    return NextResponse.json({ error: 'Failed to create user' }, { status: 500 })
  }

  // Register in central DB — if this fails, rollback tenant DB record
  const tenantId = (session!.user as { tenantId?: string })?.tenantId
  if (!tenantId) {
    await tenantDb.user.delete({ where: { id: user.id } }).catch(() => {})
    console.error('[users/POST] session has no tenantId — cannot register in central DB')
    return NextResponse.json({ error: 'Session error — please log out and log back in' }, { status: 400 })
  }

  try {
    const cu = await centralDb.centralUser.upsert({
      where: { email: normalizedEmail },
      update: { name: name || null, isActive: true },
      create: { email: normalizedEmail, name: name || null, isSuperAdmin: false },
    })
    await centralDb.userTenant.upsert({
      where: { userId_tenantId: { userId: cu.id, tenantId } },
      update: {},
      create: { userId: cu.id, tenantId },
    })
  } catch (err) {
    // Rollback: remove from tenant DB so the system stays consistent
    await tenantDb.user.delete({ where: { id: user.id } }).catch(() => {})
    console.error('[users/POST] central DB registration failed, rolled back:', err)
    return NextResponse.json({ error: 'Failed to register user — please try again' }, { status: 500 })
  }

  if (employeeId) {
    await tenantDb.employee.update({ where: { id: employeeId }, data: { userId: user.id } }).catch(() => {})
  }

  logActivity({
    userId:   session!.user.id,
    userName: session!.user.name ?? session!.user.email ?? 'Unknown',
    userRole: session!.user.role ?? '',
    action: 'CREATE', entity: 'User', entityId: user.id,
    detail: `Add user: ${user.name ?? user.email} (${user.role})`,
  }, tenantDb).catch(() => {})

  return NextResponse.json(user, { status: 201 })
}
