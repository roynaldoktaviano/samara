import { NextRequest, NextResponse } from 'next/server'
import type { Prisma, ServiceInvoiceStatus } from '@prisma/client'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import {
  SERVICE_INVOICE_SALES_ROLES, SERVICE_INVOICE_VIEW_ROLES, SERVICE_CURRENCIES,
  parseItems, computeTotals, nextServiceInvoiceNumber, notifyUsers, financeUserIds, sessionActor, canActAsServiceSales,
  salesOwnBookingFilter, canSeeBooking,
} from '@/lib/service-invoices'

const STATUSES: ServiceInvoiceStatus[] = ['draft', 'requested', 'issued', 'pending_confirmation', 'paid', 'cancelled']

// List of Additional Services invoices. Proof-of-transfer files are left out (they can be
// large data URLs) — GET /api/service-invoices/[id] returns them.
export async function GET(request: NextRequest) {
  const auth = await requireRole(SERVICE_INVOICE_VIEW_ROLES)
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)

  const sp = request.nextUrl.searchParams
  const bookingId = sp.get('bookingId')
  const status = sp.get('status')
  const q = sp.get('q')?.trim()

  // Sales: only invoices on their own bookings.
  const own = salesOwnBookingFilter(auth.session)
  const where: Prisma.ServiceInvoiceWhereInput = {
    ...(own && { booking: own }),
    ...(bookingId && { bookingId }),
    ...(status && STATUSES.includes(status as ServiceInvoiceStatus) && { status: status as ServiceInvoiceStatus }),
    ...(q && {
      OR: [
        { invoiceNumber: { contains: q, mode: 'insensitive' } },
        { booking: { bookingCode: { contains: q, mode: 'insensitive' } } },
        { booking: { customer: { name: { contains: q, mode: 'insensitive' } } } },
        { booking: { agent: { name: { contains: q, mode: 'insensitive' } } } },
        { items: { some: { name: { contains: q, mode: 'insensitive' } } } },
      ],
    }),
  }

  const invoices = await db.serviceInvoice.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 500,
    select: {
      id: true, invoiceNumber: true, bookingId: true, status: true, billToType: true, currency: true,
      subtotal: true, total: true, vatPercent: true, dueDate: true, issuedAt: true, paymentDate: true,
      paymentMethod: true, rejectReason: true, cancelReason: true, confirmedByName: true, confirmedAt: true,
      createdByName: true, createdAt: true, revisedFromId: true, paymentLink: true,
      bank: { select: { name: true } },
      items: { select: { name: true, quantity: true, unit: true }, orderBy: { sortOrder: 'asc' } },
      booking: {
        select: {
          bookingCode: true, tripType: true, startDate: true, endDate: true, salesperson: true, status: true,
          customer: { select: { name: true } },
          agent: { select: { name: true } },
          yacht: { select: { name: true, model: true } },
          openTrip: { select: { title: true, yacht: { select: { name: true } } } },
        },
      },
    },
  })

  return NextResponse.json(invoices)
}

export async function POST(request: NextRequest) {
  const auth = await requireRole(SERVICE_INVOICE_SALES_ROLES)
  if (!auth.ok) return auth.response
  if (!canActAsServiceSales(auth.session.user)) return NextResponse.json({ error: 'Only Sales or the Owner can create service invoices' }, { status: 403 })
  const db = await getDb(auth.session)
  const actor = sessionActor(auth.session)

  const body = await request.json().catch(() => null)
  if (!body?.bookingId) return NextResponse.json({ error: 'Booking is required' }, { status: 400 })

  const parsed = parseItems(body.items)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const booking = await db.booking.findUnique({
    where: { id: body.bookingId },
    select: { id: true, bookingCode: true, status: true, guestCount: true, agentId: true, salespersonId: true },
  })
  if (!booking) return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
  if (!canSeeBooking(auth.session, booking.salespersonId)) return NextResponse.json({ error: 'You can only bill extras on your own bookings' }, { status: 403 })
  if (booking.status === 'cancelled') return NextResponse.json({ error: 'Booking is cancelled' }, { status: 400 })

  const billToType = body.billToType === 'AGENT' && booking.agentId ? 'AGENT' : 'CUSTOMER'
  const currency = SERVICE_CURRENCIES.includes(body.currency) ? body.currency : 'IDR'
  const vatPercent = Math.max(0, Number(body.vatPercent) || 0)
  const { subtotal, total } = computeTotals(parsed.items, vatPercent)
  // "Save & Request Invoice" — straight to Finance instead of staying a draft.
  const requestNow = body.request === true
  const requestIds: string[] = Array.isArray(body.requestIds) ? body.requestIds.filter((x: unknown) => typeof x === 'string') : []

  const invoiceNumber = await nextServiceInvoiceNumber(db, booking.bookingCode)

  const invoice = await db.$transaction(async tx => {
    const created = await tx.serviceInvoice.create({
      data: {
        invoiceNumber,
        bookingId: booking.id,
        status: requestNow ? 'requested' : 'draft',
        billToType,
        currency,
        vatPercent,
        subtotal,
        total,
        paxCount: Number.isInteger(body.paxCount) && body.paxCount > 0 ? body.paxCount : booking.guestCount,
        dueDate: body.dueDate ? new Date(body.dueDate) : null,
        notes: typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null,
        createdById: actor.id || null,
        createdByName: actor.name,
        items: { create: parsed.items.map((it, i) => ({ ...it, sortOrder: i })) },
      },
    })
    if (requestIds.length) {
      await tx.serviceRequest.updateMany({
        where: { id: { in: requestIds }, bookingId: booking.id, status: 'pending' },
        data: { status: 'converted', serviceInvoiceId: created.id, handledById: actor.id || null, handledByName: actor.name, handledAt: new Date() },
      })
    }
    return created
  })

  if (requestIds.length) {
    const reqs = await db.serviceRequest.findMany({ where: { serviceInvoiceId: invoice.id }, select: { requestedById: true, serviceName: true } })
    notifyUsers(db, reqs.map(r => r.requestedById), {
      type: 'SERVICE_REQUEST_CONVERTED',
      title: 'Service request taken by Sales',
      body: `${reqs.map(r => r.serviceName).join(', ')} (${booking.bookingCode}) is being invoiced as ${invoiceNumber}`,
      bookingId: booking.id,
    }).catch(() => {})
  }

  logActivity({
    userId: actor.id, userName: actor.name, userRole: actor.role,
    action: 'CREATE', entity: 'ServiceInvoice', entityId: invoice.id,
    detail: `${requestNow ? 'Request' : 'Draft'} service invoice ${invoiceNumber} (${booking.bookingCode}) — ${currency} ${total}`,
  }, db).catch(() => {})

  if (requestNow) {
    financeUserIds(db).then(ids => notifyUsers(db, ids, {
      type: 'SERVICE_INVOICE_REQUESTED',
      title: 'Service invoice requested by Sales',
      body: `${invoiceNumber} (${booking.bookingCode}) — ${parsed.items.map(i => i.name).join(', ')} · requested by ${actor.name}`,
      bookingId: booking.id,
    })).catch(() => {})
  }

  return NextResponse.json(invoice, { status: 201 })
}
