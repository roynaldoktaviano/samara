import { NextRequest, NextResponse } from 'next/server'
import { chatInboxRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { WHATSAPP_BRANDS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { instagramConversationScope, salesConversationScope } from '@/lib/whatsapp-distribution'
import { emailConversationScope } from '@/lib/email-inbox'
import { chatDisplayName } from '@/lib/chat-display-name'
import type { MetaDmPlatform } from '@prisma/client'

export type ChatChannel = 'whatsapp' | 'instagram' | 'email'

export interface UnifiedInboxItem {
  id: string
  channel: ChatChannel
  name: string
  avatarUrl: string | null
  preview: string | null
  lastMessageAt: string
  unreadCount: number
  // WhatsApp/Instagram/Email — who this chat is assigned to (see src/lib/whatsapp-distribution.ts).
  assignedToId?: string | null
  assignedToName?: string | null
  // WhatsApp / Meta DM — which brand's number or Page/IG account this chat came in on
  // (see src/lib/whatsapp-brands.ts).
  brand?: WhatsappBrand | null
  // 'instagram' channel only — Instagram Direct vs Facebook Messenger (see src/lib/meta-dm.ts).
  metaPlatform?: MetaDmPlatform
  // WhatsApp only — set while the customer's latest message hasn't been answered yet
  // (lastInboundAt later than lastOutboundAt): when they started waiting.
  waitingSince?: string | null
}

// 'spam' = WhatsApp chats marked Spam — hidden from every other view (the WhatsApp "trash")
export type InboxView = 'all' | 'unread' | 'waiting' | 'spam'
export const CHAT_PLATFORMS = ['whatsapp', 'instagram', 'messenger'] as const
export type ChatPlatform = typeof CHAT_PLATFORMS[number]

// Newest N per channel — the list is re-fetched on every realtime 'chat' event, so it stays
// bounded; anything older is reached through the search box (filtered server-side).
const PER_CHANNEL_LIMIT = 150
const isWaiting = (c: { lastInboundAt: Date | null; lastOutboundAt: Date | null }) =>
  !!c.lastInboundAt && (!c.lastOutboundAt || c.lastInboundAt > c.lastOutboundAt)

// Merges the three channels' separate conversation lists (WhatsApp/Instagram/Email each
// stay their own model — see prisma/schema.prisma) into one recency-sorted list for the
// "All Chats" inbox view. Read-only summary; replying still happens in the per-channel
// screen once you click through (see UnifiedInbox's onOpenConversation).
//
// Query params (all optional): q (name/number/email/last message), brand (WhatsApp brand —
// hides Email and other brands' Instagram/Messenger DMs), assignee (ADMIN: 'unassigned' or a
// user id), view ('unread' | 'waiting' — waiting is WhatsApp-only, the only channel that
// tracks reply timestamps), platform ('whatsapp' | 'instagram' | 'messenger' — hides Email
// and the other platforms).
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const sp = request.nextUrl.searchParams
  const q = sp.get('q')?.trim() || ''
  const brand = WHATSAPP_BRANDS.find(b => b === sp.get('brand')) ?? null
  const assignee = role === 'ADMIN' ? sp.get('assignee') || null : null
  const view = (['unread', 'waiting', 'spam'] as const).find(v => v === sp.get('view')) ?? 'all'
  const platform = CHAT_PLATFORMS.find(p => p === sp.get('platform')) ?? null
  const contains = (field: string) => ({ [field]: { contains: q, mode: 'insensitive' as const } })
  const assigneeWhere = assignee === 'unassigned' ? { assignedToId: null } : assignee ? { assignedToId: assignee } : {}
  const unreadWhere = view === 'unread' ? { unreadCount: { gt: 0 } } : {}
  // Email has no brand, and Instagram/Email have no reply timestamps — skip them for those filters.
  // Spam is WhatsApp-only (email spam lives in the email Trash)
  const otherChannels = !brand && !platform && view !== 'waiting' && view !== 'spam'
  const metaDmChannel = view !== 'waiting' && view !== 'spam' && platform !== 'whatsapp'
  const whatsappChannel = !platform || platform === 'whatsapp'

  // allSettled so one channel's failure (e.g. a column missing after an un-pushed schema
  // change) doesn't blank the whole inbox — the other channels still show.
  const [waRes, igRes, emailRes] = await Promise.allSettled([
    whatsappChannel ? db.whatsappConversation.findMany({
      where: {
        AND: [
          // SALES: only their own chats (unassigned ones stay with ADMIN).
          salesConversationScope(role, session.user.id),
          brand ? { brand } : {},
          assigneeWhere,
          unreadWhere,
          view === 'spam' ? { category: 'SPAM' as const } : { category: { not: 'SPAM' as const } },
          view === 'waiting' ? { OR: [
            { lastInboundAt: { not: null }, lastOutboundAt: null },
            { lastInboundAt: { gt: db.whatsappConversation.fields.lastOutboundAt } },
          ] } : {},
          q ? { OR: [contains('contactName'), contains('phone'), contains('lastMessagePreview'), { lead: contains('name') }] } : {},
        ],
      },
      orderBy: { lastMessageAt: 'desc' },
      take: PER_CHANNEL_LIMIT,
      include: { assignedTo: { select: { id: true, name: true, email: true } }, lead: { select: { name: true } } },
    }) : Promise.resolve([]),
    metaDmChannel ? db.instagramConversation.findMany({
      where: { AND: [
        instagramConversationScope(role, session.user.id), assigneeWhere, unreadWhere,
        brand ? { brand } : {},
        platform === 'instagram' ? { platform: 'INSTAGRAM' as const } : platform === 'messenger' ? { platform: 'MESSENGER' as const } : {},
        q ? { OR: [contains('displayName'), contains('igUsername'), contains('lastMessagePreview'), { lead: contains('name') }] } : {},
      ] },
      orderBy: { lastMessageAt: 'desc' },
      take: PER_CHANNEL_LIMIT,
      include: { assignedTo: { select: { id: true, name: true, email: true } }, lead: { select: { name: true } } },
    }) : Promise.resolve([]),
    otherChannels ? db.emailInboxConversation.findMany({
      where: { AND: [
        emailConversationScope(role, session.user.id), assigneeWhere, unreadWhere, { trashedAt: null },
        q ? { OR: [contains('fromName'), contains('fromEmail'), contains('subject'), contains('lastMessagePreview')] } : {},
      ] },
      orderBy: { lastMessageAt: 'desc' },
      take: PER_CHANNEL_LIMIT,
      include: { assignedTo: { select: { id: true, name: true, email: true } } },
    }) : Promise.resolve([]),
  ])
  const errors: Record<string, string> = {}
  const settled = <T,>(name: string, r: PromiseSettledResult<T[]>): T[] => {
    if (r.status === 'fulfilled') return r.value
    console.error(`[chat/inbox] ${name} query failed:`, r.reason)
    errors[name] = r.reason instanceof Error ? r.reason.message : String(r.reason)
    return []
  }
  const whatsapp = settled('whatsapp', waRes)
  const instagram = settled('instagram', igRes)
  const email = settled('email', emailRes)
  // ADMIN can open /api/chat/inbox?debug=1 to see why a channel came back empty.
  if (role === 'ADMIN' && request.nextUrl.searchParams.get('debug')) return NextResponse.json({ errors })

  const items: UnifiedInboxItem[] = [
    ...whatsapp.map((c): UnifiedInboxItem => ({
      id: c.id, channel: 'whatsapp', name: chatDisplayName(c.lead?.name, c.contactName || c.phone), avatarUrl: null,
      preview: c.lastMessagePreview, lastMessageAt: c.lastMessageAt.toISOString(), unreadCount: c.unreadCount,
      assignedToId: c.assignedToId, assignedToName: c.assignedTo?.name || c.assignedTo?.email || null,
      brand: c.brand,
      // Admin/owner only — sales don't get the "waiting Xm" badge.
      waitingSince: role === 'ADMIN' && isWaiting(c) ? c.lastInboundAt!.toISOString() : null,
    })),
    ...instagram.map((c): UnifiedInboxItem => ({
      id: c.id, channel: 'instagram', name: chatDisplayName(c.lead?.name, c.displayName || c.igUsername || (c.platform === 'MESSENGER' ? 'Facebook user' : 'Instagram user')), avatarUrl: c.profilePicUrl,
      preview: c.lastMessagePreview, lastMessageAt: c.lastMessageAt.toISOString(), unreadCount: c.unreadCount,
      assignedToId: c.assignedToId, assignedToName: c.assignedTo?.name || c.assignedTo?.email || null,
      brand: c.brand, metaPlatform: c.platform,
    })),
    ...email.map((c): UnifiedInboxItem => ({
      id: c.id, channel: 'email', name: c.fromName || c.fromEmail, avatarUrl: null,
      preview: c.lastMessagePreview ?? c.subject, lastMessageAt: c.lastMessageAt.toISOString(), unreadCount: c.unreadCount,
      assignedToId: c.assignedToId, assignedToName: c.assignedTo?.name || c.assignedTo?.email || null,
    })),
  ]
  items.sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))

  return NextResponse.json(items)
}
