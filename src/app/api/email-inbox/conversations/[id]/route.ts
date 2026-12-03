import { NextRequest, NextResponse } from 'next/server'
import { chatRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { emailConversationScope } from '@/lib/email-inbox'
import { findEmailThreadLeadId } from '@/lib/email-inbox-lead'
import { canMarkChatRead } from '@/lib/chat-read'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const db = await getDb(session)
  const conversation = await db.emailInboxConversation.findFirst({
    where: { id, ...emailConversationScope(role, session.user.id) },
    include: { messages: { orderBy: { createdAt: 'asc' } }, assignedTo: { select: { id: true, name: true } } },
  })
  if (!conversation) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // The thread's Lead (matched by the sender's address) for the lead panel beside it.
  const leadId = await findEmailThreadLeadId(db, conversation.fromEmail, conversation.assignedToId).catch(() => null)
  return NextResponse.json({ ...conversation, leadId })
}

// No body = mark as read; { starred: boolean } = star/unstar; { archived: boolean } = archive /
// move back to Inbox; { trashed: boolean } = delete (to Trash) / restore.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const db = await getDb(session)
  const body = await req.json().catch(() => null)
  const starring = typeof body?.starred === 'boolean'
  const archiving = typeof body?.archived === 'boolean'
  const trashing = typeof body?.trashed === 'boolean'
  const existing = await db.emailInboxConversation.findFirst({ where: { id, ...emailConversationScope(role, session.user.id) }, select: { assignedToId: true } })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // Only the rep holding the thread marks it read — an admin opening it leaves it unread (src/lib/chat-read.ts).
  const now = new Date()
  const data = starring ? { starred: body.starred }
    : archiving ? { archivedAt: body.archived ? now : null }
    // Restoring from Trash lands where it was (still archived if it had been archived)
    : trashing ? { trashedAt: body.trashed ? now : null }
    : null
  if (!data && !canMarkChatRead(existing.assignedToId, session.user.id)) return NextResponse.json({ marked: false })
  const conversation = await db.emailInboxConversation.update({ where: { id }, data: data ?? { unreadCount: 0 } })
  emitTenantEvent(session.user.tenantId, 'chat')
  return NextResponse.json(conversation)
}
