import { NextRequest, NextResponse } from 'next/server'
import { Resend, type WebhookEventPayload } from 'resend'
import { resolveTenantBySlugFull } from '@/lib/resolve-tenant'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { putToR2, isR2Configured } from '@/lib/r2'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { parseAddress, repEmailForInboundAddress } from '@/lib/email-inbox'
import { isSalesUserStillEmployed } from '@/lib/sales-availability'
import { sendPushToUser } from '@/lib/push'
import { findOpenLeadIdByEmail, recordLeadInbound } from '@/lib/lead-stage-auto'
import { chatLink, chatPushUrl } from '@/lib/chat-link'

// Resend Inbound webhook (event: email.received). Point the Resend webhook at:
//   https://<app-domain>/api/webhooks/email-inbox?tenant=<slug>
// Its signing secret (whsec_…) goes in tenant secret emailInboxWebhookSecret.
//
// The webhook only carries metadata — body and attachments are fetched from the
// Receiving API. Attachments are re-hosted on R2 because Resend's download URLs expire.
//
// Owner routing — NO round-robin for email, first match wins:
//   1. mail to rina@<reply domain> (a rep's personal Reply-To, or a Zoho forward from
//      rina@samarayachting.com) → the user whose login email is rina@<from domain>,
//      even if the thread had another owner
//   2. the thread already has an owner → keeps it
//   3. the sender is already a Lead with an employed owner → that owner
//   4. otherwise (mail to the shared inquiry@ address) → unassigned, admins notified

function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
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

  const rawText = email.text?.trim() || (email.html ? htmlToText(email.html) : '')
  const text = rawText ? tidyBlankLines(stripQuotedReply(rawText)) : ''

  // Email is NOT round-robined (Roy, 3 Dec): the thread belongs to the rep whose own address the
  // guest wrote to (rep@<reply domain>, or a Zoho forward from rep@ via received_for) — that rep
  // wins even over an earlier owner. Mail to the shared inbox keeps the thread's current owner,
  // else the lead owner by sender address, else stays unassigned and the admins are notified.
  const existing = await db.emailInboxConversation.findUnique({ where: { fromEmail }, select: { assignedToId: true } })
  const repEmail = repEmailForInboundAddress([...(email.to ?? []), ...(email.received_for ?? [])], sharedFrom, sharedReplyTo)
  const rep = repEmail
    ? await db.user.findFirst({ where: { email: { equals: repEmail, mode: 'insensitive' } }, select: { id: true } })
    : null
  let ownerId: string | null = rep?.id ?? existing?.assignedToId ?? null
  if (!ownerId) {
    const lead = await db.lead.findFirst({
      where: { deletedAt: null, email: { equals: fromEmail, mode: 'insensitive' }, ownerId: { not: null } },
      orderBy: { updatedAt: 'desc' },
      select: { ownerId: true },
    })
    // A lead owner who's gone (resigned / deactivated in Freshsales, e.g. Helena) → unassigned
    ownerId = lead?.ownerId && await isSalesUserStillEmployed(db, lead.ownerId) ? lead.ownerId : null
  }
  const newlyAssigned = !!ownerId && ownerId !== existing?.assignedToId

  const conversation = await db.emailInboxConversation.upsert({
    where: { fromEmail },
    create: { fromEmail, fromName: sender.name, subject: email.subject || '(no subject)', lastMessagePreview: text || '📎 Attachment', unreadCount: 1, assignedToId: ownerId },
    update: {
      fromName: sender.name ?? undefined, lastMessageAt: new Date(), lastMessagePreview: text || '📎 Attachment', unreadCount: { increment: 1 },
      ...(newlyAssigned ? { assignedToId: ownerId } : {}),
    },
  })

  // Saved and pushed to the inbox right away — attachments are re-hosted in the background
  // below (several MB per file can take many seconds, and the bubble/notice shouldn't wait).
  const saved = await db.emailInboxMessage.create({
    data: {
      conversationId: conversation.id,
      direction: 'IN',
      body: text || null,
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
  // given (shared-inbox mail, no rep/lead owner) goes to the admins instead.
  const who = sender.name ?? fromEmail
  const title = newlyAssigned ? `New email: ${who}` : `Email from ${who}`
  const notifBody = (email.subject || '(no subject)') + (text ? ` — ${text.slice(0, 120)}` : '')
  const recipients = ownerId
    ? [ownerId]
    : !existing ? (await db.user.findMany({ where: { role: { in: ['ADMIN', 'OWNER'] } }, select: { id: true } }).catch(() => [])).map(u => u.id) : []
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

  // Customer answered → Sales Pipeline "In Active Communication" (src/lib/lead-stage-auto.ts)
  const pipelineLeadId = await findOpenLeadIdByEmail(db, fromEmail).catch(() => null)
  if (pipelineLeadId) await recordLeadInbound(db, pipelineLeadId).catch(e => console.error('[email-inbox webhook] lead inbound stage failed', e))

  return NextResponse.json({ ok: true })
}
