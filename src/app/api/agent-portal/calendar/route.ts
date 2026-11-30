import { NextRequest, NextResponse } from 'next/server'
import { sortCabins } from '@/lib/cabin-order'
import { resolveAgentPortalSession } from '@/lib/agent-portal-access'

// Same booking + openTrip query shape as src/app/api/public/calendar/route.ts, scoped to
// a single yachtId (the portal shows one yacht's calendar at a time) and resolved via the
// agent-portal-access cookie instead of cal-access.
export async function GET(request: NextRequest) {
  const session = await resolveAgentPortalSession(request)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // Availability is trade-only — press/media accounts never get the calendar.
  if (session.role !== 'agent') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const { db } = session

  const { searchParams } = new URL(request.url)
  const yachtId = searchParams.get('yachtId')
  if (!yachtId) return NextResponse.json({ error: 'yachtId is required' }, { status: 400 })

  // Agents only ever see today onwards — past bookings are our history, not theirs.
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  try {
    const [bookings, openTrips, internalEvents] = await Promise.all([
      db.booking.findMany({
        where: { status: { not: 'cancelled' }, yachtId, endDate: { gte: today } },
        select: { id: true, startDate: true, endDate: true, status: true, tripType: true },
        orderBy: { startDate: 'asc' },
        take: 1000,
      }),
      // Explicit selects (not include) — only what the cabin grid needs, so no guest/booking
      // details leave the server and the query doesn't depend on every Booking column.
      db.openTrip.findMany({
        where: { status: { not: 'cancelled' }, yachtId, endDate: { gte: today } },
        select: {
          id: true, title: true, destination: true, startDate: true, endDate: true, status: true,
          bookings: {
            where: { status: { not: 'cancelled' } },
            select: { status: true, guests: { select: { cabinId: true } } },
          },
          yacht: { select: { cabins: { select: { id: true, name: true }, orderBy: { name: 'asc' } } } },
        },
        orderBy: { startDate: 'asc' },
      }),
      // internalOnly:false events (this yacht, or company-wide) also block this feed —
      // surfaced as a plain "booked" range, same reasoning as public/calendar's route.
      db.internalEvent.findMany({
        where: { internalOnly: false, endDate: { gte: today }, OR: [{ yachtId }, { yachtId: null }] },
        select: { id: true, startDate: true, endDate: true },
      }),
    ])

    const trips = openTrips.map(t => {
      const cabinMap: Record<string, string | null> = {}
      t.bookings.forEach(b => {
        b.guests.forEach(g => {
          if (g.cabinId) cabinMap[g.cabinId] = b.status
        })
      })
      const spotsAvailable = t.yacht.cabins.filter(c => !cabinMap[c.id]).length
      return {
        id: t.id,
        title: t.title,
        destination: t.destination,
        startDate: t.startDate,
        endDate: t.endDate,
        status: t.status,
        spotsAvailable,
        maxCapacity: t.yacht.cabins.length,
        cabinStatuses: sortCabins(t.yacht.cabins).map(c => ({
          id: c.id,
          name: c.name,
          bookingStatus: cabinMap[c.id] ?? null,
        })),
      }
    })

    const safeBookings = bookings.map(b => ({
      id: b.id, startDate: b.startDate, endDate: b.endDate, status: b.status, tripType: b.tripType,
    }))
    const eventBookings = internalEvents.map(ev => ({
      id: `internal-${ev.id}`, startDate: ev.startDate, endDate: ev.endDate, status: 'confirmed', tripType: 'PRIVATE_CHARTER',
    }))

    return NextResponse.json({ bookings: [...safeBookings, ...eventBookings], openTrips: trips })
  } catch (e) { console.error(e); return NextResponse.json({ error: 'Failed to load calendar' }, { status: 500 }) }
}
