import { Resend } from 'resend'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { renderEmailSignatureHtml, renderEmailSignatureText, type EmailSignature } from '@/lib/email-signature'
import { sendViaSmtp, describeSmtpError, type SmtpCredentials } from '@/lib/zoho-smtp'
import { emailOpenPixelHtml } from '@/lib/email-open-tracking'

// Unlike WhatsApp/Instagram, actually sendable today — reuses the same Resend
// API key already wired up for marketing campaigns (src/lib/resend-mailer.ts).
// Only needs a From address configured (Super Admin → tenant secrets) to work.
// Replies come back through Resend Inbound: Reply-To points at an address on a
// Resend receiving subdomain, whose email.received webhook lands in
// /api/webhooks/email-inbox.
//
// Per-rep identity: a sales rep whose login email is on the From domain sends as
// themselves ("Rina – Samara Yachting <rina@samarayachting.com>") with NO Reply-To, so the
// guest answers their real mailbox; each rep's Zoho forwards rina@ → rina@<reply domain>,
// and the webhook routes the forwarded copy back to their thread (Roy, 7 Dec 2026).
// Anyone else (or no sender) falls back to the shared From / Reply-To addresses.
//
// Reps who connected their Zoho mailbox (User.emailSmtpUser/Password) send through Zoho SMTP
// instead, so sales mail rides Zoho's reputation rather than the Resend stream the marketing
// blasts use (src/lib/zoho-smtp.ts). If Zoho fails, the email still goes out via Resend.
export interface SendEmailReplyResult {
  ok: boolean
  providerMessageId?: string
  /** The signature HTML that was appended — stored on the message so the thread shows it. */
  signatureHtml?: string
  error?: string
  /** Which path actually delivered it. */
  via?: 'smtp' | 'resend'
  /** Set when the rep's Zoho mailbox failed and Resend delivered it instead. */
  smtpError?: string
  /** File names sent as download links instead of attachments (email would exceed the size cap). */
  linkedFiles?: string[]
}

export interface EmailSender {
  name?: string | null
  email?: string | null
}

export interface SendEmailReplyOptions {
  attachmentUrls?: string[]
  /** The rep sending — used for their personal From / Reply-To when on the company domain. */
  sender?: EmailSender | null
  /** Message-ID of the guest email being answered — threads the reply in their mail client. */
  inReplyTo?: string | null
  /** The sender's saved signature (User.emailSignature), appended below the body. */
  signature?: EmailSignature | null
  /** Sanitized rich-text body (see email-html.ts); `body` is then its plain-text version. */
  html?: string | null
  /** The rep's Zoho mailbox login (smtpCredentialsForUser) — null/absent = send via Resend. */
  smtp?: SmtpCredentials | null
  /** Extra recipients (already validated — see readCcBcc in email-list.ts). */
  cc?: string[]
  bcc?: string[]
  /** EmailInboxMessage id — adds the open pixel (src/lib/email-open-tracking.ts) to the sent HTML. */
  trackingId?: string | null
}

/** "Samara Yachting <inquiry@samarayachting.com>" → { name: 'Samara Yachting', email: 'inquiry@samarayachting.com' } */
export function parseAddress(raw: string | undefined | null): { name: string | null; email: string | null } {
  if (!raw) return { name: null, email: null }
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/)
  if (m) return { name: m[1].trim() || null, email: m[2].trim().toLowerCase() }
  return { name: null, email: raw.trim().toLowerCase() }
}

const domainOf = (email: string | null | undefined) => email?.split('@')[1]?.toLowerCase() ?? null
const localPartOf = (email: string) => email.split('@')[0].toLowerCase()

/** Personal From (no Reply-To — replies go to the rep's own mailbox) for `sender`, or the shared From / Reply-To when they're not on the From domain. */
export function resolveSenderAddresses(sharedFrom: string, sharedReplyTo: string | null, sender?: EmailSender | null) {
  const shared = parseAddress(sharedFrom)
  const fromDomain = domainOf(shared.email)
  const senderEmail = sender?.email?.trim().toLowerCase()
  if (!senderEmail || !fromDomain || domainOf(senderEmail) !== fromDomain) {
    return { from: sharedFrom, replyTo: sharedReplyTo }
  }
  const brand = shared.name
  const displayName = [sender?.name?.trim(), brand].filter(Boolean).join(' – ').replace(/"/g, '')
  return {
    from: displayName ? `"${displayName}" <${senderEmail}>` : senderEmail,
    replyTo: null as string | null,
  }
}

/**
 * Maps the address a guest replied to (rina@<reply domain>) back to the rep's login email
 * (rina@<from domain>). Null for the shared Reply-To or anything not on the reply domain.
 */
export function repEmailForInboundAddress(recipients: string[], sharedFrom: string | null, sharedReplyTo: string | null): string | null {
  const fromDomain = domainOf(parseAddress(sharedFrom).email)
  const shared = parseAddress(sharedReplyTo).email
  const replyDomain = domainOf(shared)
  if (!fromDomain || !replyDomain) return null
  for (const r of recipients) {
    const addr = parseAddress(r).email
    if (!addr || addr === shared || domainOf(addr) !== replyDomain) continue
    return `${localPartOf(addr)}@${fromDomain}`
  }
  return null
}

// Headers a forwarding mailbox (Zoho rule rep@ → <reply domain>) may leave the rep's own address in.
const FORWARD_HEADERS = ['delivered-to', 'x-original-to', 'x-forwarded-to', 'x-forwarded-for', 'envelope-to']

/** Every recipient address of a received email: To, Cc, received_for and forwarding headers. */
export function inboundRecipientAddresses(email: { to?: string[] | null; cc?: string[] | null; received_for?: string[] | null; headers?: Record<string, unknown> | null }): string[] {
  const headers = (email.headers ?? {}) as Record<string, unknown>
  const raw = [
    ...(email.to ?? []), ...(email.cc ?? []), ...(email.received_for ?? []),
    ...FORWARD_HEADERS.flatMap(h => { const v = headers[h]; return v == null ? [] : Array.isArray(v) ? v.map(String) : String(v).split(',') }),
  ]
  return [...new Set(raw.map(r => parseAddress(r).email?.toLowerCase()).filter((a): a is string => !!a))]
}

/**
 * The ERP user an inbound email was forwarded to / addressed to — email owner routing (no
 * round-robin, Roy 3 Dec): an address that IS a user's login email, or name@<reply domain> →
 * name@<from domain>. The shared From / Reply-To (inquiry@) never matches. Last match wins.
 */
export function matchRepUserForRecipients<U extends { email: string; emailSendAs?: string | null }>(addresses: string[], users: U[], sharedFrom: string | null, sharedReplyTo: string | null): U | null {
  // A rep's "send as" address (User.emailSendAs, e.g. inda@ for efrinda@) counts as theirs too.
  const byEmail = new Map(users.flatMap(u => [[u.email.toLowerCase(), u] as const, ...(u.emailSendAs ? [[u.emailSendAs.toLowerCase(), u] as const] : [])]))
  const shared = new Set([parseAddress(sharedFrom).email, parseAddress(sharedReplyTo).email].filter(Boolean).map(a => a!.toLowerCase()))
  const fromDomain = domainOf(parseAddress(sharedFrom).email)
  const replyDomain = domainOf(parseAddress(sharedReplyTo).email)
  let match: U | null = null
  for (const a of addresses) {
    if (shared.has(a)) continue
    const u = byEmail.get(a)
      ?? (replyDomain && fromDomain && domainOf(a) === replyDomain ? byEmail.get(`${localPartOf(a)}@${fromDomain}`) : undefined)
    if (u) match = u
  }
  return match
}

/** Sales see only their own threads (new mail goes to the rep it was addressed to); ADMIN sees everything. */
export function emailConversationScope(role: string, userId: string) {
  return role === 'ADMIN' ? {} : { assignedToId: userId }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function filenameFromUrl(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
    return last.replace(/^\d+-/, '') || 'attachment'
  } catch { return 'attachment' }
}

/**
 * Raw attachment budget per email. Resend rejects anything over 40MB *after* base64 encoding
 * (≈ +37%), so ~29MB of files is the real ceiling — 28MB leaves room for the HTML body.
 * Keep in sync with MAX_ATTACH_TOTAL_BYTES in src/components/email-inbox/attachments.tsx.
 */
export const MAX_ATTACHMENT_TOTAL_BYTES = 28_000_000

/** Content-Length of a public file URL via HEAD; null when the server doesn't say. */
async function remoteFileSize(url: string): Promise<number | null> {
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) })
    const len = Number(res.headers.get('content-length'))
    return res.ok && Number.isFinite(len) && len > 0 ? len : null
  } catch { return null }
}

/**
 * Splits attachments so the attached ones stay under MAX_ATTACHMENT_TOTAL_BYTES: the largest
 * files move to `linked` (sent as download links in the body) until the rest fit.
 */
async function splitAttachmentsBySize(urls: string[]): Promise<{ attached: string[]; linked: string[] }> {
  if (!urls.length) return { attached: [], linked: [] }
  const sized = await Promise.all(urls.map(async url => ({ url, size: await remoteFileSize(url) ?? 0 })))
  let total = sized.reduce((n, f) => n + f.size, 0)
  const linked = new Set<string>()
  for (const f of [...sized].sort((a, b) => b.size - a.size)) {
    if (total <= MAX_ATTACHMENT_TOTAL_BYTES) break
    linked.add(f.url)
    total -= f.size
  }
  return { attached: urls.filter(u => !linked.has(u)), linked: urls.filter(u => linked.has(u)) }
}

function downloadLinksHtml(urls: string[]): string {
  if (!urls.length) return ''
  const items = urls.map(u => `<li style="margin:0 0 4px 0;"><a href="${escapeHtml(u)}" style="color:#1a73e8;text-decoration:underline;">${escapeHtml(filenameFromUrl(u))}</a></li>`).join('')
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222222;margin:16px 0 0 0;padding:12px 16px;border:1px solid #e0e0e0;border-radius:8px;background:#fafafa;">`
    + `<p style="margin:0 0 6px 0;font-weight:bold;">Download attachments</p><ul style="margin:0;padding:0 0 0 18px;">${items}</ul></div>`
}

function downloadLinksText(urls: string[]): string {
  return urls.length ? `\n\nDownload attachments:\n${urls.map(u => `- ${filenameFromUrl(u)}: ${u}`).join('\n')}` : ''
}

export async function sendEmailInboxReply(
  tenantId: string, to: string, subject: string, body: string, opts: SendEmailReplyOptions = {},
): Promise<SendEmailReplyResult> {
  const [apiKey, sharedFrom, sharedReplyTo] = await Promise.all([
    getTenantSecret(tenantId, 'resendApiKey'),
    getTenantSecret(tenantId, 'emailInboxFromAddress'),
    getTenantSecret(tenantId, 'emailInboxReplyToAddress'),
  ])
  if (!sharedFrom || (!apiKey && !opts.smtp)) {
    return { ok: false, error: 'Email inbox is not configured for this tenant yet (Resend API Key / From Address)' }
  }
  const { from, replyTo } = resolveSenderAddresses(sharedFrom, sharedReplyTo, opts.sender)
  const sigCtx = { email: parseAddress(from).email ?? '', company: parseAddress(sharedFrom).name }
  const sigHtml = renderEmailSignatureHtml(opts.signature ?? null, sigCtx)
  const sigText = renderEmailSignatureText(opts.signature ?? null, sigCtx)
  // Too big to attach everything → the largest files go out as download links instead.
  const { attached, linked } = await splitAttachmentsBySize(opts.attachmentUrls ?? [])
  const linkedFiles = linked.length ? linked.map(filenameFromUrl) : undefined
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222222;">${opts.html || escapeHtml(body).replace(/\n/g, '<br>')}</div>${downloadLinksHtml(linked)}${sigHtml}${opts.trackingId ? emailOpenPixelHtml(opts.trackingId) : ''}`
  const bodyText = body + downloadLinksText(linked)
  const text = sigText ? `${bodyText}\n\n${sigText}` : bodyText
  const attachments = attached.map(path => ({ path, filename: filenameFromUrl(path) }))
  const cc = opts.cc?.length ? opts.cc : undefined
  const bcc = opts.bcc?.length ? opts.bcc : undefined

  // Zoho only when the rep sends as their own address — a rep off the company domain falls
  // back to the shared From (inquiry@), which their mailbox isn't allowed to send as.
  let smtpError: string | undefined
  if (opts.smtp && from !== sharedFrom) {
    try {
      const messageId = await sendViaSmtp(opts.smtp, { from, to, cc, bcc, subject, html, text, replyTo, inReplyTo: opts.inReplyTo, attachmentUrls: attachments })
      return { ok: true, providerMessageId: messageId, signatureHtml: sigHtml || undefined, via: 'smtp', linkedFiles }
    } catch (e) {
      smtpError = describeSmtpError(e)
      console.warn('[email-inbox] Zoho SMTP send failed, falling back to Resend:', smtpError)
      if (!apiKey) return { ok: false, error: smtpError }
    }
  }

  try {
    const resend = new Resend(apiKey!)
    const { data, error } = await resend.emails.send({
      from, to, subject,
      ...(cc ? { cc } : {}),
      ...(bcc ? { bcc } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(opts.inReplyTo ? { headers: { 'In-Reply-To': opts.inReplyTo, References: opts.inReplyTo } } : {}),
      ...(attachments.length ? { attachments } : {}),
      html,
      text,
    })
    if (error || !data) return { ok: false, error: [smtpError && `Zoho: ${smtpError}`, `Resend: ${error?.message ?? 'Send failed'}`].filter(Boolean).join(' · ') }
    return { ok: true, providerMessageId: data.id, signatureHtml: sigHtml || undefined, via: 'resend', smtpError, linkedFiles }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed to reach Resend' }
  }
}
