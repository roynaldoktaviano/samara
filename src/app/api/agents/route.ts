import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { roleMatches } from '@/lib/role-utils'
import { AGENT_SAFE_SELECT, toSafeAgent } from '@/lib/agent-select'
import { isAgentType } from '@/lib/agent-type'

export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  try {

    const { searchParams } = new URL(request.url)
    const all = searchParams.get('all') === 'true'

    const agents = await db.agent.findMany({
      where: all ? undefined : { isActive: true },
      select: {
        id: true, name: true, agentType: true, commission: true, commissionOpenTrip: true, commissionPrivateCharter: true, commissionB2B: true, isActive: true, createdAt: true,
        country: true, address: true, email: true, whatsapp: true, note: true, website: true, instagram: true, source: true, currentCondition: true, contract: true, contractFileName: true,
        calendarToken: true, calendarActive: true,
        portalPasswordHash: true, portalActive: true,
        salespersonId: true,
        salesperson: { select: { id: true, name: true } },
        _count: { select: { bookings: true } },
      },
      orderBy: { name: 'asc' },
    })
    // Never expose the password hash — reduce it to a boolean. The calendar token (the agent's
    // private calendar link) only goes to the roles the calendar-token route lets manage it.
    const role = (session.user as { role?: string }).role ?? ''
    const seesCalendarToken = roleMatches(role, ['ADMIN', 'SUPER_ADMIN', 'SALES'])
    const result = agents.map(({ portalPasswordHash, calendarToken, ...a }) => ({
      ...a, calendarToken: seesCalendarToken ? calendarToken : null, hasPortalPassword: !!portalPasswordHash,
    }))
    return NextResponse.json(result)
  } catch (error) {
    console.error('Error fetching agents:', error)
    return NextResponse.json({ error: 'Failed to fetch agents' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions)
  const userRole = (session?.user as { role?: string })?.role ?? ''
  const isSuperAdmin = (session?.user as { isSuperAdmin?: boolean })?.isSuperAdmin === true
  const isSales = roleMatches(userRole, ['SALES'])
  if (!isSuperAdmin && userRole !== 'ADMIN' && !isSales) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const db = await getDb(session)
  try {
    const body = await request.json()
    const { name, agentType, commission, commissionOpenTrip, commissionPrivateCharter, commissionB2B, salespersonId, country, address, email, whatsapp, note, website, instagram, source, currentCondition, contract, contractFile, contractFileName } = body

    if (!name) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    }
    if (!isAgentType(agentType)) {
      return NextResponse.json({ error: 'Agent type is required (Reseller or Commission Based)' }, { status: 400 })
    }

    const duplicate = await db.agent.findFirst({
      where: { name: { equals: name.trim(), mode: 'insensitive' } },
      select: { id: true },
    })
    if (duplicate) {
      return NextResponse.json({ error: `An agent named "${name.trim()}" already exists` }, { status: 409 })
    }

    const agent = await db.agent.create({
      data: {
        name,
        agentType,
        commission:                   commission ? parseFloat(commission) : 0,
        commissionOpenTrip:           commissionOpenTrip ? parseFloat(commissionOpenTrip) : 0,
        commissionPrivateCharter:     commissionPrivateCharter ? parseFloat(commissionPrivateCharter) : 0,
        commissionB2B:                commissionB2B ? parseFloat(commissionB2B) : 0,
        salespersonId: isSales ? (session!.user.id ?? null) : (salespersonId || null),
        country:          country          || null,
        address:          address          || null,
        email:            email            || null,
        whatsapp:         whatsapp         || null,
        note:             note             || null,
        website:          website          || null,
        instagram:        instagram        || null,
        source:           source           || null,
        currentCondition: currentCondition || null,
        contract:         contract         || null,
        contractFile:     contractFile     || null,
        contractFileName: contractFileName || null,
      },
      select: AGENT_SAFE_SELECT,
    })

    logActivity({
      userId:   session!.user.id,
      userName: session!.user.name ?? session!.user.email ?? 'Unknown',
      userRole: (session!.user as { role?: string }).role ?? '',
      action: 'CREATE', entity: 'Agent', entityId: agent.id,
      detail: `Add agent: ${agent.name}`,
    }, db).catch(() => {})

    return NextResponse.json(toSafeAgent(agent), { status: 201 })
  } catch (error) {
    console.error('Error creating agent:', error)
    return NextResponse.json({ error: 'Failed to create agent' }, { status: 500 })
  }
}
