import type { LeadLostReason, LeadStage, Prisma, PrismaClient } from '@prisma/client'
import {
  DEAL_PAYMENT_STATUS_LABEL, TRIP_TYPE_REQUIRED_STAGES, YACHT_REQUIRED_STAGES, WON_PAYMENT_STATUSES, isDealPaymentStatus, isLeadLostReason, isLeadStage, LEAD_STAGE_LABEL,
} from '@/lib/lead-pipeline'
import { roleMatches } from '@/lib/role-utils'
import { isClosedDealStage } from '@/lib/deal-maker'
import { YACHT_S1_S2, knownDealYacht } from '@/lib/deal-product-interest'
import { amountUsdFields, isDealBookingType, isDealEnquiryChannel } from '@/lib/deal-classify'
import type { DealBookingType, DealEnquiryChannel } from '@prisma/client'

// Manual deal edits from the Sales Pipeline board, the Leads page and the chat lead panel.
// Won / Lost deals are read-only (go-live parity B4): only ADMIN may move a closed deal (reopen /
// switch Won↔Lost), and every such move is written on the deal's timeline. The automatic hooks
// (lead-stage-auto.ts) never touch closed deals; the Freshsales sync is the one system writer that
// still may, because Freshsales is the source of truth until cutover.

export const CLOSED_READ_ONLY_MSG = 'This deal is Won / Lost and read-only. Ask an admin to reopen it.'
export const TRIP_TYPE_NEEDED_MSG = (stage: LeadStage) => `Set the trip type (Private Charter / Open Trip) before moving this deal to ${LEAD_STAGE_LABEL[stage]}.`
export const YACHT_NEEDED_MSG = (stage: LeadStage) => `Set the yacht before moving this deal to ${LEAD_STAGE_LABEL[stage]}.`
export const PAYMENT_NEEDED_MSG = 'Pick the payment status (deposit paid or paid in full) to mark this deal Won.'
export const AMOUNT_NEEDED_MSG = 'Enter the deal amount (more than 0) to mark this deal Won.'
export const CLASSIFICATION_NEEDED_MSG = (stage: LeadStage, missing: string[]) => `Set the ${missing.join(' and ')} (Edit → Deal) before moving this deal to ${LEAD_STAGE_LABEL[stage]}.`
export const GUEST_NAME_NEEDED_MSG = (stage: LeadStage) => `An agent deal needs the guest's name (Edit → Deal → Guest name) before moving to ${LEAD_STAGE_LABEL[stage]}.`
export const AGENT_GUEST_NAME_MSG = 'An agent deal needs the guest\'s name — fill in Guest name.'
const cleanGuestName = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 200) || null : null)
export const WON_CURRENCIES = ['USD', 'IDR', 'EUR'] as const
const isWonCurrency = (v: unknown): v is typeof WON_CURRENCIES[number] => typeof v === 'string' && (WON_CURRENCIES as readonly string[]).includes(v)
const positiveAmount = (v: unknown) => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null
}

const OUTBOUND_STAGES: LeadStage[] = ['INITIAL_MESSAGE_SENT', 'FOLLOW_UP_1', 'FOLLOW_UP_2']

// Stage history rows written in this transaction are labelled MANUAL (deal_stage_history trigger).
const asManual = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT set_config('app.stage_source', 'MANUAL', true)`

/** Deals a user may see/edit: SALES their own (deal owner, or owner of the deal's lead); others all. */
export function dealAccessScope(role: string | null | undefined, userId: string): Prisma.DealWhereInput {
  return role === 'SALES' ? { OR: [{ ownerId: userId }, { lead: { ownerId: userId } }] } : {}
}

/** The lead's primary deal — newest open, else newest (same rule as the DB mirror trigger). */
export async function primaryDealOfLead(db: PrismaClient, leadId: string) {
  const deals = await db.deal.findMany({ where: { leadId, deletedAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, stage: true } })
  return deals.find(d => !isClosedDealStage(d.stage)) ?? deals[0] ?? null
}

// Fields a stage move still needs — the UI asks for exactly these in one popup and resends the
// move with them (src/components/leads/DealRequirementsDialog.tsx).
export type DealRequirement = 'tripType' | 'productInterest' | 'enquiryChannel' | 'bookingType' | 'guestName' | 'paymentStatus' | 'amount'
export type StageChangeResult = { ok: true } | { ok: false; status: number; error: string; missing?: DealRequirement[] }

export async function changeDealStage(db: PrismaClient, p: {
  dealId: string
  stage: unknown
  lostReason?: unknown
  lostNote?: unknown
  paymentStatus?: unknown
  // Won only: the agreed amount, when the deal doesn't carry one yet (marketing audit: Won needs > 0)
  amount?: unknown
  currency?: unknown
  // Filled in from the "missing fields" popup together with the move (saved with it)
  tripType?: unknown
  productInterest?: unknown
  enquiryChannel?: unknown
  bookingType?: unknown
  guestName?: unknown
  user: { id: string; name?: string | null; role: string }
}): Promise<StageChangeResult> {
  if (!isLeadStage(p.stage)) return { ok: false, status: 400, error: 'Invalid stage' }
  const target = p.stage as LeadStage
  const deal = await db.deal.findFirst({ where: { id: p.dealId, deletedAt: null, ...dealAccessScope(p.user.role, p.user.id) }, select: { id: true, leadId: true, stage: true, brand: true, tripType: true, productInterest: true, paymentStatus: true, amount: true, currency: true, bookingType: true, enquiryChannel: true, guestName: true, lead: { select: { productInterest: true } } } })
  if (!deal) return { ok: false, status: 404, error: 'Not found' }
  if (deal.stage === target) return { ok: false, status: 409, error: `Already in ${LEAD_STAGE_LABEL[target]}` }
  const isAdmin = roleMatches(p.user.role, ['ADMIN'])
  if (isClosedDealStage(deal.stage) && !isAdmin) return { ok: false, status: 409, error: CLOSED_READ_ONLY_MSG }
  if (target === 'CLOSED_LOST' && !isLeadLostReason(p.lostReason)) return { ok: false, status: 400, error: 'Pick a lost reason before marking this deal as Lost.' }
  const newTripType = p.tripType === 'PRIVATE_CHARTER' || p.tripType === 'OPEN_TRIP' ? p.tripType : null
  const newChannel = isDealEnquiryChannel(p.enquiryChannel) ? p.enquiryChannel : null
  const newBookingType = isDealBookingType(p.bookingType) ? p.bookingType : null
  const newGuestName = cleanGuestName(p.guestName)
  // Yacht picked in the popup — one of the fleet, or "Samara I + Samara II" while the guest hasn't chosen
  const askedYacht = typeof p.productInterest === 'string' ? p.productInterest.trim() : ''
  const newYacht = askedYacht && (askedYacht === YACHT_S1_S2 || await db.yacht.findFirst({ where: { name: askedYacht, deletedAt: null }, select: { id: true } })) ? askedYacht : null
  const yacht = newYacht ?? knownDealYacht({ productInterest: deal.productInterest, leadProductInterest: deal.lead?.productInterest, brand: deal.brand, tripType: newTripType ?? deal.tripType })
  // Every missing field at once, so the UI can ask for all of them in one popup.
  const missing: DealRequirement[] = []
  // Parity C3: trip type confirmed before In Active Communication (and the booking stages after it).
  // Marketing audit 2026-11-24: enquiry channel + booking type known before the deal goes further.
  if (TRIP_TYPE_REQUIRED_STAGES.includes(target)) {
    if (!deal.tripType && !newTripType) missing.push('tripType')
    if (!deal.enquiryChannel && !newChannel) missing.push('enquiryChannel')
    if (!deal.bookingType && !newBookingType) missing.push('bookingType')
    // An agent's deal is named after their guest, not the agent (src/lib/deal-name.ts)
    if ((newBookingType ?? deal.bookingType) === 'AGENT' && !deal.guestName && !newGuestName) missing.push('guestName')
  }
  if (YACHT_REQUIRED_STAGES.includes(target) && !yacht) missing.push('productInterest')
  // Parity C3: Won (= deposit received) needs the payment status
  const payment = isDealPaymentStatus(p.paymentStatus) ? p.paymentStatus : deal.paymentStatus
  if (target === 'CLOSED_WON' && !(isDealPaymentStatus(payment) && WON_PAYMENT_STATUSES.includes(payment))) missing.push('paymentStatus')
  // Marketing audit 2026-11-24: a Won deal carries its real amount (> 0) + the original currency
  const newAmount = target === 'CLOSED_WON' ? positiveAmount(p.amount) : null
  const newCurrency = newAmount !== null && isWonCurrency(p.currency) ? p.currency : null
  if (target === 'CLOSED_WON' && newAmount === null && !(deal.amount && deal.amount > 0)) missing.push('amount')
  if (missing.length) {
    const error = missing.includes('tripType') ? TRIP_TYPE_NEEDED_MSG(target)
      : missing.includes('productInterest') ? YACHT_NEEDED_MSG(target)
      : missing.includes('enquiryChannel') || missing.includes('bookingType')
        ? CLASSIFICATION_NEEDED_MSG(target, [missing.includes('enquiryChannel') && 'enquiry channel', missing.includes('bookingType') && 'booking type'].filter((x): x is string => !!x))
        : missing.includes('guestName') ? GUEST_NAME_NEEDED_MSG(target)
        : missing.includes('paymentStatus') ? PAYMENT_NEEDED_MSG : AMOUNT_NEEDED_MSG
    return { ok: false, status: 400, error, missing }
  }

  const note = typeof p.lostNote === 'string' && p.lostNote.trim() ? p.lostNote.trim() : null
  await db.$transaction(async tx => {
    await asManual(tx)
    await tx.deal.update({
      where: { id: deal.id },
      data: {
        stage: target, stageUpdatedAt: new Date(), stageUpdatedById: p.user.id,
        ...(newTripType && newTripType !== deal.tripType ? { tripType: newTripType } : {}),
        ...(YACHT_REQUIRED_STAGES.includes(target) && yacht && yacht !== deal.productInterest ? { productInterest: yacht } : {}),
        ...(newChannel && newChannel !== deal.enquiryChannel ? { enquiryChannel: newChannel } : {}),
        ...(newBookingType && newBookingType !== deal.bookingType ? { bookingType: newBookingType } : {}),
        ...(newGuestName && newGuestName !== deal.guestName ? { guestName: newGuestName } : {}),
        ...(target === 'CLOSED_LOST' ? { lostReason: p.lostReason as LeadLostReason, lostNote: note } : { lostReason: null, lostNote: null }),
        ...(target === 'CLOSED_WON' && isDealPaymentStatus(p.paymentStatus) ? { paymentStatus: p.paymentStatus } : {}),
        ...(newAmount !== null ? { amount: newAmount, currency: newCurrency ?? deal.currency ?? 'USD', ...(await amountUsdFields(tx, newAmount, newCurrency ?? deal.currency ?? 'USD')) } : {}),
      },
    })
  })
  // These stages mean "we wrote to the customer" — moving a deal there by hand is sales saying they
  // replied outside the ERP (own Gmail, phone WhatsApp). Count it as our last message so the card
  // stops showing "No reply" and the Follow-up due clock starts from now. Only ever forward.
  if (deal.leadId && OUTBOUND_STAGES.includes(target)) {
    const now = new Date()
    await db.lead.updateMany({ where: { id: deal.leadId, OR: [{ lastOutboundAt: null }, { lastOutboundAt: { lt: now } }] }, data: { lastOutboundAt: now } })
  }
  if (target === 'CLOSED_WON' && isDealPaymentStatus(payment)) {
    await db.dealNote.create({ data: { dealId: deal.id, kind: 'SYSTEM', body: `Marked Won — ${DEAL_PAYMENT_STATUS_LABEL[payment]}`, createdById: p.user.id } })
  }
  if (isClosedDealStage(deal.stage)) {
    await db.dealNote.create({ data: { dealId: deal.id, kind: 'SYSTEM', body: `${LEAD_STAGE_LABEL[deal.stage]} deal moved to ${LEAD_STAGE_LABEL[target]} by ${p.user.name ?? 'an admin'}`, createdById: p.user.id } })
  }
  return { ok: true }
}

/** Trip fields of a deal edited by hand; refused on a Won / Lost deal unless ADMIN (or nothing changes). */
export async function updateDealFields(db: PrismaClient, p: {
  dealId: string
  data: { tripType?: 'PRIVATE_CHARTER' | 'OPEN_TRIP' | null; productInterest?: string | null; amount?: number | null; currency?: string | null; travelStartDate?: Date | null; travelEndDate?: Date | null; guestCount?: number | null; isTest?: boolean; bookingType?: DealBookingType | null; enquiryChannel?: DealEnquiryChannel | null; guestName?: string | null }
  role: string
}): Promise<StageChangeResult> {
  const deal = await db.deal.findUnique({ where: { id: p.dealId }, select: { stage: true, stageUpdatedAt: true, leadId: true, brand: true, tripType: true, productInterest: true, amount: true, currency: true, travelStartDate: true, travelEndDate: true, guestCount: true, isTest: true, bookingType: true, enquiryChannel: true, guestName: true } })
  if (!deal) return { ok: false, status: 404, error: 'Not found' }
  // Test flag (reports / ad uploads leave the deal out) — admin only, allowed on closed deals too
  if (p.data.isTest !== undefined && p.data.isTest !== deal.isTest) {
    if (!roleMatches(p.role, ['ADMIN'])) return { ok: false, status: 403, error: 'Only an admin can mark a deal as test.' }
    await db.deal.update({ where: { id: p.dealId }, data: { isTest: p.data.isTest } })
  }
  const { isTest: _isTest, ...fields } = p.data
  if (fields.guestName !== undefined) fields.guestName = cleanGuestName(fields.guestName)
  p = { ...p, data: fields }
  if (deal.stage === 'CLOSED_WON' && p.data.amount !== undefined && (p.data.amount ?? null) !== (deal.amount ?? null) && !(p.data.amount && p.data.amount > 0)) {
    return { ok: false, status: 400, error: 'A Won deal needs an amount above 0.' }
  }
  if (p.data.tripType === null && deal.tripType && TRIP_TYPE_REQUIRED_STAGES.includes(deal.stage)) {
    return { ok: false, status: 400, error: `A deal in ${LEAD_STAGE_LABEL[deal.stage]} needs its trip type — it can be changed, not cleared.` }
  }
  if (p.data.productInterest === null && deal.productInterest && YACHT_REQUIRED_STAGES.includes(deal.stage)) {
    return { ok: false, status: 400, error: `A deal in ${LEAD_STAGE_LABEL[deal.stage]} needs its yacht — it can be changed, not cleared.` }
  }
  const changed: Prisma.DealUpdateInput = {}
  for (const [k, v] of Object.entries(p.data) as [keyof typeof deal, unknown][]) {
    if (v === undefined) continue
    const cur = deal[k] as unknown
    const same = v instanceof Date || cur instanceof Date ? (cur ? +(cur as Date) : null) === (v ? +(v as Date) : null) : (cur ?? null) === (v ?? null)
    if (!same) (changed as Record<string, unknown>)[k] = v
  }
  if (!Object.keys(changed).length) return { ok: true }
  if (isClosedDealStage(deal.stage) && !roleMatches(p.role, ['ADMIN'])) return { ok: false, status: 409, error: CLOSED_READ_ONLY_MSG }
  // Made (or kept) an agent deal → it must say whose trip it is. Checked only when one of the two
  // changes, so an older agent deal without a guest name doesn't block an unrelated save.
  if ('bookingType' in changed || 'guestName' in changed) {
    const type = 'bookingType' in changed ? changed.bookingType : deal.bookingType
    const guest = 'guestName' in changed ? changed.guestName : deal.guestName
    if (type === 'AGENT' && !guest) return { ok: false, status: 400, error: AGENT_GUEST_NAME_MSG }
  }
  if ('amount' in changed || 'currency' in changed) {
    const amount = 'amount' in changed ? (changed.amount as number | null) : deal.amount
    const currency = 'currency' in changed ? (changed.currency as string | null) : deal.currency
    Object.assign(changed, await amountUsdFields(db, amount, currency ?? 'USD'))
  }
  // Trip type just set and the yacht follows from it (a Samara open trip = Samara I) → fill it too
  if (changed.tripType && !deal.productInterest && !changed.productInterest) {
    const yacht = knownDealYacht({ brand: deal.brand, tripType: changed.tripType as 'PRIVATE_CHARTER' | 'OPEN_TRIP' })
    if (yacht) changed.productInterest = yacht
  }
  await db.deal.update({ where: { id: p.dealId }, data: changed })
  // Trip type just confirmed on a deal the guest already answered → it can now enter In Active
  // Communication. Since 19 Dec 2026 an answer moves the deal without one (lead-stage-auto.ts); this
  // catches deals the old rule left waiting.
  if (!deal.tripType && changed.tripType && deal.leadId && (deal.stage === 'INITIAL_MESSAGE_SENT' || deal.stage === 'FOLLOW_UP_1' || deal.stage === 'FOLLOW_UP_2')) {
    const lead = await db.lead.findUnique({ where: { id: deal.leadId }, select: { lastInboundAt: true } })
    if (lead?.lastInboundAt && (!deal.stageUpdatedAt || lead.lastInboundAt > deal.stageUpdatedAt)) {
      await db.deal.updateMany({ where: { id: p.dealId, stage: deal.stage }, data: { stage: 'ACTIVE_COMMUNICATION', stageUpdatedAt: new Date(), stageUpdatedById: null } })
    }
  }
  return { ok: true }
}
