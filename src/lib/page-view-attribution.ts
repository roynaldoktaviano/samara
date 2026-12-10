// Page views → per-deal ad attribution (marketing audit 2026-11-24): a known visitor who lands from
// an ad (gclid / utm cpc …) — before or after their enquiry — counts for the deal whose window that
// click falls in (src/lib/deal-attribution.ts), so "assisted" clicks and late gclids are kept.
import type { PrismaClient } from '@prisma/client'
import { refreshPersonDeals } from '@/lib/deal-attribution'

export const AD_URL_RE = /[?&](gclid|gbraid|wbraid|gad_source|utm_source|utm_medium)=/i
type Owner = { leadId?: string | null; customerId?: string | null }
const PREVIOUS_FORM_GRACE_MS = 5 * 60 * 1000

/** The lead / guest a browser cookie already belongs to (claimed by an earlier form), if any. */
export async function ownerOfVisitor(db: PrismaClient, visitorId: string): Promise<Owner | null> {
  const row = await db.pageView.findFirst({
    where: { visitorId, OR: [{ leadId: { not: null } }, { customerId: { not: null } }] },
    orderBy: { occurredAt: 'desc' },
    select: { leadId: true, customerId: true },
  })
  if (!row) return null
  return row.customerId ? { customerId: row.customerId } : { leadId: row.leadId }
}

/**
 * A form from this browser just resolved to `owner`: it takes the browser's still-unowned views plus
 * every view since the browser's previous form (submitted before `submittedAt`), even when an earlier
 * submitter already holds them. One device, several people (staff testing, an agent enquiring for
 * several clients): the latest form gets the pages browsed since the last one; earlier pages stay
 * with whoever submitted then. The same person submitting again just keeps their own views.
 */
export async function claimVisitorPageViews(db: PrismaClient, visitorId: string, owner: Owner, submittedAt: Date): Promise<void> {
  const prev = await db.$queryRaw<{ at: Date | null }[]>`
    SELECT max("createdAt") AS at FROM "Inquiry"
    WHERE "createdAt" < ${submittedAt}
      AND coalesce("rawPayload"->>'visitorId', "rawPayload"->>'visitor_id') = ${visitorId}`
  // The previous form's own thank-you redirect (seconds later) still belongs to whoever sent it.
  const since = prev[0]?.at ? new Date(prev[0].at.getTime() + PREVIOUS_FORM_GRACE_MS) : null
  const claimable = {
    visitorId,
    OR: [
      { leadId: null, customerId: null },
      ...(since ? [{ occurredAt: { gt: since } }] : []),
    ],
  }
  // Whoever held these views until now: their deals lose them, so they get re-attributed too.
  const previous = (await db.pageView.findMany({
    where: claimable,
    distinct: ['leadId', 'customerId'],
    select: { leadId: true, customerId: true },
  })).filter(p => owner.customerId ? p.customerId !== owner.customerId : p.leadId !== owner.leadId)
  await db.pageView.updateMany({
    where: claimable,
    data: owner.customerId ? { customerId: owner.customerId, leadId: null } : { leadId: owner.leadId, customerId: null },
  })
  await recordVisitorPaidViews(db, visitorId, owner)
  for (const p of previous) {
    if (p.leadId || p.customerId) await refreshPersonDeals(db, p).catch(e => console.error('[pageview] re-attribute previous owner', e))
  }
}

/** After a form claimed this visitor's page views: their deals take any ad landings among them. */
export async function recordVisitorPaidViews(db: PrismaClient, visitorId: string, owner: Owner): Promise<void> {
  const ad = await db.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM "PageView"
    WHERE "visitorId" = ${visitorId} AND url ~* '[?&](gclid|gbraid|wbraid|gad_source|utm_source|utm_medium)='`
  if (Number(ad[0]?.n ?? 0) > 0) await refreshPersonDeals(db, owner)
}
