// Who may mark a chat (WhatsApp / Instagram / Messenger / Email) as read. A chat's unread count is
// one number shared by everyone, so it is cleared only by the sales rep who holds the chat: an admin
// opening a rep's chat leaves it unread until that rep has seen it. An unassigned chat has no rep
// to wait for, so whoever opens it clears it. Client-safe (used by the inbox lists too).
export function canMarkChatRead(assignedToId: string | null | undefined, userId: string | null | undefined): boolean {
  return !!userId && (!assignedToId || assignedToId === userId)
}
