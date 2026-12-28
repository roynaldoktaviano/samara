import type { Prisma, PrismaClient, WhatsappBrand } from '@prisma/client'
import { META_DM_BRAND_SECRET_KEYS, resolveMetaDmBrand } from '@/lib/meta-dm'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { WHATSAPP_BRANDS, WHATSAPP_GRAPH_VERSION } from '@/lib/whatsapp-brands'

// Public comments on the brands' Facebook / Instagram posts / ads → SocialComment (Roy, 23 Dec 2026):
// Marketing › Comments (Contacts tab) and the "Commenter" contact tag. A comment is not an
// enquiry: no lead, no sales owner, never in the sales Chat inbox.
//
// Three ways in, one row per comment:
//  - META, Facebook: the Page `feed` webhook (field added to PAGE_FIELDS, src/lib/facebook-login.ts),
//    with the post and the comment id. Needs pages_read_engagement + pages_read_user_content on the
//    Page token (Facebook Login for Business config), else Meta leaves out who commented.
//  - META, Instagram: syncInstagramComments below pulls every comment on the brands' own IG posts
//    from Graph (/{ig-user}/media → comments + replies), with the post. Comments on ads aren't
//    in /media, so those still come from Freshchat only. Meta gives the commenter's username only
//    when the Page token has instagram_manage_comments (23 Dec 2026: Mischief yes, Otium + Samara
//    no); without it the Freshchat copy of the same comment fills the name in.
//  - FRESHCHAT: Freshchat's Facebook and Instagram channels pull comments in as one-message
//    "conversations" with no post / comment id. src/lib/freshchat-mirror.ts hands them here instead
//    of opening a Messenger / Instagram thread + lead for them. When Meta has (or later gets) the
//    same comment, the two become one row: Meta's, with the post.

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

/**
 * Stores comments Freshchat copied in. One Meta already has (same text, close in time, same person
 * or a Meta row with no name) isn't stored again: the Freshchat copy only fills in that row's
 * name, lead and Freshchat ids.
 */
export async function recordFreshchatComments(db: PrismaClient, items: FreshchatCommentInput[]): Promise<number> {
  if (!items.length) return 0
  const fresh: FreshchatCommentInput[] = []
  let merged = 0
  for (const it of items) {
    const twins = it.authorName ? await db.socialComment.findMany({
      where: {
        source: 'META', platform: it.platform, brand: it.brand,
        // Instagram comments pulled from Graph without instagram_manage_comments carry no username
        OR: [{ authorName: { equals: it.authorName, mode: 'insensitive' } }, { authorName: null }],
        commentedAt: { gte: new Date(+it.commentedAt - SAME_COMMENT_MS), lte: new Date(+it.commentedAt + SAME_COMMENT_MS) },
      },
      select: { id: true, message: true, authorName: true, leadId: true, freshchatMessageId: true },
    }) : []
    const same = twins.filter(t => norm(t.message) === norm(it.message))
    const twin = same.find(t => t.authorName) ?? same[0]
    if (!twin) { fresh.push(it); continue }
    if (!twin.authorName || (!twin.leadId && it.leadId) || !twin.freshchatMessageId) {
      await db.socialComment.update({
        where: { id: twin.id },
        data: {
          ...(!twin.authorName && { authorName: it.authorName }),
          ...(!twin.leadId && it.leadId && { leadId: it.leadId }),
          ...(!twin.freshchatMessageId && { freshchatConversationId: it.freshchatConversationId, freshchatMessageId: it.freshchatMessageId }),
        },
      }).catch(() => { /* that Freshchat message id is already on another row: keep it as is */ })
      merged++
    }
  }
  const r = await db.socialComment.createMany({
    data: fresh.map(it => ({ ...it, source: 'FRESHCHAT' })),
    skipDuplicates: true,
  })
  return r.count + merged
}

// ── Instagram, pulled from Graph ─────────────────────────────────────────────

interface IgComment {
  id: string
  text?: string
  username?: string
  from?: { id?: string; username?: string }
  timestamp?: string
  hidden?: boolean
  replies?: IgPage<IgComment>
}
interface IgPage<T> { data?: T[]; paging?: { next?: string } }
interface IgMedia {
  id: string
  permalink?: string
  caption?: string
  media_type?: string
  media_url?: string
  thumbnail_url?: string
  comments_count?: number
  comments?: IgPage<IgComment>
}

const IG_COMMENT_FIELDS = 'id,text,username,from,timestamp,hidden'
const IG_MEDIA_FIELDS = `id,permalink,caption,media_type,media_url,thumbnail_url,comments_count,comments.limit(50){${IG_COMMENT_FIELDS},replies.limit(50){${IG_COMMENT_FIELDS}}}`
/** Media per page, and how many pages a quick run (newest posts only) vs a full sweep reads. */
const IG_MEDIA_PAGE = 50
const IG_QUICK_PAGES = 1
const IG_FULL_PAGES = 60

async function igGet<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) })
  const j = await res.json().catch(() => ({})) as T & { error?: { message?: string } }
  if (!res.ok || j.error) throw new Error(`Graph ${res.status}: ${j.error?.message ?? 'no body'}`)
  return j
}

/** Every item of a Graph list: the page already in hand, then its `next` pages. */
async function igAll<T>(first: IgPage<T> | undefined, token: string, maxPages = 20): Promise<{ items: T[]; complete: boolean }> {
  const items = [...(first?.data ?? [])]
  let next = first?.paging?.next
  for (let i = 0; next && i < maxPages; i++) {
    const page = await igGet<IgPage<T>>(next, token)
    items.push(...(page.data ?? []))
    next = page.paging?.next
  }
  return { items, complete: !next }
}

export interface IgCommentSyncResult { brand: WhatsappBrand; posts: number; comments: number; created: number; updated: number; removed: number; error?: string }

/**
 * Pulls the comments (and replies) on each brand's own Instagram posts into SocialComment, with
 * the post they're on. A quick run reads the newest 50 posts; `full` reads them all (older posts
 * still get comments, and their picture links expire). A comment Freshchat copied in already
 * becomes this one. `apply: false` only counts.
 */
export async function syncInstagramComments(db: PrismaClient, tenantId: string, opts: { full?: boolean; apply?: boolean; log?: (m: string) => void } = {}): Promise<IgCommentSyncResult[]> {
  const apply = opts.apply !== false
  const results: IgCommentSyncResult[] = []
  for (const brand of WHATSAPP_BRANDS) {
    const keys = META_DM_BRAND_SECRET_KEYS[brand]
    const [igId, token] = await Promise.all([getTenantSecret(tenantId, keys.igAccountId), getTenantSecret(tenantId, keys.pageToken)])
    if (!igId || !token) continue
    const res: IgCommentSyncResult = { brand, posts: 0, comments: 0, created: 0, updated: 0, removed: 0 }
    results.push(res)
    try {
      // 1. Read: posts, their comments, and the replies under those
      type Row = Prisma.SocialCommentUncheckedCreateInput & { commentId: string }
      const rows: Row[] = []
      const completePosts: string[] = []
      let url: string | undefined = `${GRAPH}/${igId}/media?limit=${IG_MEDIA_PAGE}&fields=${encodeURIComponent(IG_MEDIA_FIELDS)}`
      for (let p = 0; url && p < (opts.full ? IG_FULL_PAGES : IG_QUICK_PAGES); p++) {
        const page: IgPage<IgMedia> = await igGet<IgPage<IgMedia>>(url, token)
        url = page.paging?.next
        for (const m of page.data ?? []) {
          res.posts++
          if (!m.comments_count && !m.comments?.data?.length) { completePosts.push(m.id); continue }
          const post = {
            postId: m.id, postUrl: m.permalink ?? null, postText: m.caption?.slice(0, 2000) ?? null,
            postImageUrl: (m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url) ?? m.thumbnail_url ?? null,
          }
          const top = await igAll(m.comments, token)
          let complete = top.complete
          for (const c of top.items) {
            const replies = c.replies ? await igAll(c.replies, token, 5) : { items: [], complete: true }
            complete &&= replies.complete
            for (const [x, parentId] of [[c, null], ...replies.items.map(r => [r, c.id] as const)] as [IgComment, string | null][]) {
              const authorId = x.from?.id ?? null
              const authorName = x.username ?? x.from?.username ?? null
              // The brand's own replies aren't comments from people. Without the commenter's
              // identity (token lacks instagram_manage_comments) a reply can't be told apart from
              // the brand's own, so replies are only kept when Meta says who wrote them.
              if (authorId === igId || (parentId && !authorId && !authorName)) continue
              rows.push({
                source: 'META', platform: 'INSTAGRAM', brand, pageId: igId, commentId: x.id, parentId, ...post,
                isAd: false, authorId, authorName, message: x.text ?? null, mediaUrl: null,
                commentedAt: toDate(x.timestamp), removedAt: x.hidden ? new Date() : null,
              })
            }
          }
          if (complete) completePosts.push(m.id)
        }
      }
      res.comments = rows.length

      // 2. Compare with what's stored
      const ids = rows.map(r => r.commentId)
      const existing = new Map((await db.socialComment.findMany({
        where: { commentId: { in: ids } },
        select: { id: true, commentId: true, message: true, removedAt: true, postImageUrl: true, postText: true, authorName: true, leadId: true },
      })).map(e => [e.commentId!, e]))

      // Leads of people who DM'd this brand on Instagram, by username
      const leadByUser = new Map((await db.instagramConversation.findMany({
        where: { platform: 'INSTAGRAM', brand, leadId: { not: null }, igUsername: { not: null } },
        orderBy: { lastMessageAt: 'desc' },
        select: { igUsername: true, leadId: true },
      })).reverse().map(t => [t.igUsername!.toLowerCase(), t.leadId!]))

      // Freshchat copies with no post yet, for the new comments to take over
      const fcCopies = await db.socialComment.findMany({
        where: { source: 'FRESHCHAT', platform: 'INSTAGRAM', brand, commentId: null },
        select: { id: true, authorName: true, message: true, commentedAt: true },
      })
      const usedCopies = new Set<string>()

      for (const r of rows) {
        const leadId = r.authorName ? leadByUser.get(r.authorName.toLowerCase()) ?? null : null
        const have = existing.get(r.commentId)
        if (have) {
          const removedAt = r.removedAt ? have.removedAt ?? r.removedAt : null
          const data: Prisma.SocialCommentUncheckedUpdateInput = {
            ...(norm(have.message) !== norm(r.message) && { message: r.message }),
            ...(!!have.removedAt !== !!removedAt && { removedAt }),
            // Picture links are signed and change on every read: refreshed by the daily full run only
            ...((opts.full || !have.postImageUrl) && have.postImageUrl !== r.postImageUrl && { postImageUrl: r.postImageUrl }),
            ...(have.postText !== r.postText && { postText: r.postText }),
            ...(r.authorName && !have.authorName && { authorName: r.authorName }),
            ...(leadId && !have.leadId && { leadId }),
          }
          if (Object.keys(data).length) {
            res.updated++
            if (apply) await db.socialComment.update({ where: { id: have.id }, data })
          }
          continue
        }
        const copy = fcCopies.find(f => !usedCopies.has(f.id)
          && Math.abs(+f.commentedAt - +r.commentedAt) <= SAME_COMMENT_MS
          && norm(f.message) === norm(r.message)
          && (!r.authorName || !f.authorName || f.authorName.toLowerCase() === r.authorName.toLowerCase()))
        if (copy) {
          usedCopies.add(copy.id)
          res.updated++
          // Keeps the copy's name (when Meta gave none), lead and Freshchat ids
          if (apply) await db.socialComment.update({
            where: { id: copy.id },
            data: { ...r, authorName: r.authorName ?? copy.authorName, ...(leadId && { leadId }) },
          })
          continue
        }
        res.created++
        if (apply) await db.socialComment.create({ data: { ...r, leadId } })
      }

      // 3. Gone from a post whose comments were all read → deleted on Instagram
      if (completePosts.length) {
        const where: Prisma.SocialCommentWhereInput = {
          source: 'META', platform: 'INSTAGRAM', brand, postId: { in: completePosts },
          commentId: { notIn: ids }, removedAt: null,
        }
        res.removed = apply ? (await db.socialComment.updateMany({ where, data: { removedAt: new Date() } })).count : await db.socialComment.count({ where })
      }
    } catch (e) {
      res.error = e instanceof Error ? e.message : String(e)
    }
    opts.log?.(`instagram comments ${brand}: ${res.posts} posts, ${res.comments} comments, +${res.created} new, ${res.updated} updated, ${res.removed} removed${res.error ? `, error: ${res.error}` : ''}`)
  }
  return results
}
