import type { Prisma, PrismaClient, WhatsappBrand } from '@prisma/client'
import { randomUUID } from 'crypto'
import { Resend } from 'resend'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { parseAddress } from '@/lib/email-inbox'
import { htmlToText } from '@/lib/resend-mailer'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { DEFAULT_LEAD_MAGNET_SENDER, formatPdfPages, formatPdfSize, renderLeadMagnetHtml, renderLeadMagnetSubject, type LeadMagnetVars } from '@/lib/lead-magnet-template'
import { addEmailTracking, appBaseUrl } from '@/lib/lead-magnet-tracking'

// Lead magnet (Roy, 9 Dec 2026 — revised the same day): a guest asks for a PDF on a brand site →
//   1. they become a subscriber tagged Lead Magnet (src/lib/subscribers.ts, source LEAD_MAGNET) —
//      NOT a lead: no sales owner, no deal, no notice. Consent = the form's updates box (without it
//      they're kept but never mailed);
//   2. the PDF email (Marketing › Lead Magnet: one design + sender per brand, one PDF per
//      destination picked from the form page's URL) goes out as the BRAND and is filed in
//      Chat › Email as an unassigned thread, so a reply lands next to it (admins see it, anyone
//      can take it from there);
//   3. a reply only marks the send "Replied" in the Sent log.
// Tracking (10 Dec 2026): the PDF stays attached, and the "View Document" button ({{pdf_link}}) goes
// through /api/public/lead-magnet/pdf/<send id>, which counts the download (attachment opens can't be
// seen); the email's own open pixel and tracked links fill openedAt / clickedAt (src/lib/lead-magnet-tracking.ts); the request's own
// UTMs / first touch / landing / device are kept in tracking (src/lib/form-attribution.ts).
// If the email can't go out (no design / PDF for that page, send failed) the admins get a notice.

type Db = PrismaClient | Prisma.TransactionClient

/** Destination rule for a page: the longest urlMatch bit found in the page URL / lead_magnet value; "*" = brand fallback. */
export async function matchLeadMagnetDestination(db: Db, brand: WhatsappBrand, pageUrl: string, leadMagnetValue: string) {
  const rules = await db.leadMagnetDestination.findMany({ where: { brand, isActive: true } })
  const hay = `${decodeURIComponent(safe(() => new URL(pageUrl).pathname) ?? pageUrl)} ${pageUrl} ${leadMagnetValue}`.toLowerCase()
  let best: { rule: (typeof rules)[number]; len: number } | null = null
  let fallback: (typeof rules)[number] | null = null
  for (const rule of rules) {
    for (const bit of rule.urlMatch.split(/[\n,]+/).map(b => b.trim().toLowerCase()).filter(Boolean)) {
      if (bit === '*') { fallback ??= rule; continue }
      if (hay.includes(bit) && (!best || bit.length > best.len)) best = { rule, len: bit.length }
    }
  }
  return best?.rule ?? fallback
}

/**
 * Sent log "Type" (Roy, 11 Dec 2026): DESTINATION = the PDF was picked by a destination's own URL bit
 * (Komodo, Raja Ampat…); GENERAL = it fell to the brand's "*" fallback, or nothing matched at all.
 * Worked out from the current rules (the form's lead_magnet value isn't kept, so a rule that matched
 * only on it and also has "*" reads as General).
 */
export function leadMagnetScope(rule: { urlMatch: string } | null | undefined, pageUrl: string | null): 'DESTINATION' | 'GENERAL' {
  if (!rule) return 'GENERAL'
  const bits = rule.urlMatch.split(/[\n,]+/).map(b => b.trim().toLowerCase()).filter(Boolean)
  const specific = bits.filter(b => b !== '*')
  if (!specific.length) return 'GENERAL'
  if (!bits.includes('*')) return 'DESTINATION'
  const url = pageUrl ?? ''
  const hay = `${safe(() => decodeURIComponent(new URL(url).pathname)) ?? url} ${url}`.toLowerCase()
  return specific.some(b => hay.includes(b)) ? 'DESTINATION' : 'GENERAL'
}

function safe<T>(fn: () => T): T | null { try { return fn() } catch { return null } }

type TemplateRow = {
  subject: string; html: string; heroImageUrl: string | null; websiteUrl: string | null; instagramUrl: string | null; whatsappUrl: string | null; companyAddress: string | null
  senderName: string | null; senderTitle: string | null; senderEmail: string | null; senderPhone: string | null; replyTo: string | null
}
type RuleRow = { name: string; pdfUrl: string | null; pdfTitle: string | null; pdfSizeBytes: number | null; pdfPages: number | null; heroImageUrl: string | null; subject: string | null; html: string | null }

/** The brand's From address: its Sender box, else info@<brand domain> (DEFAULT_LEAD_MAGNET_SENDER). */
export function brandSenderEmail(brand: WhatsappBrand, senderEmail: string | null | undefined): string | null {
  return senderEmail?.trim().toLowerCase() || DEFAULT_LEAD_MAGNET_SENDER[brand] || null
}

/** Subject + designed HTML (+ text) for one guest, signed by the brand's sender — also the editor's "Send test". */
/**
 * The address a guest's email reaches the ERP at (Chat › Email via Resend Inbound): the template's
 * own Reply-To, else the tenant's Chat › Email Reply-To. {{reply_email}} — every mailto: link in a
 * design should use it; a plain company mailbox (inquiry@…) never reaches the ERP (Fiona, 14 Dec 2026).
 */
export async function erpReplyAddress(tenantId: string, templateReplyTo: string | null | undefined): Promise<string | null> {
  const own = templateReplyTo?.trim().toLowerCase()
  if (own) return own
  return parseAddress(await getTenantSecret(tenantId, 'emailInboxReplyToAddress')).email ?? null
}

export function composeLeadMagnetEmail(p: { brand: WhatsappBrand; template: TemplateRow; rule: RuleRow; guest: { firstName: string | null; fullName: string }; replyEmail?: string | null }) {
  const { template, rule } = p
  const brandName = WHATSAPP_BRAND_LABELS[p.brand]
  const phone = template.senderPhone?.trim() ?? ''
  const vars: LeadMagnetVars = {
    guest_name: p.guest.firstName?.trim() || p.guest.fullName,
    guest_full_name: p.guest.fullName,
    destination: rule.name,
    pdf_title: rule.pdfTitle || `${rule.name} Charter Proposal`,
    pdf_size: formatPdfSize(rule.pdfSizeBytes),
    pdf_pages: formatPdfPages(rule.pdfPages),
    pdf_link: rule.pdfUrl ?? '',
    hero_image: rule.heroImageUrl || template.heroImageUrl || '',
    sender_name: template.senderName?.trim() || `The ${brandName} Team`,
    sender_title: template.senderTitle?.trim() || '',
    // The address the guest should write to: the brand sender (or its default), else its Reply-To
    sender_email: brandSenderEmail(p.brand, template.senderEmail) || template.replyTo?.trim() || '',
    // Where a mailto: link must point for the email to land in Chat › Email (erpReplyAddress)
    reply_email: p.replyEmail || template.replyTo?.trim() || brandSenderEmail(p.brand, template.senderEmail) || '',
    sender_phone: phone,
    sender_whatsapp: phone.replace(/\D/g, ''),
    brand_name: brandName,
    brand_name_caps: brandName.toUpperCase(),
    brand_website: template.websiteUrl || '',
    brand_instagram: template.instagramUrl || '',
    brand_whatsapp: template.whatsappUrl || '',
    company_address: template.companyAddress || '',
  }
  const subject = renderLeadMagnetSubject(rule.subject || template.subject, vars) || `${vars.pdf_title} — ${brandName}`
  const html = renderLeadMagnetHtml(rule.html || template.html, vars)
  // Plain-text part: body only — no <head> (title / styles) and no HTML comments (Outlook conditionals)
  const text = htmlToText(html.replace(/<head[\s\S]*?<\/head>/i, '').replace(/<!--[\s\S]*?-->/g, '')).split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { subject, html, text, vars }
}

/** The tracked "View Document" link of one send (src/app/api/public/lead-magnet/pdf/[id]). */
export function leadMagnetPdfLink(sendId: string): string {
  return `${appBaseUrl()}/api/public/lead-magnet/pdf/${sendId}`
}

/**
 * Sends a lead-magnet email as the brand: From = the template's sender (on a Resend-verified domain),
 * else the tenant's shared Chat › Email From; Reply-To = the template's, else the shared Reply-To
 * (Resend Inbound → Chat › Email).
 */
export async function sendBrandEmail(tenantId: string, p: { to: string; subject: string; html: string; text: string; senderName: string | null; senderEmail: string | null; replyTo: string | null; attachmentUrl: string | null; headers?: Record<string, string> }): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const [apiKey, sharedFrom, sharedReplyTo] = await Promise.all([
    getTenantSecret(tenantId, 'resendApiKey'),
    getTenantSecret(tenantId, 'emailInboxFromAddress'),
    getTenantSecret(tenantId, 'emailInboxReplyToAddress'),
  ])
  if (!apiKey) return { ok: false, error: 'Resend API key is not configured for this tenant' }
  const ownEmail = p.senderEmail?.trim().toLowerCase() || null
  const name = (p.senderName?.trim() || parseAddress(sharedFrom).name || '').replace(/"/g, '')
  const from = ownEmail ? (name ? `"${name}" <${ownEmail}>` : ownEmail) : sharedFrom
  if (!from) return { ok: false, error: 'No sender: set the brand sender email, or the Chat › Email From address' }
  const replyTo = p.replyTo?.trim() || sharedReplyTo || null
  const filename = p.attachmentUrl ? (safe(() => decodeURIComponent(new URL(p.attachmentUrl!).pathname.split('/').pop() ?? ''))?.replace(/^\d+-/, '') || 'document.pdf') : null
  try {
    const { data, error } = await new Resend(apiKey).emails.send({
      from, to: p.to, subject: p.subject, html: p.html, text: p.text,
      ...(replyTo ? { replyTo } : {}),
      ...(p.headers ? { headers: p.headers } : {}),
      ...(p.attachmentUrl ? { attachments: [{ path: p.attachmentUrl, filename: filename! }] } : {}),
    })
    if (error || !data) return { ok: false, error: explainResendError(error?.message ?? 'Send failed', from) }
    return { ok: true, id: data.id }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed to reach Resend' }
  }
}

// Resend's own wording, plus what to do about it — shown in the toast and the Sent log.
function explainResendError(message: string, from: string): string {
  const m = message.toLowerCase()
  const domain = from.match(/@([^>\s]+)/)?.[1]
  if (m.includes('not verified') || m.includes('domain'))
    return `${message} — add and verify ${domain ?? 'the sender domain'} in Resend (resend.com/domains), or clear the From email to use the shared Chat › Email sender.`
  if (m.includes('api key')) return `${message} — the tenant's Resend API key is wrong or missing (Super Admin › tenant secrets).`
  if (m.includes('attachment') || m.includes('fetch')) return `${message} — Resend could not download the PDF; check the file opens from its link.`
  return message
}

export interface LeadMagnetRequest {
  tenantId: string
  subscriberId: string | null
  email: string
  firstName: string | null
  fullName: string
  brand: WhatsappBrand
  pageUrl: string
  /** The form's lead_magnet field (Otium card: the itinerary asked for). */
  leadMagnetValue: string
  /** This request's attribution (formAttribution of the form payload) */
  tracking?: Prisma.InputJsonValue | null
  /** The raw form payload (formPayloadToJsonSafe) — kept for the Inquiry if they become a lead */
  rawPayload?: Prisma.InputJsonValue | null
}

/** Step 2 above. Never throws; records a LeadMagnetSend row for every attempt (Lead Magnet › Sent log). */
export async function processLeadMagnet(db: PrismaClient, req: LeadMagnetRequest): Promise<void> {
  let ruleId: string | null = null
  let destinationName: string | null = req.leadMagnetValue || null
  // Known up front: the email's tracked PDF link carries it.
  const sendId = randomUUID()
  const record = (status: 'SENT' | 'FAILED' | 'SKIPPED', extra: Partial<Prisma.LeadMagnetSendUncheckedCreateInput> = {}) =>
    db.leadMagnetSend.create({
      data: {
        id: sendId, subscriberId: req.subscriberId, email: req.email, name: req.fullName, brand: req.brand,
        destinationRuleId: ruleId, destinationName, pageUrl: req.pageUrl || null, status,
        tracking: req.tracking ?? undefined, rawPayload: req.rawPayload ?? undefined, ...extra,
      },
    }).catch(e => console.error('[lead-magnet] log failed', e))
  // Nobody owns the guest, so a PDF that didn't go out is the admins' to fix (and to send by hand).
  const fallBack = async (why: string) => {
    await record(why.startsWith('Send failed') ? 'FAILED' : 'SKIPPED', { error: why.slice(0, 1000) })
    const admins = await db.user.findMany({ where: { role: { in: ['ADMIN', 'OWNER', 'MARKETING'] } }, select: { id: true } }).catch(() => [])
    if (admins.length) {
      await db.notification.createMany({
        data: admins.map(a => ({
          userId: a.id, type: 'LEAD_MAGNET_FAILED',
          title: `Lead magnet PDF not sent: ${req.fullName || req.email}`.slice(0, 300),
          body: `${WHATSAPP_BRAND_LABELS[req.brand]}${destinationName ? ` · ${destinationName}` : ''} — ${why} (${req.email})`.slice(0, 1000),
        })),
      }).catch(() => {})
    }
  }

  try {
    const template = await db.leadMagnetTemplate.findUnique({ where: { brand: req.brand } })
    if (!template) return fallBack(`no ${WHATSAPP_BRAND_LABELS[req.brand]} email design saved yet — set one up in Marketing › Lead Magnet Template`)
    if (!template.enabled) return fallBack(`auto email is off for ${WHATSAPP_BRAND_LABELS[req.brand]} — switch "Auto email" on in Marketing › Lead Magnet Template and Save`)
    const rule = await matchLeadMagnetDestination(db, req.brand, req.pageUrl, req.leadMagnetValue)
    if (!rule) return fallBack('no destination matches the form page')
    ruleId = rule.id
    destinationName = rule.name
    if (!rule.pdfUrl) return fallBack(`no PDF uploaded for ${rule.name}`)

    // The button links to the tracked redirect; the attachment stays the PDF itself.
    const replyEmail = await erpReplyAddress(req.tenantId, template.replyTo)
    const { subject, html, text, vars } = composeLeadMagnetEmail({ brand: req.brand, template, rule: { ...rule, pdfUrl: leadMagnetPdfLink(sendId) }, guest: { firstName: req.firstName, fullName: req.fullName }, replyEmail })
    // Own open pixel + tracked links (src/lib/lead-magnet-tracking.ts); the text part stays plain.
    const trackedHtml = addEmailTracking(html, sendId, [leadMagnetPdfLink(sendId)])
    const result = await sendBrandEmail(req.tenantId, {
      to: req.email, subject, html: trackedHtml, text, senderName: vars.sender_name, senderEmail: brandSenderEmail(req.brand, template.senderEmail), replyTo: template.replyTo, attachmentUrl: rule.pdfUrl,
    })
    if (!result.ok) return fallBack(`Send failed: ${result.error}`)

    // Filed in Chat › Email (unassigned, as text + the PDF) so the guest's reply lands beside it.
    let conversationId: string | null = null
    try {
      const existing = await db.emailInboxConversation.findFirst({ where: { fromEmail: req.email, assignedToId: null }, select: { id: true } })
      const conversation = existing
        ? await db.emailInboxConversation.update({ where: { id: existing.id }, data: { subject, lastMessageAt: new Date(), lastMessagePreview: text.slice(0, 300), trashedAt: null } })
        : await db.emailInboxConversation.create({
            data: { fromEmail: req.email, fromName: req.fullName || null, subject, lastMessageAt: new Date(), lastMessagePreview: text.slice(0, 300), assignedToId: null },
          })
      await db.emailInboxMessage.create({
        data: {
          conversationId: conversation.id, direction: 'OUT', body: text, attachmentUrls: [rule.pdfUrl], status: 'SENT',
          providerMessageId: result.id, sentByUserId: null, sentByName: `${WHATSAPP_BRAND_LABELS[req.brand]} lead magnet (auto email)`,
        },
      })
      conversationId = conversation.id
      emitTenantEvent(req.tenantId, 'chat')
    } catch (e) {
      console.error('[lead-magnet] filing in Chat › Email failed', req.email, e)
    }
    await record('SENT', { conversationId, sentAt: new Date(), resendId: result.id, pdfUrl: rule.pdfUrl })
  } catch (e) {
    console.error('[lead-magnet] failed', req.email, e)
    await fallBack(`Send failed: ${e instanceof Error ? e.message : String(e)}`).catch(() => {})
  }
}

// A reply later than this after the PDF email is no longer "answering" it.
const REPLY_WINDOW_MS = 180 * 24 * 60 * 60 * 1000

/** Step 3: the guest answered the PDF email → the Sent log shows it as Replied. Best-effort. */
export async function onLeadMagnetReply(db: PrismaClient, fromEmail: string): Promise<void> {
  const send = await db.leadMagnetSend.findFirst({
    where: { email: { equals: fromEmail, mode: 'insensitive' }, status: 'SENT', repliedAt: null, sentAt: { gte: new Date(Date.now() - REPLY_WINDOW_MS) } },
    orderBy: { sentAt: 'desc' },
    select: { id: true },
  })
  if (send) await db.leadMagnetSend.updateMany({ where: { id: send.id, repliedAt: null }, data: { repliedAt: new Date() } })
}
