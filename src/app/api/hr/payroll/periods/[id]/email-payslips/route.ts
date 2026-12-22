import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { PrismaClient } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { requirePayrollUnlock } from '@/lib/payroll-unlock'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { sendBulkEmail } from '@/lib/resend-mailer'
import { logActivity } from '@/lib/activity'
import { loadPayslipDetail } from '@/lib/hr/payslip-detail'
import { payslipFileName, renderPayslipPdf, type PayslipCompany } from '@/lib/hr/payslip-pdf'
import { closePayrollPeriod } from '@/lib/hr/payroll-close'
import { fillPlaceholders, loadPayslipEmailSettings, payslipEmailHtml } from '@/lib/hr/payslip-email-settings'

// HR › Payroll › Email Payslips: each employee gets their own payslip as a PDF attachment
// (no password — user's call, 2026-12-22). Scope for now (agreed 2026-12-22): Bali office staff
// only, and only from the December 2026 period on — earlier periods were test runs.
// Sender, subject and body come from Payroll › Email Settings (lib/hr/payslip-email-settings).
// The first successful send closes the period (lib/hr/payroll-close); later sends to the
// remaining employees still work on a closed period.
export const maxDuration = 300

const ALLOWED = ['OWNER', 'HR']
const EMAIL_LOCATIONS = ['Bali']
const FIRST_EMAIL_PERIOD = { year: 2026, month: 12 }
const ACTION = 'PAYSLIP_EMAILED'

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const COMPANY_DEFAULT: PayslipCompany = {
  name: 'Samara Yachting',
  address: 'Jalan Tukad Badung IXB No.9, Renon, Denpasar Selatan, Kota Denpasar, Bali 80234',
  phone: '+62 859-5495-1085',
  email: 'inquiry@samaraliveaboard.com',
}

async function guard() {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const locked = await requirePayrollUnlock(session)
  if (locked) return { error: locked }
  return { session, role, db: await getDb(session) }
}

const periodAllowed = (p: { year: number; month: number }) =>
  p.year * 12 + p.month >= FIRST_EMAIL_PERIOD.year * 12 + FIRST_EMAIL_PERIOD.month

/** Company details, the saved email template and the resolved From address/name. */
async function sender(db: PrismaClient, tenantId: string | null | undefined) {
  const [inboxFrom, companyRow, settings] = await Promise.all([
    tenantId ? getTenantSecret(tenantId, 'emailInboxFromAddress') : Promise.resolve(null),
    db.systemSetting.findUnique({ where: { key: 'company_info' } }),
    loadPayslipEmailSettings(db),
  ])
  let company = COMPANY_DEFAULT
  try { if (companyRow?.textValue) company = { ...COMPANY_DEFAULT, ...JSON.parse(companyRow.textValue) } } catch { /* keep default */ }
  // Default: noreply on the same (already Resend-verified) domain as the inbox sender.
  const domain = inboxFrom?.match(/@([^\s>]+)/)?.[1] ?? 'samarayachting.com'
  const fromEmail = settings.fromEmail ?? `noreply@${domain}`
  const fromName = fillPlaceholders(settings.fromName, { name: '', period: '', company: company.name }).trim()
  return { company, settings, fromEmail, fromName }
}

// Bali entries of the period with where each would go. Work email (ERP account) first,
// personal email as the fallback.
async function recipients(db: PrismaClient, periodId: string) {
  const entries = await db.payslipEntry.findMany({
    where: { payrollPeriodId: periodId },
    select: {
      id: true, fullNameSnap: true, takeHomePay: true, workLocationSnap: true,
      employee: { select: { personalEmail: true, location: { select: { name: true } }, user: { select: { email: true } } } },
    },
    orderBy: { fullNameSnap: 'asc' },
  })
  const scoped = entries.filter(e => EMAIL_LOCATIONS.includes(e.workLocationSnap ?? e.employee.location?.name ?? ''))
  const logs = scoped.length
    ? await db.activityLog.findMany({
        where: { entity: 'PayslipEntry', action: ACTION, entityId: { in: scoped.map(e => e.id) } },
        orderBy: { createdAt: 'desc' },
        select: { entityId: true, createdAt: true, detail: true, userName: true },
      })
    : []
  return scoped.map(e => {
    const last = logs.find(l => l.entityId === e.id)
    const email = e.employee.user?.email?.trim() || e.employee.personalEmail?.trim() || null
    return {
      entryId: e.id,
      name: e.fullNameSnap,
      email,
      problem: !email ? 'No email on file' : null,
      lastSentAt: last?.createdAt ?? null,
      lastSentTo: last?.detail ?? null,
      lastSentBy: last?.userName ?? null,
    }
  })
}

export async function GET(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await guard()
  if ('error' in g) return g.error
  const { id } = await params
  const period = await g.db.payrollPeriod.findUnique({ where: { id }, select: { year: true, month: true, status: true } })
  if (!period) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const allowed = periodAllowed(period)
  const [list, from] = await Promise.all([
    allowed ? recipients(g.db, id) : Promise.resolve([]),
    sender(g.db, g.session.user.tenantId),
  ])
  const periodLabel = `${MONTH_NAMES[period.month - 1]} ${period.year}`
  return NextResponse.json({
    allowed,
    locations: EMAIL_LOCATIONS,
    status: period.status,
    recipients: list,
    from: `${from.fromName} <${from.fromEmail}>`,
    subject: fillPlaceholders(from.settings.subject, { name: '{name}', period: periodLabel, company: from.company.name }),
  })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await guard()
  if ('error' in g) return g.error
  const { session, role, db } = g
  const { id } = await params
  const period = await db.payrollPeriod.findUnique({ where: { id }, select: { year: true, month: true } })
  if (!period) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!periodAllowed(period)) return NextResponse.json({ error: 'Payslips can only be emailed from the December 2026 period onwards.' }, { status: 400 })

  const body = await req.json().catch(() => null) as { entryIds?: unknown } | null
  const wanted = new Set(Array.isArray(body?.entryIds) ? body.entryIds.filter((x): x is string => typeof x === 'string') : [])
  if (!wanted.size) return NextResponse.json({ error: 'Pick at least one employee.' }, { status: 400 })

  const tenantId = session.user.tenantId
  const [apiKey, { company, settings, fromEmail, fromName }] = await Promise.all([
    tenantId ? getTenantSecret(tenantId, 'resendApiKey') : Promise.resolve(process.env.RESEND_API_KEY ?? null),
    sender(db, tenantId),
  ])
  if (!apiKey) return NextResponse.json({ error: 'Email sending is not set up for this company (Resend API key missing).' }, { status: 400 })

  const targets = (await recipients(db, id)).filter(r => wanted.has(r.entryId) && !r.problem)
  if (!targets.length) return NextResponse.json({ error: 'None of the selected employees can be emailed.' }, { status: 400 })

  const periodLabel = `${MONTH_NAMES[period.month - 1]} ${period.year}`
  const prepared: { entryId: string; name: string; email: string; filename: string; pdf: Buffer }[] = []
  const failed: { name: string; error: string }[] = []
  for (const t of targets) {
    try {
      const detail = await loadPayslipDetail(db, t.entryId)
      if (!detail) throw new Error('Payslip not found')
      const pdf = await renderPayslipPdf(detail, company)
      prepared.push({ entryId: t.entryId, name: t.name, email: t.email!, filename: payslipFileName(detail), pdf })
    } catch (e) {
      failed.push({ name: t.name, error: `Could not build the PDF: ${(e as Error).message}` })
    }
  }

  const vars = (name: string) => ({ name, period: periodLabel, company: company.name })

  const byEmail = new Map(prepared.map(p => [p.email.toLowerCase(), p]))
  const sent: string[] = []
  // One email per person, so two entries never share an address in one batch.
  const result = await sendBulkEmail({
    apiKey,
    from: fromEmail,
    fromName,
    subject: fillPlaceholders(settings.subject, vars('')),
    // Replies go to the HR user who sent it (the From is often a noreply address).
    replyTo: session.user.email ?? undefined,
    recipients: [...byEmail.values()].map(p => ({
      email: p.email,
      subject: fillPlaceholders(settings.subject, vars(p.name)),
      htmlFor: payslipEmailHtml(settings.body, vars(p.name)),
      attachments: [{ filename: p.filename, content: p.pdf }],
    })),
    onSent: async (email, r) => {
      const p = byEmail.get(email.toLowerCase())
      if (!p || r.error) return
      sent.push(p.name)
      await logActivity({
        userId: session.user.id, userName: session.user.name ?? session.user.email ?? 'HR', userRole: role,
        action: ACTION, entity: 'PayslipEntry', entityId: p.entryId, detail: p.email,
      }, db)
    },
  })
  for (const [email, error] of Object.entries(result.failures)) failed.push({ name: byEmail.get(email.toLowerCase())?.name ?? email, error })
  // Entries that shared an address with another one were dropped by the Map above.
  for (const p of prepared) if (byEmail.get(p.email.toLowerCase()) !== p) failed.push({ name: p.name, error: `Same email as another employee (${p.email})` })

  const closed = sent.length > 0 && await closePayrollPeriod(db, id, session.user.id)
  return NextResponse.json({ sent: sent.length, failed, closed })
}
