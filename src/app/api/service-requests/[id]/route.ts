import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import {
  SERVICE_REQUEST_CREATOR_ROLES, SERVICE_INVOICE_SALES_ROLES, notifyUsers, sessionActor, canActAsServiceSales, canSeeBooking,
} from '@/lib/service-invoices'

// action: 'cancel' (the Cruise Director who raised it) | 'reject' (Sales, with a reason).
// Converting into an invoice goes through POST /api/service-invoices with requestIds.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole([...SERVICE_REQUEST_CREATOR_ROLES, ...SERVICE_INVOICE_SALES_ROLES])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const actor = sessionActor(auth.session)
  const { id } = await params
  const body = await request.json().catch(() => ({})) as { action?: string; reason?: string }

  const req = await db.serviceRequest.findUnique({ where: { id }, include: { booking: { select: { bookingCode: true, salespersonId: true } } } })
  if (!req) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (req.status !== 'pending') return NextResponse.json({ error: 'This request was already handled' }, { status: 400 })

  if (body.action === 'cancel') {
    if (req.requestedById !== actor.id) return NextResponse.json({ error: 'Only the requester can cancel it' }, { status: 403 })
    await db.serviceRequest.update({ where: { id }, data: { status: 'cancelled', handledAt: new Date() } })
  } else if (body.action === 'reject') {
    if (!canActAsServiceSales(auth.session.user)) return NextResponse.json({ error: 'Only Sales or the Owner can reject' }, { status: 403 })
    if (!canSeeBooking(auth.session, req.booking.salespersonId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const reason = body.reason?.trim()
    if (!reason) return NextResponse.json({ error: 'A reason is required' }, { status: 400 })
    await db.serviceRequest.update({
      where: { id },
      data: { status: 'rejected', rejectReason: reason, handledById: actor.id || null, handledByName: actor.name, handledAt: new Date() },
    })
    notifyUsers(db, [req.requestedById], {
      type: 'SERVICE_REQUEST_REJECTED',
      title: 'Service request rejected',
      body: `${req.serviceName} (${req.booking.bookingCode}): ${reason}`,
      bookingId: req.bookingId,
    }).catch(() => {})
  } else {
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  }

  logActivity({
    userId: actor.id, userName: actor.name, userRole: actor.role,
    action: body.action === 'cancel' ? 'CANCEL' : 'REJECT', entity: 'ServiceRequest', entityId: id,
    detail: `${body.action === 'cancel' ? 'Cancel' : 'Reject'} service request ${req.serviceName} — ${req.booking.bookingCode}${body.reason ? ` (${body.reason.trim()})` : ''}`,
  }, db).catch(() => {})

  return NextResponse.json({ ok: true })
}
