import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { emitTenantEvent } from '@/lib/realtime-bus'
import {
  getFlywireConfig, createFlywireRequest, cancelFlywireRequest, nextFlywireReference, toCents, FlywireError, flywireWebhookUrl, installmentLabel,
} from '@/lib/flywire'

const FINANCE_ROLES = ['ADMIN', 'SUPER_ADMIN', 'FINANCE'] as const
// Flywire's sandbox took 24; a dozen is plenty for monthly payments over a year.
const MAX_INSTALLMENTS = 12

const ROW_INCLUDE = {
  booking: { select: { id: true, bookingCode: true, customer: { select: { name: true } } } },
  payment: { select: { id: true, invoiceNumber: true, status: true, paymentType: true } },
  installments: {
    orderBy: { seq: 'asc' },
    select: {
      id: true, seq: true, kind: true, amountCents: true, amountPaidCents: true, dueDate: true, status: true, paidAt: true,
      payment: { select: { id: true, invoiceNumber: true, status: true } },
    },
  },
} satisfies Prisma.FlywirePaymentRequestInclude

// GET /api/finance/flywire?status=ACTIVE&q=...&paymentId=... — links + setup state + summary
export async function GET(request: NextRequest) {
  const auth = await requireRole([...FINANCE_ROLES])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const sp = request.nextUrl.searchParams
  const status = sp.get('status')
  const q = sp.get('q')?.trim()
  const paymentId = sp.get('paymentId')
  const bookingId = sp.get('bookingId')

  const where: Prisma.FlywirePaymentRequestWhereInput = {
    ...(status && status !== 'ALL' ? { status } : {}),
    // An invoice is "on" a link as its main invoice or as an installment's invoice (the balance).
    ...(paymentId ? { OR: [{ paymentId }, { installments: { some: { paymentId } } }] } : {}),
    ...(bookingId ? { bookingId } : {}),
    ...(q ? {
      AND: [{ OR: [
        { reference: { contains: q, mode: 'insensitive' } },
        { payerFirstName: { contains: q, mode: 'insensitive' } },
        { payerLastName: { contains: q, mode: 'insensitive' } },
        { payerEmail: { contains: q, mode: 'insensitive' } },
        { booking: { bookingCode: { contains: q, mode: 'insensitive' } } },
        { booking: { customer: { name: { contains: q, mode: 'insensitive' } } } },
        { payment: { invoiceNumber: { contains: q, mode: 'insensitive' } } },
      ] }],
    } : {}),
  }

  const cfg = await getFlywireConfig(auth.session.user.tenantId ?? '')
  const [rows, grouped] = await Promise.all([
    db.flywirePaymentRequest.findMany({
      where, include: ROW_INCLUDE, orderBy: { createdAt: 'desc' }, take: paymentId || bookingId ? 20 : 300,
    }),
    paymentId || bookingId ? Promise.resolve([]) : db.flywirePaymentRequest.groupBy({
      by: ['status', 'currency'], _count: { _all: true }, _sum: { amountCents: true, amountPaidCents: true },
    }),
  ])

  const startOfMonth = new Date(); startOfMonth.setDate(1); startOfMonth.setHours(0, 0, 0, 0)
  const paidThisMonth = paymentId || bookingId ? [] : await db.flywirePaymentRequest.groupBy({
    by: ['currency'], where: { status: 'PAID', paidAt: { gte: startOfMonth } },
    _count: { _all: true }, _sum: { amountPaidCents: true },
  })

  return NextResponse.json({
    config: {
      configured: cfg.configured,
      missing: cfg.missing,
      environment: cfg.environment,
      recipientId: cfg.recipientId,
      webhookSecretSet: !!cfg.sharedSecret,
      webhookUrl: flywireWebhookUrl(auth.session.user.tenantSlug),
    },
    summary: { byStatus: grouped, paidThisMonth },
    rows,
  })
}

// POST /api/finance/flywire — create a payment link
//   SINGLE:       { paymentId, mode: 'SINGLE', amount, ... }
//   INSTALLMENTS: { paymentId, mode: 'INSTALLMENTS', installments: [{ amount, dueDate }, …] (2–12, first = deposit, last = balance), autoCharge?, ... }
//   common:       payer{firstName,lastName,email,phone?,country?}, expirationDate?, sendEmail?
// Amounts are major units (USD — the portal's currency). Dates YYYY-MM-DD.
export async function POST(request: NextRequest) {
  const auth = await requireRole([...FINANCE_ROLES])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const session = auth.session
  const cfg = await getFlywireConfig(session.user.tenantId ?? '')
  if (!cfg.configured) {
    return NextResponse.json({ error: `Flywire is not set up yet — missing ${cfg.missing.join(', ')} (Super Admin › Secrets)` }, { status: 400 })
  }
  const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

  const body = await request.json().catch(() => ({}))
  const mode: 'SINGLE' | 'INSTALLMENTS' = body.mode === 'INSTALLMENTS' ? 'INSTALLMENTS' : 'SINGLE'
  const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  const future = (d: string) => new Date(`${d}T00:00:00Z`) > new Date()
  const money = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN }

  // ── Installments to send ──
  type Plan = { kind: 'FULL' | 'DEPOSIT' | 'INSTALLMENT' | 'BALANCE'; amount: number; date: string | null }
  let plan: Plan[]
  if (mode === 'SINGLE') {
    const amount = money(body.amount)
    if (!(amount > 0)) return bad('Enter an amount greater than 0')
    plan = [{ kind: 'FULL', amount, date: null }]
  } else {
    const raw: { amount?: unknown; dueDate?: unknown }[] = Array.isArray(body.installments) ? body.installments : []
    if (raw.length < 2) return bad('A payment plan needs at least a deposit and a balance')
    if (raw.length > MAX_INSTALLMENTS) return bad(`At most ${MAX_INSTALLMENTS} payments on one link`)
    plan = raw.map((x, i) => ({
      kind: i === 0 ? 'DEPOSIT' : i === raw.length - 1 ? 'BALANCE' : 'INSTALLMENT',
      amount: money(x.amount),
      date: isDate(x.dueDate) ? x.dueDate : null,
    }))
    for (const [i, x] of plan.entries()) {
      const name = i === 0 ? 'the deposit' : i === plan.length - 1 ? 'the balance' : `payment ${i + 1}`
      if (!(x.amount > 0)) return bad(`Enter the amount for ${name}`)
      if (!x.date) return bad(`Every payment needs a due date — ${name} has none`)
      if (i === 0 && !future(x.date)) return bad('Deposit due date must be tomorrow or later (Flywire needs future dates)')
      if (i > 0 && x.date <= plan[i - 1].date!) return bad(`Due dates must go forward — ${name} is due on or before the payment before it`)
    }
  }
  const total = plan.reduce((s, p) => s + p.amount, 0)
  if (total > 10_000_000) return bad('Amount looks too large — please double-check')

  // ── Payer ──
  const payer = body.payer ?? {}
  const firstName = String(payer.firstName ?? '').trim()
  const lastName = String(payer.lastName ?? '').trim()
  const email = String(payer.email ?? '').trim()
  if (!firstName || !lastName) return bad("Payer's first and last name are required")
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad('A valid payer email is required')
  let phone = String(payer.phone ?? '').replace(/[\s\-().]/g, '')
  if (phone && !phone.startsWith('+')) phone = '' // Flywire needs the +country code; better none than a wrong one
  const country = String(payer.country ?? '').trim().toUpperCase()
  if (country && !/^[A-Z]{2}$/.test(country)) return bad('Country must be a 2-letter code, e.g. AU')

  let expirationDate: string | null = null
  if (body.expirationDate) {
    expirationDate = String(body.expirationDate).slice(0, 10)
    if (!isDate(expirationDate)) return bad('Invalid expiry date')
    if (!future(expirationDate)) return bad('Expiry date must be in the future')
    const lastDue = plan[plan.length - 1].date
    if (lastDue && expirationDate < lastDue) return bad('The link would expire before the balance is due — pick a later expiry or none')
  }

  // ── Invoice → booking ──
  const paymentId: string | null = body.paymentId || null
  if (!paymentId) return bad('Pick the invoice this link is for')
  const p = await db.payment.findUnique({
    where: { id: paymentId },
    select: { id: true, bookingId: true, invoiceNumber: true, status: true, paymentType: true, amount: true, booking: { select: { bookingCode: true } } },
  })
  if (!p) return bad('Invoice not found', 404)
  if (['confirmed', 'cancelled', 'refunded'].includes(p.status)) return bad(`This invoice is already ${p.status} — no payment link needed`)
  if (mode === 'INSTALLMENTS' && p.paymentType === 'PELUNASAN') return bad('This invoice is already the balance payment — use a single payment link')
  const active = await db.flywirePaymentRequest.findFirst({ where: { paymentId, status: 'ACTIVE' }, select: { reference: true } })
  if (active) return bad(`This invoice already has an active Flywire link (${active.reference}). Cancel it first to create a new one.`, 409)

  const bookingCode = p.booking.bookingCode
  const reference = await nextFlywireReference(db, bookingCode)
  const autoCharge = mode === 'INSTALLMENTS' && !!body.autoCharge
  const describe = (k: Plan['kind'], seq: number) =>
    k === 'FULL' ? `${p.invoiceNumber} — ${bookingCode}` : `${installmentLabel({ kind: k, seq })} — ${bookingCode}`
  const description = String(body.description ?? '').trim()
    || (mode === 'SINGLE' ? describe('FULL', 1) : `${plan.length}-part payment plan — ${bookingCode}`)

  let created
  try {
    created = await createFlywireRequest(cfg, {
      reference,
      installments: plan.map((x, i) => ({ amountCents: toCents(x.amount), description: describe(x.kind, i + 1), date: x.date })),
      requireSaveCard: autoCharge,
      payer: { firstName, lastName, email, phone: phone || null, country: country || null },
      expirationDate,
      sendEmail: !!body.sendEmail,
    })
  } catch (e) {
    const err = e as FlywireError
    console.error('[flywire] create failed', err.status, err.body ?? err.message)
    return NextResponse.json({ error: `Flywire: ${err.message}` }, { status: err.status && err.status < 500 ? 400 : 502 })
  }

  const actorName = session.user.name ?? session.user.email ?? 'Unknown'
  let row
  try {
    row = await db.flywirePaymentRequest.create({
    data: {
      flywireId: created.id,
      reference,
      publicLink: created.publicLink!,
      environment: cfg.environment,
      mode,
      autoCharge,
      bookingId: p.bookingId,
      paymentId,
      currency: created.currency ?? 'USD',
      amountCents: toCents(total),
      status: (created.status ?? 'ACTIVE').toUpperCase(),
      description,
      payerFirstName: firstName,
      payerLastName: lastName,
      payerEmail: email,
      payerPhone: phone || null,
      payerCountry: country || null,
      expiresAt: expirationDate ? new Date(`${expirationDate}T00:00:00Z`) : null,
      createdById: session.user.id,
      createdByName: actorName,
      installments: {
        create: plan.map((x, i) => ({
          seq: i + 1,
          kind: x.kind,
          description: describe(x.kind, i + 1),
          flywireInstallmentId: created.installments?.[i]?.id != null ? String(created.installments[i].id) : null,
          amountCents: toCents(x.amount),
          dueDate: x.date ? new Date(`${x.date}T00:00:00Z`) : null,
          // Only the first one pays the chosen invoice; each later one gets its own invoice once
          // it's paid (DP for a middle payment, PELUNASAN for the balance).
          paymentId: i === 0 ? paymentId : null,
        })),
      },
    },
    include: ROW_INCLUDE,
    })
  } catch (e) {
    // The link exists on Flywire but not in the ERP — cancel it so a guest can never pay a link
    // nobody here can see.
    console.error('[flywire] saving link failed, cancelling it on Flywire', created.id, e)
    await cancelFlywireRequest(cfg, created.id).catch(err => console.error('[flywire] compensating cancel failed', created.id, err))
    return NextResponse.json({ error: 'The link could not be saved in the ERP, so it was cancelled on Flywire. Please try again.' }, { status: 500 })
  }

  // The invoice carries the link (printed on the PDF) and exactly what this link charges for it.
  const invoiceAmount = plan[0].amount
  // Not once Sales has submitted a transfer proof for it — that amount is what they say was paid.
  const editable = ['requested', 'invoice_ready', 'rejected'].includes(p.status)
  await db.payment.update({
    where: { id: paymentId },
    data: { paymentLink: row.publicLink, ...(editable && row.currency === 'USD' ? { amount: invoiceAmount } : {}) },
  }).catch(() => {})

  logActivity({
    userId: session.user.id, userName: actorName, userRole: session.user.role ?? '',
    action: 'CREATE', entity: 'FlywirePaymentRequest', entityId: row.id,
    detail: mode === 'SINGLE'
      ? `Flywire link ${reference} ${row.currency} ${total.toFixed(2)} for ${p.invoiceNumber}`
      : `Flywire link ${reference} (${row.currency}) for ${p.invoiceNumber}: ${plan.map((x, i) => `${installmentLabel({ kind: x.kind, seq: i + 1 })} ${x.amount.toFixed(2)} due ${x.date}`).join(', ')}${autoCharge ? ', card saved for auto-charge' : ''}`
      + (Math.abs(p.amount - invoiceAmount) > 0.009 && editable ? ` — invoice amount ${p.amount.toFixed(2)} → ${invoiceAmount.toFixed(2)}` : ''),
  }, db).catch(() => {})
  emitTenantEvent(session.user.tenantId, 'payments')

  return NextResponse.json({ ...row, invoiceAmount }, { status: 201 })
}
