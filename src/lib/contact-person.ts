import type { PrismaClient } from '@prisma/client'
import { leadOwnerScope } from './lead-access'
import { canAccessCustomer, customerAccessScope } from './customer-access'
import { resolveCustomerLeadIds, resolveLeadCustomerId } from './customer-lead-link'
import { sameGuestPerson, sameLeadPerson } from './contact-dedupe'
import { CONTACT_TAGS, leadContactTag, type ContactTag } from './contact-tags'

/**
 * One person across every record the ERP keeps of them — the Contact profile (Freshsales-style):
 *  - Lead(s)   — enquiries / chats / pipeline (Lead.customerId ties them to the guest)
 *  - Guest     — Customer: bookings, trips, guest form
 *  - Marketing — NewsletterSubscriber, lead-magnet requests, campaign / welcome emails: these live
 *                by email address (subscribers aren't leads), so they're matched on the person's emails.
 * Opened from any of them (`leadId` / `customerId` / `subscriberId`). Records the user may not
 * open (a SALES rep's lead tied to another rep's guest) are only counted, never returned.
 * Duplicate rows of the same person (src/lib/contact-dedupe.ts) belong to the profile too: a lead's
 * twin leads join its lead list, a guest's twin profiles are listed under `otherGuests`.
 */
export type ContactAnchor = { leadId?: string | null; customerId?: string | null; subscriberId?: string | null }

export type ContactPerson = {
  leads: { id: string; name: string; stage: string; createdAt: Date; entrySource: string | null; customerLinkSource: string | null; email: string | null; owner: { id: string; name: string | null } | null; hasOpenDeal: boolean }[]
  primaryLeadId: string | null
  hiddenLeadCount: number
  customer: { id: string; name: string; email: string | null; owner: { id: string; name: string | null } | null } | null
  customerHidden: boolean
  /** Other guest profiles of the same person (duplicates — same name + same email / phone). */
  otherGuests: { id: string; name: string; email: string | null }[]
  subscriber: { id: string; email: string; name: string | null } | null
  /** Every email address of the person (lowercase) — the key for marketing records. */
  emails: string[]
  /** What the person is across the ERP — the same tags as the Contacts list. */
  tags: ContactTag[]
}

const lc = (e: string | null | undefined) => e?.trim().toLowerCase() || null

export async function resolveContactPerson(
  db: PrismaClient, role: string | null | undefined, userId: string, anchor: ContactAnchor,
): Promise<ContactPerson | null> {
  let leadId = anchor.leadId || null
  let customerIdParam = anchor.customerId || null
  let subscriber: ContactPerson['subscriber'] = null

  // A subscriber opens the lead / guest with the same email when there is one.
  if (anchor.subscriberId && !leadId && !customerIdParam) {
    subscriber = await db.newsletterSubscriber.findUnique({ where: { id: anchor.subscriberId }, select: { id: true, email: true, name: true } })
    if (!subscriber) return null
    const email = subscriber.email.trim()
    const lead = await db.lead.findFirst({
      where: { deletedAt: null, email: { equals: email, mode: 'insensitive' }, ...leadOwnerScope(role, userId) },
      orderBy: { createdAt: 'desc' }, select: { id: true },
    })
    if (lead) leadId = lead.id
    else {
      const guest = await db.customer.findFirst({
        where: { deletedAt: null, email: { equals: email, mode: 'insensitive' }, ...customerAccessScope(role, userId) },
        orderBy: { createdAt: 'desc' }, select: { id: true },
      })
      if (guest) customerIdParam = guest.id
    }
  }

  let customerId: string | null = null
  let twinLeadIds: string[] = []
  if (leadId) {
    const lead = await db.lead.findFirst({
      where: { id: leadId, deletedAt: null, ...leadOwnerScope(role, userId) },
      select: { id: true, name: true, email: true, phoneE164: true, bookingId: true, customerId: true, customerLinkSource: true },
    })
    if (!lead) return null
    customerId = await resolveLeadCustomerId(db, lead)
    // Not a guest: the person's other leads (Freshsales duplicates, a second enquiry) join this one
    if (!customerId) twinLeadIds = await sameLeadPerson(db, lead)
  } else if (customerIdParam) {
    if (!(await canAccessCustomer(db, role, userId, customerIdParam))) return null
    const alive = await db.customer.findFirst({ where: { id: customerIdParam, deletedAt: null }, select: { id: true } })
    if (!alive) return null
    customerId = customerIdParam
  } else if (!subscriber) {
    return null
  }

  // The guest's twin profiles (same name + same email / phone) the user may open
  const otherGuests: ContactPerson['otherGuests'] = []
  if (customerId) {
    const me = await db.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, email: true, phoneE164: true } })
    for (const id of me ? await sameGuestPerson(db, me) : []) {
      if (!(await canAccessCustomer(db, role, userId, id))) continue
      const g = await db.customer.findUnique({ where: { id }, select: { id: true, name: true, email: true } })
      if (g) otherGuests.push(g)
    }
  }

  // Every lead of this person: the guest's (and its twins') leads, else the one opened and its twins.
  const allLeadIds = customerId ? await resolveCustomerLeadIds(db, customerId) : []
  for (const g of otherGuests) for (const id of await resolveCustomerLeadIds(db, g.id)) if (!allLeadIds.includes(id)) allLeadIds.push(id)
  if (leadId && !allLeadIds.includes(leadId)) allLeadIds.unshift(leadId)
  for (const id of twinLeadIds) if (!allLeadIds.includes(id)) allLeadIds.push(id)
  const rows = allLeadIds.length ? await db.lead.findMany({
    where: { id: { in: allLeadIds }, deletedAt: null, ...leadOwnerScope(role, userId) },
    select: {
      id: true, name: true, stage: true, createdAt: true, entrySource: true, customerLinkSource: true, email: true, subscriberId: true,
      leadTag: true, freshsalesContactId: true, freshsalesDealId: true,
      owner: { select: { id: true, name: true } },
      deals: { where: { deletedAt: null, stage: { notIn: ['CLOSED_WON', 'CLOSED_LOST'] } }, select: { id: true }, take: 1 },
    },
  }) : []
  // Opened lead first, then leads with an open deal, then newest.
  rows.sort((a, b) =>
    Number(b.id === leadId) - Number(a.id === leadId)
    || Number(b.deals.length > 0) - Number(a.deals.length > 0)
    || b.createdAt.getTime() - a.createdAt.getTime())

  const customerVisible = !!customerId && (customerIdParam === customerId || await canAccessCustomer(db, role, userId, customerId))
  const customer = customerId && customerVisible
    ? await db.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, email: true, owner: { select: { id: true, name: true } } } })
    : null

  const emails = [...new Set([subscriber?.email, customer?.email, ...otherGuests.map(g => g.email), ...rows.map(l => l.email)].map(lc).filter((e): e is string => !!e))]
  if (!subscriber) {
    const subId = rows.find(l => l.subscriberId)?.subscriberId
    subscriber = subId
      ? await db.newsletterSubscriber.findUnique({ where: { id: subId }, select: { id: true, email: true, name: true } })
      : emails.length
        ? await db.newsletterSubscriber.findFirst({ where: { OR: emails.map(e => ({ email: { equals: e, mode: 'insensitive' as const } })) }, orderBy: { subscribedAt: 'asc' }, select: { id: true, email: true, name: true } })
        : null
  }

  // Tags — the Contacts list's rules (src/lib/contacts-list.ts), for this one person
  const guestIds = [customer?.id, ...otherGuests.map(g => g.id)].filter((x): x is string => !!x)
  const byEmail = emails.map(e => ({ email: { equals: e, mode: 'insensitive' as const } }))
  const leadIds = rows.map(l => l.id)
  const ownerOr = [...(leadIds.length ? [{ leadId: { in: leadIds } }] : []), ...(guestIds.length ? [{ customerId: { in: guestIds } }] : [])]
  const [magnet, subscribed, incomplete, commented] = await Promise.all([
    db.leadMagnetSend.findFirst({
      where: { OR: [...byEmail, ...(rows.length ? [{ leadId: { in: rows.map(l => l.id) } }] : []), ...(guestIds.length ? [{ customerId: { in: guestIds } }] : [])] },
      select: { id: true },
    }).then(m => m ?? (byEmail.length ? db.newsletterSubscriber.findFirst({ where: { source: 'LEAD_MAGNET', OR: byEmail }, select: { id: true } }) : null)),
    byEmail.length ? db.newsletterSubscriber.findFirst({ where: { status: 'SUBSCRIBED', isJunk: false, OR: byEmail }, select: { id: true } }) : null,
    // Incomplete Lead: a refused website form the ERP saved anyway (rescued / handed over from Freshsales)
    ownerOr.length
      ? db.formCapture.findFirst({ where: { outcome: 'rescued', OR: ownerOr }, select: { id: true } })
        .then(f => f ?? db.inquiry.findFirst({ where: { rawPayload: { path: ['erp_via'], equals: 'freshsales' }, OR: ownerOr }, select: { id: true } }))
      : null,
    // Commenter: a comment on a brand's Facebook / Instagram post / ad tied to one of their leads
    leadIds.length ? db.socialComment.findFirst({ where: { leadId: { in: leadIds } }, select: { id: true } }) : null,
  ])
  const has = new Set<ContactTag>(rows.map(l => leadContactTag(l)))
  if (customerId) has.add('GUEST')
  if (magnet) has.add('LEAD_MAGNET')
  if (subscribed) has.add('SUBSCRIBER')
  if (incomplete) has.add('INCOMPLETE_LEAD')
  if (commented) has.add('COMMENTER')

  return {
    leads: rows.map(({ deals, subscriberId: _s, leadTag: _t, freshsalesContactId: _c, freshsalesDealId: _d, ...l }) => ({ ...l, hasOpenDeal: deals.length > 0 })),
    primaryLeadId: rows[0]?.id ?? null,
    hiddenLeadCount: allLeadIds.length - rows.length,
    customer,
    customerHidden: !!customerId && !customerVisible,
    otherGuests,
    subscriber,
    emails,
    tags: CONTACT_TAGS.filter(t => has.has(t)),
  }
}
