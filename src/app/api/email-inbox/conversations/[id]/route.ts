import { NextRequest, NextResponse } from 'next/server'
import { chatRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { emailConversationScope } from '@/lib/email-inbox'
import { findEmailThreadLeadId } from '@/lib/email-inbox-lead'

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

// No body = mark as read; { starred: boolean } = star/unstar.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const db = await getDb(session)
  const body = await req.json().catch(() => null)
  const data = typeof body?.starred === 'boolean' ? { starred: body.starred } : { unreadCount: 0 }
  const { count } = await db.emailInboxConversation.updateMany({ where: { id, ...emailConversationScope(role, session.user.id) }, data })
  if (!count) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const conversation = await db.emailInboxConversation.findUnique({ where: { id } })
  emitTenantEvent(session.user.tenantId, 'chat')
  return NextResponse.json(conversation)
}
