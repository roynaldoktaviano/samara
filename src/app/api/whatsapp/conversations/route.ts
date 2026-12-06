import { NextRequest, NextResponse } from 'next/server'
import { chatRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { normalizeWhatsappPhone, sendWhatsappTemplateMessage } from '@/lib/whatsapp'
import { findWhatsappTemplate, missingTemplateParams, renderWhatsappTemplateBody } from '@/lib/whatsapp-templates'
import { WHATSAPP_BRANDS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { claimWhatsappConversation, pickNextSalesUserId, salesConversationScope } from '@/lib/whatsapp-distribution'
import { autoLinkNewConversation, recordStaffReply, syncLeadOwner } from '@/lib/whatsapp-lead'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { claimBlockedByLeadOwner } from '@/lib/chat-notice'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const db = await getDb(session)
  // A SALES rep sees only chats assigned to them; ADMIN sees everything.
  const scope = salesConversationScope(role, session.user.id)
  // `?unread=1` — just the unread rows' counts, for the sidebar badge (refetched on every
  // realtime 'chat' event, so it shouldn't drag the whole list along).
  if (req.nextUrl.searchParams.get('unread')) {
    // Spam chats are hidden from the inbox — they don't count toward the badge either
    return NextResponse.json(await db.whatsappConversation.findMany({ where: { ...scope, unreadCount: { gt: 0 }, category: { not: 'SPAM' } }, select: { id: true, unreadCount: true } }))
  }
  const conversations = await db.whatsappConversation.findMany({
    where: scope,
    orderBy: { lastMessageAt: 'desc' },
  })
  return NextResponse.json(conversations)
}

// Starts a brand-new WhatsApp thread — for a lead/contact who has never messaged in, the
// Cloud API only accepts an approved Message Template as the very first outbound message
// (see src/lib/whatsapp-templates.ts). This is the only place a conversation gets created
// other than the inbound webhook (src/app/api/webhooks/whatsapp/route.ts).
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { phone: rawPhone, brand, templateName, templateLanguage, templateParams, contactName } = await req.json()
  const phone = normalizeWhatsappPhone(rawPhone ?? '')
  if (!phone) return NextResponse.json({ error: 'Phone number is required' }, { status: 400 })
  if (!WHATSAPP_BRANDS.includes(brand)) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 })

  const db = await getDb(session)
  const templateDef = await findWhatsappTemplate(db, brand as WhatsappBrand, templateName ?? '', templateLanguage)
  if (!templateDef) return NextResponse.json({ error: 'Unknown template' }, { status: 400 })
  if (missingTemplateParams(templateDef, templateParams)) {
    return NextResponse.json({ error: 'Fill in every template field — WhatsApp rejects empty values' }, { status: 400 })
  }

  // Threads are per (number, brand) — the same number on another brand is a separate thread.
  const existing = await db.whatsappConversation.findUnique({ where: { phone_brand: { phone, brand } } })
  // An unassigned thread on another active rep's lead: only an Owner / Admin moves a lead.
  if (existing && role === 'SALES' && existing.assignedToId === null) {
    const blocked = await claimBlockedByLeadOwner(db, 'whatsapp', existing.id, existing.leadId, session.user.id)
    if (blocked) { emitTenantEvent(session.user.tenantId, 'chat'); return NextResponse.json({ error: blocked }, { status: 409 }) }
  }
  if (existing && role === 'SALES' && !(await claimWhatsappConversation(db, existing.id, session.user.id))) {
    return NextResponse.json({ error: 'This number already has a conversation assigned to another sales rep' }, { status: 409 })
  }

  const conversation = existing ?? await db.whatsappConversation.create({
    data: {
      phone,
      contactName: contactName || null,
      brand,
      assignedToId: role === 'SALES' ? session.user.id : await pickNextSalesUserId(db, brand),
    },
  })
  // A sales rep who just claimed the thread takes its (unowned / own) lead. An admin sending a template
  // on an existing thread changes no holder, so nothing moves — copying the thread's holder onto the
  // lead here used to overwrite (or clear) an owner an admin had set by hand.
  if (existing && role === 'SALES') await syncLeadOwner(db, conversation.id, 'CLAIM').catch(() => {})
  else await autoLinkNewConversation(db, conversation.id).catch(e => console.error('[whatsapp] auto-link failed', e))

  const renderedBody = renderWhatsappTemplateBody(templateDef, templateParams ?? [])
  const message = await db.whatsappMessage.create({
    data: {
      conversationId: conversation.id,
      direction: 'OUT',
      body: renderedBody,
      templateName: templateDef.name,
      status: 'PENDING',
      sentByUserId: session.user.id,
      sentByName: session.user.name ?? session.user.email ?? 'Admin',
    },
  })
  await db.whatsappConversation.update({
    where: { id: conversation.id },
    data: { lastMessageAt: new Date(), lastMessagePreview: renderedBody },
  })

  const tenantId = (session.user as { tenantId?: string }).tenantId
  const result = tenantId
    ? await sendWhatsappTemplateMessage(tenantId, brand, phone, templateDef.name, templateDef.language, templateParams)
    : { ok: false, error: 'No tenant on session' }

  await db.whatsappMessage.update({
    where: { id: message.id },
    data: result.ok ? { status: 'SENT', providerMessageId: result.providerMessageId } : { status: 'FAILED', errorMessage: result.error ?? null },
  })
  if (result.ok) await recordStaffReply(db, conversation.id, session.user.id).catch(e => console.error('[whatsapp] recordStaffReply failed', e))
  emitTenantEvent(session.user.tenantId, 'chat')

  return NextResponse.json({ conversationId: conversation.id, providerError: result.ok ? undefined : result.error })
}
