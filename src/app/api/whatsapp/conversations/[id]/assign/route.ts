import { NextRequest, NextResponse } from 'next/server'
import { chatRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { sendPushToUser } from '@/lib/push'
import { claimWhatsappConversation } from '@/lib/whatsapp-distribution'
import { syncLeadOwner } from '@/lib/whatsapp-lead'
import { chatLink, chatPushUrl } from '@/lib/chat-link'
import { claimBlockedByLeadOwner, leadOwnedByOther } from '@/lib/chat-notice'

// Changes who holds a WhatsApp chat — distribution only ever assigns once (on the first
// inbound message), so this is how a chat moves on when a rep leaves, is on leave, or the
// chat came in while that brand's pool was empty.
//   ADMIN: `{ assignedToId: <SALES user id> }` to reassign, `{ assignedToId: null }` to
//          release it back to unassigned (claimable by any SALES rep).
//   SALES: `{ assignedToId: <own id> }` only, and only while the chat is unassigned (claim).
// The lead follows the chat (syncLeadOwner) — but only an Owner / Admin may take a lead away from
// another rep who still works here: a sales claim or a Marketing Director's reassign of a chat on
// such a lead is refused (src/lib/chat-notice.ts).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const { assignedToId } = await req.json() as { assignedToId?: string | null }
  const db = await getDb(session)

  const conversation = await db.whatsappConversation.findUnique({ where: { id }, select: { id: true, phone: true, contactName: true, assignedToId: true, leadId: true } })
  if (!conversation) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (role === 'SALES') {
    if (assignedToId !== session.user.id) return NextResponse.json({ error: 'Sales can only claim a chat for themselves' }, { status: 403 })
    if (conversation.assignedToId === null) {
      const blocked = await claimBlockedByLeadOwner(db, 'whatsapp', id, conversation.leadId, session.user.id)
      if (blocked) { emitTenantEvent(session.user.tenantId, 'chat'); return NextResponse.json({ error: blocked }, { status: 409 }) }
    }
    if (!(await claimWhatsappConversation(db, id, session.user.id))) {
      return NextResponse.json({ error: 'This chat is already handled by another sales rep' }, { status: 409 })
    }
    await syncLeadOwner(db, id, 'CLAIM').catch(() => {})
    emitTenantEvent(session.user.tenantId, 'chat')
    return NextResponse.json({ ok: true })
  }

  if (assignedToId !== null) {
    if (typeof assignedToId !== 'string') return NextResponse.json({ error: 'assignedToId is required' }, { status: 400 })
    const target = await db.user.findFirst({ where: { id: assignedToId, role: 'SALES' }, select: { id: true } })
    if (!target) return NextResponse.json({ error: 'Selected user is not a sales rep' }, { status: 400 })
  }
  // Chat-admin roles that are not Owner / Admin (MARKETING_DIRECTOR, see chatRole) may move a chat,
  // but not take its lead away from the rep who owns it.
  if (session.user.role !== 'ADMIN') {
    const owner = await leadOwnedByOther(db, conversation.leadId, assignedToId)
    if (owner) return NextResponse.json({ error: `This chat belongs to ${owner.name ?? 'another sales rep'}’s lead — only an Owner or Admin can move it` }, { status: 403 })
  }

  await db.whatsappConversation.update({ where: { id }, data: { assignedToId } })
  await syncLeadOwner(db, id, 'MANUAL').catch(() => {})

  if (assignedToId && assignedToId !== conversation.assignedToId && assignedToId !== session.user.id) {
    const title = `WhatsApp chat assigned to you: ${conversation.contactName || conversation.phone}`
    const body = `Reassigned by ${session.user.name ?? session.user.email ?? 'Admin'}`
    sendPushToUser(db, assignedToId, { title, body, url: chatPushUrl('whatsapp', id) }).catch(() => {})
    // Bell row first, then the realtime ping — so the new holder's open page finds it on refetch.
    await db.notification.create({ data: { userId: assignedToId, type: 'WHATSAPP_MESSAGE', title, body, link: chatLink('whatsapp', id) } }).catch(() => {})
  }
  emitTenantEvent(session.user.tenantId, 'chat')

  return NextResponse.json({ ok: true })
}
