import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { SERVICE_INVOICE_VIEW_ROLES, salesOwnBookingFilter, canSeeBooking } from '@/lib/service-invoices'

// Booking picker + prefill data for the service invoice editor:
//   ?id=<bookingId>  → that one booking (with guests)
//   ?q=<text>        → up to 20 non-cancelled bookings matching code / guest / agent
export async function GET(request: NextRequest) {
  const auth = await requireRole(SERVICE_INVOICE_VIEW_ROLES)
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)

  const id = request.nextUrl.searchParams.get('id')
  const q = request.nextUrl.searchParams.get('q')?.trim() ?? ''

  const select = {
    id: true, bookingCode: true, tripType: true, startDate: true, endDate: true, status: true,
    guestCount: true, salesperson: true, salespersonId: true, agentId: true, yachtId: true,
    customer: { select: { name: true } },
    agent: { select: { name: true } },
    yacht: { select: { name: true } },
    openTrip: { select: { yachtId: true, yacht: { select: { name: true } } } },
    guests: { select: { isLead: true, customer: { select: { name: true } } }, orderBy: [{ isLead: 'desc' as const }, { id: 'asc' as const }] },
  } satisfies Prisma.BookingSelect

  if (id) {
    const b = await db.booking.findUnique({ where: { id }, select })
    if (!b || !canSeeBooking(auth.session, b.salespersonId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json(b)
  }

  const where: Prisma.BookingWhereInput = {
    status: { notIn: ['cancelled'] },
    isComplimentary: false,
    // Sales pick only from their own bookings.
    ...salesOwnBookingFilter(auth.session),
    ...(q && {
      OR: [
        { bookingCode: { contains: q, mode: 'insensitive' } },
        { customer: { name: { contains: q, mode: 'insensitive' } } },
        { agent: { name: { contains: q, mode: 'insensitive' } } },
        { guests: { some: { customer: { name: { contains: q, mode: 'insensitive' } } } } },
      ],
    }),
    // Without a search, list trips around today first (most extras are sold close to departure).
    ...(!q && { endDate: { gte: new Date(Date.now() - 14 * 86400000) } }),
  }
  const bookings = await db.booking.findMany({
    where,
    select,
    orderBy: { startDate: q ? 'desc' : 'asc' },
    take: 20,
  })
  return NextResponse.json(bookings)
}
