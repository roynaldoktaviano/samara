import type { Prisma, PrismaClient, WhatsappBrand } from '@prisma/client'
import { BOOKING_STAGES, type LeadStage } from '@/lib/lead-pipeline'
import { toE164 } from '@/lib/contact-identity'
import { OPEN_STAGES, nextDealOrderId, sameGuestName } from '@/lib/deal-maker'
import { syncLeadStageFromBooking } from '@/lib/lead-stage-auto'
import { amountUsdFields, detectBookingType, enquiryChannelOf } from '@/lib/deal-classify'
import { refreshDealAttribution } from '@/lib/deal-attribution'

/** Pipeline (brand) of a booking, from its yacht. */
const brandOfYacht = (name: string | null | undefined): WhatsappBrand =>
  /siloina/i.test(name ?? '') ? 'SILOINA' : /otium/i.test(name ?? '') ? 'OTIUM' : /mischief/i.test(name ?? '') ? 'MISCHIEF' : 'SAMARA'

/**
 * A new booking takes over its person's open deal on the Sales Pipeline: for every lead converted
 * into this booking's guest (and the lead guest's own open deals), the newest OPEN deal of a
 * compatible trip type gets bookingId + the guest → it then moves Booking Confirmation → Invoice →
 * Won with the payments. A person with no open deal (never had one, or it is Won / Lost, which is
 * read-only) gets a new deal straight at Send Booking Confirmation, so every booked enquiry has a card.
 */
export async function linkBookingDeals(db: PrismaClient, bookingId: string, people: { leadId: string | null; customerId: string }[], userId: string | null): Promise<void> {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, tripType: true, startDate: true, endDate: true, guestCount: true, totalPrice: true, currency: true, source: true, createdAt: true, agentId: true, customer: { select: { name: true } }, yacht: { select: { name: true } }, deals: { select: { id: true } } },
  })
  if (!booking) return
  const brand = brandOfYacht(booking.yacht?.name)
  const linked = new Set(booking.deals.map(d => d.id))

  for (const p of people) {
    const open = await db.deal.findMany({
      where: {
        deletedAt: null, bookingId: null, stage: { in: OPEN_STAGES },
        OR: [...(p.leadId ? [{ leadId: p.leadId }] : []), { customerId: p.customerId }],
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, tripType: true, bookingType: true, guestName: true, agentId: true },
    })
    // An agent's lead holds one deal per guest: the booked guest's own deal first, never another named guest's.
    const typeOk = (d: typeof open[number]) => d.tripType === booking.tripType || !d.tripType
    const pick = open.find(d => typeOk(d) && sameGuestName(d.guestName, booking.customer.name))
      ?? open.filter(d => !d.guestName).find(d => d.tripType === booking.tripType)
      ?? open.filter(d => !d.guestName).find(d => !d.tripType)
      // Only one open deal: it's this booking's even if the guest name was typed differently ("Smith Family")
      ?? (open.length === 1 && typeOk(open[0]) ? open[0] : undefined)
    if (pick && !linked.has(pick.id)) {
      // An agent booking makes the deal an agent deal (agent revenue stays out of ad ROAS)
      const agent = booking.source === 'AGENT' && pick.bookingType !== 'AGENT' ? { bookingType: 'AGENT' as const } : {}
      await db.deal.update({
        where: { id: pick.id },
        data: {
          bookingId: booking.id, customerId: p.customerId, tripType: booking.tripType, ...agent, ...(booking.yacht?.name && { productInterest: booking.yacht.name }),
          ...(!pick.agentId && booking.agentId && { agentId: booking.agentId }),
          ...(!pick.guestName && booking.source === 'AGENT' && { guestName: booking.customer.name }),
        },
      })
      linked.add(pick.id)
      continue
    }
    if (pick || !p.leadId) continue
    // Only a converted lead earns a fresh card; a guest booked straight from the Guests list has
    // no enquiry on the board.
    const lead = await db.lead.findUnique({ where: { id: p.leadId }, select: { ownerId: true, entrySource: true } })
    const enquiryChannel = booking.source === 'AGENT' ? 'AGENT' as const : enquiryChannelOf('BOOKING', lead?.entrySource)
    const bookingType = booking.source === 'AGENT' ? 'AGENT' as const : await detectBookingType(db, { leadId: p.leadId, customerId: p.customerId, enquiryChannel, at: booking.createdAt })
    const d = await db.deal.create({
      data: {
        orderId: await nextDealOrderId(db), leadId: p.leadId, customerId: p.customerId, bookingId: booking.id, brand,
        tripType: booking.tripType, stage: 'BOOKING_CONFIRMATION', stageUpdatedAt: new Date(), stageUpdatedById: userId,
        ownerId: lead?.ownerId ?? null, ownerAssignedAt: lead?.ownerId ? new Date() : null,
        travelStartDate: booking.startDate, travelEndDate: booking.endDate, guestCount: booking.guestCount,
        // Booking.totalPrice is always USD (booking.currency is only how the guest is invoiced)
        amount: booking.totalPrice, currency: 'USD', channel: 'BOOKING', productInterest: booking.yacht?.name ?? null,
        enquiryChannel, bookingType, ...(await amountUsdFields(db, booking.totalPrice, 'USD')),
        agentId: booking.agentId,
        guestName: booking.source === 'AGENT' ? booking.customer.name : null,
      },
      select: { id: true },
    })
    linked.add(d.id)
  }
  await refreshDealAttribution(db, [...linked]).catch(e => console.error('[deal-booking] attribution', e))
  await syncLeadStageFromBooking(db, booking.id, userId)
}

// ── Booking ↔ deal matching when the booked guest isn't the enquiring person ─────────────────
// An agent books "Family Deprez" while the enquiry came from the agent's own email; a repeat guest
// is booked under a new name. The guest's name can't match, so the deal is found by WHO enquired
// (agent email / WhatsApp, or the guest's own email / phone) plus the trip itself (type, date, pax).

const DAY = 24 * 60 * 60 * 1000
/** A deal's planned start date counts as the booking's when within this many days. */
export const DEAL_MATCH_DATE_DAYS = 7

export type DealMatchInput = {
  agentId?: string | null
  agentContactId?: string | null
  customerIds?: string[]
  tripType?: string | null
  startDate?: Date | null
  guestCount?: number | null
  salespersonId?: string | null
  excludeDealIds?: string[]
  /** Backfill only: a Won deal (a Freshsales sale never tied to its booking) is a candidate too. */
  includeWon?: boolean
}

export type DealCandidate = {
  id: string
  name: string
  stage: string
  tripType: string | null
  travelStartDate: Date | null
  guestCount: number | null
  owner: { id: string; name: string | null } | null
  /** date within DEAL_MATCH_DATE_DAYS and pax equal / unknown — safe to link without asking */
  strong: boolean
  score: number
  reasons: string[]
}

/** Open, unbooked deals that may belong to a booking, best first. */
export async function dealCandidatesForBooking(db: PrismaClient, p: DealMatchInput): Promise<DealCandidate[]> {
  const emails = new Set<string>()
  const phones = new Set<string>()
  const addEmail = (e: string | null | undefined) => { const v = e?.trim().toLowerCase(); if (v) emails.add(v) }
  const addPhone = (ph: string | null | undefined, international = false) => { const v = toE164(ph, { international }); if (v) phones.add(v) }
  // The booked guests' names — matched against an agent deal's Deal.guestName
  const guestNames: string[] = []

  if (p.agentId) {
    const agent = await db.agent.findUnique({ where: { id: p.agentId }, select: { email: true, whatsapp: true, contacts: { select: { id: true, email: true, whatsapp: true } } } })
    addEmail(agent?.email); addPhone(agent?.whatsapp, true)
    for (const c of agent?.contacts ?? []) { addEmail(c.email); addPhone(c.whatsapp, true) }
  }
  const customerIds = (p.customerIds ?? []).filter(Boolean)
  if (customerIds.length) {
    const customers = await db.customer.findMany({ where: { id: { in: customerIds } }, select: { email: true, phoneE164: true, name: true } })
    for (const c of customers) { addEmail(c.email); if (c.phoneE164) phones.add(c.phoneE164); guestNames.push(c.name) }
  }

  const who: Prisma.DealWhereInput[] = []
  if (emails.size) who.push({ lead: { email: { in: [...emails], mode: 'insensitive' } } }, { customer: { email: { in: [...emails], mode: 'insensitive' } } })
  if (phones.size) who.push({ lead: { phoneE164: { in: [...phones] } } }, { customer: { phoneE164: { in: [...phones] } } })
  if (customerIds.length) who.push({ customerId: { in: customerIds } })
  if (!who.length) return []

  const deals = await db.deal.findMany({
    where: {
      deletedAt: null, bookingId: null, isTest: false, stage: { in: p.includeWon ? [...OPEN_STAGES, 'CLOSED_WON'] : OPEN_STAGES }, OR: who,
      ...(p.excludeDealIds?.length && { id: { notIn: p.excludeDealIds } }),
    },
    select: {
      id: true, stage: true, tripType: true, travelStartDate: true, guestCount: true, createdAt: true, guestName: true,
      owner: { select: { id: true, name: true } }, lead: { select: { name: true } }, customer: { select: { name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  })

  const out: DealCandidate[] = []
  for (const d of deals) {
    const reasons: string[] = []
    let score = 0
    // Trip type: a different one is another enquiry
    if (p.tripType && d.tripType && d.tripType !== p.tripType) continue
    if (p.tripType && d.tripType === p.tripType) { score += 1; reasons.push('same trip type') }
    // Date: a planned date far off is another trip; no date yet is possible but weaker
    let dateOk = false
    if (p.startDate && d.travelStartDate) {
      const days = Math.abs(+d.travelStartDate - +p.startDate) / DAY
      if (days > DEAL_MATCH_DATE_DAYS) continue
      dateOk = true; score += 3; reasons.push(days < 1 ? 'same date' : `date ±${Math.round(days)}d`)
    }
    // Pax: different count is weaker, not excluded (groups change)
    const paxKnown = !!(p.guestCount && d.guestCount)
    const paxOk = !paxKnown || d.guestCount === p.guestCount
    if (paxKnown && paxOk) { score += 2; reasons.push('same pax') }
    if (paxKnown && !paxOk) score -= 1
    if (p.salespersonId && d.owner?.id === p.salespersonId) { score += 1; reasons.push('same sales') }
    // An agent deal names its guest: the same guest is the strongest sign, another guest rules out auto-linking
    const guestMatch = !!d.guestName && guestNames.some(n => sameGuestName(n, d.guestName))
    const otherGuest = !!d.guestName && guestNames.length > 0 && !guestMatch
    if (guestMatch) { score += 4; reasons.push('same guest') }
    if (otherGuest) score -= 2
    out.push({
      id: d.id, name: d.guestName ? `${d.guestName} (via ${d.lead?.name ?? d.customer?.name ?? '—'})` : d.lead?.name ?? d.customer?.name ?? '—', stage: d.stage, tripType: d.tripType,
      travelStartDate: d.travelStartDate, guestCount: d.guestCount, owner: d.owner,
      strong: (dateOk && paxOk && !otherGuest) || (guestMatch && (dateOk || !d.travelStartDate)), score, reasons,
    })
  }
  return out.sort((a, b) => b.score - a.score)
}

/** The one deal safe to link without asking, or null when none / ambiguous. */
export function pickAutoLinkDeal(candidates: DealCandidate[], salespersonId?: string | null): DealCandidate | null {
  const strong = candidates.filter(c => c.strong)
  if (strong.length === 1) return strong[0]
  if (strong.length > 1 && salespersonId) {
    const mine = strong.filter(c => c.owner?.id === salespersonId)
    if (mine.length === 1) return mine[0]
  }
  return null
}

export type AttachResult = { ok: true } | { ok: false; status: number; error: string }

/**
 * Puts a deal on a booking (manual "Link booking" / the wizard's pick / auto-link): the booked trip
 * facts go onto the deal, then the booking moves it (Booking Confirmation → Invoice → Won).
 */
export async function attachDealToBooking(db: PrismaClient, dealId: string, bookingId: string, userId: string | null, opts: { backdate?: boolean } = {}): Promise<AttachResult> {
  const [deal, booking] = await Promise.all([
    db.deal.findFirst({ where: { id: dealId, deletedAt: null }, select: { id: true, stage: true, bookingId: true, bookingType: true, leadId: true, guestName: true, agentId: true } }),
    db.booking.findUnique({ where: { id: bookingId }, select: { id: true, status: true, customerId: true, tripType: true, source: true, startDate: true, endDate: true, guestCount: true, agentId: true, customer: { select: { name: true } }, yacht: { select: { name: true } } } }),
  ])
  if (!deal) return { ok: false, status: 404, error: 'Deal not found' }
  if (!booking) return { ok: false, status: 404, error: 'Booking not found' }
  if (deal.bookingId && deal.bookingId !== bookingId) return { ok: false, status: 409, error: 'This deal is already linked to another booking.' }
  // Backfill may tie a Won deal (a Freshsales sale) to its booking; live links never touch Won / Lost
  if (deal.stage === 'CLOSED_LOST' || (deal.stage === 'CLOSED_WON' && !opts.backdate)) return { ok: false, status: 409, error: 'Won / Lost deals are read-only — link the booking to an open deal.' }
  if (booking.status === 'cancelled') return { ok: false, status: 409, error: 'This booking is cancelled.' }

  await db.deal.update({
    where: { id: deal.id },
    data: {
      bookingId: booking.id, customerId: booking.customerId, tripType: booking.tripType,
      travelStartDate: booking.startDate, travelEndDate: booking.endDate, guestCount: booking.guestCount,
      ...(booking.source === 'AGENT' && deal.bookingType !== 'AGENT' && { bookingType: 'AGENT' as const }),
      ...(booking.yacht?.name && { productInterest: booking.yacht.name }),
      ...(!deal.agentId && booking.agentId && { agentId: booking.agentId }),
      ...(!deal.guestName && booking.source === 'AGENT' && { guestName: booking.customer.name }),
    },
  })
  // The lead's booking history shows it too (the lead itself stays — it's the enquirer, e.g. the agent)
  if (deal.leadId) await db.lead.updateMany({ where: { id: deal.leadId, bookingId: null }, data: { bookingId: booking.id } })
  await refreshDealAttribution(db, [deal.id]).catch(e => console.error('[deal-booking] attribution', e))
  if (opts.backdate) await syncBookingDealsBackdated(db, booking.id)
  else await syncLeadStageFromBooking(db, booking.id, userId)
  return { ok: true }
}

/**
 * After a booking is created / completed: an explicit pick from the wizard wins; `'none'` ("none of
 * these deals") skips the matching; otherwise, when no deal took the booking, link the single strong
 * candidate (if any). Whatever is left without a deal then gets its own (ensureBookingDeal).
 */
export async function linkBookingDealAfterCreate(db: PrismaClient, bookingId: string, pick: string | null | undefined, userId: string | null): Promise<void> {
  if (pick && pick !== 'none') {
    const r = await attachDealToBooking(db, pick, bookingId, userId)
    if (!r.ok) console.error('[deal-booking] picked deal not linked:', r.error)
  } else if (pick !== 'none') {
    await autoLinkBookingDeal(db, bookingId, userId)
  }
  await ensureBookingDeal(db, bookingId, userId)
}

/** The single strong open-deal candidate of a booking that has no deal yet, linked. */
async function autoLinkBookingDeal(db: PrismaClient, bookingId: string, userId: string | null, opts: { backdate?: boolean } = {}): Promise<boolean> {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { agentId: true, customerId: true, tripType: true, startDate: true, guestCount: true, salespersonId: true, status: true, isComplimentary: true, _count: { select: { deals: true } }, guests: { select: { customerId: true } } },
  })
  // Complimentary / collaboration trips are no sale — never put a pipeline deal on them by guesswork
  if (!booking || booking._count.deals > 0 || booking.isComplimentary || booking.status === 'on_hold' || booking.status === 'cancelled') return false
  const candidates = await dealCandidatesForBooking(db, {
    agentId: booking.agentId, customerIds: [booking.customerId, ...booking.guests.map(g => g.customerId).filter((x): x is string => !!x)],
    tripType: booking.tripType, startDate: booking.startDate, guestCount: booking.guestCount, salespersonId: booking.salespersonId,
    includeWon: !!opts.backdate,
  })
  const pickDeal = pickAutoLinkDeal(candidates, booking.salespersonId)
  if (!pickDeal) return false
  const r = await attachDealToBooking(db, pickDeal.id, bookingId, userId, opts)
  return r.ok
}

// ── Every real booking has a deal (Roy, 19 Dec 2026) ─────────────────────────────────────────
// A booking made without an enquiry on the board (a guest picked from the Guests list, a walk-in,
// an agent booking nobody chatted about) still gets a Sales Pipeline card at Send Booking
// Confirmation, owned by the booking's salesperson; invoice / payments then move it on like any
// other. Never for on-hold / cancelled / complimentary bookings. A live booking for a trip that has
// already ended (the admin back-filling past open trips) is skipped; the one-off backfill
// (scripts/_backfill-booking-deals.tmp.ts) does those with their real dates instead.

export type EnsureResult = { dealId: string; action: 'linked' | 'created' } | null

export async function ensureBookingDeal(db: PrismaClient, bookingId: string, userId: string | null, opts: { backfill?: boolean } = {}): Promise<EnsureResult> {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true, status: true, isComplimentary: true, tripType: true, source: true, startDate: true, endDate: true, guestCount: true,
      totalPrice: true, createdAt: true, agentId: true, customerId: true, salespersonId: true,
      customer: { select: { name: true } }, yacht: { select: { name: true } }, _count: { select: { deals: true } },
    },
  })
  if (!booking || booking._count.deals > 0 || booking.isComplimentary || booking.status === 'on_hold' || booking.status === 'cancelled') return null
  if (!opts.backfill && booking.endDate < new Date()) return null

  // Backfill: an open deal of the same person / agent + trip is this booking's — link it first
  if (opts.backfill && await autoLinkBookingDeal(db, bookingId, userId, { backdate: true })) {
    const d = await db.deal.findFirst({ where: { bookingId, deletedAt: null }, select: { id: true } })
    return d ? { dealId: d.id, action: 'linked' } : null
  }

  const agent = booking.source === 'AGENT'
  const enquiryChannel = agent ? 'AGENT' as const : null
  const bookingType = agent ? 'AGENT' as const : await detectBookingType(db, { customerId: booking.customerId, enquiryChannel, at: booking.createdAt })
  const at = opts.backfill ? booking.createdAt : new Date()
  const d = await db.deal.create({
    data: {
      orderId: await nextDealOrderId(db), customerId: booking.customerId, bookingId: booking.id, brand: brandOfYacht(booking.yacht?.name),
      tripType: booking.tripType, enquiryTripType: booking.tripType, stage: 'BOOKING_CONFIRMATION', stageUpdatedAt: at, stageUpdatedById: userId,
      ownerId: booking.salespersonId, ownerAssignedAt: booking.salespersonId ? at : null,
      travelStartDate: booking.startDate, travelEndDate: booking.endDate, guestCount: booking.guestCount,
      // Booking.totalPrice is always USD (booking.currency is only how the guest is invoiced)
      amount: booking.totalPrice, currency: 'USD', ...(await amountUsdFields(db, booking.totalPrice, 'USD')),
      channel: 'BOOKING', productInterest: booking.yacht?.name ?? null, enquiryChannel, bookingType,
      agentId: booking.agentId, guestName: agent ? booking.customer.name : null,
      // Backfill: made when the booking was, and never sent to Google / Meta as a fresh conversion
      ...(opts.backfill && { createdAt: booking.createdAt, neverUpload: true }),
    },
    select: { id: true },
  })
  await refreshDealAttribution(db, [d.id]).catch(e => console.error('[deal-booking] attribution', e))
  if (opts.backfill) await syncBookingDealsBackdated(db, booking.id)
  else await syncLeadStageFromBooking(db, booking.id, userId)
  return { dealId: d.id, action: 'created' }
}

const earliest = (dates: (Date | null | undefined)[]) =>
  dates.filter((d): d is Date => !!d).sort((a, b) => +a - +b)[0] ?? null

/**
 * syncLeadStageFromBooking with the booking's real dates instead of "now" (backfill): the deal
 * enters Booking Confirmation when the booking was made, Invoice when it was first invoiced and Won
 * when the first payment was confirmed — so the Won column and the stage history (DealStageChange,
 * written by the deal_stage_history trigger from stageUpdatedAt) show when it really happened.
 */
export async function syncBookingDealsBackdated(db: PrismaClient, bookingId: string): Promise<void> {
  const b = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      status: true, depositPaid: true, totalPrice: true, createdAt: true,
      payments: { select: { status: true, invoiceGeneratedAt: true, confirmedAt: true, paymentDate: true, createdAt: true } },
      deals: { where: { deletedAt: null }, select: { id: true, stage: true, stageUpdatedAt: true, paymentStatus: true, amount: true } },
    },
  })
  if (!b || b.deals.length === 0 || b.status === 'cancelled' || b.status === 'on_hold') return

  const confirmed = b.payments.filter(p => p.status === 'confirmed')
  const invoicedAt = earliest(b.payments.filter(p => !['cancelled', 'rejected'].includes(p.status)).map(p => p.invoiceGeneratedAt))
  const paid = b.depositPaid > 0 || confirmed.length > 0 || ['partially_paid', 'fully_paid', 'completed'].includes(b.status)
  const paidAt = paid ? (earliest(confirmed.map(p => p.confirmedAt ?? p.paymentDate ?? p.createdAt)) ?? invoicedAt ?? b.createdAt) : null
  const payment = ['fully_paid', 'completed'].includes(b.status) ? 'PAID' : paid ? 'DEPOSIT_PAID' : null

  const steps: [LeadStage, Date][] = [['BOOKING_CONFIRMATION', b.createdAt]]
  if (invoicedAt && (!paidAt || invoicedAt <= paidAt)) steps.push(['INVOICE_SENT', invoicedAt])
  if (paidAt) steps.push(['CLOSED_WON', paidAt])

  for (const deal of b.deals) {
    if (payment && deal.stage !== 'CLOSED_LOST' && deal.paymentStatus !== payment && !(deal.paymentStatus === 'PAID' && payment === 'DEPOSIT_PAID')) {
      await db.deal.update({ where: { id: deal.id }, data: { paymentStatus: payment } })
    }
    if (deal.stage === 'CLOSED_WON' || deal.stage === 'CLOSED_LOST') continue
    if (paidAt && !(deal.amount && deal.amount > 0) && b.totalPrice > 0) {
      await db.deal.update({ where: { id: deal.id }, data: { amount: b.totalPrice, currency: 'USD', amountUsd: b.totalPrice, fxRate: 1 } })
    }
    let stage: LeadStage = deal.stage
    let at = deal.stageUpdatedAt ?? b.createdAt
    for (const [to, when] of steps) {
      if (BOOKING_STAGES.indexOf(stage) >= BOOKING_STAGES.indexOf(to)) continue
      if (when > at) at = when
      const r = await db.deal.updateMany({ where: { id: deal.id, stage }, data: { stage: to, stageUpdatedAt: at, stageUpdatedById: null } })
      if (!r.count) break
      stage = to
    }
  }
}
