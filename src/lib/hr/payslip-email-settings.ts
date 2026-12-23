// HR › Payroll › Email Settings — sender address, sender name, subject and body of the
// payslip email (Email Payslips). Kept in SystemSetting 'payslip_email' as JSON, so no schema
// change. Empty fields fall back to the defaults below.
//
// Placeholders, in subject and body: {name} {firstName} {period} {company}
//
// Sending: through a connected Zoho mailbox (e.g. humanresources@) when HR has connected one —
// Resend's shared stream lands payslips in spam (user's call, 2026-12-23; same reason as
// lib/zoho-smtp) — otherwise Resend. No fallback from Zoho to Resend: a failed payslip is
// reported and re-sent, not pushed into the spam path.
import type { PrismaClient } from '@prisma/client'
import { decryptSecret, getTenantSecret } from '@/lib/tenant-secrets'
import type { PayslipCompany } from '@/lib/hr/payslip-pdf'
import { sendBulkEmail, htmlToText } from '@/lib/resend-mailer'
import { sendManyViaSmtp, smtpHostForTenant, type SmtpCredentials } from '@/lib/zoho-smtp'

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
    'Dear {name},',
    'Please find attached your payslip for {period}.',
    'Please review it carefully. Any discrepancies regarding attendance or allowances should be reported to the HR Department within 3 working days — simply reply to this email.',
    'Best regards,\nHuman Resources Department\n{company}',
  ].join('\n\n'),
}

/** The Zoho mailbox payslips go out through. The app password is stored encrypted (TENANT_SECRETS_KEY). */
export type PayslipZohoStored = { smtpUser?: string | null; smtpPassword?: string | null; smtpVerifiedAt?: string | null }

/** The whole stored JSON: template fields + the Zoho connection. */
export async function loadPayslipEmailRaw(db: PrismaClient): Promise<Partial<PayslipEmailSettings> & PayslipZohoStored> {
  const row = await db.systemSetting.findUnique({ where: { key: PAYSLIP_EMAIL_KEY } })
  try { if (row?.textValue) return JSON.parse(row.textValue) } catch { /* fall back to defaults */ }
  return {}
}

export async function savePayslipEmailRaw(db: PrismaClient, value: Partial<PayslipEmailSettings> & PayslipZohoStored, userId: string) {
  const textValue = JSON.stringify(value)
  await db.systemSetting.upsert({
    where: { key: PAYSLIP_EMAIL_KEY },
    create: { key: PAYSLIP_EMAIL_KEY, textValue, updatedBy: userId },
    update: { textValue, updatedBy: userId },
  })
}

/** Connected Zoho mailbox, without the password — safe to send to the browser. */
export function payslipZohoPublic(raw: PayslipZohoStored) {
  return raw.smtpUser && raw.smtpPassword ? { user: raw.smtpUser, verifiedAt: raw.smtpVerifiedAt ?? null } : null
}

async function payslipSmtpCredentials(raw: PayslipZohoStored, tenantId: string | null | undefined): Promise<SmtpCredentials | null> {
  if (!raw.smtpUser || !raw.smtpPassword) return null
  let password: string
  try { password = decryptSecret(raw.smtpPassword) } catch { return null }
  return { host: await smtpHostForTenant(tenantId), user: raw.smtpUser, password }
}

export async function loadPayslipEmailSettings(db: PrismaClient): Promise<PayslipEmailSettings> {
  const saved = await loadPayslipEmailRaw(db)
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

// Samara palette, kept quiet: white page, one gold accent line, navy text.
const NAVY = '#0B1A2C'
const GOLD = '#B08D57'
const LINE = '#ECE7DE'
const TEXT = '#4A4A4A'
const MUTED = '#8A8A8A'
const FONT = "'Helvetica Neue', Arial, sans-serif"

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || 'https://erp.samarayachting.com').replace(/\/+$/, '')
const LOGO_URL = `${APP_URL}/brand/samara-yachting-logo-gold.png`

export type PayslipEmailExtra = {
  payDate?: Date | null
  fileName: string
  company: PayslipCompany
}

/**
 * The payslip email — deliberately plain (user's call, 2026-12-22): a dark navy header band with
 * the gold Samara logo and a gold rule, the editable body (Email Settings), a few detail lines, the PDF password hint and
 * a small grey footer. No salary figure in the body — it only lives in the password-protected
 * PDF. Table layout + inline styles for Gmail/Outlook.
 */
export function payslipEmailHtml(body: string, v: PayslipEmailVars, extra: PayslipEmailExtra) {
  const p = (html: string) => `<p style="margin:0 0 16px;font-family:${FONT};font-size:14px;line-height:23px;color:${TEXT};">${html}</p>`
  const paragraphs = fillPlaceholders(body, v)
    .split(/\n\s*\n/)
    .map(x => x.trim())
    .filter(Boolean)
    .map(x => p(esc(x).replace(/\n/g, '<br/>')))
    .join('\n            ')
  const payDate = extra.payDate
    ? extra.payDate.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    : null
  const detail = (label: string, value: string) =>
    `<tr><td style="padding:3px 16px 3px 0;font-family:${FONT};font-size:13px;color:${MUTED};white-space:nowrap;">${label}</td><td style="padding:3px 0;font-family:${FONT};font-size:13px;color:${NAVY};">${value}</td></tr>`
  const c = extra.company

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(`Payslip — ${v.period}`)}</title>
</head>
<body style="margin:0;padding:0;background:#ffffff;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
  <tr>
    <td align="center" style="padding:32px 20px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
        <tr>
          <td align="center" style="background:${NAVY};padding:22px 24px;border-bottom:2px solid ${GOLD};">
            <img src="${LOGO_URL}" width="130" alt="${esc(c.name)}" style="display:block;width:130px;height:auto;border:0;">
          </td>
        </tr>
        <tr>
          <td style="padding-top:28px;">
            ${paragraphs}
          </td>
        </tr>
        <tr>
          <td style="padding:16px 0;border-top:1px solid ${LINE};border-bottom:1px solid ${LINE};">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              ${detail('Period', esc(v.period))}
              ${payDate ? detail('Pay date', esc(payDate)) : ''}
              ${detail('Attachment', esc(extra.fileName))}
            </table>
            <p style="margin:12px 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:${TEXT};">
              The PDF is password-protected — use your date of birth as <strong>DDMMYYYY</strong> (e.g. 17 August 1990 → 17081990).
            </p>
          </td>
        </tr>
        <tr>
          <td style="padding-top:20px;font-family:${FONT};font-size:11px;line-height:17px;color:${MUTED};">
            ${esc(c.name)}${c.address ? ` · ${esc(c.address)}` : ''}<br>
            This email and its attachment are confidential and intended only for ${esc(v.name)}. If you received it by mistake, please delete it and let us know.
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`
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
  const [inboxFrom, companyRow, saved, raw] = await Promise.all([
    tenantId ? getTenantSecret(tenantId, 'emailInboxFromAddress') : Promise.resolve(null),
    db.systemSetting.findUnique({ where: { key: 'company_info' } }),
    loadPayslipEmailSettings(db),
    loadPayslipEmailRaw(db),
  ])
  const smtp = await payslipSmtpCredentials(raw, tenantId)
  let company = COMPANY_DEFAULT
  try { if (companyRow?.textValue) company = { ...COMPANY_DEFAULT, ...JSON.parse(companyRow.textValue) } } catch { /* keep default */ }
  const pick = (k: 'fromName' | 'subject' | 'body') => (override?.[k]?.trim() || (override ? PAYSLIP_EMAIL_DEFAULTS[k] : saved[k]))
  const settings: PayslipEmailSettings = override
    ? { fromEmail: override.fromEmail?.trim() || null, fromName: pick('fromName'), subject: pick('subject'), body: pick('body') }
    : saved
  // Default: noreply on the same (already Resend-verified) domain as the inbox sender.
  // A connected Zoho mailbox always sends as itself (Zoho refuses other From addresses).
  const domain = inboxFrom?.match(/@([^\s>]+)/)?.[1] ?? 'samarayachting.com'
  const fromEmail = smtp?.user ?? settings.fromEmail ?? `noreply@${domain}`
  const fromName = fillPlaceholders(settings.fromName, { name: '', period: '', company: company.name }).trim()
  return { company, settings, fromEmail, fromName, smtp }
}

export type PayslipOutgoing = { email: string; subject: string; html: string; attachments: { filename: string; content: Buffer }[] }

/**
 * Sends the payslip emails through Zoho when `smtp` is set, else Resend. `failures` maps an
 * address to its error. Through Zoho there is no Reply-To: replies land in the HR mailbox itself.
 */
export async function deliverPayslipEmails(opts: {
  smtp: SmtpCredentials | null
  apiKey: string | null
  fromEmail: string
  fromName: string
  replyTo?: string
  messages: PayslipOutgoing[]
  onSent?: (email: string) => void | Promise<void>
}): Promise<{ failures: Record<string, string> }> {
  const failures: Record<string, string> = {}
  if (opts.smtp) {
    const from = opts.fromName ? `"${opts.fromName.replace(/"/g, '')}" <${opts.fromEmail}>` : opts.fromEmail
    await sendManyViaSmtp(
      opts.smtp,
      opts.messages.map(m => ({ from, to: m.email, subject: m.subject, html: m.html, text: htmlToText(m.html), attachments: m.attachments })),
      async (i, r) => {
        const email = opts.messages[i].email
        if (r.error) failures[email] = `Zoho: ${r.error}`
        else await opts.onSent?.(email)
      },
    )
    return { failures }
  }
  if (!opts.apiKey) {
    for (const m of opts.messages) failures[m.email] = 'Email sending is not set up (no Zoho mailbox connected and no Resend API key)'
    return { failures }
  }
  const result = await sendBulkEmail({
    apiKey: opts.apiKey,
    from: opts.fromEmail,
    fromName: opts.fromName,
    subject: opts.messages[0]?.subject ?? '',
    replyTo: opts.replyTo,
    recipients: opts.messages.map(m => ({ email: m.email, subject: m.subject, htmlFor: m.html, attachments: m.attachments })),
    onSent: async (email, r) => { if (!r.error) await opts.onSent?.(email) },
  })
  for (const [email, error] of Object.entries(result.failures)) failures[email] = `Resend: ${error}`
  return { failures }
}
