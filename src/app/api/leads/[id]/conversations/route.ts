import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { requireRole } from '@/lib/auth-guard'
import { canAccessLead, isOwnLeadsOnly } from '@/lib/lead-access'
import { htmlToText } from '@/lib/resend-mailer'

// Read-only copy of every conversation with one lead — WhatsApp, Instagram / Messenger, email and
// the Freshchat history not yet mirrored into an ERP chat — for the Sales Pipeline lead popup.
// Replying stays in Chat / Email (each thread carries the id to open it there).

const PER_THREAD = 200

export type ConversationKind = 'WHATSAPP' | 'INSTAGRAM' | 'MESSENGER' | 'EMAIL' | 'FRESHCHAT'
export interface ConversationMessage {
  id: string
  dir: 'in' | 'out'
  text: string | null
  at: string
  by: string | null
  subject?: string | null
  media?: { url: string | null; type: string | null }[]
}
export interface ConversationThread {
  kind: ConversationKind
  id: string
  brand: string | null
  title: string
  lastMessageAt: string | null
  total: number
  // Where "Open in Chat" goes — null for Freshchat history (read-only archive)
  open: { type: 'whatsapp' | 'meta' | 'email'; id: string } | null
  messages: ConversationMessage[]
}

// Drops the quoted earlier mail under a reply ("On … wrote:", "-----Original Message-----", "> …")
function stripQuotedReply(text: string): string {
  const cut = [
    /\n[ \t]*On [^\n]{0,300}(\n[^\n]{0,200})?wrote:[ \t]*\n/i,
    /\n[ \t]*-{2,}[ \t]*Original Message[ \t]*-{2,}/i,
    /\n[ \t]*From:[^\n]*\n[ \t]*(Sent|Date):[^\n]*\n/i,
    /\n_{10,}\n/,
  ].map(re => text.search(re)).filter(i => i > 0)
  const body = cut.length ? text.slice(0, Math.min(...cut)) : text
  return body.split('\n').filter(l => !/^\s*>/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null)
// Newest PER_THREAD, shown oldest → newest
const lastN = <T,>(rows: T[]) => rows.reverse()

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'SALES', 'MARKETING'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const { id } = await params
  const role = (auth.session.user as { role?: string }).role
  const userId = auth.session.user.id
  if (!(await canAccessLead(db, role, userId, id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const lead = await db.lead.findUnique({ where: { id }, select: { email: true } })
  const email = lead?.email?.trim()
  const msgOrder = { orderBy: { createdAt: 'desc' as const }, take: PER_THREAD }

  const [wa, meta, mail, fc] = await Promise.all([
    db.whatsappConversation.findMany({
      where: { leadId: id },
      orderBy: { lastMessageAt: 'desc' },
      select: {
        id: true, brand: true, phone: true, contactName: true, lastMessageAt: true, _count: { select: { messages: true } },
        messages: { ...msgOrder, select: { id: true, direction: true, body: true, mediaUrl: true, mediaType: true, templateName: true, sentByName: true, createdAt: true } },
      },
    }),
    db.instagramConversation.findMany({
      where: { leadId: id },
      orderBy: { lastMessageAt: 'desc' },
      select: {
        id: true, platform: true, brand: true, igUsername: true, displayName: true, lastMessageAt: true, _count: { select: { messages: true } },
        messages: { ...msgOrder, select: { id: true, direction: true, body: true, mediaUrl: true, mediaType: true, sentByName: true, createdAt: true } },
      },
    }),
    // Email threads are per rep (one per sender address + rep) — sales see only their own
    db.emailInboxConversation.findMany({
      where: email ? {
        fromEmail: { equals: email, mode: 'insensitive' }, trashedAt: null,
        ...(isOwnLeadsOnly(role) ? { assignedToId: userId } : {}),
      } : { id: { in: [] } },
      orderBy: { lastMessageAt: 'desc' },
      select: {
        id: true, fromEmail: true, subject: true, lastMessageAt: true, assignedTo: { select: { name: true } }, _count: { select: { messages: true } },
        messages: { ...msgOrder, select: { id: true, direction: true, body: true, bodyHtml: true, attachmentUrls: true, sentByName: true, createdAt: true } },
      },
    }),
    // Freshchat history — only conversations not already copied into an ERP chat (else it shows twice)
    db.freshchatConversation.findMany({
      where: { leadId: id, erpThreadId: null },
      orderBy: { lastMessageAt: 'desc' },
      select: {
        id: true, channelSource: true, brand: true, userName: true, lastMessageAt: true,
        messages: {
          where: { messageType: { notIn: ['private', 'system'] }, actorType: { in: ['user', 'agent', 'bot'] } },
          orderBy: { createdAt: 'desc' }, take: PER_THREAD,
          select: { id: true, actorType: true, actorName: true, text: true, attachments: true, createdAt: true },
        },
        _count: { select: { messages: true } },
      },
    }),
  ])

  const threads: ConversationThread[] = [
    ...wa.map(c => ({
      kind: 'WHATSAPP' as const, id: c.id, brand: c.brand, title: c.contactName || `+${c.phone}`,
      lastMessageAt: iso(c.lastMessageAt), total: c._count.messages, open: { type: 'whatsapp' as const, id: c.id },
      messages: lastN(c.messages).map(m => ({
        id: m.id, dir: m.direction === 'IN' ? 'in' as const : 'out' as const,
        text: m.body ?? (m.templateName ? `[Template: ${m.templateName}]` : null),
        at: m.createdAt.toISOString(), by: m.sentByName,
        media: m.mediaUrl ? [{ url: m.mediaUrl, type: m.mediaType }] : undefined,
      })),
    })),
    ...meta.map(c => ({
      kind: c.platform === 'MESSENGER' ? 'MESSENGER' as const : 'INSTAGRAM' as const, id: c.id, brand: c.brand,
      title: c.displayName || (c.igUsername ? `@${c.igUsername}` : 'Conversation'),
      lastMessageAt: iso(c.lastMessageAt), total: c._count.messages, open: { type: 'meta' as const, id: c.id },
      messages: lastN(c.messages).map(m => ({
        id: m.id, dir: m.direction === 'IN' ? 'in' as const : 'out' as const, text: m.body,
        at: m.createdAt.toISOString(), by: m.sentByName,
        media: m.mediaUrl ? [{ url: m.mediaUrl, type: m.mediaType }] : undefined,
      })),
    })),
    ...mail.map(c => ({
      kind: 'EMAIL' as const, id: c.id, brand: null,
      title: `${c.subject || '(no subject)'}${c.assignedTo?.name && !isOwnLeadsOnly(role) ? ` · ${c.assignedTo.name}` : ''}`,
      lastMessageAt: iso(c.lastMessageAt), total: c._count.messages, open: { type: 'email' as const, id: c.id },
      messages: lastN(c.messages).map(m => ({
        id: m.id, dir: m.direction === 'IN' ? 'in' as const : 'out' as const,
        text: stripQuotedReply(m.body?.trim() || (m.bodyHtml ? htmlToText(m.bodyHtml) : '')) || null,
        at: m.createdAt.toISOString(), by: m.direction === 'IN' ? c.fromEmail : m.sentByName,
        media: m.attachmentUrls.length ? m.attachmentUrls.map(url => ({ url, type: null })) : undefined,
      })),
    })),
    ...fc.map(c => ({
      kind: 'FRESHCHAT' as const, id: c.id, brand: c.brand,
      title: `Freshchat ${c.channelSource === 'WHATSAPP' ? 'WhatsApp' : c.channelSource === 'INSTA' ? 'Instagram' : c.channelSource === 'FB_NATIVE' ? 'Messenger' : 'web chat'} history`,
      lastMessageAt: iso(c.lastMessageAt), total: c._count.messages, open: null,
      messages: lastN(c.messages).map(m => {
        const files = Array.isArray(m.attachments) ? m.attachments as { kind?: string; url?: string; storedUrl?: string }[] : []
        return {
          id: m.id, dir: m.actorType === 'user' ? 'in' as const : 'out' as const, text: m.text,
          at: m.createdAt.toISOString(), by: m.actorType === 'user' ? null : m.actorName,
          media: files.length ? files.map(f => ({ url: f.storedUrl ?? f.url ?? null, type: f.kind ?? null })) : undefined,
        }
      }),
    })),
  ].sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''))

  return NextResponse.json({ threads, perThread: PER_THREAD })
}
