import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { requirePayrollUnlock } from '@/lib/payroll-unlock'
import { encryptSecret } from '@/lib/tenant-secrets'
import { describeSmtpError, smtpHostForTenant, verifySmtpCredentials } from '@/lib/zoho-smtp'
import { loadPayslipEmailRaw, savePayslipEmailRaw } from '@/lib/hr/payslip-email-settings'

// HR › Payroll › Email Settings › Zoho mailbox: payslips go out through this mailbox (e.g.
// humanresources@) instead of Resend. Login is checked against Zoho before it's stored; the
// app password is kept encrypted and never sent back. Same people who can send payslips.
const ALLOWED = ['OWNER', 'HR']
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/

async function guard() {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const locked = await requirePayrollUnlock(session)
  if (locked) return { error: locked }
  return { session, db: await getDb(session) }
}

export async function PUT(req: NextRequest) {
  const g = await guard()
  if ('error' in g) return g.error
  const body = await req.json().catch(() => null)
  const user = String(body?.user ?? '').trim().toLowerCase()
  // Zoho shows app passwords in groups ("abcd efgh ijkl") — the spaces aren't part of it.
  const password = String(body?.password ?? '').replace(/\s+/g, '')
  if (!EMAIL_RE.test(user)) return NextResponse.json({ error: 'Enter the Zoho mailbox address, e.g. humanresources@samarayachting.com' }, { status: 400 })
  if (!password) return NextResponse.json({ error: 'Enter the Zoho app password of that mailbox' }, { status: 400 })

  try {
    await verifySmtpCredentials({ host: await smtpHostForTenant(g.session.user.tenantId), user, password })
  } catch (e) {
    return NextResponse.json({ error: describeSmtpError(e) }, { status: 400 })
  }
  const raw = await loadPayslipEmailRaw(g.db)
  const verifiedAt = new Date().toISOString()
  await savePayslipEmailRaw(g.db, { ...raw, smtpUser: user, smtpPassword: encryptSecret(password), smtpVerifiedAt: verifiedAt }, g.session.user.id)
  return NextResponse.json({ zoho: { user, verifiedAt } })
}

export async function DELETE() {
  const g = await guard()
  if ('error' in g) return g.error
  const raw = await loadPayslipEmailRaw(g.db)
  await savePayslipEmailRaw(g.db, { ...raw, smtpUser: null, smtpPassword: null, smtpVerifiedAt: null }, g.session.user.id)
  return NextResponse.json({ zoho: null })
}
