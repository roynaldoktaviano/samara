import { NextRequest, NextResponse } from 'next/server'
import { chatInboxRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { salesCanAccessConversation } from '@/lib/whatsapp-distribution'
import { canMarkChatRead } from '@/lib/chat-read'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { chatLink } from '@/lib/chat-link'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const db = await getDb(session)
  const conversation = await db.instagramConversation.findUnique({
    where: { id },
    include: {
      lead: { select: { id: true, name: true, stage: true } },
      assignedTo: { select: { id: true, name: true, email: true } },
      messages: {
        orderBy: { createdAt: 'asc' },
        include: { replyTo: { select: { id: true, body: true, direction: true, mediaType: true } } },
      },
    },
  })
  if (!conversation || (role === 'SALES' && !salesCanAccessConversation(conversation, session.user.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // Same fallback as effectiveLastInboundAt (src/lib/meta-dm.ts) so the composer's reply-window
  // check matches what the send route enforces.
  const lastInboundAt = conversation.lastInboundAt ?? conversation.messages.findLast(m => m.direction === 'IN')?.createdAt ?? null
  return NextResponse.json({ ...conversation, lastInboundAt })
}

// Marks a conversation as read (called when a chat is opened). Only the rep holding the chat
// clears it — an admin opening a rep's chat leaves it unread for them (src/lib/chat-read.ts).
export async function PATCH(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const db = await getDb(session)
  const existing = await db.instagramConversation.findUnique({ where: { id }, select: { assignedToId: true } })
  if (!existing || (role === 'SALES' && !salesCanAccessConversation(existing, session.user.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // Opening the chat = its bell notices were seen. Only the caller's own rows (an admin opening a
  // rep's chat clears the admin's "Unassigned …" notices, never the rep's), so the bell's unread
  // count keeps meaning "not handled yet" instead of growing without end.
  const cleared = await db.notification.updateMany({ where: { userId: session.user.id, link: chatLink('instagram', id), isRead: false }, data: { isRead: true } }).catch(() => ({ count: 0 }))
  if (cleared.count) emitTenantEvent(session.user.tenantId, 'chat')
  if (!canMarkChatRead(existing.assignedToId, session.user.id)) return NextResponse.json({ marked: false })
  const conversation = await db.instagramConversation.update({ where: { id }, data: { unreadCount: 0 } }).catch(() => null)
  if (!conversation) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  emitTenantEvent(session.user.tenantId, 'chat')
  return NextResponse.json(conversation)
}
