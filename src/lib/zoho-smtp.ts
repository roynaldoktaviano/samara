import nodemailer from 'nodemailer'
import { decryptSecret, getTenantSecret } from '@/lib/tenant-secrets'

// Chat › Email through the rep's own Zoho mailbox instead of Resend.
//
// Why: Resend shares its sending stream (Amazon SES IPs, `resend` DKIM, send.<domain>
// return-path) with every marketing blast, and the blasts' bounces dragged that stream into
// Gmail's spam folder — taking guest follow-ups with it. Mail sent through Zoho SMTP leaves
// from Zoho's servers with the domain's `zmail` DKIM, the same clean path Freshsales/Freshchat
// (connected to the Zoho mailboxes) and the reps' own Zoho webmail already use.
//
// Each rep stores a Zoho *app password* (Zoho Accounts › Security › App Passwords) — never
// their login password — encrypted with TENANT_SECRETS_KEY on User.emailSmtpPassword.

export const DEFAULT_SMTP_HOST = 'smtppro.zoho.com'
const SMTP_PORT = 465
const SEND_TIMEOUT_MS = 30_000

export interface SmtpCredentials {
  host: string
  user: string
  password: string
}

export async function smtpHostForTenant(tenantId: string | null | undefined): Promise<string> {
  const configured = tenantId ? await getTenantSecret(tenantId, 'emailSmtpHost').catch(() => null) : null
  return configured?.trim() || DEFAULT_SMTP_HOST
}

/** The rep's saved SMTP login, or null when they haven't connected their mailbox (→ Resend). */
export async function smtpCredentialsForUser(
  tenantId: string | null | undefined,
  user: { emailSmtpUser?: string | null; emailSmtpPassword?: string | null } | null | undefined,
): Promise<SmtpCredentials | null> {
  if (!user?.emailSmtpUser || !user.emailSmtpPassword) return null
  let password: string
  try { password = decryptSecret(user.emailSmtpPassword) } catch { return null }
  return { host: await smtpHostForTenant(tenantId), user: user.emailSmtpUser, password }
}

function createTransport(creds: SmtpCredentials) {
  return nodemailer.createTransport({
    host: creds.host,
    port: SMTP_PORT,
    secure: true,
    auth: { user: creds.user, pass: creds.password },
    connectionTimeout: SEND_TIMEOUT_MS,
    greetingTimeout: SEND_TIMEOUT_MS,
    socketTimeout: SEND_TIMEOUT_MS,
  })
}

/** Turns nodemailer/Zoho errors into something a sales rep can act on. */
export function describeSmtpError(e: unknown): string {
  const err = e as { code?: string; responseCode?: number; response?: string; message?: string }
  if (err?.code === 'EAUTH' || err?.responseCode === 535) {
    return 'Zoho rejected the login — check the email and use a Zoho app password (not your normal password)'
  }
  if (err?.responseCode === 553 || /sender address|not allowed to send/i.test(err?.response ?? '')) {
    return 'Zoho does not allow this mailbox to send as that address — add it as an alias in Zoho Mail or connect that mailbox instead'
  }
  if (err?.code === 'ETIMEDOUT' || err?.code === 'ECONNECTION' || err?.code === 'ESOCKET') {
    return `Could not reach the Zoho mail server (${err.code})`
  }
  return err?.response || err?.message || 'SMTP send failed'
}

/** Logs in and disconnects — used when a rep saves their app password. Throws on failure. */
export async function verifySmtpCredentials(creds: SmtpCredentials): Promise<void> {
  const transport = createTransport(creds)
  try { await transport.verify() } finally { transport.close() }
}

export interface SmtpMessage {
  from: string
  to: string
  cc?: string[]
  bcc?: string[]
  subject: string
  html: string
  text: string
  replyTo?: string | null
  inReplyTo?: string | null
  attachmentUrls?: { path: string; filename: string }[]
  /** In-memory files (e.g. a generated PDF). */
  attachments?: { filename: string; content: Buffer }[]
}

/** Sends one email through the rep's mailbox. Returns the RFC Message-ID. Throws on failure. */
export async function sendViaSmtp(creds: SmtpCredentials, msg: SmtpMessage): Promise<string> {
  const transport = createTransport(creds)
  try {
    return await sendWith(transport, msg)
  } finally {
    transport.close()
  }
}

/**
 * Several emails over one SMTP login (e.g. HR › Email Payslips), a short pause between them so
 * Zoho doesn't flag a burst. Never throws: each message reports its Message-ID or error.
 */
export async function sendManyViaSmtp(
  creds: SmtpCredentials,
  messages: SmtpMessage[],
  onSent?: (index: number, r: { messageId?: string; error?: string }) => void | Promise<void>,
  gapMs = 1500,
): Promise<void> {
  const transport = createTransport(creds)
  try {
    for (let i = 0; i < messages.length; i++) {
      if (i > 0) await new Promise(r => setTimeout(r, gapMs))
      let r: { messageId?: string; error?: string }
      try { r = { messageId: await sendWith(transport, messages[i]) } } catch (e) { r = { error: describeSmtpError(e) } }
      await onSent?.(i, r)
    }
  } finally {
    transport.close()
  }
}

async function sendWith(transport: ReturnType<typeof createTransport>, msg: SmtpMessage): Promise<string> {
  const attachments = [
    ...(msg.attachmentUrls ?? []).map(a => ({ path: a.path, filename: a.filename })),
    ...(msg.attachments ?? []).map(a => ({ filename: a.filename, content: a.content })),
  ]
  const info = await transport.sendMail({
    from: msg.from,
    to: msg.to,
    ...(msg.cc?.length ? { cc: msg.cc } : {}),
    ...(msg.bcc?.length ? { bcc: msg.bcc } : {}),
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
    ...(msg.inReplyTo ? { inReplyTo: msg.inReplyTo, references: msg.inReplyTo } : {}),
    // nodemailer fetches http(s) `path`s itself, same as Resend's `path` attachments.
    ...(attachments.length ? { attachments } : {}),
  })
  return info.messageId
}
