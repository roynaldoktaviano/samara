import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { splitName, bookingAmounts } from '@/lib/flywire'

// GET /api/finance/flywire/lookup?q=SL1 — open invoices to attach a Flywire link to, with the
// guest's details pre-split for the payer form.
export async function GET(request: NextRequest) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'FINANCE'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const q = request.nextUrl.searchParams.get('q')?.trim() ?? ''
  const paymentId = request.nextUrl.searchParams.get('paymentId')

  const payments = await db.payment.findMany({
    where: {
      ...(paymentId ? { id: paymentId } : {
        status: { in: ['requested', 'invoice_ready', 'pending_confirmation', 'rejected'] },
        ...(q ? {
          OR: [
            { invoiceNumber: { contains: q, mode: 'insensitive' } },
            { booking: { bookingCode: { contains: q, mode: 'insensitive' } } },
            { booking: { customer: { name: { contains: q, mode: 'insensitive' } } } },
            { booking: { customer: { email: { contains: q, mode: 'insensitive' } } } },
          ],
        } : {}),
      }),
    },
    orderBy: { createdAt: 'desc' },
    take: 25,
    select: {
      id: true, invoiceNumber: true, paymentType: true, amount: true, currency: true, exchangeRate: true, status: true,
      booking: {
        select: {
          id: true, bookingCode: true, totalPrice: true, depositPaid: true, currency: true,
          customer: { select: { name: true, firstName: true, lastName: true, email: true, phone: true, phoneE164: true } },
        },
      },
      flywireRequests: { where: { status: 'ACTIVE' }, select: { id: true, reference: true, publicLink: true }, take: 1 },
    },
  })

  // Full money picture only for the invoice being opened (one extra query per booking).
  const amounts = paymentId && payments[0] ? await bookingAmounts(db, payments[0].booking.id) : null

  return NextResponse.json(payments.map(p => {
    const c = p.booking.customer
    const { firstName, lastName } = splitName(c.name, c.firstName, c.lastName)
    const phone = c.phoneE164 ?? (c.phone?.trim().startsWith('+') ? c.phone.replace(/[\s\-().]/g, '') : '')
    return {
      id: p.id,
      invoiceNumber: p.invoiceNumber,
      paymentType: p.paymentType,
      amount: p.amount,
      status: p.status,
      bookingId: p.booking.id,
      bookingCode: p.booking.bookingCode,
      guestName: c.name,
      balance: Math.max(0, p.booking.totalPrice - p.booking.depositPaid),
      payer: { firstName, lastName, email: c.email ?? '', phone },
      activeLink: p.flywireRequests[0] ?? null,
      amounts: amounts && p.id === paymentId ? amounts : null,
    }
  }))
}
