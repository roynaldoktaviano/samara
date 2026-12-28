import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { SERVICE_REQUEST_CREATOR_ROLES, sessionActor } from '@/lib/service-invoices'

// Trips a Cruise Director can raise a service request for: bookings on their assigned yacht
// that are running now or start within the next 90 days (ended up to 3 days ago still shows,
// for extras settled right after disembarkation).
export async function GET() {
  const auth = await requireRole(SERVICE_REQUEST_CREATOR_ROLES)
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const actor = sessionActor(auth.session)

  const me = await db.user.findUnique({ where: { id: actor.id }, select: { assignedYacht: { select: { id: true, name: true } } } })
  if (!me?.assignedYacht) return NextResponse.json({ yacht: null, trips: [] })
  const yachtId = me.assignedYacht.id

  const now = Date.now()
  const trips = await db.booking.findMany({
    where: {
      status: { notIn: ['cancelled', 'on_hold'] },
      OR: [{ yachtId }, { openTrip: { yachtId } }],
      endDate: { gte: new Date(now - 3 * 86400000) },
      startDate: { lte: new Date(now + 90 * 86400000) },
    },
    orderBy: { startDate: 'asc' },
    take: 60,
    select: {
      id: true, bookingCode: true, tripType: true, startDate: true, endDate: true,
      customer: { select: { name: true } },
      guests: { select: { isLead: true, customer: { select: { name: true } } }, orderBy: [{ isLead: 'desc' }, { id: 'asc' }] },
    },
  })
  return NextResponse.json({ yacht: me.assignedYacht, trips })
}
