import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { requirePayrollUnlock } from '@/lib/payroll-unlock'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { PAYSLIP_EMAIL_DEFAULTS, loadPayslipEmailRaw, loadPayslipEmailSettings, payslipZohoPublic, savePayslipEmailRaw } from '@/lib/hr/payslip-email-settings'

// HR › Payroll › Email Settings: From address / name, subject and body of the payslip email.
// Same people who can send payslips (OWNER/HR).
const ALLOWED = ['OWNER', 'HR']
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

async function guard() {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const locked = await requirePayrollUnlock(session)
  if (locked) return { error: locked }
  return { session, db: await getDb(session) }
}

async function inboxDomain(tenantId: string | null | undefined) {
  const inboxFrom = tenantId ? await getTenantSecret(tenantId, 'emailInboxFromAddress') : null
  return inboxFrom?.match(/@([^\s>]+)/)?.[1] ?? 'samarayachting.com'
}

export async function GET() {
  const g = await guard()
  if ('error' in g) return g.error
  const [settings, raw, domain] = await Promise.all([loadPayslipEmailSettings(g.db), loadPayslipEmailRaw(g.db), inboxDomain(g.session.user.tenantId)])
  return NextResponse.json({ settings, zoho: payslipZohoPublic(raw), defaults: { ...PAYSLIP_EMAIL_DEFAULTS, fromEmail: `noreply@${domain}` } })
}

/**
 * Resend only sends from verified domains. Checked against the account's domain list when the
 * key may read it; a sending-only key can't (401/403), and then the first send reports it.
 */
async function domainProblem(apiKey: string, email: string): Promise<string | null> {
  const domain = email.split('@')[1].toLowerCase()
  try {
    const res = await fetch('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    const json = await res.json() as { data?: { name: string; status: string }[] }
    const verified = (json.data ?? []).filter(d => d.status === 'verified').map(d => d.name.toLowerCase())
    if (!verified.length || verified.includes(domain)) return null
    return `@${domain} is not a verified sending domain in Resend. Use an address on: ${verified.join(', ')}`
  } catch {
    return null
  }
}

export async function PUT(req: NextRequest) {
  const g = await guard()
  if ('error' in g) return g.error
  const { session, db } = g
  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const str = (k: string, max: number) => (typeof body[k] === 'string' ? (body[k] as string).trim().slice(0, max) : '')

  const fromEmail = str('fromEmail', 200).toLowerCase()
  const next = { fromEmail: fromEmail || null, fromName: str('fromName', 100), subject: str('subject', 200), body: str('body', 10_000) }
  if (fromEmail && !EMAIL_RE.test(fromEmail)) return NextResponse.json({ error: 'Sender email is not a valid email address' }, { status: 400 })
  if (/[<>"\r\n]/.test(next.fromName)) return NextResponse.json({ error: 'Sender name cannot contain < > " or line breaks' }, { status: 400 })
  if (/[\r\n]/.test(next.subject)) return NextResponse.json({ error: 'Subject must be one line' }, { status: 400 })

  const raw = await loadPayslipEmailRaw(db)
  // With a Zoho mailbox connected the sender email isn't used (Zoho sends as the mailbox).
  if (fromEmail && !payslipZohoPublic(raw)) {
    const apiKey = session.user.tenantId ? await getTenantSecret(session.user.tenantId, 'resendApiKey') : process.env.RESEND_API_KEY ?? null
    const problem = apiKey ? await domainProblem(apiKey, fromEmail) : null
    if (problem) return NextResponse.json({ error: problem }, { status: 400 })
  }

  // Keep the Zoho connection (saved through ./zoho).
  await savePayslipEmailRaw(db, { ...next, smtpUser: raw.smtpUser ?? null, smtpPassword: raw.smtpPassword ?? null, smtpVerifiedAt: raw.smtpVerifiedAt ?? null }, session.user.id)
  return NextResponse.json({ settings: await loadPayslipEmailSettings(db) })
}
