import { NextRequest, NextResponse } from 'next/server'
import { chatInboxRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { salesCanAccessConversation } from '@/lib/whatsapp-distribution'
import { sendMetaDm, effectiveLastInboundAt, META_DM_REPLY_WINDOW_MS, META_DM_WINDOW_CLOSED, META_DM_NOT_FROM_META } from '@/lib/meta-dm'
import { setLeadOwner } from '@/lib/whatsapp-lead'
import { recordLeadOutbound } from '@/lib/lead-stage-auto'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { COMMENT_CHAT_NOTICE_PREFIX, commentIdsFromNotice } from '@/lib/meta-comment-chat'

// Admin composes a reply from the Chat UI. The message is saved immediately
// (so the thread always reflects what was sent), then sent through Meta's Send
// API (Instagram or Messenger, see src/lib/meta-dm.ts) — on failure it sits as
// FAILED with Meta's reason in errorMessage.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const { body: rawText, mediaUrl, mediaType, replyToId } = await req.json()
  const text: string | undefined = rawText?.trim() || undefined
  if (!text && !mediaUrl) return NextResponse.json({ error: 'Message or attachment is required' }, { status: 400 })

  const db = await getDb(session)
  const conversation = await db.instagramConversation.findUnique({ where: { id } })
  if (!conversation || (role === 'SALES' && !salesCanAccessConversation(conversation, session.user.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // Meta refuses any reply more than 7 days after the customer's last message — say so up front
  // instead of saving a message that can never go out (it would also bump the chat list order).
  if (!conversation.externalUserId) return NextResponse.json({ error: META_DM_NOT_FROM_META }, { status: 400 })
  const lastInboundAt = await effectiveLastInboundAt(db, conversation)
  if (!lastInboundAt || Date.now() - lastInboundAt.getTime() > META_DM_REPLY_WINDOW_MS) {
    return NextResponse.json({ error: META_DM_WINDOW_CLOSED }, { status: 400 })
  }
  // A SALES rep replying to an unassigned DM takes it (guarded so two reps can't both win).
  if (role === 'SALES' && conversation.assignedToId === null) {
    const { count } = await db.instagramConversation.updateMany({ where: { id, assignedToId: null }, data: { assignedToId: session.user.id } })
    if (count === 0) return NextResponse.json({ error: 'Another sales rep just took this chat' }, { status: 409 })
    // Chat owner = lead owner — an unowned lead goes to whoever claimed its chat.
    if (conversation.leadId) await setLeadOwner(db, conversation.leadId, session.user.id, 'CLAIM', true).catch(() => {})
  }

  let replyToMid: string | null = null
  if (replyToId) {
    const quoted = await db.instagramMessage.findFirst({ where: { id: replyToId, conversationId: id } })
    if (!quoted) return NextResponse.json({ error: 'Message being replied to was not found' }, { status: 400 })
    // Extra attachment rows carry "<mid>#<n>" — Meta only knows the plain mid.
    replyToMid = quoted.providerMessageId?.split('#')[0] ?? null
  }

  // Independent writes — run together, every round-trip here is time the rep waits on "Send".
  const [message, , commentNotice] = await Promise.all([db.instagramMessage.create({
    data: {
      conversationId: id,
      direction: 'OUT',
      body: text ?? null,
      mediaUrl: mediaUrl || null,
      mediaType: mediaType || null,
      replyToId: replyToId || null,
      status: 'PENDING',
      sentByUserId: session.user.id,
      sentByName: session.user.name ?? session.user.email ?? 'Admin',
    },
    include: { replyTo: { select: { id: true, body: true, direction: true, mediaType: true } } },
  }), db.instagramConversation.update({
    where: { id },
    data: { lastMessageAt: new Date(), lastMessagePreview: text ?? (mediaUrl ? '📎 Attachment' : '') },
  }),
  // Chat Facebook opened from a post comment → its comment id, for a Private Reply if Meta
  // refuses the normal send (src/lib/meta-comment-chat.ts).
  conversation.platform === 'MESSENGER'
    ? db.instagramMessage.findFirst({
      where: { conversationId: id, direction: 'IN', body: { startsWith: COMMENT_CHAT_NOTICE_PREFIX } },
      orderBy: { createdAt: 'desc' }, select: { body: true },
    })
    : null,
  ])
  const tenantId = (session.user as { tenantId?: string }).tenantId
  const result = tenantId
    ? await sendMetaDm(tenantId, { ...conversation, lastInboundAt }, { text, mediaUrl, mediaType, replyToMid }, commentIdsFromNotice(commentNotice?.body))
    : { ok: false, error: 'No tenant on session' }

  // The webhook echo may have already filled in providerMessageId — setting it again is a no-op.
  const updated = await db.instagramMessage.update({
    where: { id: message.id },
    data: result.ok
      ? { status: 'SENT', providerMessageId: result.providerMessageId }
      : { status: 'FAILED', errorMessage: result.error ?? 'Send failed' },
    include: { replyTo: { select: { id: true, body: true, direction: true, mediaType: true } } },
  })

  // Sales Pipeline: New Enquiry → Initial Message Sent → Follow-ups (src/lib/lead-stage-auto.ts) —
  // bookkeeping the rep doesn't need to wait for. Other open screens refresh once it's done.
  if (result.ok && conversation.leadId) {
    recordLeadOutbound(db, conversation.leadId, session.user.id)
      .catch(e => console.error('[instagram] lead outbound stage failed', e))
      .finally(() => emitTenantEvent(tenantId, 'chat'))
  } else {
    emitTenantEvent(tenantId, 'chat')
  }

  return NextResponse.json({ message: updated, providerError: result.ok ? undefined : result.error })
}
