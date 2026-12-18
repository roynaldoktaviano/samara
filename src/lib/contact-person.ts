import type { PrismaClient } from '@prisma/client'
import { leadOwnerScope } from './lead-access'
import { canAccessCustomer, customerAccessScope } from './customer-access'
import { resolveCustomerLeadIds, resolveLeadCustomerId } from './customer-lead-link'

/**
 * One person across every record the ERP keeps of them — the Contact profile (Freshsales-style):
 *  - Lead(s)   — enquiries / chats / pipeline (Lead.customerId ties them to the guest)
 *  - Guest     — Customer: bookings, trips, guest form
 *  - Marketing — NewsletterSubscriber, lead-magnet requests, campaign / welcome emails: these live
 *                by email address (subscribers aren't leads), so they're matched on the person's emails.
 * Opened from any of them (`leadId` / `customerId` / `subscriberId`). Records the user may not
 * open (a SALES rep's lead tied to another rep's guest) are only counted, never returned.
 */
export type ContactAnchor = { leadId?: string | null; customerId?: string | null; subscriberId?: string | null }

export type ContactPerson = {
  leads: { id: string; name: string; stage: string; createdAt: Date; entrySource: string | null; customerLinkSource: string | null; email: string | null; owner: { id: string; name: string | null } | null; hasOpenDeal: boolean }[]
  primaryLeadId: string | null
  hiddenLeadCount: number
  customer: { id: string; name: string; email: string | null; owner: { id: string; name: string | null } | null } | null
  customerHidden: boolean
  subscriber: { id: string; email: string; name: string | null } | null
  /** Every email address of the person (lowercase) — the key for marketing records. */
  emails: string[]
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
  if (leadId) {
    const lead = await db.lead.findFirst({
      where: { id: leadId, deletedAt: null, ...leadOwnerScope(role, userId) },
      select: { id: true, email: true, phoneE164: true, bookingId: true, customerId: true, customerLinkSource: true },
    })
    if (!lead) return null
    customerId = await resolveLeadCustomerId(db, lead)
  } else if (customerIdParam) {
    if (!(await canAccessCustomer(db, role, userId, customerIdParam))) return null
    const alive = await db.customer.findFirst({ where: { id: customerIdParam, deletedAt: null }, select: { id: true } })
    if (!alive) return null
    customerId = customerIdParam
  } else if (!subscriber) {
    return null
  }

  // Every lead of this person: the guest's leads, else just the one opened.
  const allLeadIds = customerId ? await resolveCustomerLeadIds(db, customerId) : []
  if (leadId && !allLeadIds.includes(leadId)) allLeadIds.unshift(leadId)
  const rows = allLeadIds.length ? await db.lead.findMany({
    where: { id: { in: allLeadIds }, deletedAt: null, ...leadOwnerScope(role, userId) },
    select: {
      id: true, name: true, stage: true, createdAt: true, entrySource: true, customerLinkSource: true, email: true, subscriberId: true,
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

  const emails = [...new Set([subscriber?.email, customer?.email, ...rows.map(l => l.email)].map(lc).filter((e): e is string => !!e))]
  if (!subscriber) {
    const subId = rows.find(l => l.subscriberId)?.subscriberId
    subscriber = subId
      ? await db.newsletterSubscriber.findUnique({ where: { id: subId }, select: { id: true, email: true, name: true } })
      : emails.length
        ? await db.newsletterSubscriber.findFirst({ where: { OR: emails.map(e => ({ email: { equals: e, mode: 'insensitive' as const } })) }, orderBy: { subscribedAt: 'asc' }, select: { id: true, email: true, name: true } })
        : null
  }

  return {
    leads: rows.map(({ deals, subscriberId: _s, ...l }) => ({ ...l, hasOpenDeal: deals.length > 0 })),
    primaryLeadId: rows[0]?.id ?? null,
    hiddenLeadCount: allLeadIds.length - rows.length,
    customer,
    customerHidden: !!customerId && !customerVisible,
    subscriber,
    emails,
  }
}
