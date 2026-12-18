import { NextRequest, NextResponse } from 'next/server'
import { chatInboxRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { salesCanAccessConversation } from '@/lib/whatsapp-distribution'
import { ensureLeadForConversation } from '@/lib/whatsapp-lead'
import { runChatDealMaker } from '@/lib/deal-chat'
import { isNoLeadChatCategory } from '@/lib/whatsapp-chat-category'

// The chat's "Edit lead" button on a chat that has no Lead yet — links/creates one (same rules
// as categorising it as Sales) so the rep can then edit name/phone/email right there.
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const db = await getDb(session)
  const conv = await db.whatsappConversation.findUnique({ where: { id }, select: { assignedToId: true, category: true } })
  if (!conv || (role === 'SALES' && !salesCanAccessConversation(conv, session.user.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // SALES only edit their own Leads (lead-access.ts) — an unassigned chat must be claimed first
  if (role === 'SALES' && conv.assignedToId !== session.user.id) return NextResponse.json({ error: 'Claim this chat first' }, { status: 403 })
  // Spam / Vendor: no lead — change the chat's category to Sales first
  if (isNoLeadChatCategory(conv.category)) return NextResponse.json({ error: 'This chat is marked Spam / Vendor — set it to Sales first' }, { status: 409 })
  const leadId = await ensureLeadForConversation(db, id, session.user.id)
  if (!leadId) return NextResponse.json({ error: 'Could not create lead' }, { status: 500 })
  const waConv = await db.whatsappConversation.findUnique({ where: { id }, select: { brand: true } })
  await runChatDealMaker(db, { leadId, brand: waConv?.brand, channel: 'WHATSAPP', whatsappConversationId: id, actingUserId: session.user.id, ensureOnly: true })
    .catch(e => console.error('[whatsapp lead] deal maker failed', e))
  emitTenantEvent(session.user.tenantId, 'chat')
  return NextResponse.json({ leadId })
}
