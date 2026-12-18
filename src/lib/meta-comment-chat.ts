// Messenger chats Facebook opens by itself when someone COMMENTS on a Page post.
//
// The thread starts with a system notice ("Facebook created this chat because X commented on
// your post. X won't see this until you start a conversation. You have 7 days…"). The person
// never messaged the Page, so the Send API refuses a normal reply to their PSID (#551 "This
// person isn't available right now"). The only way in is a Private Reply: one text message
// sent to the COMMENT (recipient.comment_id), within 7 days of the comment. Once they answer
// it in Messenger, the chat is a normal DM. See sendMetaDm in src/lib/meta-dm.ts.
//
// Pure helpers: used by the send route (server) and by InstagramThread (client).

export const COMMENT_CHAT_NOTICE_PREFIX = 'Facebook created this chat because'

export function isCommentChatNotice(body: string | null | undefined): boolean {
  return !!body?.startsWith(COMMENT_CHAT_NOTICE_PREFIX)
}

function decodeBase64(s: string): string {
  try { return typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('utf8') } catch { return '' }
}

/**
 * Graph ids to try as recipient.comment_id, best first, from the notice's "See comment(…)" link:
 *  - comment_gqlid decodes to "comment:<post>_<comment>", the full Graph comment id;
 *  - post_id=<page>_<post> (when numeric) + comment_id gives the same thing;
 *  - the bare comment_id as a last resort.
 */
export function commentIdsFromNotice(body: string | null | undefined): string[] {
  if (!isCommentChatNotice(body)) return []
  const text = body!
  const ids: string[] = []
  const gql = /comment_gqlid=([^&)\s]+)/.exec(text)?.[1]
  if (gql) {
    const decoded = /^comment:(\d+_\d+)$/.exec(decodeBase64(decodeURIComponent(gql)).trim())?.[1]
    if (decoded) ids.push(decoded)
  }
  const comment = /[?&]comment_id=(\d+)/.exec(text)?.[1]
  const post = /[?&]post_id=\d+_(\d+)(?:[&)\s]|$)/.exec(text)?.[1]
  if (comment && post) ids.push(`${post}_${comment}`)
  if (comment) ids.push(comment)
  return [...new Set(ids)]
}

/** Display name from the notice ("… because Nova Katrin commented on your post"). */
export function commenterFromNotice(body: string | null | undefined): string | null {
  return /^Facebook created this chat because (.+?) commented on your post/.exec(body ?? '')?.[1] ?? null
}

type ThreadMessage = { direction: 'IN' | 'OUT'; body: string | null; status: string; createdAt: string | Date }

/**
 * Where a comment-opened chat stands:
 *  - 'needs-private-reply': nothing has gone out since the notice — the next message is sent as
 *    the Private Reply to the comment;
 *  - 'awaiting-answer': the private reply went out, the person hasn't written back yet, so
 *    Facebook won't take another message;
 *  - null: not a comment chat, or they have answered and it's a normal DM now.
 */
export function commentChatState(messages: ThreadMessage[]): 'needs-private-reply' | 'awaiting-answer' | null {
  const time = (m: ThreadMessage) => new Date(m.createdAt).getTime()
  const notice = messages.findLast(m => m.direction === 'IN' && isCommentChatNotice(m.body))
  if (!notice) return null
  const sent = messages.find(m => m.direction === 'OUT' && m.status !== 'FAILED' && m.status !== 'PENDING' && time(m) >= time(notice))
  if (!sent) return 'needs-private-reply'
  return messages.some(m => m.direction === 'IN' && time(m) > time(sent)) ? null : 'awaiting-answer'
}
