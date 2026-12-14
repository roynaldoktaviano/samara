import { NextRequest, NextResponse } from 'next/server'
import { withRetry } from '@/lib/db'
import { resolveTenantByLookup } from '@/lib/resolve-tenant'

// What a taken day is used for. OVERHAUL and COMPANY_NEED both collapse to 'unavailable'
// so the reason behind those blocks stays internal.
type DayKind = 'booked' | 'crossing' | 'docking' | 'unavailable'

// Where two kinds overlap on one day (e.g. a crossing that ends the morning a charter
// starts), the higher-priority kind is the one shown.
const PRIORITY: Record<DayKind, number> = { booked: 4, crossing: 3, docking: 2, unavailable: 1 }

const EVENT_KIND: Record<string, DayKind> = {
  CROSSING: 'crossing',
  DOCKING: 'docking',
  OVERHAUL: 'unavailable',
  COMPANY_NEED: 'unavailable',
}

const DAY_MS = 86_400_000

function dayKey(d: Date) {
  return d.toISOString().split('T')[0]
}

// Every calendar day from start to end, both inclusive.
function eachDay(start: Date, end: Date, fn: (key: string) => void) {
  const d = new Date(start)
  d.setHours(0, 0, 0, 0)
  const last = new Date(end)
  last.setHours(0, 0, 0, 0)
  while (d <= last) {
    fn(dayKey(d))
    d.setDate(d.getDate() + 1)
  }
}

// Public, unauthenticated, single-yacht calendar feed. Returns only which days are taken
// and what for (booked / crossing / docking / unavailable), plus the booked nights for the
// counter. No customer, status, price, or trip info leaks here, since this route is meant
// to be shared as a plain link for one boat.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ yachtId: string }> }) {
  const { yachtId } = await params

  try {
    // No session on this public route, so the yacht's tenant is found by scanning — a
    // plain `db` lookup only ever hits the default tenant and 404s for every other one.
    const found = await resolveTenantByLookup(client => client.yacht.findFirst({
      where: { id: yachtId, deletedAt: null },
      select: { id: true, name: true },
    }))
    if (!found) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const { db, record: yacht } = found

    const [bookings, openTrips, internalEvents] = await withRetry(db, () => Promise.all([
      db.booking.findMany({
        where: { yachtId, status: { not: 'cancelled' } },
        select: { startDate: true, endDate: true },
      }),
      db.openTrip.findMany({
        where: { yachtId, status: { not: 'cancelled' } },
        select: { startDate: true, endDate: true },
      }),
      // Only internalOnly:false events (this yacht, or company-wide) reach this public feed.
      db.internalEvent.findMany({
        where: { internalOnly: false, OR: [{ yachtId }, { yachtId: null }] },
        select: { type: true, startDate: true, endDate: true },
      }),
    ]))

    const days: Record<string, DayKind> = {}
    const mark = (start: Date, end: Date, kind: DayKind) =>
      eachDay(start, end, key => {
        const cur = days[key]
        if (!cur || PRIORITY[kind] > PRIORITY[cur]) days[key] = kind
      })

    // A booked night is the night starting on that date: a trip from the 23rd to the 30th
    // is 7 nights (23rd–29th). Same-day trips have no night. Kept as a set of dates so
    // back-to-back or overlapping trips never count the same night twice.
    const nights = new Set<string>()
    const markTrip = (start: Date, end: Date) => {
      mark(start, end, 'booked')
      const lastNight = new Date(end.getTime() - DAY_MS)
      if (lastNight >= start) eachDay(start, lastNight, key => nights.add(key))
    }

    bookings.forEach(b => markTrip(b.startDate, b.endDate))
    openTrips.forEach(t => markTrip(t.startDate, t.endDate))
    internalEvents.forEach(e => mark(e.startDate, e.endDate, EVENT_KIND[e.type] ?? 'unavailable'))

    return NextResponse.json({
      yachtName: yacht.name,
      days,
      bookedNights: [...nights].sort(),
    })
  } catch (err) {
    console.error('kapal calendar error:', err)
    return NextResponse.json({ error: 'Failed to load calendar' }, { status: 500 })
  }
}
