import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { withRetry } from '@/lib/db'
import { logActivity } from '@/lib/activity'
import { scheduleTripSheetSync } from '@/lib/google-sheets'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { requireRole } from '@/lib/auth-guard'
import { BookingStatus } from '@prisma/client'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { sendPushToUsers } from '@/lib/push'
import { getAgentCommissionPct } from '@/lib/agent-commission'
import { syncLeadStageFromBooking } from '@/lib/lead-stage-auto'

function bookingStatus(depositPaid: number, totalPrice: number): BookingStatus {
  if (depositPaid <= 0)          return BookingStatus.pending
  if (depositPaid >= totalPrice) return BookingStatus.fully_paid
  return BookingStatus.partially_paid
}

export async function GET(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'FINANCE', 'SALES'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  try {
    const { id } = await params
    const payment = await withRetry(db, () => db.payment.findUnique({
      where: { id },
      include: {
        bank: true,
        booking: {
          include: {
            customer: { select: { name: true, email: true, phone: true, address: true, gender: true } },
            yacht:    { select: { name: true, model: true } },
            openTrip: { select: { title: true, destination: true, yacht: { select: { name: true } } } },
            agent:    { select: { name: true, address: true, commissionOpenTrip: true, commissionPrivateCharter: true, commissionB2B: true } },
            agentContact: { select: { name: true } },
            services: true,
            clawbackEntries: { select: { amount: true } },
            guests: {
              select: {
                isLead: true,
                customer: { select: { name: true } },
                cabin:    { select: { name: true } },
              },
            },
          },
        },
      },
    }))
    if (!payment) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // Sibling payments on the same booking — confirmed ones (plus this one) form the
    // itemized "Deposit / Second / Balance Payment" history shown on the invoice.
    // Sorted in JS (not SQL) since older rows predate paymentDate and would otherwise
    // be shoved to one end by Postgres' NULLS LAST/FIRST default.
    const siblings = await withRetry(db, () => db.payment.findMany({
      where: {
        bookingId: payment.bookingId,
        OR: [{ status: 'confirmed' }, { id: payment.id }],
      },
      select: { id: true, amount: true, paymentDate: true, createdAt: true, status: true, currency: true, exchangeRate: true },
    }))
    const history = siblings.sort((a, b) =>
      (a.paymentDate ?? a.createdAt).getTime() - (b.paymentDate ?? b.createdAt).getTime())

    return NextResponse.json({ ...payment, history })
  } catch (error) {
    console.error('Error fetching payment:', error)
    return NextResponse.json({ error: 'Failed to fetch payment' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const tripSheetId = await getTenantSecret((session.user as { tenantId?: string }).tenantId ?? '', 'tripSheetGoogleSheetId')
  try {
    const { id } = await params
    const body = await request.json()
    const { action } = body

    const actorId   = session.user!.id   ?? ''
    const actorName = session.user!.name ?? session.user!.email ?? 'Unknown'
    const actorRole = (session.user as { role?: string })?.role ?? ''

    if (!action) return NextResponse.json({ error: 'Missing action' }, { status: 400 })

    // ── Finance: generate invoice ──────────────────────────────────────────────
    if (action === 'generate_invoice') {
      if (!['FINANCE', 'ADMIN', 'SUPER_ADMIN'].includes(actorRole)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      const { amount, paymentType, paymentMethod, notes, billToType, bankId, paymentLink, changeProofNote, changeProofUrl } = body
      if (!amount || typeof amount !== 'number' || amount <= 0) {
        return NextResponse.json({ error: 'Amount is required' }, { status: 400 })
      }

      const existing = await withRetry(db, () => db.payment.findUnique({
        where: { id },
        include: { booking: { select: { id: true, bookingCode: true, depositPaid: true, totalPrice: true, salespersonId: true } } },
      }))
      if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

      const finalBankId      = bankId      !== undefined ? bankId      : existing.bankId
      const finalPaymentLink = paymentLink !== undefined ? paymentLink : existing.paymentLink
      if (!finalBankId && !finalPaymentLink) {
        return NextResponse.json({ error: 'Select a bank account or provide a payment link before generating the invoice' }, { status: 400 })
      }

      const EDITABLE_STATUSES = ['requested', 'invoice_ready', 'pending_confirmation']
      if (!EDITABLE_STATUSES.includes(existing.status)) {
        return NextResponse.json({ error: 'Invoice can only be generated or edited while requested, invoice-ready, or pending confirmation' }, { status: 400 })
      }
      const isFirstGeneration = existing.status === 'requested'
      // Silent save: a quiet correction (e.g. recording the exact USD equivalent of a foreign-
      // currency payment already received) — doesn't touch status or the submitted proof, and
      // doesn't nag Sales to re-check/re-submit anything.
      const isSilent = !!body.silent && !isFirstGeneration

      let invoiceNumber = existing.invoiceNumber
      if (isFirstGeneration) {
        const { nextVal } = await import('@/lib/counter')
        const invNum = await nextVal(`payment_inv:${existing.booking.bookingCode}`, db)
        invoiceNumber = `INV-${existing.booking.bookingCode}-${String(invNum).padStart(2, '0')}`
      }

      await withRetry(db, () => db.payment.update({
        where: { id },
        data: {
          invoiceNumber,
          amount,
          ...(paymentType   !== undefined && { paymentType:   paymentType   || existing.paymentType }),
          ...(paymentMethod !== undefined && { paymentMethod: paymentMethod || null }),
          ...(notes         !== undefined && { notes:         notes         || null }),
          ...(billToType    !== undefined && { billToType:    billToType    || existing.billToType }),
          ...(body.showNetAmount !== undefined && { showNetAmount: !!body.showNetAmount }),
          ...(body.showCommissionNote !== undefined && { showCommissionNote: !!body.showCommissionNote }),
          ...(bankId        !== undefined && { bankId:        bankId        || null }),
          ...(paymentLink   !== undefined && { paymentLink:   paymentLink   || null }),
          invoiceGeneratedBy: actorName,
          invoiceGeneratedAt: new Date(),
          // First generation moves the payment from "requested" to "invoice_ready" for Sales to
          // act on. Editing an already-generated invoice no longer resets status or clears an
          // already-submitted proof — Finance instead attaches optional changeProofUrl evidence
          // below and Sales is just notified, so Confirm Payment stays available right away.
          ...(isFirstGeneration ? { status: 'invoice_ready' } : {}),
          ...(changeProofNote !== undefined && { changeProofNote: changeProofNote || null }),
          ...(changeProofUrl !== undefined && { changeProofUrl: changeProofUrl || null }),
        },
      }))

      // Discount line on the invoice is a booking-level switch (same field as Edit Booking).
      if (body.showDiscountOnInvoice !== undefined) {
        await db.booking.update({
          where: { id: existing.booking.id },
          data: { showDiscountOnInvoice: body.showDiscountOnInvoice === null ? null : !!body.showDiscountOnInvoice },
        })
      }

      // Bill To / Net / commission note are one setting per booking — changing it on this invoice
      // changes it on the booking's other invoices too, so DP and Pelunasan never disagree.
      if (billToType !== undefined || body.showNetAmount !== undefined || body.showCommissionNote !== undefined) {
        const view = await db.payment.findUnique({ where: { id }, select: { billToType: true, showNetAmount: true, showCommissionNote: true } })
        if (view) {
          await db.payment.updateMany({
            where: { bookingId: existing.booking.id, id: { not: id }, status: { notIn: ['cancelled', 'rejected'] } },
            data: view,
          })
        }
      }

      logActivity({
        userId: actorId, userName: actorName, userRole: actorRole,
        action: isFirstGeneration ? 'GENERATE' : 'UPDATE',
        entity: 'Payment', entityId: id,
        detail: `${isFirstGeneration ? 'Generate' : isSilent ? 'Silently edit' : 'Edit'} invoice ${invoiceNumber} (${existing.booking.bookingCode}) — ${amount}`,
      }, db).catch(() => {})

      if (!isSilent) {
        // Notify the relevant salesperson(s) that the invoice is ready / was updated (fire-and-forget)
        const invoiceReadyTargets = new Set<string>([
          existing.submittedByUserId,
          existing.booking.salespersonId,
        ].filter(Boolean) as string[])

        const notifTitle = isFirstGeneration ? 'Invoice ready to download' : 'Invoice updated — please review'
        const notifBody = isFirstGeneration
          ? `${invoiceNumber} (${existing.booking.bookingCode}) has been generated by Finance`
          : `${invoiceNumber} (${existing.booking.bookingCode}) was updated by Finance — please review the change${changeProofUrl ? ' (proof attached)' : ''}`

        sendPushToUsers(db, [...invoiceReadyTargets], { title: notifTitle, body: notifBody, tag: `payment:${id}` }).catch(() => {})
        for (const recipientId of invoiceReadyTargets) {
          db.notification.findFirst({ where: { userId: recipientId, type: 'INVOICE_READY', bookingId: existing.bookingId } })
            .then(existing_n => {
              if (existing_n) {
                return db.notification.update({ where: { id: existing_n.id }, data: { isRead: false, title: notifTitle, body: notifBody, createdAt: new Date() } })
              }
              return db.notification.create({ data: { userId: recipientId, type: 'INVOICE_READY', title: notifTitle, body: notifBody, paymentId: id, bookingId: existing.bookingId } })
            }).catch(() => {})
        }
      }

      // Notify all Finance + Admin that an invoice was generated (fire-and-forget)
      db.user.findMany({ where: { role: { in: ['FINANCE', 'ADMIN', 'OWNER', 'SUPER_ADMIN'] } }, select: { id: true } })
        .then(financeUsers => {
          const targets = financeUsers.filter(u => u.id !== actorId) // exclude self
          if (!targets.length) return
          sendPushToUsers(db, targets.map(u => u.id), { title: 'Invoice generated', body: `${invoiceNumber} (${existing.booking.bookingCode}) generated by ${actorName}`, tag: `payment:${id}` }).catch(() => {})
          return db.notification.createMany({
            data: targets.map(u => ({
              userId:    u.id,
              type:      'INVOICE_GENERATED',
              title:     'Invoice generated',
              body:      `${invoiceNumber} (${existing.booking.bookingCode}) generated by ${actorName}`,
              paymentId: id,
              bookingId: existing.bookingId,
            })),
            skipDuplicates: true,
          })
        })
        .catch(() => {})

      scheduleTripSheetSync(db, tripSheetId)
      if (!isSilent) emitTenantEvent(session.user.tenantId, 'payments')
      // Sales Pipeline: first invoice → "Send Invoice 1" (src/lib/lead-stage-auto.ts)
      if (isFirstGeneration) await syncLeadStageFromBooking(db, existing.bookingId, session.user.id).catch(e => console.error('[payments] lead stage sync failed', e))
      return NextResponse.json({ ok: true, invoiceNumber })
    }

    // ── Finance: attach a "what changed" note + proof without editing the invoice ──
    // Used for additional-DP records (hasDocument:false) that have no Edit Invoice form of
    // their own, so Finance can still explain a discrepancy to Sales before confirming.
    if (action === 'save_change_proof') {
      if (!['FINANCE', 'ADMIN', 'SUPER_ADMIN'].includes(actorRole)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      const changeProofNote = typeof body.changeProofNote === 'string' ? body.changeProofNote.trim() : ''
      const changeProofUrl  = typeof body.changeProofUrl  === 'string' ? body.changeProofUrl  : ''

      const existing = await withRetry(db, () => db.payment.findUnique({
        where: { id },
        include: { booking: { select: { bookingCode: true, salespersonId: true } } },
      }))
      if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
      if (!['invoice_ready', 'pending_confirmation'].includes(existing.status)) {
        return NextResponse.json({ error: 'Change notes can only be added while invoice-ready or pending confirmation' }, { status: 400 })
      }

      await withRetry(db, () => db.payment.update({
        where: { id },
        data: { changeProofNote: changeProofNote || null, changeProofUrl: changeProofUrl || null },
      }))

      logActivity({
        userId: actorId, userName: actorName, userRole: actorRole,
        action: 'UPDATE', entity: 'Payment', entityId: id,
        detail: `Add change note to ${existing.invoiceNumber} (${existing.booking.bookingCode})${changeProofNote ? ` — ${changeProofNote}` : ''}`,
      }, db).catch(() => {})

      if (changeProofNote || changeProofUrl) {
        const targets = new Set<string>([existing.submittedByUserId, existing.booking.salespersonId].filter(Boolean) as string[])
        const notifTitle = 'Payment updated by Finance — please review'
        const notifBody  = `${existing.invoiceNumber} (${existing.booking.bookingCode}): ${changeProofNote || 'see attached proof'}${changeProofUrl ? ' (proof attached)' : ''}`
        sendPushToUsers(db, [...targets], { title: notifTitle, body: notifBody, tag: `payment:${id}` }).catch(() => {})
        for (const recipientId of targets) {
          db.notification.findFirst({ where: { userId: recipientId, type: 'INVOICE_READY', bookingId: existing.bookingId } })
            .then(n => n
              ? db.notification.update({ where: { id: n.id }, data: { isRead: false, title: notifTitle, body: notifBody, paymentId: id, createdAt: new Date() } })
              : db.notification.create({ data: { userId: recipientId, type: 'INVOICE_READY', title: notifTitle, body: notifBody, paymentId: id, bookingId: existing.bookingId } })
            ).catch(() => {})
        }
      }

      emitTenantEvent(session.user.tenantId, 'payments')
      return NextResponse.json({ ok: true })
    }

    // ── Finance: set / clear the invoice's payout currency conversion ─────────
    if (action === 'set_currency') {
      if (!['FINANCE', 'ADMIN', 'SUPER_ADMIN'].includes(actorRole)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      const { currency, exchangeRate } = body
      if (!currency || typeof currency !== 'string') {
        return NextResponse.json({ error: 'Currency is required' }, { status: 400 })
      }
      const currencyCode = currency.toUpperCase()
      const isUSD = currencyCode === 'USD'
      if (!isUSD && (typeof exchangeRate !== 'number' || exchangeRate <= 0)) {
        return NextResponse.json({ error: 'A valid exchange rate is required for non-USD currency' }, { status: 400 })
      }

      const existing = await withRetry(db, () => db.payment.findUnique({
        where: { id },
        include: { booking: { select: { bookingCode: true } } },
      }))
      if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

      await withRetry(db, () => db.payment.update({
        where: { id },
        data: {
          currency: currencyCode,
          exchangeRate: isUSD ? null : exchangeRate,
        },
      }))

      logActivity({
        userId: actorId, userName: actorName, userRole: actorRole,
        action: 'UPDATE', entity: 'Payment', entityId: id,
        detail: isUSD
          ? `Reset invoice ${existing.invoiceNumber} (${existing.booking.bookingCode}) to USD`
          : `Set invoice ${existing.invoiceNumber} (${existing.booking.bookingCode}) currency to ${currencyCode} @ ${exchangeRate}`,
      }, db).catch(() => {})

      scheduleTripSheetSync(db, tripSheetId)
      return NextResponse.json({ ok: true })
    }

    // ── Sales: submit proof of transfer ───────────────────────────────────────
    if (action === 'submit_proof') {
      const { proofOfTransfer, proofOfTransferExtra, paymentMethod } = body
      if (!proofOfTransfer) {
        return NextResponse.json({ error: 'Payment proof must be attached' }, { status: 400 })
      }

      const existing = await withRetry(db, () => db.payment.findUnique({
        where: { id },
        include: { booking: { select: { id: true, bookingCode: true } } },
      }))
      if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
      // A rejected payment can always take a new proof — this is the resubmit path
      // (Sales fixes/replaces the transfer proof and sends it back to Finance).
      if (existing.status !== 'invoice_ready' && existing.status !== 'rejected') {
        return NextResponse.json({ error: 'Proof can only be submitted when status is "invoice_ready" or "rejected"' }, { status: 400 })
      }

      await withRetry(db, () => db.payment.update({
        where: { id },
        data: {
          proofOfTransfer,
          // Always overwrite — a resubmit replaces the whole set of proofs.
          proofOfTransferExtra: Array.isArray(proofOfTransferExtra) ? proofOfTransferExtra.filter((x: unknown) => typeof x === 'string' && x) : [],
          ...(paymentMethod !== undefined && { paymentMethod: paymentMethod || null }),
          status: 'pending_confirmation',
          // Clear the previous rejection's stamp so the UI doesn't keep showing
          // "Rejected by ..." while the payment is actually pending again.
          confirmedBy: null,
          confirmedAt: null,
        },
      }))

      logActivity({
        userId: actorId, userName: actorName, userRole: actorRole,
        action: 'SUBMIT_PROOF', entity: 'Payment', entityId: id,
        detail: `Submit bukti transfer ${existing.invoiceNumber} (${existing.booking.bookingCode})`,
      }, db).catch(() => {})

      // Notify Finance + Admin (fire-and-forget)
      db.user.findMany({ where: { role: { in: ['FINANCE', 'ADMIN', 'OWNER'] } }, select: { id: true } })
        .then(financeUsers => {
          if (!financeUsers.length) return
          sendPushToUsers(db, financeUsers.map(u => u.id), { title: 'Payment proof received', body: `${existing.invoiceNumber} (${existing.booking.bookingCode}) is awaiting payment confirmation`, tag: `payment:${id}` }).catch(() => {})
          return db.notification.createMany({
            data: financeUsers.map(u => ({
              userId:    u.id,
              type:      'PROOF_SUBMITTED',
              title:     'Payment proof received',
              body:      `${existing.invoiceNumber} (${existing.booking.bookingCode}) is awaiting payment confirmation`,
              paymentId: id,
              bookingId: existing.bookingId,
            })),
            skipDuplicates: true,
          })
        })
        .catch(() => {})

      scheduleTripSheetSync(db, tripSheetId)
      emitTenantEvent(session.user.tenantId, 'payments')
      return NextResponse.json({ ok: true })
    }

    // ── Finance: confirm / reject payment ─────────────────────────────────────
    if (action === 'confirm' || action === 'reject') {
      if (!['FINANCE', 'ADMIN', 'SUPER_ADMIN'].includes(actorRole)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }

      const payment = await withRetry(db, () => db.payment.findUnique({
        where: { id },
        include: {
          booking: {
            select: {
              id: true, bookingCode: true, totalPrice: true, discount: true, depositPaid: true,
              salespersonId: true, source: true, tripType: true, useB2BCommission: true,
              agent: { select: { commissionOpenTrip: true, commissionPrivateCharter: true, commissionB2B: true } },
              services: { select: { price: true, quantity: true } },
              clawbackEntries: { select: { amount: true } },
            },
          },
        },
      }))
      if (!payment) return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
      if (payment.status !== 'pending_confirmation') {
        return NextResponse.json({ error: 'Can only confirm/reject from "pending_confirmation" status' }, { status: 400 })
      }

      // Resolve recipient: prefer submittedByUserId, fall back to booking salespersonId
      const recipientUserId = payment.submittedByUserId ?? payment.booking.salespersonId ?? null

      if (action === 'confirm') {
        const commPct = payment.booking.source === 'AGENT'
          ? getAgentCommissionPct(payment.booking.agent, payment.booking.tripType, payment.booking.useB2BCommission)
          : 0
        const commPctSafe = Math.max(0, Math.min(commPct, 100))
        // Commission applies only to the TRIP portion (price excl. additional services), not the whole total.
        // totalPrice is already net of discount (see BookingWizard: total = max(0, base - discountAmt) + services)
        const svcTotal = payment.booking.services.reduce((s, x) => s + x.price * (x.quantity ?? 1), 0)
        const trip = Math.max(0, payment.booking.totalPrice - svcTotal)
        // Clawback entries auto-deducted for this booking are stored as negative amounts.
        const clawbackAmt = payment.booking.source === 'AGENT'
          ? Math.abs(payment.booking.clawbackEntries.reduce((s, e) => s + Math.min(0, e.amount), 0))
          : 0
        const commAmt = commPctSafe > 0 ? Math.max(0, trip - clawbackAmt) * commPctSafe / 100 : 0
        const effectiveTotal = trip - clawbackAmt - commAmt + svcTotal
        const paymentAmount  = payment.amount

        // Atomic: update payment only if still pending_confirmation (prevents double-confirm race)
        // If another request already confirmed it, Prisma throws P2025 and we return 409.
        await withRetry(db, () => db.$transaction([
          db.payment.update({
            where: { id, status: 'pending_confirmation' },
            data: { status: 'confirmed', confirmedBy: actorName, confirmedAt: new Date() },
          }),
          db.$executeRaw`
            UPDATE "Booking"
            SET
              "depositPaid" = "depositPaid" + ${paymentAmount},
              "status" = (CASE
                WHEN "depositPaid" + ${paymentAmount} >= ${effectiveTotal} THEN 'fully_paid'
                WHEN "depositPaid" + ${paymentAmount} > 0               THEN 'partially_paid'
                ELSE 'pending'
              END)::"BookingStatus"
            WHERE id = ${payment.bookingId}
          `,
        ]))

        logActivity({
          userId: actorId, userName: actorName, userRole: actorRole,
          action: 'CONFIRM', entity: 'Payment', entityId: id,
          detail: `Konfirmasi invoice ${payment.invoiceNumber} (${payment.booking.bookingCode})`,
        }, db).catch(() => {})

        if (recipientUserId) {
          const bid = payment.bookingId
          const ruid = recipientUserId
          sendPushToUsers(db, [ruid], { title: 'Payment confirmed ✓', body: `${payment.invoiceNumber} (${payment.booking.bookingCode}) has been confirmed by ${actorName}`, tag: `payment:${id}` }).catch(() => {})
          db.notification.findFirst({ where: { userId: ruid, type: 'PAYMENT_CONFIRMED', bookingId: bid } })
            .then(n => n
              ? db.notification.update({ where: { id: n.id }, data: { isRead: false, title: 'Payment confirmed ✓', body: `${payment.invoiceNumber} (${payment.booking.bookingCode}) has been confirmed by ${actorName}`, createdAt: new Date() } })
              : db.notification.create({ data: { userId: ruid, type: 'PAYMENT_CONFIRMED', title: 'Payment confirmed ✓', body: `${payment.invoiceNumber} (${payment.booking.bookingCode}) has been confirmed by ${actorName}`, paymentId: id, bookingId: bid } })
            ).catch(() => {})
        }
      } else {
        await withRetry(db, () => db.payment.update({
          where: { id },
          data: { status: 'rejected', confirmedBy: actorName, confirmedAt: new Date() },
        }))

        logActivity({
          userId: actorId, userName: actorName, userRole: actorRole,
          action: 'REJECT', entity: 'Payment', entityId: id,
          detail: `Reject invoice ${payment.invoiceNumber} (${payment.booking.bookingCode})`,
        }, db).catch(() => {})

        if (recipientUserId) {
          const bid = payment.bookingId
          const ruid = recipientUserId
          sendPushToUsers(db, [ruid], { title: 'Payment rejected', body: `${payment.invoiceNumber} (${payment.booking.bookingCode}) has been rejected by ${actorName}`, tag: `payment:${id}` }).catch(() => {})
          db.notification.findFirst({ where: { userId: ruid, type: 'PAYMENT_REJECTED', bookingId: bid } })
            .then(n => n
              ? db.notification.update({ where: { id: n.id }, data: { isRead: false, title: 'Payment rejected', body: `${payment.invoiceNumber} (${payment.booking.bookingCode}) has been rejected by ${actorName}`, createdAt: new Date() } })
              : db.notification.create({ data: { userId: ruid, type: 'PAYMENT_REJECTED', title: 'Payment rejected', body: `${payment.invoiceNumber} (${payment.booking.bookingCode}) has been rejected by ${actorName}`, paymentId: id, bookingId: bid } })
            ).catch(() => {})
        }
      }

      scheduleTripSheetSync(db, tripSheetId)
      emitTenantEvent(session.user.tenantId, 'payments')
      // Sales Pipeline: first confirmed payment → Won (src/lib/lead-stage-auto.ts)
      if (action === 'confirm') await syncLeadStageFromBooking(db, payment.bookingId, actorId).catch(e => console.error('[payments] lead stage sync failed', e))
      return NextResponse.json({ ok: true })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    // P2025 = record not found in WHERE clause — payment already confirmed/rejected by concurrent request
    if ((error as { code?: string }).code === 'P2025') {
      return NextResponse.json({ error: 'Payment was already processed by another request' }, { status: 409 })
    }
    console.error('Error processing payment:', error)
    return NextResponse.json({ error: 'Failed to process payment' }, { status: 500 })
  }
}
