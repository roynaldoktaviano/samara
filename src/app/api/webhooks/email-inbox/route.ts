import { NextRequest, NextResponse } from 'next/server'
import { Resend, type WebhookEventPayload } from 'resend'
import { resolveTenantBySlugFull } from '@/lib/resolve-tenant'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { putToR2, isR2Configured } from '@/lib/r2'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { parseAddress, inboundRecipientAddresses, matchRepUserForRecipients } from '@/lib/email-inbox'
import { sendPushToUser } from '@/lib/push'
import { findOpenLeadIdByEmail, recordLeadInbound } from '@/lib/lead-stage-auto'
import { chatLink, chatPushUrl } from '@/lib/chat-link'
import { adminUserIds } from '@/lib/chat-notice'
import { onLeadMagnetReply } from '@/lib/lead-magnet'
import { attachSubscriberHistoryToLead } from '@/lib/lead-magnet-lead'
import { createSubscriberLead, subscriberReplyRouting } from '@/lib/subscriber-lead'
import { findEmailThreadLeadId } from '@/lib/email-inbox-lead'
import { isNewContactSession, recordLeadContact } from '@/lib/lead-contact'
import { sanitizeInboundEmailHtml } from '@/lib/email-inbound-html'

// Resend Inbound webhook (event: email.received). Point the Resend webhook at:
//   https://<app-domain>/api/webhooks/email-inbox?tenant=<slug>
// Its signing secret (whsec_…) goes in tenant secret emailInboxWebhookSecret.
//
// The webhook only carries metadata — body and attachments are fetched from the
// Receiving API. Attachments are re-hosted on R2 because Resend's download URLs expire.
//
// Owner routing — by the address the email was forwarded / sent to (Roy, 3 Dec); round-robin only for a subscriber's reply (14 Dec).
// Threads are per (sender, rep): reps never see each other's email, even from the same sender.
//   1. a recipient (To/Cc/received_for/Delivered-To…) is a user's login email, or rina@<reply
//      domain> (a rep's personal Reply-To) → that user's thread with this sender (created if new)
//   2. no match and the sender has exactly one owned thread → that one (a reply in an ongoing chat)
//   3. a subscriber (no lead yet) answering our welcome / lead-magnet email → round-robin owner +
//      a new Lead (src/lib/subscriber-lead.ts)
//   4. otherwise (e.g. only the shared inquiry@ address) → the unassigned thread, admins notified

function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Template mails (Freshsales automations, newsletters) render their table layout into the
 * text/plain part as runs of blank or space/&nbsp;-only lines. Trims each line's trailing
 * whitespace and collapses 2+ empty lines into one, so the body isn't mostly gaps.
 */
function tidyBlankLines(text: string): string {
  return text
    // Outlook's Windows-1252 text part read as UTF-8: nbsp-only paragraphs / smart quotes → U+FFFD
    .replace(/^[\s\uFFFD]+$/gm, '').replace(/([A-Za-z])\uFFFD([A-Za-z])/g, "$1'$2").replace(/\uFFFD/g, ' ')
    .replace(/ /g, ' ')
    .split(/\r?\n/)
    .map(l => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Drops the quoted thread mail clients append below a reply ("On … wrote:" / Indonesian
 * Gmail "Pada … menulis:", "-----Original Message-----", "> …"). The attribution line is
 * often wrapped onto two lines in the text/plain part, so each line is also tried joined
 * with the next.
 */
function stripQuotedReply(text: string): string {
  const lines = text.split(/\r?\n/)
  // Apple Mail puts the attribution itself inside the quote ("> On … wrote:"), so leading
  // ">" markers are ignored when looking for it.
  const unquote = (l: string | undefined) => (l ?? '').trim().replace(/^(>\s*)+/, '')
  const isAttribution = (l: string) => /^(On|Pada) .+(wrote|menulis):\s*$/i.test(unquote(l))
  const cut = lines.findIndex((l, i) =>
    isAttribution(l) || (/^(On|Pada) /i.test(unquote(l)) && isAttribution(`${unquote(l)} ${unquote(lines[i + 1])}`)) ||
    /^-{2,}\s*Original Message\s*-{2,}/i.test(l.trim()) ||
    /^From: .+/i.test(l.trim()) && lines.some(x => /^Sent: /i.test(x.trim())))
  const kept = (cut > 0 ? lines.slice(0, cut) : lines)
  while (kept.length && (kept[kept.length - 1].trim() === '' || kept[kept.length - 1].startsWith('>'))) kept.pop()
  return kept.join('\n').trim() || text.trim()
}

export async function POST(request: NextRequest) {
  const tenantSlug = request.nextUrl.searchParams.get('tenant')
  const resolved = await resolveTenantBySlugFull(tenantSlug)
  if (!resolved) return NextResponse.json({ error: 'Unknown or inactive tenant' }, { status: 400 })
  const { db, tenant } = resolved

  const [secret, apiKey, sharedFrom, sharedReplyTo] = await Promise.all([
    getTenantSecret(tenant.id, 'emailInboxWebhookSecret'),
    getTenantSecret(tenant.id, 'resendApiKey'),
    getTenantSecret(tenant.id, 'emailInboxFromAddress'),
    getTenantSecret(tenant.id, 'emailInboxReplyToAddress'),
  ])
  if (!secret || !apiKey) return NextResponse.json({ error: 'emailInboxWebhookSecret / resendApiKey not configured' }, { status: 500 })

  const resend = new Resend(apiKey)
  const payload = await request.text()
  let event: WebhookEventPayload
  try {
    event = resend.webhooks.verify({
      payload,
      headers: {
        id: request.headers.get('svix-id') ?? '',
        timestamp: request.headers.get('svix-timestamp') ?? '',
        signature: request.headers.get('svix-signature') ?? '',
      },
      webhookSecret: secret,
    })
  } catch {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  if (event.type !== 'email.received') return NextResponse.json({ ok: true, ignored: event.type })
  const emailId = event.data.email_id

  const dup = await db.emailInboxMessage.findUnique({ where: { providerMessageId: emailId } })
  if (dup) return NextResponse.json({ ok: true, duplicate: true })

  const { data: email, error } = await resend.emails.receiving.get(emailId)
  // 500 so Resend retries — the email exists, we just couldn't read it yet
  if (error || !email) return NextResponse.json({ error: error?.message ?? 'Could not fetch received email' }, { status: 500 })

  const sender = parseAddress(email.headers?.from ?? email.from)
  const fromEmail = sender.email ?? parseAddress(email.from).email
  if (!fromEmail) return NextResponse.json({ error: 'Missing sender' }, { status: 400 })

  // The text/plain part of Outlook mail is often mis-decoded (U+FFFD where nbsp / smart quotes
  // were) — the HTML part carries those as entities, so it's the better source then.
  const htmlText = email.html ? htmlToText(email.html) : ''
  const plain = email.text?.trim() ?? ''
  const rawText = plain && !(plain.includes('\uFFFD') && htmlText && !htmlText.includes('\uFFFD')) ? plain : htmlText || plain
  const text = rawText ? tidyBlankLines(stripQuotedReply(rawText)) : ''

  // Owner = the user whose registered email it was forwarded / sent to (see top of file) — never
  // lead owner; round-robin only for a subscriber's reply (rule 3).
  const toAddrs = inboundRecipientAddresses(email as Parameters<typeof inboundRecipientAddresses>[0])
  const candidates = toAddrs.length
    ? await db.user.findMany({ where: { OR: toAddrs.flatMap(a => [{ email: { startsWith: a.split('@')[0] + '@', mode: 'insensitive' as const } }, { emailSendAs: { startsWith: a.split('@')[0] + '@', mode: 'insensitive' as const } }]) }, select: { id: true, email: true, emailSendAs: true } })
    : []
  const rep = matchRepUserForRecipients(toAddrs, candidates, sharedFrom, sharedReplyTo)
  const senderThreads = await db.emailInboxConversation.findMany({ where: { fromEmail }, orderBy: { lastMessageAt: 'desc' }, select: { id: true, assignedToId: true, category: true } })
  const owned = senderThreads.filter(t => t.assignedToId)
  const routedOwner: string | null = rep?.id ?? (owned.length === 1 ? owned[0].assignedToId : null)
  // A subscriber answering our welcome / lead-magnet email (no lead yet) → round-robin owner, who
  // takes over the unassigned thread the PDF email was filed in; the Lead is made below once the
  // email is saved (src/lib/subscriber-lead.ts).
  const unassignedThread = senderThreads.find(t => !t.assignedToId) ?? null
  const subscriberReply = !routedOwner && unassignedThread?.category !== 'SPAM'
    ? await subscriberReplyRouting(db, fromEmail, email as { subject?: string | null; headers?: Record<string, unknown> | null })
        .catch(e => { console.error('[email-inbox webhook] subscriber reply routing failed', e); return null })
    : null
  const ownerId: string | null = routedOwner ?? subscriberReply?.ownerId ?? null
  let existing = senderThreads.find(t => t.assignedToId === ownerId) ?? null
  let claimedThread = false
  if (subscriberReply && !existing && unassignedThread) {
    await db.emailInboxConversation.update({ where: { id: unassignedThread.id }, data: { assignedToId: ownerId } })
    existing = { ...unassignedThread, assignedToId: ownerId }
    claimedThread = true
  }
  // A rep's first email from this sender opens their own thread → "New email" + admins for unassigned
  const newlyAssigned = !!ownerId && (!existing || claimedThread)

  const preview = text || '📎 Attachment'
  // A thread marked Spam stays in Trash (saved, but no un-trash and no notification)
  const spam = existing?.category === 'SPAM'
  const bump = { fromName: sender.name ?? undefined, lastMessageAt: new Date(), lastMessagePreview: preview, unreadCount: { increment: 1 }, ...(spam ? {} : { archivedAt: null, trashedAt: null }) }
  const conversation = existing
    ? await db.emailInboxConversation.update({ where: { id: existing.id }, data: bump })
    : await db.emailInboxConversation.create({
        data: { fromEmail, fromName: sender.name, subject: email.subject || '(no subject)', lastMessagePreview: preview, unreadCount: 1, assignedToId: ownerId },
      }).catch(async e => {
        // Two emails from the same sender to the same rep landing at once — the other one created it
        const again = await db.emailInboxConversation.findFirst({ where: { fromEmail, assignedToId: ownerId } })
        if (!again) throw e
        return db.emailInboxConversation.update({ where: { id: again.id }, data: bump })
      })

  // Saved and pushed to the inbox right away — attachments are re-hosted in the background
  // below (several MB per file can take many seconds, and the bubble/notice shouldn't wait).
  const saved = await db.emailInboxMessage.create({
    data: {
      conversationId: conversation.id,
      direction: 'IN',
      body: text || null,
      // the sender's own layout, shown in a sandboxed frame (InboundEmailFrame); text stays for previews/search
      bodyHtml: sanitizeInboundEmailHtml(email.html),
      attachmentUrls: [],
      status: 'DELIVERED',
      providerMessageId: emailId,
      internetMessageId: email.message_id || null,
    },
    select: { id: true },
  })
  emitTenantEvent(tenant.id, 'chat')

  // Bell + push to the thread's owner on EVERY inbound email (was only when the thread got a new
  // owner, so a customer's follow-up came in silently). The bell row is written before the
  // realtime ping so the client's refetch already finds it. A brand-new thread nobody could be
  // given (shared-inbox mail, no rep/lead owner) goes to the admins instead — on every email, not
  // just the first, so a follow-up before anyone took the thread isn't silent either.
  const who = sender.name ?? fromEmail
  const title = subscriberReply ? `New lead: ${who} (subscriber replied)` : newlyAssigned ? `New email: ${who}` : ownerId ? `Email from ${who}` : `Unassigned email from ${who}`
  const notifBody = (email.subject || '(no subject)') + (text ? ` — ${text.slice(0, 120)}` : '')
  const recipients = spam ? []
    : ownerId
    ? [ownerId]
    : await adminUserIds(db)
  for (const userId of recipients) sendPushToUser(db, userId, { title, body: notifBody, url: chatPushUrl('email', conversation.id) }).catch(() => {})
  if (recipients.length) {
    await db.notification.createMany({
      data: recipients.map(userId => ({ userId, type: newlyAssigned ? 'LEAD_ASSIGNED' : 'EMAIL_MESSAGE', title, body: notifBody, link: chatLink('email', conversation.id) })),
    }).then(() => emitTenantEvent(tenant.id, 'chat'), e => console.error('[email-inbox webhook] notification failed', e))
  }

  if (email.attachments?.length && isR2Configured()) {
    void (async () => {
      const attachmentUrls: string[] = []
      const { data: list } = await resend.emails.receiving.attachments.list({ emailId })
      for (const a of list?.data ?? []) {
        // inline parts are signature logos / embedded images, not real attachments
        if (a.content_disposition === 'inline') continue
        try {
          const res = await fetch(a.download_url)
          if (!res.ok) continue
          const buf = Buffer.from(await res.arrayBuffer())
          const name = (a.filename ?? 'attachment').replace(/[\\/]/g, '_')
          attachmentUrls.push(await putToR2(`email-inbox/${conversation.id}/${Date.now()}-${name}`, buf, a.content_type))
        } catch (e) {
          console.error('[email-inbox webhook] attachment re-host failed', a.id, e)
        }
      }
      if (attachmentUrls.length) {
        await db.emailInboxMessage.update({ where: { id: saved.id }, data: { attachmentUrls } })
        emitTenantEvent(tenant.id, 'chat')
      }
    })().catch(e => console.error('[email-inbox webhook] background attachments failed', emailId, e))
  }

  // A reply to a lead-magnet PDF email → "Replied" in Marketing › Lead Magnet (src/lib/lead-magnet.ts)
  if (!spam) await onLeadMagnetReply(db, fromEmail).catch(e => console.error('[email-inbox webhook] lead magnet reply failed', e))

  // The subscriber's reply → their Lead (owner = the round-robin pick above)
  if (subscriberReply && !spam) {
    await createSubscriberLead(db, conversation.id, subscriberReply)
      .catch(e => console.error('[email-inbox webhook] subscriber lead failed', e))
  }

  // This sender's Lead: a new contact (first, or after 24h of silence on every channel) shows in its
  // Submissions as an Email contact, and their lead-magnet requests join it (src/lib/lead-magnet-lead.ts).
  if (!spam) {
    try {
      const contactLeadId = await findEmailThreadLeadId(db, fromEmail, conversation.assignedToId)
      if (contactLeadId) {
        const prev = await db.lead.findUnique({ where: { id: contactLeadId }, select: { lastInboundAt: true } })
        const now = new Date()
        if (isNewContactSession(prev?.lastInboundAt, now)) {
          await recordLeadContact(db, { leadId: contactLeadId, channel: 'EMAIL', emailConversationId: conversation.id, message: preview })
        }
        if (!prev?.lastInboundAt || prev.lastInboundAt < now) await db.lead.update({ where: { id: contactLeadId }, data: { lastInboundAt: now } })
        await attachSubscriberHistoryToLead(db, contactLeadId)
      }
    } catch (e) {
      console.error('[email-inbox webhook] lead contact failed', e)
    }
  }

  // Customer answered → Sales Pipeline "In Active Communication" (src/lib/lead-stage-auto.ts)
  const pipelineLeadId = await findOpenLeadIdByEmail(db, fromEmail).catch(() => null)
  if (pipelineLeadId) await recordLeadInbound(db, pipelineLeadId).catch(e => console.error('[email-inbox webhook] lead inbound stage failed', e))

  return NextResponse.json({ ok: true })
}
