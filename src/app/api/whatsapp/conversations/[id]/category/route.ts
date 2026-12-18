import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { logActivity } from '@/lib/activity'
import { chatInboxRole, roleMatches } from '@/lib/role-utils'
import { salesCanAccessConversation } from '@/lib/whatsapp-distribution'
import { ensureLeadForConversation, isWhatsappChatCategory, restoreChatLead, retireSpamChatLead, WHATSAPP_CHAT_CATEGORY_LABEL } from '@/lib/whatsapp-lead'
import { runChatDealMaker } from '@/lib/deal-chat'
import { isNoLeadChatCategory } from '@/lib/whatsapp-chat-category'

// Triage a chat into SALES / GUEST / VENDOR / SPAM (or back to UNSORTED). Moving it to
// SALES creates/links its Lead so it shows up in the WhatsApp Pipeline. Moving it out of
// SALES keeps the Lead link (history stays) — the pipeline just stops listing it.
// SPAM / VENDOR also remove the open deals the chat opened and archives a Lead that was only this chat
// (retireSpamChatLead); moving it back to SALES restores that Lead and opens a fresh deal.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !roleMatches(role, ['ADMIN', 'SALES'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const { category } = await req.json()
  if (!isWhatsappChatCategory(category)) return NextResponse.json({ error: 'Invalid category' }, { status: 400 })

  const db = await getDb(session)
  const conversation = await db.whatsappConversation.findUnique({ where: { id }, select: { assignedToId: true, category: true, contactName: true, phone: true } })
  if (!conversation) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!roleMatches(role, ['ADMIN']) && !salesCanAccessConversation(conversation, session.user.id)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  await db.whatsappConversation.update({ where: { id }, data: { category } })
  if (isNoLeadChatCategory(category) && !isNoLeadChatCategory(conversation.category)) {
    await retireSpamChatLead(db, id).catch(e => console.error('[whatsapp category] spam retire failed', e))
  }
  if (category === 'SALES' && isNoLeadChatCategory(conversation.category)) await restoreChatLead(db, id)
  const leadId = category === 'SALES' ? await ensureLeadForConversation(db, id, session.user.id) : null
  // Triaged as Sales → the lead gets an open deal for this number's brand (parity B, src/lib/deal-chat.ts)
  if (leadId) {
    const conv = await db.whatsappConversation.findUnique({ where: { id }, select: { brand: true } })
    await runChatDealMaker(db, { leadId, brand: conv?.brand, channel: 'WHATSAPP', whatsappConversationId: id, actingUserId: session.user.id, ensureOnly: true })
      .catch(e => console.error('[whatsapp category] deal maker failed', e))
  }

  logActivity({
    userId: session.user.id,
    userName: session.user.name ?? session.user.email ?? 'Unknown',
    userRole: role,
    action: 'UPDATE', entity: 'WhatsappConversation', entityId: id,
    detail: `WhatsApp chat ${conversation.contactName || conversation.phone}: ${WHATSAPP_CHAT_CATEGORY_LABEL[conversation.category]} → ${WHATSAPP_CHAT_CATEGORY_LABEL[category]}`,
  }, db).catch(() => {})
  emitTenantEvent(session.user.tenantId, 'chat')

  return NextResponse.json({ ok: true, category, leadId })
}
