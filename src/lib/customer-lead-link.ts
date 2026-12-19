import type { Prisma, PrismaClient } from '@prisma/client'
import { toE164 } from './contact-identity'

/**
 * A person can submit an inquiry as a Lead before ever becoming a paying
 * Customer. When they later book, the Customer record created for them stays
 * separate from that original Lead — so any Inquiry/PageView captured while
 * they were still a Lead stays attached to `leadId`, invisible to anything
 * that only queries by `customerId`. This finds that original Lead (matched
 * by email or phone) so callers can pull its data in too.
 */
export async function findLinkedLeadId(db: PrismaClient, contact: { email?: string | null; phone?: string | null }): Promise<string | null> {
  const or: Prisma.LeadWhereInput[] = []
  if (contact.email) or.push({ email: { equals: contact.email, mode: 'insensitive' } })
  // Exact E.164 only (src/lib/contact-identity.ts) — a raw-string compare missed "+62…" vs "0062…".
  const phoneE164 = toE164(contact.phone)
  if (phoneE164) or.push({ phoneE164 })
  if (or.length === 0) return null

  const lead = await db.lead.findFirst({ where: { OR: or }, select: { id: true } })
  return lead?.id ?? null
}

/* ─── Lead.customerId — one person, one Contact profile ────────────────────────────────────────
 * A Lead and the Guest (Customer) it became are linked by Lead.customerId:
 *  - AUTO links are made lazily (first time either side is opened) and by
 *    scripts/migrate-lead-customer-link.ts, from the strongest evidence first: the lead's booking,
 *    a deal of the lead tied to a guest, then exact email, then exact E.164 phone.
 *  - A booking beats an AUTO email/phone match (the lead booked under another guest profile).
 *  - MANUAL links (Contact profile › Link / Unlink guest) are never touched by auto-linking;
 *    customerId null + MANUAL means "checked by hand: not a guest".
 * Writes go through raw SQL so Lead.updatedAt doesn't move (lists sort / sync by it).
 */
export const LEAD_CUSTOMER_LINK_AUTO = 'AUTO'
export const LEAD_CUSTOMER_LINK_MANUAL = 'MANUAL'

type LeadLinkFields = {
  id: string
  email: string | null
  phoneE164: string | null
  bookingId: string | null
  customerId: string | null
  customerLinkSource: string | null
}

const LEAD_LINK_SELECT = {
  id: true, email: true, phoneE164: true, bookingId: true, customerId: true, customerLinkSource: true,
} satisfies Prisma.LeadSelect

/** The guest a lead's booking was made for (strongest evidence). */
async function bookingCustomerOf(db: PrismaClient, lead: Pick<LeadLinkFields, 'bookingId'>): Promise<string | null> {
  if (!lead.bookingId) return null
  const b = await db.booking.findUnique({ where: { id: lead.bookingId }, select: { customer: { select: { id: true, deletedAt: true } } } })
  return b?.customer && !b.customer.deletedAt ? b.customer.id : null
}

/** Best guest for a lead by evidence (booking → deal → email → phone), ignoring any stored link. */
export async function matchCustomerForLead(db: PrismaClient, lead: Omit<LeadLinkFields, 'customerId' | 'customerLinkSource'>): Promise<string | null> {
  const fromBooking = await bookingCustomerOf(db, lead)
  if (fromBooking) return fromBooking
  const deal = await db.deal.findFirst({
    where: { leadId: lead.id, deletedAt: null, customerId: { not: null }, customer: { deletedAt: null } },
    orderBy: { createdAt: 'desc' },
    select: { customerId: true },
  })
  if (deal?.customerId) return deal.customerId
  const email = lead.email?.trim()
  if (email) {
    const c = await db.customer.findFirst({ where: { deletedAt: null, email: { equals: email, mode: 'insensitive' } }, orderBy: { createdAt: 'desc' }, select: { id: true } })
    if (c) return c.id
  }
  if (lead.phoneE164) {
    const c = await db.customer.findFirst({ where: { deletedAt: null, phoneE164: lead.phoneE164 }, orderBy: { createdAt: 'desc' }, select: { id: true } })
    if (c) return c.id
  }
  return null
}

async function writeLink(db: PrismaClient, leadId: string, customerId: string | null, source: string | null) {
  await db.$executeRaw`UPDATE "Lead" SET "customerId" = ${customerId}, "customerLinkSource" = ${source} WHERE id = ${leadId}`
}

/**
 * The guest this lead is (Lead.customerId), auto-linking it when not decided yet. Null when the
 * lead isn't a guest (yet) or was unlinked by hand.
 */
export async function resolveLeadCustomerId(db: PrismaClient, leadOrId: string | LeadLinkFields): Promise<string | null> {
  const lead = typeof leadOrId === 'string'
    ? await db.lead.findUnique({ where: { id: leadOrId }, select: LEAD_LINK_SELECT })
    : leadOrId
  if (!lead) return null
  if (lead.customerLinkSource === LEAD_CUSTOMER_LINK_MANUAL) {
    if (!lead.customerId) return null
    const alive = await db.customer.findFirst({ where: { id: lead.customerId, deletedAt: null }, select: { id: true } })
    return alive?.id ?? null
  }
  if (lead.customerId) {
    // An AUTO link made from email/phone gives way to the lead's own booking.
    const fromBooking = await bookingCustomerOf(db, lead)
    if (fromBooking && fromBooking !== lead.customerId) {
      await writeLink(db, lead.id, fromBooking, LEAD_CUSTOMER_LINK_AUTO)
      return fromBooking
    }
    const alive = await db.customer.findFirst({ where: { id: lead.customerId, deletedAt: null }, select: { id: true } })
    if (alive) return alive.id
  }
  const match = await matchCustomerForLead(db, lead)
  // No match → back to undecided (null source), so a later booking / guest profile can still link it.
  if (match !== lead.customerId) await writeLink(db, lead.id, match, match ? LEAD_CUSTOMER_LINK_AUTO : null)
  return match
}

/**
 * Every lead of this guest: the ones linked to it, plus not-yet-decided leads whose evidence
 * points here (those get linked now). Newest first, soft-deleted leads left out.
 */
export async function resolveCustomerLeadIds(db: PrismaClient, customerId: string): Promise<string[]> {
  const customer = await db.customer.findUnique({ where: { id: customerId }, select: { email: true, phoneE164: true, phone: true } })
  if (!customer) return []
  const email = customer.email?.trim()
  const phoneE164 = customer.phoneE164 ?? toE164(customer.phone)
  const evidence: Prisma.LeadWhereInput[] = [
    { booking: { customerId } },
    { deals: { some: { customerId, deletedAt: null } } },
    ...(email ? [{ email: { equals: email, mode: 'insensitive' as const } }] : []),
    ...(phoneE164 ? [{ phoneE164 }] : []),
  ]
  const candidates = await db.lead.findMany({
    where: { deletedAt: null, customerId: null, customerLinkSource: null, OR: evidence },
    select: LEAD_LINK_SELECT,
    take: 20,
  })
  // A candidate only joins when this guest is its best match — never steal a lead that fits
  // another guest better (e.g. same email, but booked under the other profile).
  for (const c of candidates) await resolveLeadCustomerId(db, c)

  const linked = await db.lead.findMany({
    where: { customerId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  })
  return linked.map(l => l.id)
}

/**
 * One person = one Contact = one sales owner: the Guest this lead is (Lead.customerId) takes the
 * lead's new owner, so the rep working the lead owns the whole contact and its next enquiry's deal
 * (the deal maker routes by the guest's owner first, src/lib/deal-maker.ts). A release (null)
 * leaves the guest's owner as it was. Called on every lead owner change (recordLeadOwner,
 * setLeadOwner's claim, the deal maker's hand-over).
 */
export async function guestFollowsLeadOwner(
  db: Pick<PrismaClient, 'customer'> | Prisma.TransactionClient, leadId: string, ownerId: string | null,
): Promise<void> {
  if (!ownerId) return
  await db.customer.updateMany({
    where: { deletedAt: null, leads: { some: { id: leadId } }, OR: [{ ownerId: null }, { ownerId: { not: ownerId } }] },
    data: { ownerId },
  })
}

/** Set (or clear) a lead's guest by hand — sticks, auto-linking never overrides it. */
export async function setLeadCustomerManual(db: PrismaClient, leadId: string, customerId: string | null) {
  await writeLink(db, leadId, customerId, LEAD_CUSTOMER_LINK_MANUAL)
}
