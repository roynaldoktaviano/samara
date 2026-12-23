import type { Prisma, PrismaClient, WhatsappBrand } from '@prisma/client'
import { META_DM_BRAND_SECRET_KEYS, resolveMetaDmBrand } from '@/lib/meta-dm'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { WHATSAPP_GRAPH_VERSION } from '@/lib/whatsapp-brands'

// Public comments on the brands' Facebook / Instagram posts / ads → SocialComment (Roy, 23 Dec 2026):
// Marketing › Comments (Contacts tab) and the "Commenter" contact tag. A comment is not an
// enquiry: no lead, no sales owner, never in the sales Chat inbox.
//
// Two sources, one row per comment:
//  - META: the Page `feed` webhook (field added to PAGE_FIELDS, src/lib/facebook-login.ts), with
//    the post and the comment id. Needs pages_read_engagement + pages_read_user_content on the
//    Page token (Facebook Login for Business config), else Meta leaves out who commented.
//  - FRESHCHAT: Freshchat's Facebook and Instagram channels pull comments in as one-message
//    "conversations" with no post / comment id. src/lib/freshchat-mirror.ts hands them here instead
//    of opening a Messenger / Instagram thread + lead for them. Once Meta delivers the same
//    Facebook comment, that row is upgraded. Instagram comments come from Freshchat only (the
//    Instagram `comments` webhook field isn't handled yet).

const GRAPH = `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}`
/** A Freshchat copy and Meta's own delivery of one comment are at most this far apart. */
const SAME_COMMENT_MS = 15 * 60_000

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

// ── Meta `feed` webhook ──────────────────────────────────────────────────────

interface FeedValue {
  item?: string
  verb?: string
  comment_id?: string
  post_id?: string
  parent_id?: string
  message?: string
  created_time?: number | string
  from?: { id?: string; name?: string }
  photo?: string
  video?: string
  post?: { id?: string; permalink_url?: string; is_published?: boolean; promotion_status?: string; status_type?: string }
}
interface FeedBody { object?: string; entry?: { id: string; changes?: { field?: string; value?: FeedValue }[] }[] }

/** True if the payload carries Page feed changes about comments. */
export function hasFeedComments(body: unknown): boolean {
  const b = body as FeedBody
  return b?.object === 'page' && !!b.entry?.some(e => e.changes?.some(c => c.field === 'feed' && c.value?.item === 'comment'))
}

function toDate(t: number | string | undefined): Date {
  if (typeof t === 'number') return new Date(t < 1e12 ? t * 1000 : t)
  const d = t ? new Date(t) : new Date()
  return isNaN(+d) ? new Date() : d
}

type PostInfo = { postUrl: string | null; postText: string | null; postImageUrl: string | null }

/** The post a comment is on (link, caption, picture), from a comment already stored for it, else Graph. */
async function postInfo(db: PrismaClient, postId: string, token: string | null, webhookUrl: string | null): Promise<PostInfo> {
  const known = await db.socialComment.findFirst({
    where: { postId, OR: [{ postText: { not: null } }, { postImageUrl: { not: null } }] },
    select: { postUrl: true, postText: true, postImageUrl: true },
  })
  if (known) return { ...known, postUrl: known.postUrl ?? webhookUrl }
  if (token) {
    try {
      const res = await fetch(`${GRAPH}/${postId}?fields=permalink_url,message,full_picture`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })
      const j = await res.json().catch(() => ({})) as { permalink_url?: string; message?: string; full_picture?: string; error?: unknown }
      if (res.ok && !j.error) return { postUrl: j.permalink_url ?? webhookUrl, postText: j.message?.slice(0, 2000) ?? null, postImageUrl: j.full_picture ?? null }
    } catch { /* the comment is still stored, without the post's text */ }
  }
  return { postUrl: webhookUrl, postText: null, postImageUrl: null }
}

/** Stores new / edited / removed comments from a Page `feed` webhook. Returns how many rows changed. */
export async function handleMetaFeedChanges(db: PrismaClient, tenantId: string, body: unknown): Promise<number> {
  let changed = 0
  for (const entry of (body as FeedBody).entry ?? []) {
    const pageId = entry.id
    const comments = (entry.changes ?? []).filter(c => c.field === 'feed' && c.value?.item === 'comment' && c.value.comment_id).map(c => c.value!)
    if (!comments.length) continue
    const brand = await resolveMetaDmBrand(tenantId, 'MESSENGER', pageId)
    const token = brand ? await getTenantSecret(tenantId, META_DM_BRAND_SECRET_KEYS[brand].pageToken) : null

    for (const v of comments) {
      const commentId = v.comment_id!
      if (v.verb === 'remove' || v.verb === 'hide') {
        const r = await db.socialComment.updateMany({ where: { commentId, removedAt: null }, data: { removedAt: new Date() } })
        changed += r.count
        continue
      }
      if (v.verb === 'unhide') {
        changed += (await db.socialComment.updateMany({ where: { commentId }, data: { removedAt: null } })).count
        continue
      }
      // The Page's own replies aren't comments from people
      if (v.from?.id && v.from.id === pageId) continue
      if (v.verb === 'edited') {
        changed += (await db.socialComment.updateMany({ where: { commentId }, data: { message: v.message ?? null } })).count
        continue
      }
      if (v.verb !== 'add') continue

      const commentedAt = toDate(v.created_time)
      const postId = v.post_id ?? v.post?.id ?? null
      const post = postId ? await postInfo(db, postId, token, v.post?.permalink_url ?? null) : { postUrl: null, postText: null, postImageUrl: null }
      const data = {
        source: 'META', platform: 'FACEBOOK', brand, pageId, commentId, postId,
        parentId: v.parent_id && v.parent_id !== postId ? v.parent_id : null,
        ...post,
        isAd: v.post?.is_published === false || v.post?.promotion_status === 'active',
        authorId: v.from?.id ?? null, authorName: v.from?.name ?? null,
        message: v.message ?? null, mediaUrl: v.photo ?? v.video ?? null, commentedAt,
      } satisfies Prisma.SocialCommentUncheckedCreateInput

      // Already copied in from Freshchat (no ids there) → complete that row instead of a second one
      const twin = data.authorName ? await db.socialComment.findFirst({
        where: {
          source: 'FRESHCHAT', platform: 'FACEBOOK', commentId: null, brand,
          authorName: { equals: data.authorName, mode: 'insensitive' },
          commentedAt: { gte: new Date(+commentedAt - SAME_COMMENT_MS), lte: new Date(+commentedAt + SAME_COMMENT_MS) },
        },
        select: { id: true, message: true },
      }) : null
      if (twin && norm(twin.message) === norm(data.message)) {
        await db.socialComment.update({ where: { id: twin.id }, data: { ...data, commentedAt } })
      } else {
        await db.socialComment.upsert({ where: { commentId }, create: data, update: { message: data.message } })
      }
      changed++
    }
  }
  return changed
}

// ── Freshchat copies ─────────────────────────────────────────────────────────

export interface FreshchatCommentInput {
  freshchatConversationId: string
  freshchatMessageId: string
  platform: 'FACEBOOK' | 'INSTAGRAM'
  brand: WhatsappBrand | null
  authorName: string | null
  message: string | null
  mediaUrl: string | null
  commentedAt: Date
  leadId: string | null
}

/** Stores comments Freshchat copied in; one Meta already delivered (same person + text, close in time) is skipped. */
export async function recordFreshchatComments(db: PrismaClient, items: FreshchatCommentInput[]): Promise<number> {
  if (!items.length) return 0
  const fresh: FreshchatCommentInput[] = []
  for (const it of items) {
    const twin = it.authorName ? await db.socialComment.findFirst({
      where: {
        source: 'META', platform: it.platform, brand: it.brand,
        authorName: { equals: it.authorName, mode: 'insensitive' },
        commentedAt: { gte: new Date(+it.commentedAt - SAME_COMMENT_MS), lte: new Date(+it.commentedAt + SAME_COMMENT_MS) },
      },
      select: { message: true },
    }) : null
    if (twin && norm(twin.message) === norm(it.message)) continue
    fresh.push(it)
  }
  const r = await db.socialComment.createMany({
    data: fresh.map(it => ({ ...it, source: 'FRESHCHAT' })),
    skipDuplicates: true,
  })
  return r.count
}
