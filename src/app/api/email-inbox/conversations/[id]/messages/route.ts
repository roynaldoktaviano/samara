import { NextRequest, NextResponse } from 'next/server'
import { chatInboxRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { sendEmailInboxReply, emailConversationScope } from '@/lib/email-inbox'
import { smtpCredentialsForUser } from '@/lib/zoho-smtp'
import { readCcBcc } from '@/lib/email-list'
import { normalizeEmailSignature } from '@/lib/email-signature'
import { sanitizeEmailHtml, emailHtmlToText } from '@/lib/email-html'
import { findOpenLeadIdByEmail, recordLeadOutbound } from '@/lib/lead-stage-auto'

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const { body: rawText, html: rawHtml, attachmentUrls, cc: rawCc, bcc: rawBcc } = await req.json()
  // Rich-text composer sends `html`; the plain-text body is derived from it
  const html = typeof rawHtml === 'string' ? sanitizeEmailHtml(rawHtml) : ''
  const text: string | undefined = (html ? emailHtmlToText(html) : rawText?.trim()) || undefined
  const bodyHtml = html && text ? html : null
  const attachments: string[] = Array.isArray(attachmentUrls) ? attachmentUrls : []
  if (!text && attachments.length === 0) return NextResponse.json({ error: 'Message or attachment is required' }, { status: 400 })

  const db = await getDb(session)
  const conversation = await db.emailInboxConversation.findFirst({ where: { id, ...emailConversationScope(role, session.user.id) } })
  if (!conversation) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const extra = readCcBcc(rawCc, rawBcc, conversation.fromEmail)
  if ('error' in extra) return NextResponse.json({ error: extra.error }, { status: 400 })

  // The reply is going out — its saved draft on this thread is done with
  await db.emailDraft.deleteMany({ where: { userId: session.user.id, conversationId: id } }).catch(() => {})

  const message = await db.emailInboxMessage.create({
    data: {
      conversationId: id,
      direction: 'OUT',
      body: text ?? null,
      bodyHtml,
      attachmentUrls: attachments,
      cc: extra.cc,
      bcc: extra.bcc,
      status: 'PENDING',
      openCount: 0,
      sentByUserId: session.user.id,
      sentByName: session.user.name ?? session.user.email ?? 'Admin',
    },
  })
  // Replying to an unassigned thread claims it — unless the replier already has their own thread
  // with this sender (one thread per sender+rep), then it stays unassigned.
  const claim = !conversation.assignedToId
    && !(await db.emailInboxConversation.findFirst({ where: { fromEmail: conversation.fromEmail, assignedToId: session.user.id }, select: { id: true } }))
  await db.emailInboxConversation.update({
    where: { id },
    data: { lastMessageAt: new Date(), lastMessagePreview: text ?? '📎 Attachment', trashedAt: null, ...(claim ? { assignedToId: session.user.id } : {}) },
  })

  const lastInbound = await db.emailInboxMessage.findFirst({
    where: { conversationId: id, direction: 'IN', internetMessageId: { not: null } },
    orderBy: { createdAt: 'desc' },
    select: { internetMessageId: true },
  })
  const subject = /^re:/i.test(conversation.subject) ? conversation.subject : `Re: ${conversation.subject}`

  const tenantId = (session.user as { tenantId?: string }).tenantId
  const me = await db.user.findUnique({ where: { id: session.user.id }, select: { emailSignature: true, emailSendAs: true, emailSmtpUser: true, emailSmtpPassword: true } })
  const signature = normalizeEmailSignature(me?.emailSignature)
  const smtp = await smtpCredentialsForUser(tenantId, me)
  const result = tenantId
    ? await sendEmailInboxReply(tenantId, conversation.fromEmail, subject, text ?? '', {
        attachmentUrls: attachments,
        inReplyTo: lastInbound?.internetMessageId,
        sender: { name: session.user.name, email: me?.emailSendAs || session.user.email },
        signature,
        html: bodyHtml,
        smtp,
        cc: extra.cc,
        bcc: extra.bcc,
        trackingId: message.id,
      })
    : { ok: false, error: 'No tenant on session' }

  const updated = await db.emailInboxMessage.update({
    where: { id: message.id },
    data: result.ok ? { status: 'SENT', providerMessageId: result.providerMessageId, signatureHtml: result.signatureHtml ?? null } : { status: 'FAILED' },
  })

  // Sales Pipeline: New Enquiry → Initial Message Sent → Follow-ups (src/lib/lead-stage-auto.ts)
  if (result.ok) {
    const pipelineLeadId = await findOpenLeadIdByEmail(db, conversation.fromEmail).catch(() => null)
    if (pipelineLeadId) await recordLeadOutbound(db, pipelineLeadId, session.user.id).catch(e => console.error('[email-inbox] lead outbound stage failed', e))
  }

  // Delivered, but via Resend because the rep's Zoho mailbox failed — tell them so they fix it.
  const smtpWarning = result.ok && 'smtpError' in result ? result.smtpError : undefined
  const linkedFiles = result.ok && 'linkedFiles' in result ? result.linkedFiles : undefined
  return NextResponse.json({ message: updated, providerError: result.ok ? undefined : result.error, smtpWarning, linkedFiles })
}
