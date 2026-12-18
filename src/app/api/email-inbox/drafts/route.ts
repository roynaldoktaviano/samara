import { NextRequest, NextResponse } from 'next/server'
import { chatInboxRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { emailConversationScope } from '@/lib/email-inbox'
import { sanitizeEmailHtml, emailHtmlToText } from '@/lib/email-html'

// Chat › Email drafts — always the signed-in user's own (an admin doesn't see a rep's drafts).
// Reply drafts (conversationId) are one per user + thread; new-message / forward drafts carry
// their own To / Subject. The composer auto-saves here; sending deletes the draft.

async function auth() {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return null
  return { session, role, userId: session.user.id }
}

export async function GET() {
  const a = await auth()
  if (!a) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(a.session)
  const drafts = await db.emailDraft.findMany({
    where: { userId: a.userId },
    orderBy: { updatedAt: 'desc' },
    include: { conversation: { select: { id: true, subject: true, fromEmail: true, fromName: true, unreadCount: true, assignedToId: true } } },
  })
  return NextResponse.json(drafts)
}

const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '') || null

// Save (create or update). { id } updates that draft; { conversationId } without id upserts the
// user's reply draft on that thread; neither creates a new-message draft. Returns { id }.
export async function POST(req: NextRequest) {
  const a = await auth()
  if (!a) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid body' }, { status: 400 })

  const db = await getDb(a.session)
  const html = typeof body.html === 'string' ? sanitizeEmailHtml(body.html) : ''
  const text = html ? emailHtmlToText(html) : ''
  const attachmentUrls: string[] = Array.isArray(body.attachmentUrls)
    ? body.attachmentUrls.filter((u: unknown) => typeof u === 'string' && /^https?:\/\//.test(u)).slice(0, 20)
    : []
  const content = {
    bodyHtml: text ? html : null,
    bodyText: text || null,
    attachmentUrls,
  }

  if (typeof body.id === 'string' && body.id) {
    const existing = await db.emailDraft.findFirst({ where: { id: body.id, userId: a.userId }, select: { id: true, conversationId: true } })
    if (existing) {
      await db.emailDraft.update({
        where: { id: existing.id },
        data: existing.conversationId ? content : { ...content, toEmail: clip(body.to, 320), toName: clip(body.name, 200), subject: clip(body.subject, 500) },
      })
      return NextResponse.json({ id: existing.id })
    }
    // Sent / discarded in another tab meanwhile — fall through and save it as a fresh draft
  }

  if (typeof body.conversationId === 'string' && body.conversationId) {
    const conversation = await db.emailInboxConversation.findFirst({
      where: { id: body.conversationId, ...emailConversationScope(a.role, a.userId) }, select: { id: true },
    })
    if (!conversation) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const draft = await db.emailDraft.upsert({
      where: { userId_conversationId: { userId: a.userId, conversationId: conversation.id } },
      create: { ...content, userId: a.userId, conversationId: conversation.id },
      update: content,
      select: { id: true },
    })
    return NextResponse.json({ id: draft.id })
  }

  const draft = await db.emailDraft.create({
    data: { ...content, userId: a.userId, toEmail: clip(body.to, 320), toName: clip(body.name, 200), subject: clip(body.subject, 500) },
    select: { id: true },
  })
  return NextResponse.json({ id: draft.id })
}
