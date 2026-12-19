import { Prisma, type MetaDmPlatform, type PrismaClient, type WhatsappBrand } from '@prisma/client'
import { adoptFreshchatHistoryThread } from '@/lib/freshchat-mirror'
import { getTenantSecret } from '@/lib/tenant-secrets'
import type { TenantSecretKey } from '@/lib/tenant-secrets-definitions'
import { WHATSAPP_BRANDS, WHATSAPP_BRAND_LABELS, WHATSAPP_GRAPH_VERSION } from '@/lib/whatsapp-brands'
import { isR2Configured, putToR2 } from '@/lib/r2'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { notifyNewLead } from '@/lib/lead-notify'
import { pickNextSalesUserId } from '@/lib/whatsapp-distribution'
import { sendPushToUser } from '@/lib/push'
import { isViewing } from '@/lib/chat-presence'
import { ensureLeadForMetaDm, fillLeadContactFromText, isNewContactSession, recordLeadContact } from '@/lib/lead-contact'
import { runChatDealMaker } from '@/lib/deal-chat'
import { recordLeadInbound, recordLeadOutbound } from '@/lib/lead-stage-auto'
import { IG_GRAPH, getIgLoginToken } from '@/lib/instagram-login'
import { chatLink, chatPushUrl } from '@/lib/chat-link'
import { adminUserIds, chatHolderState, handBackTarget } from '@/lib/chat-notice'
import { setLeadOwner } from '@/lib/whatsapp-lead'
import { isAdReferral, recordMetaDmAd, type MetaDmReferral } from '@/lib/meta-dm-attribution'

/** Shown for an Instagram / Messenger message Meta doesn't pass on (some reels, effects, stickers …). */
export const UNSUPPORTED_META_TEXT = "⚠️ The guest sent something Meta doesn't pass on to the ERP (e.g. a reel, an effect or a special sticker). Open the chat in Meta Business Suite to see it."


// Facebook Messenger + Instagram Direct, both through the Messenger Platform (one Meta
// App, each brand's Facebook Page with its linked Instagram account). Inbound events come
// in on /api/webhooks/meta-messaging; replies go out through the Page's Send API. Both
// platforms are stored in InstagramConversation/InstagramMessage, told apart by `platform`.

const GRAPH = `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}`
const DAY_MS = 24 * 60 * 60 * 1000

export const META_DM_BRAND_SECRET_KEYS: Record<WhatsappBrand, { pageId: TenantSecretKey; igAccountId: TenantSecretKey; pageToken: TenantSecretKey }> = {
  SAMARA:   { pageId: 'metaDmSamaraPageId',   igAccountId: 'metaDmSamaraIgAccountId',   pageToken: 'metaDmSamaraPageToken' },
  MISCHIEF: { pageId: 'metaDmMischiefPageId', igAccountId: 'metaDmMischiefIgAccountId', pageToken: 'metaDmMischiefPageToken' },
  OTIUM:    { pageId: 'metaDmOtiumPageId',    igAccountId: 'metaDmOtiumIgAccountId',    pageToken: 'metaDmOtiumPageToken' },
  SILOINA:  { pageId: 'metaDmSiloinaPageId',  igAccountId: 'metaDmSiloinaIgAccountId',  pageToken: 'metaDmSiloinaPageToken' },
}

export const META_DM_PLATFORM_LABELS: Record<MetaDmPlatform, string> = { INSTAGRAM: 'Instagram', MESSENGER: 'Messenger' }

async function brandConfig(tenantId: string, brand: WhatsappBrand) {
  const keys = META_DM_BRAND_SECRET_KEYS[brand]
  const [pageId, igAccountId, pageToken] = await Promise.all([
    getTenantSecret(tenantId, keys.pageId),
    getTenantSecret(tenantId, keys.igAccountId),
    getTenantSecret(tenantId, keys.pageToken),
  ])
  return { pageId, igAccountId, pageToken }
}

/** Which brand owns our Page id (Messenger) / IG account id (Instagram). */
export async function resolveMetaDmBrand(tenantId: string, platform: MetaDmPlatform, ourAccountId: string | null): Promise<WhatsappBrand | null> {
  if (!ourAccountId) return null
  for (const brand of WHATSAPP_BRANDS) {
    const cfg = await brandConfig(tenantId, brand)
    if ((platform === 'INSTAGRAM' ? cfg.igAccountId : cfg.pageId) === ourAccountId) return brand
  }
  return null
}

// ── Sending ─────────────────────────────────────────────────────────────────────

export interface SendMetaDmResult { ok: boolean; providerMessageId?: string; error?: string }

function attachmentType(mediaType: string | null | undefined): 'image' | 'video' | 'audio' | 'file' {
  if (mediaType?.startsWith('image/')) return 'image'
  if (mediaType?.startsWith('video/')) return 'video'
  if (mediaType?.startsWith('audio/')) return 'audio'
  return 'file'
}

/** Meta's hard limit for replying (with the HUMAN_AGENT tag) after the customer's last message. */
export const META_DM_REPLY_WINDOW_MS = 7 * DAY_MS
export const META_DM_WINDOW_CLOSED = 'More than 7 days since the customer last messaged — Meta does not allow a reply until they message again'
export const META_DM_NOT_FROM_META = 'This conversation did not come in through Meta, so it cannot be replied to'

/**
 * When the customer last messaged. Threads from before lastInboundAt was kept (or copied in
 * from Freshchat without a recent clock) fall back to their newest inbound message.
 */
export async function effectiveLastInboundAt(
  db: PrismaClient,
  conversation: { id: string; lastInboundAt: Date | null },
): Promise<Date | null> {
  if (conversation.lastInboundAt) return conversation.lastInboundAt
  const lastIn = await db.instagramMessage.findFirst({
    where: { conversationId: conversation.id, direction: 'IN' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true },
  })
  return lastIn?.createdAt ?? null
}

/**
 * Replies to a Messenger/Instagram DM from the brand's Page. Meta allows a standard reply
 * within 24h of the customer's last message; up to 7 days it goes out with the HUMAN_AGENT
 * tag (needs that permission approved on the app); after that Meta refuses it.
 */
export async function sendMetaDm(
  tenantId: string,
  conversation: { platform: MetaDmPlatform; externalUserId: string | null; ourAccountId: string | null; brand: WhatsappBrand | null; lastInboundAt: Date | null },
  message: { text?: string; mediaUrl?: string | null; mediaType?: string | null; replyToMid?: string | null },
  // Messenger chats Facebook opened from a post comment (src/lib/meta-comment-chat.ts): the
  // comment's Graph ids to try as a Private Reply when Meta refuses the normal send (#551).
  commentIds: string[] = [],
): Promise<SendMetaDmResult> {
  if (!conversation.externalUserId) return { ok: false, error: META_DM_NOT_FROM_META }
  const brand = conversation.brand ?? await resolveMetaDmBrand(tenantId, conversation.platform, conversation.ourAccountId)
  if (!brand) return { ok: false, error: 'This Page / Instagram account is not configured for any brand (Super Admin → Secrets → Facebook & Instagram DM)' }
  // Instagram with an Instagram Login token goes out from the IG account itself; everything
  // else through the brand's Page (see src/lib/instagram-login.ts).
  const igToken = conversation.platform === 'INSTAGRAM' ? await getIgLoginToken(tenantId, brand) : null
  const { pageId, pageToken } = await brandConfig(tenantId, brand)
  if (!igToken && (!pageId || !pageToken)) return { ok: false, error: `Facebook Page ID / Page Access Token for ${WHATSAPP_BRAND_LABELS[brand]} is not set${conversation.platform === 'INSTAGRAM' ? ' (or connect Instagram Login in Super Admin)' : ''}` }
  const sendUrl = igToken ? `${IG_GRAPH}/me/messages` : `${GRAPH}/${pageId}/messages`
  const sendToken = igToken ?? pageToken

  const sinceInbound = conversation.lastInboundAt ? Date.now() - conversation.lastInboundAt.getTime() : Infinity
  if (sinceInbound > META_DM_REPLY_WINDOW_MS) return { ok: false, error: META_DM_WINDOW_CLOSED }
  const messaging = sinceInbound <= DAY_MS ? { messaging_type: 'RESPONSE' } : { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' }

  const parts: Record<string, unknown>[] = []
  if (message.mediaUrl) parts.push({ attachment: { type: attachmentType(message.mediaType), payload: { url: message.mediaUrl } } })
  if (message.text) parts.push({ text: message.text })
  if (parts.length === 0) return { ok: false, error: 'Nothing to send' }

  const post = async (part: Record<string, unknown>, replyToMid: string | null) => {
    const res = await fetch(sendUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sendToken}` },
      body: JSON.stringify({
        recipient: { id: conversation.externalUserId }, ...messaging,
        // Quoted reply ("swipe to reply") — shows the quoted bubble in the IG / Messenger app.
        ...(replyToMid && { reply_to: { mid: replyToMid } }),
        message: part,
      }),
    })
    const data = await res.json().catch(() => ({})) as { message_id?: string; error?: { message?: string; code?: number; error_subcode?: number } }
    return { res, data }
  }

  let providerMessageId: string | undefined
  for (const [i, part] of parts.entries()) {
    try {
      // The quote rides on the first part only (attachment + text = two Meta messages).
      const replyToMid = i === 0 ? message.replyToMid ?? null : null
      let { res, data } = await post(part, replyToMid)
      // Meta can refuse the quote (old/unknown mid) — still deliver the message, just unquoted.
      if ((!res.ok || !data.message_id) && replyToMid) ({ res, data } = await post(part, null))
      // #551 on a chat opened from a post comment: the person never messaged us, so the only
      // way to reach them is one Private Reply to their comment (text only).
      if ((!res.ok || !data.message_id) && i === 0 && data.error?.code === 551 && commentIds.length && !igToken) {
        if (message.mediaUrl) return { ok: false, error: META_DM_COMMENT_TEXT_ONLY }
        return await sendPrivateReply(sendUrl, sendToken!, commentIds, message.text!)
      }
      if (!res.ok || !data.message_id) {
        const err = data.error
        return { ok: false, providerMessageId, error: err ? `(#${err.code}${err.error_subcode ? `/${err.error_subcode}` : ''}) ${err.message ?? 'Send failed'}` : `Meta returned ${res.status}` }
      }
      providerMessageId = data.message_id
    } catch (e) {
      return { ok: false, providerMessageId, error: e instanceof Error ? e.message : 'Failed to reach Meta' }
    }
  }
  return { ok: true, providerMessageId }
}

export const META_DM_COMMENT_TEXT_ONLY = 'This chat came from a Facebook post comment — the first reply to a comment must be text only. Send the text first; photos can follow once they reply.'
export const META_DM_COMMENT_ALREADY_REPLIED = 'Facebook allows only one private reply per comment and it has already been used — wait for the customer to answer in Messenger before sending more.'

/**
 * Private Reply: one message to the person behind a Page post comment, addressed to the
 * comment itself (Meta allows one per comment, within 7 days of it). Tries each candidate
 * comment id until Meta accepts one that exists (see commentIdsFromNotice).
 */
async function sendPrivateReply(sendUrl: string, token: string, commentIds: string[], text: string): Promise<SendMetaDmResult> {
  let lastError = 'Private reply failed'
  for (const commentId of commentIds) {
    try {
      const res = await fetch(sendUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text } }),
      })
      const data = await res.json().catch(() => ({})) as { message_id?: string; error?: { message?: string; code?: number; error_subcode?: number } }
      if (res.ok && data.message_id) return { ok: true, providerMessageId: data.message_id }
      const err = data.error
      // 10900 = "Activity already replied to" — the one private reply is used up.
      if (err?.code === 10900 || /already replied/i.test(err?.message ?? '')) return { ok: false, error: META_DM_COMMENT_ALREADY_REPLIED }
      lastError = err ? `Private reply to comment failed: (#${err.code}${err.error_subcode ? `/${err.error_subcode}` : ''}) ${err.message ?? 'Send failed'}` : `Meta returned ${res.status}`
      // Only a wrong/unknown id is worth retrying with the next candidate.
      if (err?.code !== 100) break
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'Failed to reach Meta' }
    }
  }
  return { ok: false, error: lastError }
}

/**
 * Instagram hands out two encodings of the same message id: the Send API returns
 * "ig_dm_item:1:IGMessageID:…" while the echo webhook carries "new_ig_dm_item:1:IGMessageID:…"
 * (both base64, with Meta's Z-escapes: ZA='Z', ZB='+', ZC='/', ZD='='). Reduce either to the
 * shared IGMessageID tail so an echo can be matched to the row the ERP already stored.
 */
export function canonicalMetaMid(mid: string): string {
  try {
    const b64 = mid.replace(/Z([A-D])/g, (_, c: string) => ({ A: 'Z', B: '+', C: '/', D: '=' } as Record<string, string>)[c])
    const decoded = Buffer.from(b64, 'base64').toString('utf8')
    const at = decoded.indexOf('IGMessageID:')
    if (at >= 0) return decoded.slice(at)
  } catch { /* not Meta's encoding — fall through */ }
  return mid
}

// ── Inbound webhook events ──────────────────────────────────────────────────────

// The same DM can arrive twice, once per subscription (Page app + Instagram Login app),
// each carrying its own mid encoding ("ig_dm_item:…" vs "new_ig_dm_item:…"), ~1s apart.
// The DB check below catches the later one; this in-process claim catches the case where
// both are being handled at the same time (before either row is written).
const MID_CLAIM_TTL_MS = 10 * 60_000
const claimedMids = new Map<string, number>()
function claimMid(key: string): boolean {
  const now = Date.now()
  for (const [k, at] of claimedMids) if (now - at > MID_CLAIM_TTL_MS) claimedMids.delete(k)
  if (claimedMids.has(key)) return false
  claimedMids.set(key, now)
  return true
}

// The ad of someone who opened the DM but has no message / Lead here yet — used when they write.
const heldAds = new Map<string, { referral: MetaDmReferral & { ad_id: string }; at: number }>()
function holdAd(key: string, referral: MetaDmReferral & { ad_id: string }) {
  const now = Date.now()
  for (const [k, v] of heldAds) if (now - v.at > DAY_MS) heldAds.delete(k)
  heldAds.set(key, { referral, at: now })
}
function takeHeldAd(key: string) {
  const held = heldAds.get(key)
  heldAds.delete(key)
  return held && Date.now() - held.at <= DAY_MS ? held.referral : null
}

/**
 * The stored message a reply_to.mid points at — exact id first, else the same message stored
 * under Meta's other mid encoding (see canonicalMetaMid).
 */
async function findQuotedMessage(db: PrismaClient, conversationId: string, mid: string): Promise<{ id: string } | null> {
  const exact = await db.instagramMessage.findUnique({ where: { providerMessageId: mid }, select: { id: true, conversationId: true } })
  if (exact) return exact.conversationId === conversationId ? { id: exact.id } : null
  const canon = canonicalMetaMid(mid)
  const recent = await db.instagramMessage.findMany({
    where: { conversationId, providerMessageId: { not: null } },
    orderBy: { createdAt: 'desc' },
    take: 500,
    select: { id: true, providerMessageId: true },
  })
  const hit = recent.find(r => !r.providerMessageId!.includes('#') && canonicalMetaMid(r.providerMessageId!) === canon)
  return hit ? { id: hit.id } : null
}

/**
 * A reaction (or its removal) sits on the message it was made on, like Instagram shows it —
 * the customer's in reactionIn, ours (made in the IG app) in reactionOut. Returns false when the
 * reacted-to message isn't stored here (e.g. older than the ERP's history).
 */
async function applyReaction(db: PrismaClient, platform: MetaDmPlatform, event: MetaMessagingEvent): Promise<boolean> {
  const r = event.reaction
  if (!r?.mid) return false
  const remove = r.action === 'unreact'
  const emoji = remove ? null : (r.emoji ?? (r.reaction === 'love' ? '❤️' : r.reaction) ?? '❤️')
  // The reactor is either the customer (sender) or us (recipient is the customer).
  const convs = await db.instagramConversation.findMany({
    where: { platform, externalUserId: { in: [event.sender.id, event.recipient.id] } },
    select: { id: true, externalUserId: true },
  })
  for (const conv of convs) {
    const target = await findQuotedMessage(db, conv.id, r.mid)
    if (!target) continue
    const byCustomer = conv.externalUserId === event.sender.id
    await db.instagramMessage.update({ where: { id: target.id }, data: byCustomer ? { reactionIn: emoji } : { reactionOut: emoji } })
    return true
  }
  return false
}

/** True if this conversation already has a message whose mid is the same message in another encoding. */
async function hasMessageWithCanonicalMid(db: PrismaClient, conversationKey: { platform_externalUserId: { platform: MetaDmPlatform; externalUserId: string } }, canon: string) {
  const conv = await db.instagramConversation.findUnique({ where: conversationKey, select: { id: true } })
  if (!conv) return false
  const recent = await db.instagramMessage.findMany({
    where: { conversationId: conv.id, providerMessageId: { not: null } },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { providerMessageId: true },
  })
  // Extra attachment rows carry "<mid>#<n>" — only the main row's plain mid is comparable.
  return recent.some(r => !r.providerMessageId!.includes('#') && canonicalMetaMid(r.providerMessageId!) === canon)
}

interface MetaAttachment { type?: string; payload?: { url?: string; title?: string } | null }
export interface MetaMessagingEvent {
  sender: { id: string }
  recipient: { id: string }
  timestamp?: number
  message?: {
    mid: string
    text?: string
    attachments?: MetaAttachment[]
    is_echo?: boolean
    is_deleted?: boolean
    is_unsupported?: boolean
    reply_to?: { mid?: string; story?: { url?: string; id?: string } }
    quick_reply?: { payload?: string }
    /** The ad this chat was opened from (src/lib/meta-dm-attribution.ts). */
    referral?: MetaDmReferral
  }
  postback?: { mid?: string; title?: string; payload?: string; referral?: MetaDmReferral }
  /** An event of its own: someone with an existing thread reopened it through an ad, nothing written yet. */
  referral?: MetaDmReferral
  reaction?: { mid?: string; action?: string; emoji?: string; reaction?: string }
  read?: { mid?: string; watermark?: number }
  delivery?: { mids?: string[]; watermark?: number }
  /** Not from Meta — set by the Messenger poller (src/lib/messenger-sync.ts), which already has the name. */
  customerName?: string
}
export interface MetaMessagingBody {
  object?: string
  /**
   * `standby`: the same events, delivered while another app connected to the Page / IG account
   * (Freshchat) holds the conversation (Meta's handover protocol / conversation routing) — the
   * ERP then gets the customer's messages and that app's replies (as echoes) here instead of in
   * `messaging`. Needs the `standby` webhook field (Page + Instagram) in the Meta App.
   */
  entry?: { id: string; time?: number; messaging?: MetaMessagingEvent[]; standby?: MetaMessagingEvent[] }[]
}

/** True if the payload carries Messenger/Instagram DM events (vs. e.g. leadgen changes). */
export function hasMetaMessagingEvents(body: MetaMessagingBody): boolean {
  return (body.object === 'page' || body.object === 'instagram') && !!body.entry?.some(e => e.messaging?.length || e.standby?.length)
}

async function fetchProfile(platform: MetaDmPlatform, userId: string, auth: { token: string; graph: string } | null) {
  if (!auth) return null
  const fields = platform === 'INSTAGRAM' ? 'name,username,profile_pic' : 'first_name,last_name,profile_pic'
  try {
    // Bounded: a hanging Graph call would hold back the rep's push for a brand-new enquiry (and
    // every later event in the batch). On timeout the poller's / event's name is used instead.
    const res = await fetch(`${auth.graph}/${userId}?fields=${fields}`, { headers: { Authorization: `Bearer ${auth.token}` }, signal: AbortSignal.timeout(3000) })
    if (!res.ok) return null
    const p = await res.json() as { name?: string; username?: string; first_name?: string; last_name?: string; profile_pic?: string }
    return {
      displayName: p.name || [p.first_name, p.last_name].filter(Boolean).join(' ') || null,
      username: p.username ?? null,
      profilePicUrl: p.profile_pic ?? null,
    }
  } catch {
    return null
  }
}

// Meta's attachment URLs are signed CDN links that expire — re-host them on R2 so the
// thread keeps showing them. Without R2 the original link is kept (works for a while).
async function storeAttachment(url: string, key: string): Promise<{ url: string; mimeType: string | null }> {
  if (!isR2Configured()) return { url, mimeType: null }
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Attachment download returned ${res.status}`)
  const mimeType = res.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream'
  const ext = mimeType.split('/')[1] ?? 'bin'
  return { url: await putToR2(`meta-dm-media/${key}.${ext}`, Buffer.from(await res.arrayBuffer()), mimeType), mimeType }
}

const GUESSED_MIME: Record<string, string> = { image: 'image/jpeg', video: 'video/mp4', audio: 'audio/mpeg', file: 'application/octet-stream', story_mention: 'image/jpeg' }

/** First body line of a DM that replied to one of our stories — the thread shows the story under it. */
export const STORY_REPLY_LABEL = '↩️ Replied to your story'

/** One stored row per attachment: text, plus a media URL to fetch (or a link folded into the text). */
function describeMessage(msg: NonNullable<MetaMessagingEvent['message']>): { text: string | null; media: { url: string; mediaType: string }[] } {
  const lines: string[] = []
  const media: { url: string; mediaType: string }[] = []
  if (msg.reply_to?.story) {
    lines.push(STORY_REPLY_LABEL)
    // The story itself (photo or video — the real type comes from the download) rides on the
    // message so the rep can see which story they answered. Stories expire after 24h on Meta's side.
    if (msg.reply_to.story.url) media.push({ url: msg.reply_to.story.url, mediaType: 'image/jpeg' })
  }
  for (const a of msg.attachments ?? []) {
    const url = a.payload?.url
    if (a.type === 'story_mention') lines.push('📣 Mentioned you in their story')
    if (url && a.type && a.type in GUESSED_MIME) media.push({ url, mediaType: GUESSED_MIME[a.type] })
    else if (url) lines.push(`🔗 ${a.payload?.title ? `${a.payload.title}\n` : ''}${url}`)
  }
  if (msg.text) lines.push(msg.text)
  if (!lines.length && !media.length && msg.is_unsupported) lines.push(UNSUPPORTED_META_TEXT)
  return { text: lines.join('\n') || null, media }
}

/**
 * Only a story mention (no text of their own) — someone tagging the account, not an enquiry: it
 * shows in the chat but makes no Lead (Roy, 19 Dec 2026). Same for reactions.
 */
function isMentionOnly(msg: NonNullable<MetaMessagingEvent['message']>) {
  const atts = msg.attachments ?? []
  return !msg.text?.trim() && !msg.reply_to?.story && atts.length > 0 && atts.every(a => a.type === 'story_mention')
}

function previewOf(text: string | null, mediaType: string | null) {
  if (text) return text
  if (!mediaType) return ''
  return mediaType.startsWith('image/') ? '📷 Photo' : mediaType.startsWith('video/') ? '🎥 Video' : mediaType.startsWith('audio/') ? '🎤 Audio' : '📎 Attachment'
}

/**
 * Processes one verified webhook delivery. Messages from the customer create/append a thread
 * (new threads are assigned through the Instagram distribution pool); echoes of replies made
 * outside the ERP (Meta Business Suite, the IG app) are recorded as outgoing; delivery/read
 * receipts update our sent messages.
 */
export async function handleMetaMessagingEvents(db: PrismaClient, tenantId: string, body: MetaMessagingBody): Promise<void> {
  const platform: MetaDmPlatform = body.object === 'instagram' ? 'INSTAGRAM' : 'MESSENGER'
  let changed = false
  // Mids claimed by this delivery — released if it fails, so Meta's redelivery isn't skipped.
  const claimed: string[] = []

  try {
    for (const entry of body.entry ?? []) {
      // Standby events are stored exactly like messaging ones (Roy, 5 Dec 2026: chats Freshchat
      // held never reached the ERP); the mid check below keeps a message seen in both only once.
      for (const event of [...(entry.messaging ?? []), ...(entry.standby ?? [])]) {
        const isEcho = !!event.message?.is_echo
        const ourAccountId = isEcho ? event.sender.id : event.recipient.id
        const customerId = isEcho ? event.recipient.id : event.sender.id
        if (!customerId || customerId === ourAccountId) continue
        const key = { platform_externalUserId: { platform, externalUserId: customerId } }

        // ── Receipts ──
        if (event.delivery || event.read) {
          const conv = await db.instagramConversation.findUnique({ where: key, select: { id: true } })
          if (!conv) continue
          const watermark = event.read?.watermark ?? event.delivery?.watermark
          const { count } = await db.instagramMessage.updateMany({
            where: {
              conversationId: conv.id, direction: 'OUT',
              status: event.read ? { in: ['SENT', 'DELIVERED'] } : 'SENT',
              ...(watermark && { createdAt: { lte: new Date(watermark) } }),
            },
            data: { status: event.read ? 'READ' : 'DELIVERED' },
          })
          if (count) changed = true
          continue
        }

        // ── Reactions: a badge on the reacted-to bubble, not a message of their own ──
        if (!event.message && event.reaction) {
          if (await applyReaction(db, platform, event)) { changed = true; continue }
          // Reacted-to message isn't stored here — keep the old "Reacted ❤️" line, but only in a
          // thread we already have (a reaction never opens one).
          if (event.reaction.action !== 'react' || !(await db.instagramConversation.findUnique({ where: key, select: { id: true } }))) continue
        }

        const msg = event.message
        if (msg?.is_deleted) continue
        const heldKey = `${tenantId}:${platform}:${customerId}`
        const referral = isEcho ? null : msg?.referral ?? event.postback?.referral ?? event.referral
        const adReferral = isAdReferral(referral) ? referral : null
        // Opened from an ad, nothing written yet — counts once they write.
        if (adReferral && !msg && !event.postback) { holdAd(heldKey, adReferral); continue }
        let described: { text: string | null; media: { url: string; mediaType: string }[] }
        let mid: string | null = msg?.mid ?? null
        if (msg) described = describeMessage(msg)
        else if (event.postback) { described = { text: event.postback.title ?? event.postback.payload ?? null, media: [] }; mid = event.postback.mid ?? null }
        else if (event.reaction?.action === 'react') { described = { text: `Reacted ${event.reaction.emoji ?? event.reaction.reaction ?? '❤️'}`, media: [] }; mid = null }
        else continue
        if (!described.text && !described.media.length) continue
        // Story mention / reaction → chat only: no Lead made or linked, no pipeline/deal movement.
        const noLead = msg ? isMentionOnly(msg) : !event.postback && !!event.reaction

        if (mid) {
          const canon = canonicalMetaMid(mid)
          const claimKey = `${tenantId}:${platform}:${canon}`
          // Stored already — but the copy we have may be the Messenger poller's, which never names the ad.
          const adOfStored = async () => {
            if (!adReferral) return
            const conv = await db.instagramConversation.findUnique({ where: key, select: { id: true } })
            const at = event.timestamp ? new Date(event.timestamp) : new Date()
            const saved = conv && await recordMetaDmAd(db, { platform, conversationId: conv.id, referral: adReferral, text: described.text, at })
              .catch(e => { console.error('[meta-dm] ad enquiry failed', e); return null })
            if (!saved) holdAd(heldKey, adReferral)
          }
          if (!claimMid(claimKey)) { await adOfStored(); continue }
          claimed.push(claimKey)
          if (await db.instagramMessage.findUnique({ where: { providerMessageId: mid }, select: { id: true } })) { await adOfStored(); continue }
          // Same message already stored under its other encoding (second webhook subscription,
          // or the echo of a reply whose Send API id was saved) — see canonicalMetaMid.
          if (await hasMessageWithCanonicalMid(db, key, canon)) { await adOfStored(); continue }
        }

        const brand = await resolveMetaDmBrand(tenantId, platform, ourAccountId)
        if (!brand) console.error('[meta-dm] no brand configured for', platform, 'account', ourAccountId, 'in tenant', tenantId)
        // Instagram + Messenger share the INSTAGRAM pool of the brand the DM came in on (Chat ›
        // Leads Distribution). Unknown account → no pool → unassigned, admins told.
        const pickFromPool = () => brand ? pickNextSalesUserId(db, brand, 'INSTAGRAM') : Promise.resolve(null)
        const firstMediaType = described.media[0]?.mediaType ?? null
        const preview = previewOf(described.text, firstMediaType)
        // When the message was actually sent — the Messenger poller hands in older messages.
        const now = event.timestamp ? new Date(event.timestamp) : new Date()
        // Picked up long after it was sent. `stale` (15 min+) keeps old history from moving the
        // pipeline / deal maker; `quiet` (24h+, the poller's first-run backfill) is the only thing that
        // silences the notice — a real message that arrives late (the ERP was down for a deploy, Meta
        // redelivered after a 500) still has to reach the rep.
        const ageMs = Date.now() - now.getTime()
        const stale = ageMs > 15 * 60_000
        const quiet = ageMs > 24 * 60 * 60_000

        // ── Echo: a reply sent from our side ──
        if (isEcho) {
          const conv = await db.instagramConversation.findUnique({ where: key, select: { id: true } })
          if (conv) {
            // A reply sent from the ERP echoes back, sometimes before the Send API call returned
            // its id — match it to that still-unconfirmed row instead of storing it twice.
            const pending = await db.instagramMessage.findFirst({
              where: {
                conversationId: conv.id, direction: 'OUT', providerMessageId: null, sentByUserId: { not: null },
                createdAt: { gte: new Date(Date.now() - 2 * 60_000) },
                ...(described.media.length ? { mediaUrl: { not: null } } : { body: described.text }),
              },
              orderBy: { createdAt: 'asc' },
              select: { id: true },
            })
            if (pending) {
              await db.instagramMessage.update({ where: { id: pending.id }, data: { providerMessageId: mid } }).catch(() => {})
              continue
            }
          }
        }

        const profile = await (async () => {
          const existing = await db.instagramConversation.findUnique({ where: key, select: { id: true } })
          if (existing) return null
          if (!brand) return null
          const igToken = platform === 'INSTAGRAM' ? await getIgLoginToken(tenantId, brand) : null
          const pageToken = igToken ? null : (await brandConfig(tenantId, brand)).pageToken
          return fetchProfile(platform, customerId, igToken ? { token: igToken, graph: IG_GRAPH } : pageToken ? { token: pageToken, graph: GRAPH } : null)
        })()

        const touch = (id: string) => db.instagramConversation.update({
          where: { id },
          data: {
            lastMessageAt: now, lastMessagePreview: preview, ourAccountId, ...(brand && { brand }),
            ...(!isEcho && { lastInboundAt: now, unreadCount: { increment: 1 } }),
          },
        })
        let before = await db.instagramConversation.findUnique({ where: key, select: { id: true, leadId: true, lastInboundAt: true } })
        // First Meta message from someone whose history was copied over from Freshchat
        // (src/lib/freshchat-mirror.ts) — continue that thread instead of opening a second one.
        let adoptedThread = false
        if (!before) {
          const adopted = await adoptFreshchatHistoryThread(db, {
            platform, brand, externalUserId: customerId, ourAccountId,
            username: profile?.username ?? null, displayName: profile?.displayName ?? event.customerName ?? null, profilePicUrl: profile?.profilePicUrl ?? null,
          }).catch(() => null)
          if (adopted) {
            adoptedThread = true
            before = await db.instagramConversation.findUnique({ where: key, select: { id: true, leadId: true, lastInboundAt: true } })
          }
        }
        let conversation = before && await touch(before.id)
        let isNew = false
        // Thread opened by our side (e.g. a private reply to a Page comment), or Freshchat history
        // copied over with nobody to hold it — the customer's first message to the ERP is when it
        // enters the distribution pool, same as a thread they started.
        if (conversation && !isEcho && (!before?.lastInboundAt || adoptedThread) && !conversation.assignedToId) {
          const pick = await pickFromPool()
          if (pick) {
            await db.instagramConversation.updateMany({ where: { id: conversation.id, assignedToId: null }, data: { assignedToId: pick } })
            conversation = await db.instagramConversation.findUniqueOrThrow({ where: { id: conversation.id } })
          }
        }
        if (!conversation) {
          try {
            conversation = await db.instagramConversation.create({
              data: {
                platform, externalUserId: customerId, ourAccountId, brand,
                igUsername: profile?.username ?? null, displayName: profile?.displayName ?? event.customerName ?? null, profilePicUrl: profile?.profilePicUrl ?? null,
                lastMessagePreview: preview, lastMessageAt: now,
                ...(!isEcho && { lastInboundAt: now, unreadCount: 1 }),
                assignedToId: isEcho ? null : await pickFromPool(),
              },
            })
            isNew = true
          } catch (e) {
            // Two first messages from the same person delivered concurrently.
            if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e
            conversation = await touch((await db.instagramConversation.findUniqueOrThrow({ where: key, select: { id: true } })).id)
          }
        }

        const quoted = msg?.reply_to?.mid ? await findQuotedMessage(db, conversation.id, msg.reply_to.mid) : null
        const echoName = platform === 'INSTAGRAM' ? 'Instagram app' : 'Meta Business Suite'

        // First attachment rides on the main row (with the text); any extra ones get their own.
        const rows = described.media.length ? described.media : [null]
        for (const [i, media] of rows.entries()) {
          const saved = await db.instagramMessage.create({
            data: {
              conversationId: conversation.id,
              direction: isEcho ? 'OUT' : 'IN',
              body: i === 0 ? described.text : null,
              mediaUrl: null,
              mediaType: media?.mediaType ?? null,
              status: isEcho ? 'SENT' : 'DELIVERED',
              createdAt: now,
              providerMessageId: mid ? (i === 0 ? mid : `${mid}#${i}`) : null,
              replyToId: i === 0 ? quoted?.id ?? null : null,
              ...(isEcho && { sentByName: echoName }),
            },
            select: { id: true },
          })
          if (media) {
            // Downloaded in the background so Meta gets its 200 quickly (same as WhatsApp).
            void storeAttachment(media.url, `${saved.id}`)
              .then(stored => db.instagramMessage.update({ where: { id: saved.id }, data: { mediaUrl: stored.url, ...(stored.mimeType && { mediaType: stored.mimeType }) } }))
              .catch(e => {
                console.error('[meta-dm] attachment store failed', saved.id, e)
                // An expired story isn't worth an error under the bubble — just drop the preview.
                if (i === 0 && msg?.reply_to?.story?.url === media.url) {
                  return db.instagramMessage.update({ where: { id: saved.id }, data: { mediaType: null } })
                }
                return db.instagramMessage.update({ where: { id: saved.id }, data: { errorMessage: 'Attachment could not be downloaded from Meta' } })
              })
              .then(() => emitTenantEvent(tenantId, 'chat'), () => {})
          }
        }
        changed = true
        // Tell open inboxes right away — lead linking, stage updates and notifications below
        // can take a few seconds, and the rep shouldn't wait on them to see the message.
        emitTenantEvent(tenantId, 'chat')

        if (isEcho) {
          // Sent from the Instagram app / Meta Business Suite (ERP sends were deduped above) —
          // still a staff message for the Sales Pipeline's follow-up tracking.
          if (!stale && conversation.leadId) await recordLeadOutbound(db, conversation.leadId, null, now).catch(e => console.error('[meta-dm] lead outbound stage failed', e))
          continue
        }

        // Every DM sender is a Lead — linked/created on their first message (also for an older
        // thread that predates this), and each new contact (24h+ after their last message) goes
        // into the lead's history. See src/lib/lead-contact.ts. Never blocks acking the webhook.
        if (!noLead) {
          try {
            const { leadId, created } = await ensureLeadForMetaDm(db, conversation.id)
            const justLinked = !!leadId && !before?.leadId
            // Opened from an ad → an enquiry of that ad's campaign (also mid-session: an open thread's
            // customer can click an ad). Best-effort, like everything here.
            const ad = adReferral ?? takeHeldAd(heldKey)
            const adInquiryId = ad && leadId
              ? await recordMetaDmAd(db, { platform, conversationId: conversation.id, referral: ad, text: described.text, at: now })
                .catch(e => { console.error('[meta-dm] ad enquiry failed', e); return null })
              : null
            if (leadId && (justLinked || (before && isNewContactSession(before.lastInboundAt, now)))) {
              await recordLeadContact(db, { leadId, channel: platform, brand, instagramConversationId: conversation.id, message: preview, isFirstContact: created })
              // Deal rules: a note on this brand's open deal only — DMs never open a deal by themselves;
              // sales use the chat panel's "Create deal" (src/lib/deal-chat.ts).
              if (!stale) {
                await runChatDealMaker(db, { leadId, brand, channel: platform === 'MESSENGER' ? 'MESSENGER' : 'INSTAGRAM', origin: adInquiryId ? { kind: 'AD', inquiryId: adInquiryId } : undefined, text: preview, at: now, tenantId, skipPushFor: conversation.assignedToId ? [conversation.assignedToId] : [] })
                  .catch(e => console.error('[meta-dm] deal maker failed', e))
              }
            }
            // Customer answered → Sales Pipeline "In Active Communication" (src/lib/lead-stage-auto.ts).
            // Skipped for old history the Messenger poll back-fills.
            if (leadId && !stale) await recordLeadInbound(db, leadId, now)
            // Email / phone typed in the DM → onto the lead (Meta doesn't share them otherwise).
            // An email that already belongs to another lead folds this DM's lead into it (src/lib/lead-email-merge.ts).
            const finalLeadId = leadId ? await fillLeadContactFromText(db, leadId, described.text, { chat: { channel: 'instagram', conversationId: conversation.id } }) : leadId
            const mergedAway = finalLeadId !== leadId
            if (mergedAway) conversation = await db.instagramConversation.findUniqueOrThrow({ where: { id: conversation.id } })
            // Brand-new Lead from this DM → "New lead" notice + Leads badge (src/lib/lead-notify.ts).
            if (created && leadId && !quiet && !mergedAway) await notifyNewLead(db, leadId, { via: platform === 'MESSENGER' ? 'Messenger' : 'Instagram', tenantId, push: false })
            // Linking to an existing lead may have handed the chat to that lead's owner.
            if (justLinked && !created) {
              conversation = await db.instagramConversation.findUniqueOrThrow({ where: { id: conversation.id } })
            }
          } catch (e) {
            console.error('[meta-dm] lead link/history failed', e)
          }
        }

        if (quiet) continue
        const who = conversation.displayName || (conversation.igUsername ? `@${conversation.igUsername}` : null) || profile?.displayName || 'customer'
        const label = META_DM_PLATFORM_LABELS[platform]
        const title = isNew ? `New ${label} DM: ${who}` : `${label}: ${who}`
        const notifBody = preview || 'New message'
        const convId = conversation.id
        // Same rule as WhatsApp (src/lib/chat-notice.ts): a holder who has left → back to the pool;
        // Away / on leave → holder + admins; nobody → admins on every message.
        let holder = conversation.assignedToId
        let holderAway = false
        if (holder) {
          const state = await chatHolderState(db, holder)
          if (state === 'gone') {
            const gone = holder
            const leadId = conversation.leadId
            const poolBrand = conversation.brand ?? brand
            const { to, moveLead } = await handBackTarget(db, leadId, gone, () => poolBrand ? pickNextSalesUserId(db, poolBrand, 'INSTAGRAM') : Promise.resolve(null))
            // Guarded on the gone holder (concurrent deliveries); the lead (+ its other chats) only
            // follows when the pool picked — an active lead owner keeps their lead and chats.
            const { count } = await db.instagramConversation.updateMany({ where: { id: convId, assignedToId: gone }, data: { assignedToId: to } })
              .catch(e => { console.error('[meta-dm] hand-back failed', e); return { count: 0 } })
            if (count) {
              if (moveLead && to && leadId) await setLeadOwner(db, leadId, to, 'AUTO_DISTRIBUTION').catch(e => console.error('[meta-dm] lead owner hand-back failed', e))
              holder = to
            } else {
              holder = (await db.instagramConversation.findUnique({ where: { id: convId }, select: { assignedToId: true } }).catch(() => null))?.assignedToId ?? null
            }
            if (holder && holder !== gone && (await chatHolderState(db, holder)) === 'away') holderAway = true
          } else if (state === 'away') {
            holderAway = true
          }
        }
        const tellAdmins = async (adminTitle: string) => {
          const admins = (await adminUserIds(db)).filter(id => id !== holder && !isViewing(tenantId, id, convId))
          if (!admins.length) return
          for (const id of admins) sendPushToUser(db, id, { title: adminTitle, body: notifBody, url: chatPushUrl('instagram', convId) }).catch(() => {})
          await db.notification.createMany({ data: admins.map(userId => ({ userId, type: 'WHATSAPP_MESSAGE', title: adminTitle, body: notifBody, link: chatLink('instagram', convId) })) }).catch(() => {})
        }
        if (holder && isViewing(tenantId, holder, convId)) {
          // Looking at this thread right now (focused window) — the message just appears in it.
        } else if (holder) {
          sendPushToUser(db, holder, { title, body: notifBody, url: chatPushUrl('instagram', convId) }).catch(() => {})
          // Awaited: the bell row must exist before the realtime ping below, or the open page's
          // refetch misses it and the toast waits for the 2-min poll.
          await db.notification.create({ data: { userId: holder, type: 'WHATSAPP_MESSAGE', title, body: notifBody, link: chatLink('instagram', convId) } }).catch(() => {})
          if (holderAway) await tellAdmins(`${label} (rep away): ${who}`.slice(0, 300))
        } else {
          await tellAdmins(`Unassigned ${label} DM: ${who}`.slice(0, 300))
        }
      }
    }
  } catch (e) {
    for (const k of claimed) claimedMids.delete(k)
    throw e
  }

  if (changed) emitTenantEvent(tenantId, 'chat')
}
