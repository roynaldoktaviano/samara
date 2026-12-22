import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { requirePayrollUnlock } from '@/lib/payroll-unlock'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { sendBulkEmail } from '@/lib/resend-mailer'
import { loadPayslipDetail } from '@/lib/hr/payslip-detail'
import { payslipFileName, payslipPdfPassword, renderPayslipPdf } from '@/lib/hr/payslip-pdf'
import { fillPlaceholders, payslipEmailHtml, resolvePayslipSender } from '@/lib/hr/payslip-email-settings'

// HR › Payroll › Email Settings › Send test email: the signed-in user's OWN payslip (their
// Employee record, latest payroll period) goes to their own Personal Email — same address the
// real send uses, never the login email — using the form as it
// is on screen (saved or not). Subject gets a [TEST] prefix. Not logged as sent, and the
// period is not closed.
export const maxDuration = 60

const ALLOWED = ['OWNER', 'HR']
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const locked = await requirePayrollUnlock(session)
  if (locked) return locked
  const db = await getDb(session)

  const form = await req.json().catch(() => ({})) as Record<string, unknown>
  const str = (k: string) => (typeof form[k] === 'string' ? (form[k] as string) : '')

  const entry = await db.payslipEntry.findFirst({
    where: { employee: { userId: session.user.id } },
    orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }],
    select: { id: true, fullNameSnap: true, payrollPeriod: { select: { year: true, month: true } }, employee: { select: { personalEmail: true } } },
  })
  if (!entry) return NextResponse.json({ error: 'You have no payslip yet to test with — your account must be linked to an Employee with an entry in a payroll period.' }, { status: 400 })
  const to = entry.employee.personalEmail?.trim()
  if (!to) return NextResponse.json({ error: 'Your employee data has no Personal Email — add it first, payslips are sent there.' }, { status: 400 })

  const tenantId = session.user.tenantId
  const [apiKey, { company, settings, fromEmail, fromName }] = await Promise.all([
    tenantId ? getTenantSecret(tenantId, 'resendApiKey') : Promise.resolve(process.env.RESEND_API_KEY ?? null),
    resolvePayslipSender(db, tenantId, { fromEmail: str('fromEmail') || null, fromName: str('fromName'), subject: str('subject'), body: str('body') }),
  ])
  if (!apiKey) return NextResponse.json({ error: 'Email sending is not set up for this company (Resend API key missing).' }, { status: 400 })

  const detail = await loadPayslipDetail(db, entry.id)
  if (!detail) return NextResponse.json({ error: 'Payslip not found' }, { status: 404 })
  const password = payslipPdfPassword(detail.employee.birthDate)
  if (!password) return NextResponse.json({ error: 'Your employee data has no date of birth — it is the PDF password, add it first.' }, { status: 400 })
  const pdf = await renderPayslipPdf(detail, company, { password })

  const vars = { name: entry.fullNameSnap, period: `${MONTH_NAMES[entry.payrollPeriod.month - 1]} ${entry.payrollPeriod.year}`, company: company.name }
  const result = await sendBulkEmail({
    apiKey,
    from: fromEmail,
    fromName,
    subject: `[TEST] ${fillPlaceholders(settings.subject, vars)}`,
    replyTo: session.user.email ?? undefined,
    recipients: [{
      email: to,
      htmlFor: payslipEmailHtml(settings.body, vars, { payDate: detail.payrollPeriod.payDate ?? new Date(Date.UTC(detail.payrollPeriod.year, detail.payrollPeriod.month - 1, 25)), fileName: payslipFileName(detail), company }),
      attachments: [{ filename: payslipFileName(detail), content: pdf }],
    }],
  })
  const error = Object.values(result.failures)[0]
  if (error) return NextResponse.json({ error: `Resend: ${error}` }, { status: 502 })
  return NextResponse.json({ ok: true, to, from: `${fromName} <${fromEmail}>`, period: vars.period })
}
