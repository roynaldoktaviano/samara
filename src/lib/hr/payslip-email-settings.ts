// HR › Payroll › Email Settings — sender address, sender name, subject and body of the
// payslip email (Email Payslips). Kept in SystemSetting 'payslip_email' as JSON, so no schema
// change. Empty fields fall back to the defaults below.
//
// Placeholders, in subject and body: {name} {firstName} {period} {company}
import type { PrismaClient } from '@prisma/client'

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

/** The plain-text body as the email's HTML, plus the fixed confidentiality line. */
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
      <p style="color:#6b7280;font-size:12px;border-top:1px solid #e5e7eb;padding-top:12px;margin-top:24px;">
        This email and its attachment are confidential and intended only for ${esc(v.name)}. If you received it by mistake, please delete it and let us know.
      </p>
    </div>`
}
