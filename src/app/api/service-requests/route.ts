import { NextRequest, NextResponse } from 'next/server'
import type { Prisma, ServiceRequestStatus } from '@prisma/client'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { roleMatches } from '@/lib/role-utils'
import {
  SERVICE_REQUEST_CREATOR_ROLES, SERVICE_INVOICE_VIEW_ROLES,
  notifyUsers, salesUserIdsForBooking, sessionActor, salesOwnBookingFilter,
} from '@/lib/service-invoices'

const STATUSES: ServiceRequestStatus[] = ['pending', 'converted', 'rejected', 'cancelled']

// Cruise Director → their own requests. Sales → requests on their own bookings. Finance / Admin → every request.
export async function GET(request: NextRequest) {
  const auth = await requireRole([...SERVICE_REQUEST_CREATOR_ROLES, ...SERVICE_INVOICE_VIEW_ROLES])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const actor = sessionActor(auth.session)
  const ownOnly = !roleMatches(actor.role, SERVICE_INVOICE_VIEW_ROLES)

  const sp = request.nextUrl.searchParams
  const status = sp.get('status')
  const bookingId = sp.get('bookingId')

  const ownBookings = ownOnly ? null : salesOwnBookingFilter(auth.session)
  const where: Prisma.ServiceRequestWhereInput = {
    ...(ownOnly && { requestedById: actor.id }),
    ...(ownBookings && { booking: ownBookings }),
    ...(bookingId && { bookingId }),
    ...(status && STATUSES.includes(status as ServiceRequestStatus) && { status: status as ServiceRequestStatus }),
  }
  const requests = await db.serviceRequest.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }],
    take: 300,
    include: {
      serviceInvoice: { select: { id: true, invoiceNumber: true, status: true } },
      booking: {
        select: {
          id: true, bookingCode: true, startDate: true, endDate: true, salesperson: true,
          customer: { select: { name: true } },
          agent: { select: { name: true } },
          yacht: { select: { name: true } },
          openTrip: { select: { yacht: { select: { name: true } } } },
        },
      },
    },
  })
  return NextResponse.json(requests)
}

export async function POST(request: NextRequest) {
  const auth = await requireRole(SERVICE_REQUEST_CREATOR_ROLES)
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const actor = sessionActor(auth.session)

  const body = await request.json().catch(() => null) as Record<string, unknown> | null
  const serviceName = typeof body?.serviceName === 'string' ? body.serviceName.trim().slice(0, 200) : ''
  const quantity = Number(body?.quantity)
  if (!body?.bookingId || typeof body.bookingId !== 'string') return NextResponse.json({ error: 'Trip is required' }, { status: 400 })
  if (!serviceName) return NextResponse.json({ error: 'Service is required' }, { status: 400 })
  if (!(quantity > 0)) return NextResponse.json({ error: 'Quantity must be more than 0' }, { status: 400 })

  const me = await db.user.findUnique({ where: { id: actor.id }, select: { assignedYachtId: true } })
  if (!me?.assignedYachtId) return NextResponse.json({ error: 'Your account is not assigned to a yacht yet — ask an admin' }, { status: 400 })

  const booking = await db.booking.findUnique({
    where: { id: body.bookingId },
    select: { id: true, bookingCode: true, status: true, yachtId: true, salespersonId: true, openTrip: { select: { yachtId: true } } },
  })
  if (!booking || booking.status === 'cancelled') return NextResponse.json({ error: 'Trip not found' }, { status: 404 })
  if ((booking.openTrip?.yachtId ?? booking.yachtId) !== me.assignedYachtId) {
    return NextResponse.json({ error: 'This trip is not on your yacht' }, { status: 403 })
  }

  const str = (v: unknown, max: number) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
  const created = await db.serviceRequest.create({
    data: {
      bookingId: booking.id,
      serviceName,
      quantity,
      unit: str(body.unit, 40),
      guestLabel: str(body.guestLabel, 200),
      notes: str(body.notes, 1000),
      requestedById: actor.id || null,
      requestedByName: actor.name,
    },
  })

  logActivity({
    userId: actor.id, userName: actor.name, userRole: actor.role,
    action: 'CREATE', entity: 'ServiceRequest', entityId: created.id,
    detail: `Service request: ${serviceName} ×${quantity}${created.unit ? ` ${created.unit}` : ''} — ${booking.bookingCode}`,
  }, db).catch(() => {})

  salesUserIdsForBooking(db, booking.salespersonId).then(ids => notifyUsers(db, ids, {
    type: 'SERVICE_REQUEST',
    title: 'New service request from the yacht',
    body: `${actor.name}: ${serviceName} ×${quantity}${created.unit ? ` ${created.unit}` : ''} — ${booking.bookingCode}`,
    bookingId: booking.id,
  })).catch(() => {})

  return NextResponse.json(created, { status: 201 })
}
