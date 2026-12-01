// Pointer from a Notification to the chat it's about (Notification.link), shared by the
// servers that write notices and src/app/page.tsx which opens them. The same value rides in
// the OS push as `/?open=<link>`, so tapping the push on a phone lands in that conversation.

export type ChatLinkChannel = 'whatsapp' | 'instagram' | 'email'

export function chatLink(channel: ChatLinkChannel, conversationId: string): string {
  return `${channel}:${conversationId}`
}

/** URL for a web-push payload — public/sw.js navigates to it, page.tsx reads `?open=`. */
export function chatPushUrl(channel: ChatLinkChannel, conversationId: string): string {
  return `/?open=${encodeURIComponent(chatLink(channel, conversationId))}`
}

export function parseChatLink(link: string | null | undefined): { channel: ChatLinkChannel; id: string } | null {
  const m = link?.match(/^(whatsapp|instagram|email):(.+)$/)
  return m ? { channel: m[1] as ChatLinkChannel, id: m[2] } : null
}
