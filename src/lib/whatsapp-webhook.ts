import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { putToR2 } from '@/lib/r2'
import { resolveTenantBySlugFull } from '@/lib/resolve-tenant'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { notifyNewLead } from '@/lib/lead-notify'
import { pickNextSalesUserId } from '@/lib/whatsapp-distribution'
import { autoLinkNewConversation, syncLeadOwner } from '@/lib/whatsapp-lead'
import { adminUserIds, chatHolderState, handBackTarget } from '@/lib/chat-notice'
import { fillLeadContactFromText, isNewContactSession, recordLeadContact } from '@/lib/lead-contact'
import { recordWhatsappChatAttribution, type WhatsappReferral } from '@/lib/wa-chat-attribution'
import { runChatDealMaker } from '@/lib/deal-chat'
import { isNoLeadChatCategory } from '@/lib/whatsapp-chat-category'
import { recordLeadInbound } from '@/lib/lead-stage-auto'
import { sendPushToUser } from '@/lib/push'
import { isViewing } from '@/lib/chat-presence'
import { WHATSAPP_BRANDS, WHATSAPP_BRAND_RECEIVE_ONLY_KEYS, WHATSAPP_BRAND_SECRET_KEYS, WHATSAPP_BRAND_WEBHOOK_SECRET_KEYS, WHATSAPP_GRAPH_VERSION, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { chatLink, chatPushUrl } from '@/lib/chat-link'

/** Shown for a WhatsApp message the Cloud API doesn't deliver (view-once photo / video, poll, edited message …). */
export const UNSUPPORTED_WA_TEXT = "⚠️ The guest sent something WhatsApp doesn't pass on to the ERP (a view-once photo / video, a poll or an edited message). Ask them to send it again as a normal message."


// WhatsApp Cloud API (Meta) webhook — handles both the one-time GET verification
// handshake and the actual POST event deliveries. Samara Yachting has 3 separate
// WhatsApp Business numbers (Samara/Mischief/Otium) that can all point at this same
// webhook (one Meta App) — each inbound `value` carries which phone number it came
// in on via `metadata.phone_number_id`, resolved to a brand below.
//
// Point this at, in the Meta App dashboard → WhatsApp → Configuration:
//   Callback URL:   https://<app-domain>/api/webhooks/whatsapp?tenant=<slug>
//                   (or /api/webhooks/whatsapp/mischief|otium?tenant=<slug> for a number in its own Meta App)
//   Verify token:   whatever you set as "WhatsApp Webhook Verify Token" in Super Admin
// Subscribe to the `messages` webhook field.
//
// A brand-specific endpoint (createWhatsappWebhookHandlers('MISCHIEF')) exists for a
// number that lives in its OWN Meta App: it checks that brand's own verify token / app
// secret first (falling back to the shared ones), and files messages under that brand
// even if its phone_number_id isn't (yet) configured in tenant secrets.

const GRAPH_VERSION = WHATSAPP_GRAPH_VERSION

// Matches an inbound value's phone_number_id against each brand's configured one, then
// against each brand's receive-only numbers (receiveOnly = arrived on a number we never send from).
async function resolveBrand(tenantId: string, phoneNumberId: string | undefined, fallbackBrand?: WhatsappBrand): Promise<{ brand: WhatsappBrand; receiveOnly: boolean } | null> {
  if (!phoneNumberId) return fallbackBrand ? { brand: fallbackBrand, receiveOnly: false } : null
  for (const brand of WHATSAPP_BRANDS) {
    const configured = await getTenantSecret(tenantId, WHATSAPP_BRAND_SECRET_KEYS[brand].phoneNumberId)
    if (configured && configured === phoneNumberId) return { brand, receiveOnly: false }
  }
  for (const brand of WHATSAPP_BRANDS) {
    const key = WHATSAPP_BRAND_RECEIVE_ONLY_KEYS[brand]
    const ids = key ? (await getTenantSecret(tenantId, key))?.split(',').map(s => s.trim()) : undefined
    if (ids?.includes(phoneNumberId)) return { brand, receiveOnly: true }
  }
  if (fallbackBrand) return { brand: fallbackBrand, receiveOnly: false }
  console.error('[whatsapp webhook] no configured brand matches phone_number_id', phoneNumberId, 'for tenant', tenantId)
  return null
}

export function createWhatsappWebhookHandlers(endpointBrand?: WhatsappBrand) {
  // Per-brand secrets only exist for a number that sits in its own Meta App — otherwise
  // the shared ones apply.
  const brandSecret = async (tenantId: string, kind: 'webhookSecret' | 'appSecret') => {
    const own = endpointBrand ? WHATSAPP_BRAND_WEBHOOK_SECRET_KEYS[endpointBrand]?.[kind] : undefined
    const value = own ? await getTenantSecret(tenantId, own) : null
    return value || getTenantSecret(tenantId, kind === 'webhookSecret' ? 'whatsappWebhookSecret' : 'whatsappAppSecret')
  }

  // ── GET: Meta's webhook verification handshake ──────────────────────────────
  async function GET(request: NextRequest) {
    const tenantSlug = request.nextUrl.searchParams.get('tenant')
    const resolved = await resolveTenantBySlugFull(tenantSlug)
    if (!resolved) return NextResponse.json({ error: 'Unknown or inactive tenant' }, { status: 400 })

    const verifyToken = await brandSecret(resolved.tenant.id, 'webhookSecret')
    const mode = request.nextUrl.searchParams.get('hub.mode')
    const token = request.nextUrl.searchParams.get('hub.verify_token')
    const challenge = request.nextUrl.searchParams.get('hub.challenge')

    if (mode === 'subscribe' && challenge && verifyToken && token === verifyToken) {
      return new NextResponse(challenge, { status: 200 })
    }
    // Diagnostics for a failed handshake — lengths/prefixes only, never the full tokens.
    const ownKey = endpointBrand ? WHATSAPP_BRAND_WEBHOOK_SECRET_KEYS[endpointBrand]?.webhookSecret : undefined
    const ownSet = ownKey ? !!(await getTenantSecret(resolved.tenant.id, ownKey)) : false
    console.warn('[whatsapp webhook] verification failed', {
      tenant: resolved.tenant.slug,
      endpointBrand: endpointBrand ?? 'shared',
      tokenSource: ownSet ? ownKey : 'whatsappWebhookSecret (or env WHATSAPP_WEBHOOK_SECRET)',
      mode,
      hasChallenge: !!challenge,
      received: token ? { length: token.length, prefix: token.slice(0, 4) } : null,
      expected: verifyToken ? { length: verifyToken.length, prefix: verifyToken.slice(0, 4) } : null,
    })
    return NextResponse.json({ error: 'Verification failed' }, { status: 403 })
  }

  // ── Cloud API payload shapes (only the fields we actually use) ──────────────
  interface CloudApiMediaRef { id: string; caption?: string; mime_type?: string; filename?: string }
  interface CloudApiMessage {
    from: string
    id: string
    timestamp: string
    type: string
    text?: { body: string }
    image?: CloudApiMediaRef
    video?: CloudApiMediaRef
    audio?: CloudApiMediaRef
    document?: CloudApiMediaRef
    sticker?: CloudApiMediaRef
    // Tap on a template's quick-reply button / an interactive message's button or list row.
    button?: { text?: string; payload?: string }
    interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string; description?: string } }
    reaction?: { emoji?: string; message_id?: string }
    location?: { latitude: number; longitude: number; name?: string; address?: string }
    // A contact card the customer shared
    contacts?: { name?: { formatted_name?: string }; phones?: { phone?: string; wa_id?: string }[] }[]
    // Why WhatsApp couldn't pass the message on (type "unsupported")
    errors?: { code: number; title?: string; message?: string; error_data?: { details?: string } }[]
    // Present when this message is a "swipe to reply" quote of an earlier message —
    // `id` is the WAMID (providerMessageId) of the message being replied to.
    context?: { id: string }
    // Only on a message sent from a Click-to-WhatsApp ad / a FB-IG post's WhatsApp button.
    referral?: WhatsappReferral
  }
  interface CloudApiStatus {
    id: string; status: string; timestamp: string; recipient_id: string
    errors?: { code: number; title?: string; message?: string; error_data?: { details?: string } }[]
  }
  interface CloudApiValue {
    metadata?: { phone_number_id?: string }
    contacts?: { profile?: { name?: string }; wa_id: string }[]
    messages?: CloudApiMessage[]
    statuses?: CloudApiStatus[]
  }
  interface CloudApiBody {
    object?: string
    entry?: { id: string; changes: { field: string; value: CloudApiValue }[] }[]
  }

  const MEDIA_TYPES = ['image', 'video', 'audio', 'document', 'sticker'] as const

  function verifySignature(rawBody: string, header: string | null, appSecret: string): boolean {
    if (!header?.startsWith('sha256=')) return false
    const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')
    const provided = header.slice('sha256='.length)
    if (expected.length !== provided.length) return false
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided))
  }

  // Cloud API never gives a directly-fetchable media URL — you resolve a temporary,
  // auth-gated one from the media id, then download it (also auth-gated), then it's
  // ours to keep. Re-hosted on our own Blob storage so it doesn't expire like Meta's does.
  async function fetchAndStoreMedia(mediaId: string, accessToken: string): Promise<{ url: string; mimeType: string } | null> {
    try {
      const metaRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      if (!metaRes.ok) return null
      const meta = await metaRes.json() as { url?: string; mime_type?: string }
      if (!meta.url) return null

      const fileRes = await fetch(meta.url, { headers: { Authorization: `Bearer ${accessToken}` } })
      if (!fileRes.ok) return null
      const bytes = await fileRes.arrayBuffer()
      const ext = meta.mime_type?.split('/')[1]?.split(';')[0] ?? 'bin'
      const url = await putToR2(`whatsapp-media/${mediaId}.${ext}`, Buffer.from(bytes), meta.mime_type)
      return { url, mimeType: meta.mime_type ?? 'application/octet-stream' }
    } catch (e) {
      console.error('[whatsapp webhook] failed to fetch/store media', mediaId, e)
      return null
    }
  }

  // ── POST: actual message/status events ───────────────────────────────────────
  async function POST(request: NextRequest) {
    const tenantSlug = request.nextUrl.searchParams.get('tenant')
    const resolved = await resolveTenantBySlugFull(tenantSlug)
    if (!resolved) return NextResponse.json({ error: 'Unknown or inactive tenant' }, { status: 400 })
    const { db, tenant } = resolved

    const rawBody = await request.text()
    const appSecret = await brandSecret(tenant.id, 'appSecret')
    // Fail closed: without an App Secret there's no way to tell Meta's calls from anyone POSTing
    // fake inbound messages/leads to ?tenant=<slug>. A non-2xx makes Meta redeliver for ~7 days,
    // so messages arriving while the secret is missing aren't lost once it's set in tenant
    // secrets. WHATSAPP_ALLOW_UNSIGNED=1 is an emergency switch only.
    if (!appSecret) {
      if (process.env.WHATSAPP_ALLOW_UNSIGNED !== '1') {
        console.error(`[whatsapp webhook] "${tenant.slug}"${endpointBrand ? ` (${endpointBrand})` : ''}: no WhatsApp App Secret configured — rejecting unsigned webhook`)
        return NextResponse.json({ error: 'Webhook signing is not configured' }, { status: 401 })
      }
    } else if (!verifySignature(rawBody, request.headers.get('x-hub-signature-256'), appSecret)) {
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
    }

    const body = JSON.parse(rawBody) as CloudApiBody
    if (body.object !== 'whatsapp_business_account') return NextResponse.json({ ok: true, ignored: true })

    // Set when a message arrived on a number we can't map to a brand (phone_number_id not
    // configured / mistyped in tenant secrets). Those messages are NOT saved — a thread with
    // no brand can't be replied to or distributed — and we answer non-2xx at the end so Meta
    // keeps redelivering them (for up to ~7 days) until the config is fixed. Everything else
    // in the batch is still processed now; redelivery is safe thanks to the providerMessageId dedupe.
    let hasUnroutedMessages = false
    // Receipts are batched by Meta — one realtime ping for the whole delivery is enough.
    let statusChanged = false

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value
        const routed = await resolveBrand(tenant.id, value.metadata?.phone_number_id, endpointBrand)
        const brand = routed?.brand ?? null
        // Set on inbound rows that came in on a receive-only number — the thread's 24h reply
        // window ignores them (Meta's window is per business number, and we never send from it).
        const receiveOnlyPhoneNumberId = routed?.receiveOnly ? value.metadata!.phone_number_id! : null
        const accessToken = brand ? await getTenantSecret(tenant.id, WHATSAPP_BRAND_SECRET_KEYS[brand].apiToken) : null

        // Delivery/read receipts for messages we sent
        for (const status of value.statuses ?? []) {
          const mapped = status.status.toUpperCase()
          if (!['SENT', 'DELIVERED', 'READ', 'FAILED'].includes(mapped)) continue
          // A `failed` status carries Meta's reason (e.g. 131042 payment issue, 131049
          // per-user marketing limit) — keep it so staff can see why, not just a red icon.
          const err = status.errors?.[0]
          const errorMessage = mapped === 'FAILED' && err
            ? `(#${err.code}) ${err.title ?? err.message ?? 'Failed'}${err.error_data?.details ? ` — ${err.error_data.details}` : ''}`
            : undefined
          if (errorMessage) console.error('[whatsapp] delivery failed', status.id, errorMessage)
          const { count } = await db.whatsappMessage.updateMany({
            where: { providerMessageId: status.id },
            data: { status: mapped as 'SENT' | 'DELIVERED' | 'READ' | 'FAILED', ...(errorMessage && { errorMessage }) },
          }).catch(() => ({ count: 0 }))
          if (count) statusChanged = true
        }

        if (!brand) {
          if (value.messages?.length) hasUnroutedMessages = true
          continue
        }

        // Inbound messages
        for (const msg of value.messages ?? []) {
          const dup = await db.whatsappMessage.findUnique({ where: { providerMessageId: msg.id }, select: { id: true } })
          if (dup) continue

          // A reaction is a badge on the reacted-to bubble (message_id = its WAMID), not a message
          // of its own; an empty emoji means the customer took it back. Only when that message is
          // in this customer's thread — else fall through to the old "Reacted 👍" line below.
          if (msg.type === 'reaction' && msg.reaction?.message_id) {
            const { count } = await db.whatsappMessage.updateMany({
              where: { providerMessageId: msg.reaction.message_id, conversation: { phone: msg.from, brand } },
              data: { reactionIn: msg.reaction.emoji || null },
            })
            if (count) { emitTenantEvent(tenant.id, 'chat'); continue }
          }

          const contactName = value.contacts?.find(c => c.wa_id === msg.from)?.profile?.name ?? null
          let text: string | null = null
          let mediaType: string | null = null
          // Downloaded after the message is saved and Meta has been answered — see below.
          let pendingMediaId: string | null = null

          if (msg.type === 'text') {
            text = msg.text?.body ?? null
          } else if (msg.type === 'button') {
            text = msg.button?.text ?? msg.button?.payload ?? null
          } else if (msg.type === 'interactive') {
            text = msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? null
          } else if (msg.type === 'reaction') {
            // Reacted-to message isn't stored here (handled above when it is) — keep a "Reacted 👍"
            // line. An empty emoji means the customer removed their reaction — nothing to show.
            if (!msg.reaction?.emoji) continue
            text = `Reacted ${msg.reaction.emoji}`
          } else if (msg.type === 'location' && msg.location) {
            const { latitude, longitude, name, address } = msg.location
            text = `📍 ${[name, address].filter(Boolean).join(' — ') || 'Location'}\nhttps://maps.google.com/?q=${latitude},${longitude}`
          } else if ((MEDIA_TYPES as readonly string[]).includes(msg.type)) {
            const ref = (msg as unknown as Record<string, CloudApiMediaRef | undefined>)[msg.type]
            if (ref?.id) {
              pendingMediaId = ref.id
              mediaType = ref.mime_type ?? (msg.type === 'sticker' ? 'image/webp' : `${msg.type === 'document' ? 'application' : msg.type}/octet-stream`)
            }
            text = ref?.caption ?? null
          } else if (msg.type === 'contacts' && msg.contacts?.length) {
            text = msg.contacts.map(c => `👤 Shared contact: ${[c.name?.formatted_name, c.phones?.[0]?.phone].filter(Boolean).join(' · ') || 'no details'}`).join('\n')
          } else if (msg.type === 'unsupported') {
            // WhatsApp's own "unsupported": view-once media, polls, edited messages … never reach the
            // Cloud API. Say so in words a rep can act on (Marc, 19 Dec 2026: the raw label meant nothing).
            text = UNSUPPORTED_WA_TEXT
          } else {
            text = `⚠️ ${msg.type.replace(/_/g, ' ')} message — WhatsApp doesn't show this type in the ERP. Ask the guest to send it again as text or a photo.`
          }

          const preview = text ?? (!mediaType ? '' : mediaType.startsWith('image/') ? '📷 Photo' : mediaType.startsWith('video/') ? '🎥 Video' : mediaType.startsWith('audio/') ? '🎤 Audio' : '📎 Attachment')
          // One thread per (number, brand) — the same customer messaging Samara and then
          // Otium gets two threads, each distributed via that brand's own pool and replied
          // from that brand's number. Only a brand-new thread gets assigned (per the
          // admin-configured pool/method, see pickNextSalesUserId) — an existing one keeps
          // whoever holds it (admins can reassign from the thread header).
          const conversationKey = { phone_brand: { phone: msg.from, brand } }
          const touchExisting = (id: string) => db.whatsappConversation.update({
            where: { id },
            data: { contactName: contactName ?? undefined, lastMessageAt: new Date(), lastInboundAt: new Date(), lastMessagePreview: preview, unreadCount: { increment: 1 } },
          })
          const existing = await db.whatsappConversation.findUnique({ where: conversationKey, select: { id: true, leadId: true, category: true, lastInboundAt: true } })
          let isNewConversation = false
          let conversation
          if (existing) {
            conversation = await touchExisting(existing.id)
          } else {
            try {
              conversation = await db.whatsappConversation.create({
                data: { phone: msg.from, contactName, lastMessagePreview: preview, lastInboundAt: new Date(), unreadCount: 1, assignedToId: await pickNextSalesUserId(db, brand), brand },
              })
              isNewConversation = true
            } catch (e) {
              // Two first-messages from the same new number delivered concurrently — the other
              // delivery created the thread a moment ago, so just append to it.
              if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e
              const raced = await db.whatsappConversation.findUniqueOrThrow({ where: conversationKey, select: { id: true } })
              conversation = await touchExisting(raced.id)
            }
          }

          // Resolve the quoted message (if this is a reply) — Meta only gives us its WAMID,
          // so we look up which of our own rows that maps back to via providerMessageId.
          const quoted = msg.context?.id
            ? await db.whatsappMessage.findUnique({ where: { providerMessageId: msg.context.id }, select: { id: true } })
            : null

          // Stamped with Meta's own send time, so a message Meta re-delivers late (e.g. after a
          // deploy/outage) still sits where the customer wrote it.
          const sentAtMs = Number(msg.timestamp) * 1000
          const sentAt = Number.isFinite(sentAtMs) && sentAtMs > 0 && sentAtMs <= Date.now() + 60_000 ? new Date(sentAtMs) : new Date()
          // The same message already copied in from Freshchat (which shares this number and may have
          // got it first — src/lib/freshchat-mirror.ts) → that row becomes this message, no double bubble.
          const mirroredCopy = text ? await db.whatsappMessage.findFirst({
            where: {
              conversationId: conversation.id, direction: 'IN', body: text, providerMessageId: { startsWith: 'freshchat:' },
              createdAt: { gte: new Date(sentAt.getTime() - 5 * 60_000), lte: new Date(sentAt.getTime() + 5 * 60_000) },
            },
            select: { id: true },
          }) : null
          const saved = mirroredCopy
            ? await db.whatsappMessage.update({
              where: { id: mirroredCopy.id },
              data: { providerMessageId: msg.id, status: 'DELIVERED', receiveOnlyPhoneNumberId, ...(quoted ? { replyToId: quoted.id } : {}) },
              select: { id: true },
            })
            : await db.whatsappMessage.create({
              data: { conversationId: conversation.id, direction: 'IN', body: text, mediaUrl: null, mediaType, status: 'DELIVERED', providerMessageId: msg.id, replyToId: quoted?.id ?? null, receiveOnlyPhoneNumberId, createdAt: sentAt },
              select: { id: true },
            })
          emitTenantEvent(tenant.id, 'chat')

          // Media is fetched from Meta and re-hosted on R2 in the background — a big video
          // can take many seconds, and holding the webhook response that long makes Meta
          // retry/throttle deliveries (and delays every other message in the batch). The
          // bubble shows "loading" until mediaUrl lands; a failure is recorded on the row.
          // Relies on the long-running single Node process (see src/lib/realtime-bus.ts).
          if (pendingMediaId) {
            const mediaId = pendingMediaId
            void (async () => {
              const stored = accessToken ? await fetchAndStoreMedia(mediaId, accessToken) : null
              await db.whatsappMessage.update({
                where: { id: saved.id },
                data: stored ? { mediaUrl: stored.url, mediaType: stored.mimeType } : { errorMessage: 'Media could not be downloaded from WhatsApp' },
              })
              emitTenantEvent(tenant.id, 'chat')
            })().catch(e => console.error('[whatsapp webhook] background media store failed', mediaId, e))
          }

          // Existing Lead/Guest with this number → link/categorise the chat right away; an
          // unknown number gets a new Lead (see src/lib/whatsapp-lead.ts) — also for an older chat
          // still UNSORTED without one. Done BEFORE notifying: linking can hand the chat to the
          // lead's owner, and that's who must get the notice. Never blocks acking the webhook.
          // A Spam / Vendor chat has no lead for the pipeline — its messages move nothing
          let chatLeadId: string | null = isNoLeadChatCategory(existing?.category) ? null : existing?.leadId ?? null
          let chatLeadJustLinked = false
          let leadCreated = false
          // A reaction stays in the chat only — it makes/links no Lead and moves no pipeline or deal
          // (Roy, 19 Dec 2026; same for Instagram/Messenger in src/lib/meta-dm.ts).
          const isReaction = msg.type === 'reaction'
          try {
            if (!isReaction && !chatLeadId && (isNewConversation || existing?.category === 'UNSORTED')) {
              ({ leadId: chatLeadId, created: leadCreated } = await autoLinkNewConversation(db, conversation.id, { createLead: true }))
            }
            chatLeadJustLinked = !!chatLeadId && !existing?.leadId
          } catch (e) {
            console.error('[whatsapp webhook] lead link failed', e)
          }

          // Notice for whichever sales rep holds this chat — in-app bell (toast + chime via the
          // 'chat' SSE handler in src/app/page.tsx) and a browser/OS push for when the app isn't
          // open. Sent now, ahead of the slower lead/deal bookkeeping below, and the bell row is
          // written BEFORE the realtime ping so the client's refetch already finds it (otherwise
          // the toast waited for some later event or the 2-min poll).
          const notifTitle = `WhatsApp from ${contactName || msg.from}`
          const notifBody = preview || 'New message'
          let assignedToId = chatLeadJustLinked
            ? ((await db.whatsappConversation.findUnique({ where: { id: conversation.id }, select: { assignedToId: true } }).catch(() => null)) ?? conversation).assignedToId
            : conversation.assignedToId
          const isSpam = existing?.category === 'SPAM'
          // Can the holder act on it? (src/lib/chat-notice.ts) A rep who has left can't even open the
          // chat → it goes back to this brand's pool and the lead follows. Away / on leave → the
          // holder keeps it, but the admins are told too so someone covers.
          let holderAway = false
          if (assignedToId && !isSpam) {
            const state = await chatHolderState(db, assignedToId)
            if (state === 'gone') {
              const gone = assignedToId
              const { to, moveLead } = await handBackTarget(db, chatLeadId, gone, () => pickNextSalesUserId(db, brand))
              // Guarded on the gone holder: several messages delivered at once must not each re-pool
              // the chat (and push a different rep each time) — the first one wins, the rest follow it.
              const { count } = await db.whatsappConversation.updateMany({ where: { id: conversation.id, assignedToId: gone }, data: { assignedToId: to } })
                .catch(e => { console.error('[whatsapp webhook] hand-back failed', e); return { count: 0 } })
              if (count) {
                if (moveLead && to && chatLeadId) await syncLeadOwner(db, conversation.id, 'AUTO_DISTRIBUTION').catch(e => console.error('[whatsapp webhook] lead owner sync failed', e))
                assignedToId = to
              } else {
                assignedToId = (await db.whatsappConversation.findUnique({ where: { id: conversation.id }, select: { assignedToId: true } }).catch(() => null))?.assignedToId ?? null
              }
              // Taken over by someone Away / on leave (all-away pool fallback) → admins hear too.
              if (assignedToId && assignedToId !== gone && (await chatHolderState(db, assignedToId)) === 'away') holderAway = true
            } else if (state === 'away') {
              holderAway = true
            }
          }
          // Admins already looking at this chat are skipped. Returns who was buzzed, so the deal maker
          // below doesn't buzz them a second time for the same message.
          const tellAdmins = async (title: string): Promise<string[]> => {
            const admins = (await adminUserIds(db)).filter(id => id !== assignedToId && !isViewing(tenant.id, id, conversation.id))
            if (!admins.length) return []
            for (const id of admins) sendPushToUser(db, id, { title, body: notifBody, url: chatPushUrl('whatsapp', conversation.id) }).catch(() => {})
            await db.notification.createMany({
              data: admins.map(userId => ({ userId, type: 'WHATSAPP_MESSAGE', title, body: notifBody, link: chatLink('whatsapp', conversation.id) })),
            }).then(() => emitTenantEvent(tenant.id, 'chat'), () => {})
            return admins
          }
          let adminsTold: string[] = []
          if (isSpam) {
            // Marked Spam — the message is kept (Chat › Spam) but nobody is notified
          } else if (assignedToId && isViewing(tenant.id, assignedToId, conversation.id)) {
            // The rep is looking at this chat right now (focused window, src/components/whatsapp/
            // WhatsAppThread.tsx) — the message just appears in their thread (the 'chat' event above).
          } else if (assignedToId) {
            sendPushToUser(db, assignedToId, { title: notifTitle, body: notifBody, url: chatPushUrl('whatsapp', conversation.id) }).catch(() => {})
            await db.notification.create({
              data: { userId: assignedToId, type: 'WHATSAPP_MESSAGE', title: notifTitle, body: notifBody, link: chatLink('whatsapp', conversation.id) },
            }).then(() => emitTenantEvent(tenant.id, 'chat'), () => {})
            if (holderAway) adminsTold = await tellAdmins(`WhatsApp (${brand}, rep away) from ${contactName || msg.from}`.slice(0, 300))
          } else {
            // Nobody holds the chat (empty pool, released by an admin, holder left with an empty
            // pool) — every message reaches the admins, not just the first; the push tag folds them
            // into one card per chat on the phone.
            adminsTold = await tellAdmins(`Unassigned WhatsApp (${brand}) from ${contactName || msg.from}`.slice(0, 300))
          }
          // The deal maker below must not buzz the same rep a second time for this same message.
          const alreadyBuzzed = isSpam ? [] : [...(assignedToId ? [assignedToId] : []), ...adminsTold]

          // Then the contact goes into the lead's history: always when the chat just got its Lead,
          // else when they'd been quiet 24h+ (src/lib/lead-contact.ts).
          try {
            const leadId = isReaction ? null : chatLeadId
            if (leadId && (chatLeadJustLinked || (existing && isNewContactSession(existing.lastInboundAt)))) {
              await recordLeadContact(db, { leadId, channel: 'WHATSAPP', brand, whatsappConversationId: conversation.id, message: preview, isFirstContact: leadCreated })
            }
            // Customer answered → Sales Pipeline "In Active Communication" (src/lib/lead-stage-auto.ts)
            if (leadId) await recordLeadInbound(db, leadId)
            // Email typed in the chat → onto the lead (phone is already the WA number). An email that
            // already belongs to another lead folds this chat into that lead (src/lib/lead-email-merge.ts)
            // — the deal maker below then works on that lead, and no "New lead" notice goes out.
            if (leadId) {
              const merged = await fillLeadContactFromText(db, leadId, text, { chat: { channel: 'whatsapp', conversationId: conversation.id } })
              if (merged !== leadId) { chatLeadId = merged; leadCreated = false }
            }
          } catch (e) {
            console.error('[whatsapp webhook] lead history failed', e)
          }

          // A chat session just started (or the message came from an ad) → record where it came
          // from as an inquiry on the lead: Click-to-WhatsApp ad, website button tap ("Ref SL-XXXXX",
          // else the 30-min timing rule) or direct — src/lib/wa-chat-attribution.ts.
          const isSessionStart = isNewConversation || !existing || isNewContactSession(existing.lastInboundAt)
          const origin = isSessionStart || msg.referral
            ? await recordWhatsappChatAttribution(db, { conversationId: conversation.id, startedAt: sentAt, text, isSessionStart, referral: msg.referral })
            : null
          // Deal rules (parity B, src/lib/deal-maker.ts): a new Sales chat contact opens a deal in New
          // Enquiry, or joins this brand's open deal (+ 4h task when it came from an ad / website tap).
          let dealMakerRan = false
          if (!isReaction && chatLeadId && (chatLeadJustLinked || isSessionStart || origin?.kind === 'AD')) {
            dealMakerRan = true
            await runChatDealMaker(db, { leadId: chatLeadId, brand, channel: 'WHATSAPP', whatsappConversationId: conversation.id, origin, text: preview, at: sentAt, tenantId: tenant.id, skipPushFor: alreadyBuzzed })
              .catch(e => console.error('[whatsapp webhook] deal maker failed', e))
          } else if (!chatLeadId && origin?.inquiryId && (origin.kind === 'AD' || origin.kind === 'TAP')) {
            // A returning guest (number on a Guest, chat GUEST, no Lead) writing from an ad / website
            // tap is a new enquiry → the guest's deal, like a website form (handover §11 no. 13).
            // Best-effort: never fails the webhook (Meta would retry and the message is deduped).
            const inquiryId = origin.inquiryId
            dealMakerRan = true
            await (async () => {
              const inq = await db.inquiry.findUnique({ where: { id: inquiryId }, select: { customerId: true } })
              if (inq?.customerId) {
                await runChatDealMaker(db, { customerId: inq.customerId, brand, channel: 'WHATSAPP', whatsappConversationId: conversation.id, origin, text: preview, at: sentAt, tenantId: tenant.id, skipPushFor: alreadyBuzzed })
              }
            })().catch(e => console.error('[whatsapp webhook] guest deal maker failed', e))
          }
          // Brand-new Lead from this number → "New lead" notice + Leads badge. After the deal maker,
          // so an owner it already told ("New enquiry: …") isn't told twice (src/lib/lead-notify.ts).
          // The deal maker's bell rows ('New enquiry', 'LOW confidence' check …) are committed now —
          // ping open pages so the toast doesn't wait for the 2-min poll.
          if (dealMakerRan) emitTenantEvent(tenant.id, 'leads')
          if (leadCreated && chatLeadId) await notifyNewLead(db, chatLeadId, { via: `WhatsApp (${brand})`, tenantId: tenant.id, push: false })
        }
      }
    }

    if (statusChanged) emitTenantEvent(tenant.id, 'chat')
    if (hasUnroutedMessages) {
      return NextResponse.json({ error: 'Message received on a WhatsApp number that is not configured for any brand' }, { status: 503 })
    }
    return NextResponse.json({ ok: true })
  }

  return { GET, POST }
}
