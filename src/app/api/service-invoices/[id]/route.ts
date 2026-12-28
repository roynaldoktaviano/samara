import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { roleMatches } from '@/lib/role-utils'
import {
  SERVICE_INVOICE_SALES_ROLES, SERVICE_INVOICE_FINANCE_ROLES, SERVICE_INVOICE_VIEW_ROLES, SERVICE_CURRENCIES,
  SNAPSHOT_BOOKING_SELECT, parseItems, computeTotals, buildTripSnapshot, nextServiceInvoiceNumber,
  notifyUsers, financeUserIds, salesUserIdsForBooking, sessionActor, canActAsServiceSales, defaultBankIdForYacht, canSeeBooking,
} from '@/lib/service-invoices'

type Ctx = { params: Promise<{ id: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const auth = await requireRole(SERVICE_INVOICE_VIEW_ROLES)
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const { id } = await params

  const invoice = await db.serviceInvoice.findUnique({
    where: { id },
    include: {
      items: { orderBy: { sortOrder: 'asc' } },
      bank: true,
      requests: { select: { id: true, serviceName: true, quantity: true, unit: true, requestedByName: true, createdAt: true } },
      booking: {
        select: {
          id: true, bookingCode: true, tripType: true, startDate: true, endDate: true, destination: true,
          salesperson: true, salespersonId: true, guestCount: true, status: true, agentId: true,
          customer: { select: { name: true, email: true, phone: true, nationality: true, address: true, gender: true } },
          agent: { select: { name: true, email: true, address: true } },
          agentContact: { select: { name: true, email: true, whatsapp: true } },
          yacht: { select: { id: true, name: true } },
          openTrip: { select: { destination: true, yacht: { select: { id: true, name: true } } } },
          guests: {
            select: { isLead: true, customer: { select: { name: true } } },
            orderBy: [{ isLead: 'desc' }, { id: 'asc' }],
          },
        },
      },
    },
  })
  // Sales: only their own bookings (404, not 403 — don't confirm someone else's invoice exists).
  if (!invoice || !canSeeBooking(auth.session, invoice.booking.salespersonId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const revisedFrom = invoice.revisedFromId
    ? await db.serviceInvoice.findUnique({ where: { id: invoice.revisedFromId }, select: { invoiceNumber: true } })
    : null
  const revisedBy = await db.serviceInvoice.findFirst({ where: { revisedFromId: invoice.id }, select: { id: true, invoiceNumber: true } })

  // The document (PDF + bank / payment link on it) is Finance's until they generate it: Sales
  // see the figures, but no invoice to send and no payment details, before that.
  const isFinance = roleMatches(sessionActor(auth.session).role, SERVICE_INVOICE_FINANCE_ROLES)
  const documentReady = isFinance || !!invoice.issuedAt
  if (!documentReady) {
    return NextResponse.json({
      ...invoice, bankId: null, bank: null, paymentLink: null, suggestedBankId: null, documentReady,
      revisedFromNumber: revisedFrom?.invoiceNumber ?? null, revisedBy,
    })
  }

  // Finance chooses the bank; until they do, suggest the one last used for this yacht.
  const suggestedBankId = invoice.bankId
    ?? (invoice.status === 'requested' ? await defaultBankIdForYacht(db, invoice.booking.openTrip?.yacht?.id ?? invoice.booking.yacht?.id ?? null) : null)

  return NextResponse.json({ ...invoice, suggestedBankId, documentReady, revisedFromNumber: revisedFrom?.invoiceNumber ?? null, revisedBy })
}

/** "pay.flywire.com/…" → "https://pay.flywire.com/…"; blank → null. */
const normalizeLink = (v: unknown) => {
  const link = typeof v === 'string' ? v.trim() : ''
  return link ? (/^https?:\/\//i.test(link) ? link : `https://${link}`) : null
}

// Bank account + payment link are Finance's call — Sales' edits never touch them.
const EDITABLE_FIELDS = (body: Record<string, unknown>, hasAgent: boolean, canSetPayment: boolean): Prisma.ServiceInvoiceUpdateInput => {
  const data: Prisma.ServiceInvoiceUpdateInput = {}
  if (body.billToType !== undefined) data.billToType = body.billToType === 'AGENT' && hasAgent ? 'AGENT' : 'CUSTOMER'
  if (body.currency !== undefined && SERVICE_CURRENCIES.includes(body.currency as typeof SERVICE_CURRENCIES[number])) data.currency = body.currency as string
  if (body.vatPercent !== undefined) data.vatPercent = Math.max(0, Number(body.vatPercent) || 0)
  if (body.paxCount !== undefined) data.paxCount = Number.isInteger(body.paxCount) && (body.paxCount as number) > 0 ? body.paxCount as number : null
  if (body.dueDate !== undefined) data.dueDate = body.dueDate ? new Date(body.dueDate as string) : null
  if (body.notes !== undefined) data.notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null
  if (canSetPayment) {
    if (body.bankId !== undefined) data.bank = typeof body.bankId === 'string' && body.bankId ? { connect: { id: body.bankId } } : { disconnect: true }
    if (body.paymentLink !== undefined) data.paymentLink = normalizeLink(body.paymentLink)
  }
  return data
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const auth = await requireRole([...SERVICE_INVOICE_SALES_ROLES, ...SERVICE_INVOICE_FINANCE_ROLES])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const actor = sessionActor(auth.session)
  const isSales = canActAsServiceSales(auth.session.user)
  const isFinance = roleMatches(actor.role, SERVICE_INVOICE_FINANCE_ROLES)
  const { id } = await params

  const body = await request.json().catch(() => ({})) as Record<string, unknown>
  const action = body.action as string

  const inv = await db.serviceInvoice.findUnique({
    where: { id },
    include: {
      items: { orderBy: { sortOrder: 'asc' } },
      booking: { select: { id: true, bookingCode: true, agentId: true, salespersonId: true, status: true, ...SNAPSHOT_BOOKING_SELECT } },
    },
  })
  if (!inv || !canSeeBooking(auth.session, inv.booking.salespersonId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const salesOnly = () => isSales ? null : NextResponse.json({ error: 'Only Sales or the Owner can do this' }, { status: 403 })
  const financeOnly = () => isFinance ? null : NextResponse.json({ error: 'Only Finance can do this' }, { status: 403 })
  const bad = (msg: string) => NextResponse.json({ error: msg }, { status: 400 })
  const log = (act: string, detail: string, entityId = id) =>
    logActivity({ userId: actor.id, userName: actor.name, userRole: actor.role, action: act, entity: 'ServiceInvoice', entityId, detail }, db).catch(() => {})
  const ref = `${inv.invoiceNumber} (${inv.booking.bookingCode})`

  // ── Edit: Sales while it's a draft, Finance once it's requested ─────────
  if (action === 'update') {
    if (inv.status === 'draft') { const deny = salesOnly(); if (deny) return deny }
    else if (inv.status === 'requested') { const deny = financeOnly(); if (deny) return deny }
    else return bad('This invoice can no longer be edited — use Revise')
    const data = EDITABLE_FIELDS(body, !!inv.booking.agentId, inv.status === 'requested' && isFinance)
    let items = inv.items.map(i => ({ quantity: i.quantity, unitPrice: i.unitPrice }))
    let newItems: ReturnType<typeof parseItems> | null = null
    if (body.items !== undefined) {
      newItems = parseItems(body.items)
      if ('error' in newItems) return bad(newItems.error)
      items = newItems.items
    }
    const vatPercent = (data.vatPercent as number | undefined) ?? inv.vatPercent
    const { subtotal, total } = computeTotals(items, vatPercent)
    await db.$transaction(async tx => {
      if (newItems && 'items' in newItems) {
        await tx.serviceInvoiceItem.deleteMany({ where: { invoiceId: id } })
        await tx.serviceInvoiceItem.createMany({ data: newItems.items.map((it, i) => ({ ...it, invoiceId: id, sortOrder: i })) })
      }
      await tx.serviceInvoice.update({ where: { id }, data: { ...data, subtotal, total } })
    })
    log('UPDATE', `Edit ${inv.status === 'requested' ? 'requested' : 'draft'} ${ref}`)
    return NextResponse.json({ ok: true })
  }

  // ── Sales: request the invoice from Finance (same hand-off as a charter invoice) ─
  if (action === 'request') {
    const deny = salesOnly(); if (deny) return deny
    if (inv.status !== 'draft') return bad('Only a draft can be requested')
    if (!inv.items.length) return bad('Add at least one item first')
    if (inv.booking.status === 'cancelled') return bad('Booking is cancelled')
    await db.serviceInvoice.update({ where: { id }, data: { status: 'requested', rejectReason: null } })
    log('REQUEST', `Request invoice ${ref} — ${inv.currency} ${inv.total}`)
    financeUserIds(db).then(ids => notifyUsers(db, ids, {
      type: 'SERVICE_INVOICE_REQUESTED',
      title: 'Service invoice requested by Sales',
      body: `${ref} — ${inv.items.map(i => i.name).join(', ')} · requested by ${actor.name}`,
      bookingId: inv.bookingId,
    })).catch(() => {})
    return NextResponse.json({ ok: true })
  }

  // ── Sales: take a request back to edit it ───────────────────────────────
  if (action === 'withdraw') {
    const deny = salesOnly(); if (deny) return deny
    if (inv.status !== 'requested') return bad('Only a requested invoice can be withdrawn')
    await db.serviceInvoice.update({ where: { id }, data: { status: 'draft' } })
    log('WITHDRAW', `Withdraw request ${ref}`)
    return NextResponse.json({ ok: true })
  }

  // ── Finance: send a request back to Sales with a note ───────────────────
  if (action === 'return') {
    const deny = financeOnly(); if (deny) return deny
    if (inv.status !== 'requested') return bad('Only a requested invoice can be returned')
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (!reason) return bad('A note for Sales is required')
    await db.serviceInvoice.update({ where: { id }, data: { status: 'draft', rejectReason: reason } })
    log('RETURN', `Return ${ref} to Sales — ${reason}`)
    salesUserIdsForBooking(db, inv.booking.salespersonId).then(ids => notifyUsers(db, [inv.createdById, ...ids], {
      type: 'SERVICE_INVOICE_RETURNED',
      title: 'Service invoice request returned',
      body: `${ref}: ${reason}`,
      bookingId: inv.bookingId,
    })).catch(() => {})
    return NextResponse.json({ ok: true })
  }

  // ── Finance: generate (freeze trip details, ready for Sales to send) ────
  // ── Finance: generate (requested → issued), or regenerate an issued one with a different
  //    Bill To / bank / payment link — same number, Sales gets told to resend the PDF. The
  //    Bill To (set by Sales), bank and link all come with the click, like a charter invoice.
  if (action === 'generate' || action === 'regenerate') {
    const deny = financeOnly(); if (deny) return deny
    const regen = action === 'regenerate'
    if (!regen && inv.status !== 'requested') return bad('Only a requested invoice can be generated')
    if (regen && inv.status !== 'issued') return bad('Only an issued, unpaid invoice can be regenerated — after proof is submitted, reject it first')
    if (!inv.items.length) return bad('Add at least one item first')
    if (!(inv.total > 0)) return bad('Total must be more than 0')
    const billToType = body.billToType !== undefined
      ? (body.billToType === 'AGENT' && inv.booking.agentId ? 'AGENT' : 'CUSTOMER')
      : inv.billToType
    const bankId = body.bankId !== undefined ? (typeof body.bankId === 'string' && body.bankId ? body.bankId : null) : inv.bankId
    const paymentLink = body.paymentLink !== undefined ? normalizeLink(body.paymentLink) : inv.paymentLink
    if (!bankId && !paymentLink) return bad('Select a bank account or add a payment link before generating the invoice')
    if (bankId && !(await db.bank.findUnique({ where: { id: bankId }, select: { id: true } }))) return bad('Bank account not found')
    if (inv.booking.status === 'cancelled') return bad('Booking is cancelled')
    await db.serviceInvoice.update({
      where: { id },
      data: regen
        ? { billToType, bankId, paymentLink, tripSnapshot: buildTripSnapshot(inv.booking) }
        : { status: 'issued', issuedAt: new Date(), tripSnapshot: buildTripSnapshot(inv.booking), rejectReason: null, billToType, bankId, paymentLink },
    })
    const changes = regen ? [
      billToType !== inv.billToType && `Bill To ${inv.billToType} → ${billToType}`,
      bankId !== inv.bankId && 'bank account',
      paymentLink !== inv.paymentLink && 'payment link',
    ].filter(Boolean).join(', ') : ''
    log(regen ? 'REGENERATE' : 'GENERATE', regen
      ? `Regenerate invoice ${ref}${changes ? ` — changed ${changes}` : ''}`
      : `Generate invoice ${ref} — ${inv.currency} ${inv.total} · bill to ${billToType}${paymentLink ? ' · with payment link' : ''}`)
    salesUserIdsForBooking(db, inv.booking.salespersonId).then(ids => notifyUsers(db, [inv.createdById, ...ids], regen ? {
      type: 'SERVICE_INVOICE_UPDATED',
      title: 'Service invoice updated',
      body: `${ref} regenerated by ${actor.name}${changes ? ` (${changes})` : ''} — send the new PDF to the guest/agent`,
      bookingId: inv.bookingId,
    } : {
      type: 'SERVICE_INVOICE_READY',
      title: 'Service invoice ready',
      body: `${ref} generated by ${actor.name} — download and send it to the guest/agent`,
      bookingId: inv.bookingId,
    })).catch(() => {})
    return NextResponse.json({ ok: true })
  }

  // ── Revise an issued invoice → cancel it and copy it into a new one. Sales get a new
  //    draft (to edit + request again); Finance gets it straight back as requested. ──
  if (action === 'revise') {
    if (!isSales && !isFinance) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    if (inv.status !== 'issued') return bad('Only an issued, unpaid invoice can be revised')
    const newNumber = await nextServiceInvoiceNumber(db, inv.booking.bookingCode)
    const copy = await db.$transaction(async tx => {
      await tx.serviceInvoice.update({
        where: { id },
        data: { status: 'cancelled', cancelledAt: new Date(), cancelReason: `Revised — replaced by ${newNumber}` },
      })
      return tx.serviceInvoice.create({
        data: {
          invoiceNumber: newNumber,
          bookingId: inv.bookingId,
          billToType: inv.billToType,
          currency: inv.currency,
          vatPercent: inv.vatPercent,
          subtotal: inv.subtotal,
          total: inv.total,
          paxCount: inv.paxCount,
          dueDate: inv.dueDate,
          notes: inv.notes,
          bankId: inv.bankId,
          paymentLink: inv.paymentLink,
          revisedFromId: inv.id,
          status: isFinance && !isSales ? 'requested' : 'draft',
          createdById: actor.id || null,
          createdByName: actor.name,
          items: {
            create: inv.items.map(i => ({
              name: i.name, description: i.description, guestLabel: i.guestLabel,
              quantity: i.quantity, unit: i.unit, unitPrice: i.unitPrice, sortOrder: i.sortOrder,
            })),
          },
        },
      })
    })
    log('REVISE', `Revise ${ref} → ${newNumber}`, copy.id)
    return NextResponse.json({ ok: true, id: copy.id, invoiceNumber: newNumber })
  }

  // ── Cancel: Sales (draft / requested / issued), Finance (requested / issued) ─
  if (action === 'cancel') {
    const allowed = isSales ? ['draft', 'requested', 'issued'] : isFinance ? ['requested', 'issued'] : []
    if (!allowed.includes(inv.status)) return bad('This invoice can no longer be cancelled')
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (inv.status !== 'draft' && !reason) return bad('A reason is required to cancel this invoice')
    await db.serviceInvoice.update({ where: { id }, data: { status: 'cancelled', cancelledAt: new Date(), cancelReason: reason || null } })
    log('CANCEL', `Cancel ${ref}${reason ? ` — ${reason}` : ''}`)
    return NextResponse.json({ ok: true })
  }

  // ── Sales: submit proof of transfer ──────────────────────────────────────
  if (action === 'submit_proof') {
    const deny = salesOnly(); if (deny) return deny
    if (inv.status !== 'issued') return bad('Proof can only be submitted for an issued invoice')
    const proofs = (Array.isArray(body.proofs) ? body.proofs : []).filter((x: unknown): x is string => typeof x === 'string' && !!x)
    if (!proofs.length) return bad('Payment proof must be attached')
    await db.serviceInvoice.update({
      where: { id },
      data: {
        status: 'pending_confirmation',
        proofOfTransfer: proofs[0],
        proofOfTransferExtra: proofs.slice(1),
        paymentMethod: typeof body.paymentMethod === 'string' && body.paymentMethod ? body.paymentMethod : null,
        paymentDate: body.paymentDate ? new Date(body.paymentDate as string) : new Date(),
        rejectReason: null,
      },
    })
    log('SUBMIT_PROOF', `Submit proof ${ref}`)
    financeUserIds(db).then(ids => notifyUsers(db, ids, {
      type: 'SERVICE_PROOF_SUBMITTED',
      title: 'Service invoice payment to confirm',
      body: `${ref} — proof of transfer submitted by ${actor.name}`,
      bookingId: inv.bookingId,
    })).catch(() => {})
    return NextResponse.json({ ok: true })
  }

  // ── Finance: confirm / reject the payment ────────────────────────────────
  if (action === 'confirm' || action === 'reject') {
    const deny = financeOnly(); if (deny) return deny
    if (inv.status !== 'pending_confirmation') return bad('Nothing to confirm on this invoice')
    const recipients = [inv.createdById, ...(await salesUserIdsForBooking(db, inv.booking.salespersonId))]
    if (action === 'confirm') {
      await db.serviceInvoice.update({
        where: { id },
        data: { status: 'paid', confirmedById: actor.id || null, confirmedByName: actor.name, confirmedAt: new Date() },
      })
      log('CONFIRM', `Confirm payment ${ref}`)
      notifyUsers(db, recipients, { type: 'SERVICE_INVOICE_PAID', title: 'Service invoice paid', body: `${ref} confirmed by ${actor.name}`, bookingId: inv.bookingId }).catch(() => {})
    } else {
      const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
      if (!reason) return bad('A reason is required')
      await db.serviceInvoice.update({ where: { id }, data: { status: 'issued', rejectReason: reason } })
      log('REJECT', `Reject proof ${ref} — ${reason}`)
      notifyUsers(db, recipients, { type: 'SERVICE_PROOF_REJECTED', title: 'Service invoice proof rejected', body: `${ref}: ${reason}`, bookingId: inv.bookingId }).catch(() => {})
    }
    return NextResponse.json({ ok: true })
  }

  return bad('Unknown action')
}
