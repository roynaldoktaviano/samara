import type { PrismaClient } from '@prisma/client'

// Website journey of a subscriber / lead-magnet guest (Marketing › Subscribers and › Lead Magnet
// detail pages). Subscribers aren't leads, so their page views are never claimed onto a record:
// they're found by the browser's samara_vid cookie (visitorId) that each form sends, plus any
// lead with the same address (views on another device that a later enquiry claimed).

const MAX_VIEWS = 500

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

export async function journeyPageViews(
  db: PrismaClient,
  p: { visitorIds: (string | null | undefined)[]; leadIds?: string[] },
): Promise<JourneyView[]> {
  const visitorIds = [...new Set(p.visitorIds.filter((v): v is string => !!v))]
  const leadIds = [...new Set(p.leadIds ?? [])]
  if (!visitorIds.length && !leadIds.length) return []
  const rows = await db.pageView.findMany({
    where: {
      OR: [
        ...(visitorIds.length ? [{ visitorId: { in: visitorIds } }] : []),
        ...(leadIds.length ? [{ leadId: { in: leadIds } }] : []),
      ],
    },
    orderBy: { occurredAt: 'desc' },
    take: MAX_VIEWS,
    select: { id: true, url: true, referrer: true, title: true, occurredAt: true },
  })
  return rows.reverse()
}
