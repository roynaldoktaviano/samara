import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { roleMatches } from '@/lib/role-utils'
import { LEAD_STAGES, type LeadStage } from '@/lib/lead-pipeline'
import { WHATSAPP_BRANDS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { WEBSITE_INQUIRY_WHERE } from '@/lib/lead-origin'
import { dealAccessScope } from '@/lib/deal-stage'

const DAY = 24 * 60 * 60 * 1000
// Board period (`period`): deals made in the last 30 (default) / 90 / 180 days, or all of them.
// Open columns go by when the deal was made, Won / Lost by when it was won / lost.
export const PIPELINE_PERIODS = ['30', '90', '180', 'all'] as const
export type PipelinePeriod = typeof PIPELINE_PERIODS[number]
const parsePeriod = (v: string | null): PipelinePeriod => (PIPELINE_PERIODS.includes(v as PipelinePeriod) ? v as PipelinePeriod : '30')
const PER_COLUMN = 200
// "Load more" raises one column's limit (`limit.<STAGE>`) in steps of PER_COLUMN, up to this
const MAX_PER_COLUMN = 2000

// Won / Lost period: the board period (default), one calendar year, or all history
// (Freshsales Won / Lost back to 2020, Old Pipeline included — src/lib/freshsales-erp-sync.ts).
export type ClosedPeriod = 'recent' | 'all' | `${number}`
const parseClosedPeriod = (v: string | null): ClosedPeriod => (v === 'all' || (v && /^20\d\d$/.test(v)) ? v as ClosedPeriod : 'recent')

export type PipelineChannel = 'website' | 'whatsapp' | 'instagram' | 'manual'
// "ERP only" hides the deals the Freshsales sync imported (channel FRESHSALES). A deal born in the
// ERP stays even when it was later matched to a Freshsales deal (freshsalesDealId set).
export type PipelineSource = 'all' | 'erp'

// Data for the "Sales Pipeline" board — one card per DEAL (src/lib/deal-maker.ts), like the
// Freshsales Deals board: a person with an open Private Charter and an open Open Trip shows twice.
// The brand tab is the deal's brand (parity B1). SALES see the deals they own (or whose lead they
// own); ADMIN sees all and can filter by owner. Also returns the WhatsApp chats still waiting to
// be triaged. Each card is shaped like the old lead card (person fields from its lead, else its
// guest) so the board UI stays the same; `id` is the deal id, `leadId` / `customerId` the person.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ['ADMIN', 'SALES'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const isAdmin = roleMatches(role, ['ADMIN'])

  const sp = req.nextUrl.searchParams
  const brand = WHATSAPP_BRANDS.includes(sp.get('brand') as WhatsappBrand) ? sp.get('brand') as WhatsappBrand : undefined
  const ownerParam = sp.get('ownerId')
  const channel = sp.get('channel') as PipelineChannel | null
  const q = sp.get('q')?.trim()
  const closedPeriod = parseClosedPeriod(sp.get('closed'))
  const period = parsePeriod(sp.get('period'))
  const source: PipelineSource = sp.get('source') === 'erp' ? 'erp' : 'all'
  const limitOf = (stage: LeadStage) => Math.min(MAX_PER_COLUMN, Math.max(PER_COLUMN, Number(sp.get(`limit.${stage}`)) || PER_COLUMN))

  const db = await getDb(session)
  const salesChat: Prisma.WhatsappConversationWhereInput = { category: 'SALES' }

  const filters: Prisma.DealWhereInput[] = [{ deletedAt: null }]
  if (!isAdmin) filters.push(dealAccessScope(role, session.user.id))
  else if (ownerParam === 'unassigned') filters.push({ ownerId: null })
  else if (ownerParam && ownerParam !== 'all') filters.push({ ownerId: ownerParam })
  if (brand) filters.push({ brand })
  if (source === 'erp') filters.push({ OR: [{ channel: null }, { channel: { not: 'FRESHSALES' } }] })
  // Channel = how the person reached us (any of their forms / chats), as before deals existed.
  if (channel === 'website') filters.push({ OR: [{ inquiries: { some: WEBSITE_INQUIRY_WHERE } }, { lead: { inquiries: { some: WEBSITE_INQUIRY_WHERE } } }, { channel: { in: ['WEBSITE_FORM', 'META_FORM'] } }] })
  else if (channel === 'whatsapp') filters.push({ OR: [{ lead: { whatsappConversations: { some: salesChat } } }, { channel: 'WHATSAPP' }] })
  else if (channel === 'instagram') filters.push({ OR: [{ lead: { instagramConversations: { some: {} } } }, { channel: { in: ['INSTAGRAM', 'MESSENGER'] } }] })
  else if (channel === 'manual') filters.push({
    inquiries: { none: WEBSITE_INQUIRY_WHERE },
    channel: { notIn: ['WEBSITE_FORM', 'META_FORM', 'WHATSAPP', 'INSTAGRAM', 'MESSENGER'] },
    OR: [{ leadId: null }, { lead: { inquiries: { none: WEBSITE_INQUIRY_WHERE }, whatsappConversations: { none: salesChat }, instagramConversations: { none: {} } } }],
  })
  if (q) filters.push({ OR: [
    { lead: { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }, { phone: { contains: q } }] } },
    { customer: { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }, { phone: { contains: q } }] } },
    { booking: { bookingCode: { contains: q, mode: 'insensitive' } } },
    { orderId: { contains: q, mode: 'insensitive' } },
    { guestName: { contains: q, mode: 'insensitive' } },
    { customName: { contains: q, mode: 'insensitive' } },
  ] })

  const now = Date.now()
  const since = period === 'all' ? null : new Date(now - Number(period) * DAY)
  const stageWindow = (stage: LeadStage): Prisma.DealWhereInput => {
    if (stage === 'CLOSED_WON' || stage === 'CLOSED_LOST') {
      if (closedPeriod === 'all') return {}
      if (closedPeriod === 'recent') return since ? { stageUpdatedAt: { gte: since } } : {}
      const y = Number(closedPeriod)
      return { stageUpdatedAt: { gte: new Date(Date.UTC(y, 0, 1)), lt: new Date(Date.UTC(y + 1, 0, 1)) } }
    }
    return since ? { createdAt: { gte: since } } : {}
  }

  const select = {
    id: true, orderId: true, freshsalesDealId: true, brand: true, channel: true, leadId: true, customerId: true,
    stage: true, stageUpdatedAt: true, tripType: true, productInterest: true, amount: true, currency: true, lostReason: true, paymentStatus: true,
    stageChanges: { orderBy: { changedAt: 'asc' as const }, take: 30, select: { id: true, fromStage: true, toStage: true, changedAt: true, source: true } },
    travelStartDate: true, travelEndDate: true, guestCount: true, createdAt: true, ownerAssignedAt: true,
    guestName: true, customName: true, bookingType: true, agent: { select: { id: true, name: true } },
    owner: { select: { id: true, name: true, email: true } },
    booking: {
      select: {
        id: true, bookingCode: true, status: true, totalPrice: true, depositPaid: true, startDate: true, endDate: true,
        guestCount: true, source: true, tripType: true, currency: true, destination: true,
        yacht: { select: { name: true } }, destinationRef: { select: { name: true } },
        openTrip: { select: { destination: true } }, customer: { select: { id: true, name: true } },
      },
    },
    notes: { orderBy: { createdAt: 'desc' as const }, take: 20, select: { id: true, kind: true, body: true, createdAt: true, createdBy: { select: { name: true } } } },
    // Open tasks (src/app/api/deals/[id]/tasks) — the card's task icon: grey none / green upcoming / red overdue
    todos: { where: { status: { not: 'DONE' as const } }, take: 50, select: { id: true, dueAt: true, dueDate: true, freshsalesTaskId: true } },
    _count: { select: { inquiries: { where: WEBSITE_INQUIRY_WHERE } } },
    // The guest's own words on the card (Marc, 19 Dec 2026: "the request is essential, always to see")
    inquiries: { where: { message: { not: null } }, orderBy: { createdAt: 'desc' as const }, take: 1, select: { message: true } },
    customer: { select: { id: true, name: true, email: true, phone: true } },
    lead: {
      select: {
        id: true, name: true, phone: true, email: true, leadQuality: true, travelSeason: true, productInterest: true,
        budgetMin: true, budgetMax: true, budgetCurrency: true, lastInboundAt: true, lastOutboundAt: true, source: true,
        travelStartDate: true, travelEndDate: true, guestCount: true, deletedAt: true,
        destination: { select: { name: true } },
        instagramConversations: {
          orderBy: { lastMessageAt: 'desc' as const },
          select: { id: true, platform: true, brand: true, lastMessageAt: true, lastMessagePreview: true },
        },
        assignmentLogs: {
          orderBy: { createdAt: 'desc' as const }, take: 10,
          select: { id: true, reason: true, createdAt: true, fromUser: { select: { name: true, email: true } }, toUser: { select: { name: true, email: true } } },
        },
        _count: { select: { inquiries: { where: WEBSITE_INQUIRY_WHERE }, instagramConversations: true } },
        whatsappConversations: {
          where: salesChat,
          orderBy: { lastMessageAt: 'desc' as const },
          select: { id: true, brand: true, lastMessageAt: true, lastMessagePreview: true, unreadCount: true, lastInboundAt: true, lastOutboundAt: true },
        },
      },
    },
  } satisfies Prisma.DealSelect
  type Row = Prisma.DealGetPayload<{ select: typeof select }>

  // Old card shape: person fields from the lead (else the guest), deal fields from the deal.
  const card = (d: Row, fsName?: string) => {
    const l = d.lead
    return {
      // Freshsales deal name — only for a history deal that has no person (no contact in Freshsales)
      fsDealName: !l && !d.customer ? fsName ?? null : null,
      // Name sales typed over the automatic one (Deal.customName) — the card shows it first
      customName: d.customName,
      id: d.id, leadId: d.leadId, customerId: d.customerId, orderId: d.orderId, freshsalesDealId: d.freshsalesDealId,
      brand: d.brand, channel: d.channel, notes: d.notes, paymentStatus: d.paymentStatus, stageChanges: d.stageChanges,
      openTasks: d.todos.map(t => ({ id: t.id, dueAt: t.dueAt, dueDate: t.dueDate, fs: !!t.freshsalesTaskId })),
      name: l?.name ?? d.customer?.name ?? d.orderId ?? '—', phone: l?.phone ?? d.customer?.phone ?? null, email: l?.email ?? d.customer?.email ?? null,
      // Agent deal: the guest it's for (deal name) + the agent (lead / Agent) it came through
      guestName: d.guestName, bookingType: d.bookingType, agentName: d.agent?.name ?? null, agentId: d.agent?.id ?? null,
      // Newest enquiry text of this deal, cut for the card
      request: d.inquiries[0]?.message?.replace(/\s+/g, ' ').trim().slice(0, 240) || null,
      stage: d.stage, stageUpdatedAt: d.stageUpdatedAt, leadQuality: l?.leadQuality ?? null,
      guestCount: d.guestCount ?? l?.guestCount ?? null,
      travelStartDate: d.travelStartDate ?? l?.travelStartDate ?? null, travelEndDate: d.travelEndDate ?? l?.travelEndDate ?? null,
      travelSeason: l?.travelSeason ?? null, productInterest: d.productInterest ?? l?.productInterest ?? null,
      budgetMin: l?.budgetMin ?? null, budgetMax: l?.budgetMax ?? null, budgetCurrency: l?.budgetCurrency ?? null,
      lastInboundAt: l?.lastInboundAt ?? null, lastOutboundAt: l?.lastOutboundAt ?? null,
      lostReason: d.lostReason, createdAt: d.createdAt, source: l?.source ?? null,
      tripType: d.tripType, tripAmount: d.amount, tripAmountCurrency: d.currency,
      booking: d.booking, ownerAssignedAt: d.ownerAssignedAt, owner: d.owner,
      destination: l?.destination ?? null,
      instagramConversations: l?.instagramConversations ?? [],
      assignmentLogs: l?.assignmentLogs ?? [],
      whatsappConversations: l?.whatsappConversations ?? [],
      _count: { inquiries: d._count.inquiries + (l?._count.inquiries ?? 0), instagramConversations: l?._count.instagramConversations ?? 0 },
    }
  }

  // One deal by id (My Works "Open deal"), whatever the board filters — only the access rule applies.
  const one = sp.get('dealId')
  if (one) {
    const d = await db.deal.findFirst({ where: { AND: [{ id: one, deletedAt: null }, isAdmin ? {} : dealAccessScope(role, session.user.id)] }, select })
    if (!d) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const fsName = !d.lead && !d.customer && d.freshsalesDealId
      ? (await db.freshsalesDeal.findUnique({ where: { id: d.freshsalesDealId }, select: { name: true } }))?.name
      : undefined
    return NextResponse.json({ card: card(d, fsName) })
  }

  const [columns, unsorted, firstClosed] = await Promise.all([
    Promise.all(LEAD_STAGES.map(async stage => {
      const where: Prisma.DealWhereInput = { AND: [...filters, { stage }, stageWindow(stage)] }
      const closed = stage === 'CLOSED_WON' || stage === 'CLOSED_LOST'
      const [items, total] = await Promise.all([
        // Won / Lost newest outcome first (a sync touching old deals mustn't reshuffle history)
        db.deal.findMany({
          where, select, take: limitOf(stage),
          orderBy: closed ? [{ stageUpdatedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }] : { updatedAt: 'desc' },
        }),
        db.deal.count({ where }),
      ])
      const noPerson = items.filter(d => !d.lead && !d.customer && d.freshsalesDealId).map(d => d.freshsalesDealId!)
      const fsNames = noPerson.length
        ? new Map((await db.freshsalesDeal.findMany({ where: { id: { in: noPerson } }, select: { id: true, name: true } })).map(f => [f.id, f.name]))
        : new Map<string, string>()
      return { stage, items: items.map(d => card(d, fsNames.get(d.freshsalesDealId ?? ''))), total }
    })),
    channel && channel !== 'whatsapp' ? Promise.resolve([]) : db.whatsappConversation.findMany({
      where: {
        category: 'UNSORTED',
        ...(brand ? { brand } : {}),
        ...(!isAdmin ? { assignedToId: session.user.id } : {}),
      },
      select: {
        id: true, phone: true, contactName: true, brand: true, lastMessageAt: true, lastMessagePreview: true,
        unreadCount: true, assignedTo: { select: { id: true, name: true, email: true } },
      },
      orderBy: { lastMessageAt: 'desc' },
      take: 200,
    }),
    // Oldest Won / Lost → the years the period picker offers
    db.deal.findFirst({ where: { deletedAt: null, stage: { in: ['CLOSED_WON', 'CLOSED_LOST'] }, stageUpdatedAt: { not: null } }, orderBy: { stageUpdatedAt: 'asc' }, select: { stageUpdatedAt: true } }),
  ])
  const thisYear = new Date().getUTCFullYear()
  const fromYear = Math.min(thisYear, firstClosed?.stageUpdatedAt?.getUTCFullYear() ?? thisYear)
  const closedYears = Array.from({ length: thisYear - fromYear + 1 }, (_, i) => thisYear - i)

  return NextResponse.json({
    columns, unsorted, period,
    closedPeriod, closedYears, pageSize: PER_COLUMN, maxPerColumn: MAX_PER_COLUMN,
  })
}
