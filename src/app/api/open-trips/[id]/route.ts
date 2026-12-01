import { NextRequest, NextResponse } from 'next/server'
import { sortCabins } from '@/lib/cabin-order'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { roleMatches } from '@/lib/role-utils'
import { renumberTripYear } from '@/lib/openTripNumbering'
import { requireOpenTripEditor, activityActor } from '@/lib/open-trip-access'
import { logActivity } from '@/lib/activity'

const ymd = (d: Date) => d.toISOString().slice(0, 10)

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  try {
    const { id } = await params
    const { searchParams } = new URL(req.url)
    // Admin-only: let past-dated trips stay bookable (for backfilling historical bookings)
    const role = (session.user as { role?: string }).role ?? ''
    const includePast = searchParams.get('includePast') === '1' && roleMatches(role, ['ADMIN', 'SUPER_ADMIN'])

    const trip = await db.openTrip.findUnique({
      where: { id },
      include: {
        yacht: {
          include: {
            cabins: { orderBy: { name: 'asc' } },
          },
        },
        bookings: {
          where: { status: { not: 'cancelled' } },
          include: {
            customer:        { select: { id: true, name: true } },
            agent:           { select: { name: true } },
            salespersonUser: { select: { name: true } },
            guests: {
              include: {
                customer: { select: { id: true, name: true } },
                cabin: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    })

    if (!trip) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // Build cabin availability map
    const occupancyMap: Record<string, { guests: { id: string; bgId: string; name: string }[]; bookingStatus: string | null; salesperson: string; salespersonId: string | null; bookingId: string; bookingCode: string }> = {}
    trip.bookings.forEach(b => {
      const sales = b.salespersonUser?.name ?? b.salesperson ?? b.agent?.name ?? 'Direct'
      b.guests.forEach(g => {
        if (g.cabinId) {
          if (!occupancyMap[g.cabinId]) occupancyMap[g.cabinId] = { guests: [], bookingStatus: b.status, salesperson: sales, salespersonId: b.salespersonId ?? null, bookingId: b.id, bookingCode: b.bookingCode }
          // Placeholder pax (cabin reserved, name TBD) has no customer yet — still occupies the seat.
          occupancyMap[g.cabinId].guests.push({ id: g.customer?.id ?? g.id, bgId: g.id, name: g.customer?.name ?? 'TBD' })
        }
      })
    })

    const cabins = sortCabins(trip.yacht.cabins).map(c => {
      const occ      = occupancyMap[c.id] ?? { guests: [], bookingStatus: null, salesperson: '', salespersonId: null }
      const cap      = c.capacity ?? 2
      const occupied = occ.guests.length
      const spotsLeft = Math.max(0, cap - occupied)
      const isFull   = occupied >= cap
      return {
        id: c.id,
        name: c.name,
        deck: c.deck,
        bedType: c.bedType,
        capacity: cap,
        occupied,
        spotsLeft,
        isFull,
        guests: occ.guests,
        bookingStatus: occ.bookingStatus,
        salesperson:   occ.salesperson,
        salespersonId: occ.salespersonId,
        bookingId:     occ.bookingId   ?? null,
        bookingCode:   occ.bookingCode ?? null,
      }
    })

    const bookedCabins    = cabins.filter(c => c.isFull).length
    const totalCabins     = cabins.length
    const spotsAvailable  = Math.max(0, totalCabins - bookedCabins)

    // Check for overlapping private charter (handles legacy data before auto-close)
    const blockingPC = trip.status !== 'cancelled' ? await db.booking.findFirst({
      where: {
        yachtId:  trip.yachtId,
        tripType: 'PRIVATE_CHARTER',
        status:   { not: 'cancelled' },
        startDate: { lt: trip.endDate },
        endDate:   { gt: trip.startDate },
      },
      select: { bookingCode: true },
    }) : null

    let effectiveStatus = trip.status
    let closedReason    = (trip as { closedReason?: string | null }).closedReason ?? null
    if (blockingPC) {
      effectiveStatus = 'closed'
      closedReason    = closedReason ?? `Dialihkan ke Private Charter ${blockingPC.bookingCode}`
      if (trip.status !== 'closed') {
        db.openTrip.update({ where: { id }, data: { status: 'closed' } })
          .then(() => renumberTripYear(db, trip.yachtId, new Date(trip.endDate).getFullYear()))
          .catch(() => {})
      }
    } else if (trip.status !== 'cancelled' && trip.status !== 'closed') {
      if (new Date() >= new Date(trip.startDate) && !includePast) effectiveStatus = 'closed'
      else if (spotsAvailable === 0)              effectiveStatus = 'full'
      else                                        effectiveStatus = 'open'
    }

    return NextResponse.json({
      ...trip,
      status: effectiveStatus,
      closedReason,
      cabins,
      spotsBooked: bookedCabins,
      spotsAvailable,
    })
  } catch (error) {
    console.error('Error fetching open trip detail:', error)
    return NextResponse.json({ error: 'Failed to fetch trip detail' }, { status: 500 })
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const editorSession = await requireOpenTripEditor()
  if (!editorSession) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const db = await getDb(editorSession)
  try {
    const { id } = await params
    const existing = await db.openTrip.findUnique({ where: { id }, select: { title: true, startDate: true, endDate: true, yachtId: true } })
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // Booking.openTrip is onDelete: SetNull — deleting a trip that still has live bookings
    // would silently orphan those guests from their trip. Make the user move or cancel them first.
    const activeBookings = await db.booking.count({ where: { openTripId: id, status: { not: 'cancelled' } } })
    if (activeBookings > 0) {
      return NextResponse.json({
        error: `This trip still has ${activeBookings} active booking${activeBookings === 1 ? '' : 's'}. Move or cancel them first, or set the trip status to Cancelled instead.`,
      }, { status: 409 })
    }

    await db.$transaction(async (tx) => {
      await tx.openTrip.delete({ where: { id } })
      await renumberTripYear(tx, existing.yachtId, existing.endDate.getFullYear())
    })

    await logActivity({
      ...activityActor(editorSession), action: 'DELETE', entity: 'OpenTrip', entityId: id,
      detail: `Deleted open trip "${existing.title}" (${ymd(existing.startDate)} → ${ymd(existing.endDate)})`,
    }, db)

    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('Error deleting open trip:', error)
    return NextResponse.json({ error: 'Failed to delete open trip' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const editorSession = await requireOpenTripEditor()
  if (!editorSession) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const db = await getDb(editorSession)
  try {
    const { id } = await params
    const body = await request.json()
    const { title, description, destination, destinationId, region, departurePort, arrivalPort, status, pricePerCabin, startDate, endDate, yachtId } = body

    const existing = await db.openTrip.findUnique({ where: { id }, select: { title: true, startDate: true, endDate: true, yachtId: true, status: true, pricePerCabin: true, destination: true } })
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const oldYear = existing.endDate.getFullYear()

    const trip = await db.$transaction(async (tx) => {
      const updated = await tx.openTrip.update({
        where: { id },
        data: {
          ...(title         !== undefined && { title }),
          ...(description   !== undefined && { description: description || null }),
          ...(destination   !== undefined && { destination }),
          ...(destinationId !== undefined && { destinationId: destinationId || null }),
          ...(region        !== undefined && { region: region || null }),
          ...(departurePort !== undefined && { departurePort: departurePort || null }),
          ...(arrivalPort   !== undefined && { arrivalPort: arrivalPort || null }),
          ...(status        !== undefined && { status }),
          ...(pricePerCabin !== undefined && { pricePerCabin: parseFloat(pricePerCabin) || 0 }),
          ...(startDate     !== undefined && { startDate: new Date(startDate) }),
          ...(endDate       !== undefined && { endDate:   new Date(endDate) }),
          ...(yachtId       !== undefined && { yachtId }),
        },
      })

      if (startDate !== undefined || endDate !== undefined || status !== undefined || yachtId !== undefined) {
        const newYear = updated.endDate.getFullYear()
        const pairs = new Set([`${existing.yachtId}|${oldYear}`, `${updated.yachtId}|${newYear}`])
        for (const key of pairs) {
          const [yid, yr] = key.split('|')
          await renumberTripYear(tx, yid, Number(yr))
        }
      }

      return tx.openTrip.findUniqueOrThrow({
        where: { id },
        include: { yacht: { select: { id: true, name: true } } },
      })
    })

    // Sales and Marketing now move trips around themselves — keep a who-changed-what trail.
    const changes: string[] = []
    if (ymd(existing.startDate) !== ymd(trip.startDate) || ymd(existing.endDate) !== ymd(trip.endDate)) {
      changes.push(`dates ${ymd(existing.startDate)} → ${ymd(existing.endDate)} changed to ${ymd(trip.startDate)} → ${ymd(trip.endDate)}`)
    }
    if (existing.yachtId !== trip.yachtId) changes.push(`yacht changed to ${trip.yacht.name}`)
    if (existing.status !== trip.status) changes.push(`status ${existing.status} → ${trip.status}`)
    if (existing.pricePerCabin !== trip.pricePerCabin) changes.push(`price/cabin ${existing.pricePerCabin} → ${trip.pricePerCabin}`)
    if (existing.destination !== trip.destination) changes.push(`destination ${existing.destination} → ${trip.destination}`)
    if (existing.title !== trip.title) changes.push(`title "${existing.title}" → "${trip.title}"`)
    await logActivity({
      ...activityActor(editorSession), action: 'UPDATE', entity: 'OpenTrip', entityId: id,
      detail: `Edited open trip "${trip.title}"${changes.length ? `: ${changes.join('; ')}` : ''}`,
    }, db)

    return NextResponse.json(trip)
  } catch (error) {
    console.error('Error updating open trip:', error)
    return NextResponse.json({ error: 'Failed to update trip' }, { status: 500 })
  }
}
