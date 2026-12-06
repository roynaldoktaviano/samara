import { NextRequest, NextResponse } from 'next/server'
import { chatRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { sendPushToUser } from '@/lib/push'
import { setLeadOwner } from '@/lib/whatsapp-lead'
import { chatLink, chatPushUrl } from '@/lib/chat-link'
import { claimBlockedByLeadOwner, leadOwnedByOther } from '@/lib/chat-notice'

// Instagram/Messenger counterpart of /api/whatsapp/conversations/[id]/assign.
//   ADMIN: `{ assignedToId: <SALES user id> }` to (re)assign, `{ assignedToId: null }` to release.
//   SALES: `{ assignedToId: <own id> }` only, and only while the chat is unassigned (claim).
// Chat owner = lead owner: a linked Lead (and its other chats) moves with the chat — but only an
// Owner / Admin may take a lead away from another rep who still works here (src/lib/chat-notice.ts).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const { assignedToId } = await req.json() as { assignedToId?: string | null }
  const db = await getDb(session)

  const conversation = await db.instagramConversation.findUnique({
    where: { id }, select: { id: true, platform: true, displayName: true, igUsername: true, assignedToId: true, leadId: true },
  })
  if (!conversation) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (role === 'SALES') {
    if (assignedToId !== session.user.id) return NextResponse.json({ error: 'Sales can only claim a chat for themselves' }, { status: 403 })
    if (conversation.assignedToId === null) {
      const blocked = await claimBlockedByLeadOwner(db, 'instagram', id, conversation.leadId, session.user.id)
      if (blocked) { emitTenantEvent(session.user.tenantId, 'chat'); return NextResponse.json({ error: blocked }, { status: 409 }) }
    }
    const { count } = await db.instagramConversation.updateMany({ where: { id, assignedToId: null }, data: { assignedToId: session.user.id } })
    if (count === 0 && conversation.assignedToId !== session.user.id) {
      return NextResponse.json({ error: 'This chat is already handled by another sales rep' }, { status: 409 })
    }
    if (conversation.leadId) await setLeadOwner(db, conversation.leadId, session.user.id, 'CLAIM', true).catch(() => {})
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

  await db.instagramConversation.update({ where: { id }, data: { assignedToId } })
  if (conversation.leadId) await setLeadOwner(db, conversation.leadId, assignedToId, 'MANUAL').catch(() => {})

  if (assignedToId && assignedToId !== conversation.assignedToId && assignedToId !== session.user.id) {
    const channel = conversation.platform === 'MESSENGER' ? 'Messenger' : 'Instagram'
    const who = conversation.displayName || (conversation.igUsername ? `@${conversation.igUsername}` : `${channel} user`)
    const title = `${channel} chat assigned to you: ${who}`
    const body = `Assigned by ${session.user.name ?? session.user.email ?? 'Admin'}`
    sendPushToUser(db, assignedToId, { title, body, url: chatPushUrl('instagram', id) }).catch(() => {})
    // Bell row first, then the realtime ping — so the new holder's open page finds it on refetch.
    await db.notification.create({ data: { userId: assignedToId, type: 'WHATSAPP_MESSAGE', title, body, link: chatLink('instagram', id) } }).catch(() => {})
  }
  emitTenantEvent(session.user.tenantId, 'chat')

  return NextResponse.json({ ok: true })
}
