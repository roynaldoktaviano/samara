import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { withRetry } from '@/lib/db'
import { logActivity } from '@/lib/activity'
import { roleMatches } from '@/lib/role-utils'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { sendPushToUsers } from '@/lib/push'
import { Prisma } from '@prisma/client'

// GET /api/payments            → the list (Payments page, Bookings)
// GET /api/payments?count=pending → { count } of invoices waiting on Finance (sidebar badge) —
//   one COUNT query instead of downloading the whole list every 2 minutes on every page.
export async function GET(request: NextRequest) {
  const session  = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const userRole = (session?.user as { role?: string })?.role ?? ''
  const userId   = session?.user?.id ?? ''
  const db = await getDb(session)
  try {

    // SALES: only their own payments (matched via booking.salespersonId)
    const salesOnly = roleMatches(userRole, ['SALES']) && userId
    const where = salesOnly
      ? { booking: { salespersonId: userId } }
      : {}

    if (request.nextUrl.searchParams.get('count') === 'pending') {
      const count = await withRetry(db, () => db.payment.count({
        where: { ...where, status: { in: ['pending_confirmation', 'requested'] } },
      }))
      // Additional Services invoices sit in the same Payments page (own tab) for Finance.
      // .catch → 0: a tenant whose DB doesn't have the table yet still gets its badge.
      const serviceCount = salesOnly ? 0 : await db.serviceInvoice.count({
        where: { status: { in: ['pending_confirmation', 'requested'] } },
      }).catch(() => 0)
      return NextResponse.json({ count: count + serviceCount })
    }

    // Proof images are base64 in the row (~6 MB over the list) — the list only needs to know
    // whether one exists, so ask Postgres for that instead of downloading them. Runs alongside
    // the main query (same filter / order / limit) and is matched by id.
    const proofFlags = () => db.$queryRaw<{ id: string; has_proof: boolean; has_change: boolean }[]>`
      SELECT p.id,
             (p."proofOfTransfer" IS NOT NULL AND p."proofOfTransfer" <> '') AS has_proof,
             (p."changeProofUrl"  IS NOT NULL AND p."changeProofUrl"  <> '') AS has_change
      FROM "Payment" p
      ${salesOnly ? Prisma.sql`JOIN "Booking" b ON b.id = p."bookingId" WHERE b."salespersonId" = ${userId}` : Prisma.empty}
      ORDER BY p."createdAt" DESC
      LIMIT 500`

    const [payments, flags] = await Promise.all([withRetry(db, () => db.payment.findMany({
      where,
      select: {
        id: true,
        bookingId: true,
        invoiceNumber: true,
        paymentType: true,
        paymentMethod: true,
        previouslyPaid: true,
        amount: true,
        currency: true,
        exchangeRate: true,
        status: true,
        notes: true,
        changeProofNote: true,
        billToType: true,
        showNetAmount: true,
        showCommissionNote: true,
        bankId: true,
        paymentLink: true,
        submittedByUserId: true,
        submittedByName: true,
        confirmedBy: true,
        confirmedAt: true,
        createdAt: true,
        hasDocument: true,
        parentPaymentId: true,
        parentPayment: { select: { invoiceNumber: true } },
        booking: {
          select: {
            bookingCode: true,
            totalPrice: true,
            discount: true,
            discountType: true,
            discountValue: true,
            showDiscountOnInvoice: true,
            depositPaid: true,
            services: { select: { price: true, quantity: true } },
            startDate: true,
            endDate: true,
            destination: true,
            tripType: true,
            tripNumber: true,
            source: true,
            useB2BCommission: true,
            currency: true,
            exchangeRate: true,
            salesperson: true,
            depositDueDate: true,
            finalDueDate: true,
            salespersonUser: { select: { name: true } },
            customer: { select: { name: true, email: true, phone: true } },
            yacht: { select: { name: true, model: true } },
            openTrip: { select: { title: true, destination: true, tripNumber: true, endDate: true } },
            agent: { select: { name: true, commissionOpenTrip: true, commissionPrivateCharter: true, commissionB2B: true } },
            // Only ever populated for the automatic per-booking deduction (see
            // src/app/api/bookings/route.ts) — manual ledger adjustments have no bookingId,
            // so this relation can't accidentally pull in unrelated entries.
            clawbackEntries: { select: { amount: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    })), withRetry(db, proofFlags)])
    const flagById = new Map(flags.map(f => [f.id, f]))
    const result = payments.map(p => ({
      ...p,
      hasProof: !!flagById.get(p.id)?.has_proof,
      hasChangeProof: !!flagById.get(p.id)?.has_change,
    }))
    return NextResponse.json(result)
  } catch (error) {
    console.error('Error fetching payments:', error)
    return NextResponse.json({ error: 'Failed to fetch payments' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  try {
    const body = await request.json()
    const { bookingId, notes, amount: requestedAmount, billToType, paymentMethod, showNetAmount, showCommissionNote, linkedPaymentId, proofOfTransfer, proofOfTransferExtra, paymentDate, currency, exchangeRate, paymentType: linkedPaymentType } = body
    const parsedPaymentDate = paymentDate ? new Date(paymentDate) : new Date()
    // Currency the payment was actually received in — amount is always stored in USD;
    // currency/exchangeRate are display metadata (see print/invoice page's toLocal()).
    const paymentCurrency = (typeof currency === 'string' && currency) ? currency.toUpperCase() : 'USD'
    const paymentExchangeRate = paymentCurrency === 'USD' ? null : (typeof exchangeRate === 'number' && exchangeRate > 0 ? exchangeRate : null)
    if (paymentCurrency !== 'USD' && !paymentExchangeRate) {
      return NextResponse.json({ error: 'A valid exchange rate is required for non-USD currency' }, { status: 400 })
    }

    if (!bookingId) {
      return NextResponse.json({ error: 'Missing bookingId' }, { status: 400 })
    }

    const booking = await db.booking.findUnique({
      where: { id: bookingId },
      select: { bookingCode: true, depositPaid: true },
    })
    if (!booking) return NextResponse.json({ error: 'Booking not found' }, { status: 404 })

    // Prevent duplicate open requests
    const existing = await db.payment.findFirst({
      where: { bookingId, status: { in: ['requested', 'invoice_ready', 'pending_confirmation'] } },
    })
    if (existing) {
      return NextResponse.json({ error: 'There is already an active payment request for this booking' }, { status: 409 })
    }

    const submittedByUserId = session?.user?.id ?? null
    const submittedByName   = session?.user?.name ?? session?.user?.email ?? null
    const previouslyPaid    = booking.depositPaid
    const actorRole         = (session?.user as { role?: string })?.role ?? ''

    // ── Additional DP tacked onto an already-issued invoice — no new invoice document.
    // Sales supplies the amount + proof of transfer directly (there's no customer-facing link
    // to collect it through), and it goes straight to Finance for confirmation. ──
    if (linkedPaymentId) {
      if (!proofOfTransfer) {
        return NextResponse.json({ error: 'Payment proof must be attached' }, { status: 400 })
      }
      const amount = (typeof requestedAmount === 'number' && requestedAmount > 0) ? requestedAmount : 0
      if (amount <= 0) {
        return NextResponse.json({ error: 'Amount is required' }, { status: 400 })
      }
      const parent = await db.payment.findFirst({ where: { id: linkedPaymentId, bookingId, hasDocument: true } })
      if (!parent) return NextResponse.json({ error: 'Original invoice not found for this booking' }, { status: 404 })

      const siblingCount  = await db.payment.count({ where: { parentPaymentId: parent.id } })
      const invoiceNumber = `${parent.invoiceNumber}-${siblingCount + 2}` // parent is implicitly "-1"

      const payment = await db.payment.create({
        data: {
          bookingId,
          invoiceNumber,
          // An extra DP, or the balance (Pelunasan) paid against the same invoice — Sales says which.
          paymentType: linkedPaymentType === 'PELUNASAN' ? 'PELUNASAN' : 'DP',
          // Same Bill To / Net / commission-note view as the invoice it belongs to — otherwise
          // Finance's history and balance for it are worked out on a different price.
          billToType: parent.billToType,
          showNetAmount: parent.showNetAmount,
          showCommissionNote: parent.showCommissionNote,
          previouslyPaid,
          amount,
          paymentDate: parsedPaymentDate,
          currency: paymentCurrency,
          exchangeRate: paymentExchangeRate,
          notes: notes || null,
          status: 'pending_confirmation',
          proofOfTransfer,
          proofOfTransferExtra: Array.isArray(proofOfTransferExtra) ? proofOfTransferExtra.filter((x: unknown) => typeof x === 'string' && x) : [],
          hasDocument: false,
          parentPaymentId: parent.id,
          submittedByUserId,
          submittedByName,
          ...(paymentMethod && { paymentMethod }),
        },
      })

      db.user.findMany({ where: { role: { in: ['FINANCE', 'ADMIN', 'OWNER'] } }, select: { id: true } })
        .then(financeUsers => {
          if (!financeUsers.length) return
          sendPushToUsers(db, financeUsers.map(u => u.id), { title: 'Payment proof received', body: `${invoiceNumber} (${booking.bookingCode}) is awaiting payment confirmation`, tag: `payment:${payment.id}` }).catch(() => {})
          return db.notification.createMany({
            data: financeUsers.map(u => ({
              userId: u.id,
              type: 'PROOF_SUBMITTED',
              title: 'Payment proof received',
              body: `${invoiceNumber} (${booking.bookingCode}) is awaiting payment confirmation`,
              paymentId: payment.id,
              bookingId,
            })),
            skipDuplicates: true,
          })
        })
        .catch(() => {})

      logActivity({
        userId: submittedByUserId ?? '', userName: submittedByName ?? 'Unknown', userRole: actorRole,
        action: 'CREATE', entity: 'Payment', entityId: payment.id,
        detail: `Additional DP ${invoiceNumber} (${booking.bookingCode}) — ${amount}, linked to ${parent.invoiceNumber}, no new invoice`,
      }, db).catch(() => {})

      emitTenantEvent(session.user.tenantId, 'payments')
      return NextResponse.json(payment, { status: 201 })
    }

    const paymentType       = previouslyPaid > 0 ? 'PELUNASAN' : 'DP'
    // Every invoice on a booking shares one Bill To / Net / commission-note setting: a Pelunasan
    // invoice follows the DP invoice already issued, whatever the form sent.
    const priorInvoice = await db.payment.findFirst({
      where: { bookingId, hasDocument: true, status: { notIn: ['cancelled', 'rejected'] } },
      orderBy: { createdAt: 'desc' },
      select: { billToType: true, showNetAmount: true, showCommissionNote: true },
    })
    const invoiceView = priorInvoice
      ? { billToType: priorInvoice.billToType, showNetAmount: priorInvoice.showNetAmount, showCommissionNote: priorInvoice.showCommissionNote }
      : { billToType: billToType || null, showNetAmount: !!showNetAmount, showCommissionNote: !!showCommissionNote }
    const { nextVal } = await import('@/lib/counter')
    const reqNum      = await nextVal(`payment_req:${booking.bookingCode}`)
    const invoiceNumber = `REQ-${booking.bookingCode}-${String(reqNum).padStart(2, '0')}`

    const amount = (typeof requestedAmount === 'number' && requestedAmount > 0) ? requestedAmount : 0

    const payment = await db.payment.create({
      data: {
        bookingId,
        invoiceNumber,
        paymentType,
        previouslyPaid,
        amount,
        paymentDate: parsedPaymentDate,
        currency: paymentCurrency,
        exchangeRate: paymentExchangeRate,
        notes: notes || null,
        status: 'requested',
        submittedByUserId,
        submittedByName,
        ...invoiceView,
        ...(paymentMethod && { paymentMethod }),
      },
    })

    // Notify Finance + Admin (fire-and-forget — never fails the main request)
    db.user.findMany({ where: { role: { in: ['FINANCE', 'ADMIN', 'OWNER'] } }, select: { id: true } })
      .then(financeUsers => {
        if (!financeUsers.length) return
        sendPushToUsers(db, financeUsers.map(u => u.id), { title: 'Invoice requested by Sales', body: `${booking.bookingCode} — ${paymentType} requested by ${submittedByName ?? 'Sales'}`, tag: `payment:${payment.id}` }).catch(() => {})
        return db.notification.createMany({
          data: financeUsers.map(u => ({
            userId: u.id,
            type: 'INVOICE_REQUESTED',
            title: 'Invoice requested by Sales',
            body: `${booking.bookingCode} — ${paymentType} requested by ${submittedByName ?? 'Sales'}`,
            paymentId: payment.id,
            bookingId: bookingId,
          })),
          skipDuplicates: true,
        })
      })
      .catch(() => {})

    const userRole = (session?.user as { role?: string })?.role ?? ''
    logActivity({
      userId: submittedByUserId ?? '', userName: submittedByName ?? 'Unknown', userRole,
      action: 'CREATE', entity: 'Payment', entityId: payment.id,
      detail: `Request invoice ${invoiceNumber} (${paymentType}) — ${booking.bookingCode}`,
    }, db).catch(() => {})

    emitTenantEvent(session.user.tenantId, 'payments')
    return NextResponse.json(payment, { status: 201 })
  } catch (error) {
    console.error('Error creating payment request:', error)
    return NextResponse.json({ error: 'Failed to create payment request' }, { status: 500 })
  }
}
