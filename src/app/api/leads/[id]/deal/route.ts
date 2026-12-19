import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { WhatsappBrand } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { leadOwnerScope } from '@/lib/lead-access'
import { chatRole, roleMatches } from '@/lib/role-utils'
import { createDealFromLead } from '@/lib/deal-chat'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { recordLeadOwner } from '@/lib/whatsapp-lead'
import { WHATSAPP_BRANDS } from '@/lib/whatsapp-brands'

// "Create deal" in the chat lead panel: opens a deal for this lead from the lead's own data (trip
// type, yacht, dates, pax, amount) — used for chats that don't open one by themselves, e.g. a guest
// who WhatsApps the number directly (src/lib/deal-chat.ts). Body: { channel: 'whatsapp' | 'instagram' | 'email',
// conversationId } — the chat decides the brand and the deal's channel.
// "New deal" (chat panel / Sales Pipeline, after the earlier deal closed) also sends `trip`: the new
// trip's details, typed fresh so nothing from the closed deal carries over — written onto the lead
// first (the deal is made from the lead), with the old trip amount cleared. Without a chat, `brand`
// picks the deal's brand (the closed deal's, from the pipeline).
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const role = chatRole((session.user as { role?: string }).role)
  if (!roleMatches(role, ['ADMIN', 'SALES'])) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const db = await getDb(session)
  try {
    const { id } = await params
    const lead = await db.lead.findFirst({ where: { id, deletedAt: null, ...leadOwnerScope(role, session.user.id) }, select: { id: true, name: true } })
    if (!lead) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const body = await request.json().catch(() => ({})) as {
      channel?: string; conversationId?: string; brand?: string
      trip?: { tripType?: string; productInterest?: string; destinationId?: string; travelStartDate?: string; travelEndDate?: string; guestCount?: string | number; guestName?: string; agentBooking?: boolean }
    }
    let brand: WhatsappBrand = (WHATSAPP_BRANDS as readonly string[]).includes(body.brand ?? '') ? body.brand as WhatsappBrand : 'SAMARA'
    let channel: 'WHATSAPP' | 'INSTAGRAM' | 'MESSENGER' | 'EMAIL' | 'MANUAL' = 'MANUAL'
    let whatsappConversationId: string | null = null
    if (body.channel === 'whatsapp' && body.conversationId) {
      const conv = await db.whatsappConversation.findFirst({ where: { id: body.conversationId, leadId: id }, select: { id: true, brand: true } })
      if (!conv) return NextResponse.json({ error: 'Chat not linked to this lead' }, { status: 400 })
      brand = conv.brand ?? 'SAMARA'
      channel = 'WHATSAPP'
      whatsappConversationId = conv.id
    } else if (body.channel === 'instagram' && body.conversationId) {
      const conv = await db.instagramConversation.findFirst({ where: { id: body.conversationId, leadId: id }, select: { brand: true, platform: true } })
      if (!conv) return NextResponse.json({ error: 'Chat not linked to this lead' }, { status: 400 })
      brand = conv.brand ?? 'SAMARA'
      channel = conv.platform === 'MESSENGER' ? 'MESSENGER' : 'INSTAGRAM'
    } else if (body.channel === 'email' && body.conversationId) {
      // Email threads link their Lead by the sender's address (src/lib/email-inbox-lead.ts).
      const conv = await db.emailInboxConversation.findUnique({ where: { id: body.conversationId }, select: { fromEmail: true, assignedToId: true } })
      const linked = conv && await db.lead.findFirst({ where: { id, email: { equals: conv.fromEmail, mode: 'insensitive' } }, select: { ownerId: true } })
      if (!linked) return NextResponse.json({ error: 'Email not linked to this lead' }, { status: 400 })
      channel = 'EMAIL'
      // Email isn't round-robined: an ownerless lead takes the thread's owner (the rep the guest
      // wrote to) so the deal maker gives the deal to that rep, not the next one in a pool.
      if (!linked.ownerId && conv.assignedToId) await recordLeadOwner(db, id, conv.assignedToId, 'AUTO_DISTRIBUTION')
    }

    if (body.trip) {
      const t = body.trip
      if (t.tripType !== 'PRIVATE_CHARTER' && t.tripType !== 'OPEN_TRIP') return NextResponse.json({ error: 'Pick the trip type — Private Charter or Open Trip' }, { status: 400 })
      const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v) : null)
      const start = day(t.travelStartDate), end = day(t.travelEndDate)
      if (start && end && end < start) return NextResponse.json({ error: 'Travel end date cannot be before the start date' }, { status: 400 })
      const pax = Number(t.guestCount)
      const destinationId = typeof t.destinationId === 'string' && t.destinationId
        ? (await db.destination.findUnique({ where: { id: t.destinationId }, select: { id: true } }))?.id ?? null
        : null
      await db.lead.update({
        where: { id },
        data: {
          tripType: t.tripType,
          productInterest: typeof t.productInterest === 'string' && t.productInterest.trim() ? t.productInterest.trim() : null,
          destinationId,
          travelStartDate: start, travelEndDate: end,
          guestCount: Number.isInteger(pax) && pax > 0 ? pax : null,
          // The closed deal's agreed price must not become the new deal's
          tripAmount: null, tripAmountCurrency: null,
        },
      })
    }

    // "Deal for another guest": an agent enquiring for a client — the deal is that guest's, not the agent's.
    const guestName = typeof body.trip?.guestName === 'string' ? body.trip.guestName.trim().slice(0, 200) || null : null
    // A typed-in trip = "New deal" by hand → always a new deal, next to any open one (one person, many deals)
    const r = await createDealFromLead(db, {
      leadId: id, brand, channel, whatsappConversationId, actingUserId: session.user.id, guestName, agentBooking: body.trip?.agentBooking === true,
      forceNew: !!body.trip, fallbackOwnerId: role === 'SALES' ? session.user.id : null,
    })
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })

    if (r.created) {
      logActivity({
        userId: session.user.id,
        userName: session.user.name ?? session.user.email ?? 'Unknown',
        userRole: role,
        action: 'CREATE', entity: 'Lead', entityId: id,
        detail: `${body.trip ? 'New deal by hand' : 'Create deal from chat'} (${lead.name}${guestName ? ` for guest ${guestName}` : ''})`,
      }, db).catch(() => {})
      emitTenantEvent(session.user.tenantId, 'chat')
    }
    return NextResponse.json({ dealId: r.dealId, created: r.created })
  } catch (error) {
    console.error('Error creating deal from lead:', error)
    return NextResponse.json({ error: 'Failed to create deal' }, { status: 500 })
  }
}
