import type { PrismaClient } from '@prisma/client'

// Website journey of a subscriber / lead-magnet guest (Marketing › Subscribers and › Lead Magnet
// detail pages). Subscribers aren't leads, so their page views are never claimed onto a record:
// they're found by the browser's samara_vid cookie (visitorId) that each form sends, plus any
// lead with the same address (views on another device that a later enquiry claimed).
//
// Only the visit that ended in the form (Roy, 10 Dec 2026: "from arriving to submitting, not
// everything"): walking back from the submit time, views belong to that visit until a gap longer
// than SESSION_GAP_MS; the thank-you page right after the submit is kept too.

const SESSION_GAP_MS = 30 * 60 * 1000
const AFTER_SUBMIT_MS = 5 * 60 * 1000
// A visit longer than this is a tab left open, not one journey — stop walking back there.
const MAX_VISIT_MS = 24 * 60 * 60 * 1000
const MAX_VIEWS = 2000

export interface JourneyView {
  id: string
  url: string
  referrer: string | null
  title: string | null
  occurredAt: Date
}

/** visitorId off a stored form payload / attribution JSON, if it carries one. */
export function visitorIdOf(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const id = o.visitorId ?? o.visitor_id
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id.trim()) ? id.trim() : null
}

/** The views of the visit that ended in a form submitted at `at` (oldest first). */
function visitBefore(views: JourneyView[], at: number): JourneyView[] {
  let end = -1
  for (let i = 0; i < views.length; i++) if (views[i].occurredAt.getTime() <= at) end = i
  if (end < 0) return []
  // The last view before the submit must be part of the same visit
  if (at - views[end].occurredAt.getTime() > SESSION_GAP_MS) return []
  let start = end
  while (start > 0) {
    const prev = views[start - 1].occurredAt.getTime()
    if (views[start].occurredAt.getTime() - prev > SESSION_GAP_MS || at - prev > MAX_VISIT_MS) break
    start--
  }
  const after = views.slice(end + 1).filter(v => v.occurredAt.getTime() <= at + AFTER_SUBMIT_MS)
  return [...views.slice(start, end + 1), ...after]
}

/**
 * The page views of each visit that ended in one of `submittedAt` (a sign-up, a lead-magnet
 * request), oldest first, without duplicates.
 */
export async function journeyPageViews(
  db: PrismaClient,
  p: { visitorIds: (string | null | undefined)[]; leadIds?: string[]; submittedAt: (Date | string | null | undefined)[] },
): Promise<JourneyView[]> {
  const visitorIds = [...new Set(p.visitorIds.filter((v): v is string => !!v))]
  const leadIds = [...new Set(p.leadIds ?? [])]
  const times = p.submittedAt.filter(Boolean).map(t => new Date(t!).getTime()).filter(t => !Number.isNaN(t))
  if ((!visitorIds.length && !leadIds.length) || !times.length) return []
  const rows = await db.pageView.findMany({
    where: {
      OR: [
        ...(visitorIds.length ? [{ visitorId: { in: visitorIds } }] : []),
        ...(leadIds.length ? [{ leadId: { in: leadIds } }] : []),
      ],
      occurredAt: { gte: new Date(Math.min(...times) - MAX_VISIT_MS), lte: new Date(Math.max(...times) + AFTER_SUBMIT_MS) },
    },
    orderBy: { occurredAt: 'asc' },
    take: MAX_VIEWS,
    select: { id: true, url: true, referrer: true, title: true, occurredAt: true },
  })
  const seen = new Set<string>()
  const out: JourneyView[] = []
  for (const at of times) {
    for (const v of visitBefore(rows, at)) {
      if (seen.has(v.id)) continue
      seen.add(v.id)
      out.push(v)
    }
  }
  return out.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
}
