import { NextRequest, NextResponse } from 'next/server'
import { chatRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { sendEmailInboxReply, emailConversationScope } from '@/lib/email-inbox'
import { smtpCredentialsForUser } from '@/lib/zoho-smtp'
import { readCcBcc } from '@/lib/email-list'
import { normalizeEmailSignature } from '@/lib/email-signature'
import { sanitizeEmailHtml, emailHtmlToText } from '@/lib/email-html'
import { findOpenLeadIdByEmail, recordLeadOutbound } from '@/lib/lead-stage-auto'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const db = await getDb(session)
  // `?unread=1` — just the unread rows' counts, for the sidebar badge (refetched on every
  // realtime 'chat' event, so it shouldn't drag the whole list along).
  if (req.nextUrl.searchParams.get('unread')) {
    return NextResponse.json(await db.emailInboxConversation.findMany({ where: { AND: [emailConversationScope(role, session.user.id), { unreadCount: { gt: 0 }, trashedAt: null }] }, select: { id: true, unreadCount: true } }))
  }
  const conversations = await db.emailInboxConversation.findMany({
    where: emailConversationScope(role, session.user.id),
    orderBy: { lastMessageAt: 'desc' },
    include: {
      assignedTo: { select: { id: true, name: true } },
      // Gmail-style row: "Name, me 3" + the newest message's attachment chips
      _count: { select: { messages: true } },
      messages: { where: { attachmentUrls: { isEmpty: false } }, orderBy: { createdAt: 'desc' }, take: 1, select: { attachmentUrls: true } },
    },
  })
  // Which threads have mail each way: Inbox = the contact has written (a thread we started stays
  // in Sent only until they reply), Sent = we've written.
  const directions = await db.emailInboxMessage.groupBy({
    by: ['conversationId', 'direction'],
    where: { conversationId: { in: conversations.map(c => c.id) } },
  })
  const repliedIds = new Set(directions.filter(r => r.direction === 'OUT').map(r => r.conversationId))
  const inboundIds = new Set(directions.filter(r => r.direction === 'IN').map(r => r.conversationId))
  return NextResponse.json(conversations.map(({ _count, messages, ...c }) => ({
    ...c,
    messageCount: _count.messages,
    hasReply: repliedIds.has(c.id),
    hasInbound: inboundIds.has(c.id),
    attachmentUrls: messages[0]?.attachmentUrls ?? [],
  })))
}

// Starts (or continues) a thread with someone who hasn't necessarily emailed in yet — used by
// Leads' "Follow up by Email". Threads are per (contact, rep): the sender's own thread with this
// address is reused (subject switched to this new one), another rep's thread is never touched.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { to: rawTo, name, subject: rawSubject, body: rawBody, html: rawHtml, attachmentUrls, draftId, cc: rawCc, bcc: rawBcc } = await req.json()
  // Forward re-sends the original's files; only our own uploaded (http) URLs are accepted
  const attachments: string[] = Array.isArray(attachmentUrls) ? attachmentUrls.filter((u: unknown) => typeof u === 'string' && /^https?:\/\//.test(u)).slice(0, 20) : []
  const to = String(rawTo ?? '').trim()
  const subject = String(rawSubject ?? '').trim()
  // Rich-text composer sends `html`; the plain-text body is derived from it
  const html = typeof rawHtml === 'string' ? sanitizeEmailHtml(rawHtml) : ''
  const text = html ? emailHtmlToText(html) : String(rawBody ?? '').trim()
  const bodyHtml = html && text ? html : null
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return NextResponse.json({ error: 'A valid email address is required' }, { status: 400 })
  if (!subject) return NextResponse.json({ error: 'Subject is required' }, { status: 400 })
  if (!text) return NextResponse.json({ error: 'Message is required' }, { status: 400 })
  const extra = readCcBcc(rawCc, rawBcc, to)
  if ('error' in extra) return NextResponse.json({ error: extra.error }, { status: 400 })

  const db = await getDb(session)
  const existing = await db.emailInboxConversation.findFirst({ where: { fromEmail: to, assignedToId: session.user.id }, select: { id: true } })
  const conversation = existing
    ? await db.emailInboxConversation.update({ where: { id: existing.id }, data: { subject, lastMessageAt: new Date(), lastMessagePreview: text, trashedAt: null } })
    : await db.emailInboxConversation.create({
        data: { fromEmail: to, fromName: name?.trim() || null, subject, lastMessageAt: new Date(), lastMessagePreview: text, assignedToId: session.user.id },
      })

  // Sent from a saved draft (Chat › Email › Drafts) — the draft is done with
  if (typeof draftId === 'string' && draftId) await db.emailDraft.deleteMany({ where: { id: draftId, userId: session.user.id } }).catch(() => {})

  const message = await db.emailInboxMessage.create({
    data: {
      conversationId: conversation.id,
      direction: 'OUT',
      body: text,
      bodyHtml,
      attachmentUrls: attachments,
      cc: extra.cc,
      bcc: extra.bcc,
      status: 'PENDING',
      sentByUserId: session.user.id,
      sentByName: session.user.name ?? session.user.email ?? 'Admin',
    },
  })

  const tenantId = (session.user as { tenantId?: string }).tenantId
  const me = await db.user.findUnique({ where: { id: session.user.id }, select: { emailSignature: true, emailSendAs: true, emailSmtpUser: true, emailSmtpPassword: true } })
  const signature = normalizeEmailSignature(me?.emailSignature)
  const smtp = await smtpCredentialsForUser(tenantId, me)
  const result = tenantId
    ? await sendEmailInboxReply(tenantId, to, subject, text, { sender: { name: session.user.name, email: me?.emailSendAs || session.user.email }, signature, html: bodyHtml, attachmentUrls: attachments, smtp, cc: extra.cc, bcc: extra.bcc })
    : { ok: false, error: 'No tenant on session' }

  await db.emailInboxMessage.update({
    where: { id: message.id },
    data: result.ok ? { status: 'SENT', providerMessageId: result.providerMessageId, signatureHtml: result.signatureHtml ?? null } : { status: 'FAILED' },
  })

  // Sales Pipeline: New Enquiry → Initial Message Sent → Follow-ups (src/lib/lead-stage-auto.ts)
  if (result.ok) {
    const pipelineLeadId = await findOpenLeadIdByEmail(db, to).catch(() => null)
    if (pipelineLeadId) await recordLeadOutbound(db, pipelineLeadId, session.user.id).catch(e => console.error('[email-inbox] lead outbound stage failed', e))
  }

  // Delivered, but via Resend because the rep's Zoho mailbox failed — tell them so they fix it.
  const smtpWarning = result.ok && 'smtpError' in result ? result.smtpError : undefined
  return NextResponse.json({ conversationId: conversation.id, providerError: result.ok ? undefined : result.error, smtpWarning })
}
