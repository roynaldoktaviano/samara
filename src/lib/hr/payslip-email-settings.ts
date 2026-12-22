// HR › Payroll › Email Settings — sender address, sender name, subject and body of the
// payslip email (Email Payslips). Kept in SystemSetting 'payslip_email' as JSON, so no schema
// change. Empty fields fall back to the defaults below.
//
// Placeholders, in subject and body: {name} {firstName} {period} {company}
import type { PrismaClient } from '@prisma/client'
import { getTenantSecret } from '@/lib/tenant-secrets'
import type { PayslipCompany } from '@/lib/hr/payslip-pdf'

export const PAYSLIP_EMAIL_KEY = 'payslip_email'

export type PayslipEmailSettings = {
  fromEmail: string | null // null → noreply@<the inbox sender's domain>
  fromName: string
  subject: string
  body: string // plain text; blank lines = paragraphs
}

export const PAYSLIP_EMAIL_PLACEHOLDERS = ['{name}', '{firstName}', '{period}', '{company}'] as const

export const PAYSLIP_EMAIL_DEFAULTS: Omit<PayslipEmailSettings, 'fromEmail'> = {
  fromName: '{company} HR',
  subject: 'Your Payslip — {period}',
  body: [
    'Dear {firstName},',
    'Please find attached your payslip for {period}.',
    'Please review it carefully. Any discrepancies regarding attendance or allowances should be reported to the HR Department within 3 working days — simply reply to this email.',
    'Best regards,\nHuman Resources Department\n{company}',
  ].join('\n\n'),
}

export async function loadPayslipEmailSettings(db: PrismaClient): Promise<PayslipEmailSettings> {
  const row = await db.systemSetting.findUnique({ where: { key: PAYSLIP_EMAIL_KEY } })
  let saved: Partial<PayslipEmailSettings> = {}
  try { if (row?.textValue) saved = JSON.parse(row.textValue) } catch { /* fall back to defaults */ }
  return {
    fromEmail: saved.fromEmail?.trim() || null,
    fromName: saved.fromName?.trim() || PAYSLIP_EMAIL_DEFAULTS.fromName,
    subject: saved.subject?.trim() || PAYSLIP_EMAIL_DEFAULTS.subject,
    body: saved.body?.trim() || PAYSLIP_EMAIL_DEFAULTS.body,
  }
}

export type PayslipEmailVars = { name: string; period: string; company: string }

export function fillPlaceholders(template: string, v: PayslipEmailVars) {
  const firstName = v.name.trim().split(/\s+/)[0] || v.name
  return template
    .replace(/\{name\}/g, v.name)
    .replace(/\{firstName\}/g, firstName)
    .replace(/\{period\}/g, v.period)
    .replace(/\{company\}/g, v.company)
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

/** The plain-text body as the email's HTML, plus the fixed PDF-password hint and confidentiality line. */
export function payslipEmailHtml(body: string, v: PayslipEmailVars) {
  const paragraphs = fillPlaceholders(body, v)
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p>${esc(p).replace(/\n/g, '<br/>')}</p>`)
    .join('\n      ')
  return `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#1f2937;font-size:14px;line-height:1.6;">
      ${paragraphs}
      <p style="background:#f3f4f6;border-radius:6px;padding:10px 12px;font-size:13px;">
        🔒 The attached PDF is password-protected. The password is your date of birth in <strong>DDMMYYYY</strong> format — e.g. 17 August 1990 → 17081990.
      </p>
      <p style="color:#6b7280;font-size:12px;border-top:1px solid #e5e7eb;padding-top:12px;margin-top:24px;">
        This email and its attachment are confidential and intended only for ${esc(v.name)}. If you received it by mistake, please delete it and let us know.
      </p>
    </div>`
}

const COMPANY_DEFAULT: PayslipCompany = {
  name: 'Samara Yachting',
  address: 'Jalan Tukad Badung IXB No.9, Renon, Denpasar Selatan, Kota Denpasar, Bali 80234',
  phone: '+62 859-5495-1085',
  email: 'inquiry@samaraliveaboard.com',
}

/**
 * Company details, the email template and the resolved From address/name. `override` (the
 * Email Settings form, for a test send) replaces the saved template field by field; empty
 * fields still fall back to the defaults.
 */
export async function resolvePayslipSender(db: PrismaClient, tenantId: string | null | undefined, override?: Partial<PayslipEmailSettings>) {
  const [inboxFrom, companyRow, saved] = await Promise.all([
    tenantId ? getTenantSecret(tenantId, 'emailInboxFromAddress') : Promise.resolve(null),
    db.systemSetting.findUnique({ where: { key: 'company_info' } }),
    loadPayslipEmailSettings(db),
  ])
  let company = COMPANY_DEFAULT
  try { if (companyRow?.textValue) company = { ...COMPANY_DEFAULT, ...JSON.parse(companyRow.textValue) } } catch { /* keep default */ }
  const pick = (k: 'fromName' | 'subject' | 'body') => (override?.[k]?.trim() || (override ? PAYSLIP_EMAIL_DEFAULTS[k] : saved[k]))
  const settings: PayslipEmailSettings = override
    ? { fromEmail: override.fromEmail?.trim() || null, fromName: pick('fromName'), subject: pick('subject'), body: pick('body') }
    : saved
  // Default: noreply on the same (already Resend-verified) domain as the inbox sender.
  const domain = inboxFrom?.match(/@([^\s>]+)/)?.[1] ?? 'samarayachting.com'
  const fromEmail = settings.fromEmail ?? `noreply@${domain}`
  const fromName = fillPlaceholders(settings.fromName, { name: '', period: '', company: company.name }).trim()
  return { company, settings, fromEmail, fromName }
}
