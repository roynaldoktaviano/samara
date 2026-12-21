import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { emitTenantEvent } from '@/lib/realtime-bus'
import {
  getFlywireConfig, syncFlywireRequest, cancelFlywireRequest, updateFlywireRequest, getFlywireRequest,
  installmentLabel, toCents, FlywireError, type FlywireConfig,
} from '@/lib/flywire'
import type { Session } from 'next-auth'
import type { PrismaClient } from '@prisma/client'

const INCLUDE = {
  booking: { select: { id: true, bookingCode: true, customer: { select: { name: true } } } },
  payment: { select: { id: true, invoiceNumber: true, status: true, paymentType: true } },
  events: { orderBy: { receivedAt: 'desc' as const }, take: 30, select: { id: true, type: true, receivedAt: true } },
  installments: {
    orderBy: { seq: 'asc' as const },
    select: {
      id: true, seq: true, kind: true, amountCents: true, amountPaidCents: true, dueDate: true, status: true, paidAt: true,
      payment: { select: { id: true, invoiceNumber: true, status: true } },
    },
  },
}

// GET /api/finance/flywire/:id?sync=1 — one link (+ its callback timeline), optionally re-read from Flywire first
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'FINANCE'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const { id } = await params
  const row = await db.flywirePaymentRequest.findUnique({ where: { id } })
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let syncError: string | null = null
  const cfg = await getFlywireConfig(auth.session.user.tenantId ?? '')
  if (request.nextUrl.searchParams.get('sync') === '1') {
    try {
      await syncFlywireRequest(db, cfg, row, { tenantId: auth.session.user.tenantId })
    } catch (e) {
      syncError = (e as Error).message
    }
  }
  const [full, activity] = await Promise.all([
    db.flywirePaymentRequest.findUnique({ where: { id }, include: INCLUDE }),
    db.activityLog.findMany({
      where: { entity: 'FlywirePaymentRequest', entityId: id },
      orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, action: true, userName: true, detail: true, createdAt: true },
    }),
  ])
  return NextResponse.json({ ...full, activity, recipientId: cfg.recipientId ?? null, syncError })
}

// POST /api/finance/flywire/:id
//   { action: 'cancel' }
//   { action: 'update', installments: [{ id?: <our installment id>, amount, dueDate }], expirationDate?: 'YYYY-MM-DD' | null }
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'FINANCE'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const { id } = await params
  const body = await request.json().catch(() => ({}))
  if (body.action === 'update') {
    const cfg = await getFlywireConfig(auth.session.user.tenantId ?? '')
    return updatePlan(db, cfg, auth.session, id, body)
  }
  if (body.action !== 'cancel') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })

  const row = await db.flywirePaymentRequest.findUnique({ where: { id } })
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.status === 'PAID') return NextResponse.json({ error: 'This link is already fully paid — it cannot be cancelled' }, { status: 400 })
  if (row.status === 'CANCELLED') return NextResponse.json({ ok: true })

  const cfg = await getFlywireConfig(auth.session.user.tenantId ?? '')
  // An EXPIRED link is still ACTIVE on Flywire's side, so cancel it there too.
  try {
    await cancelFlywireRequest(cfg, row.flywireId)
  } catch (e) {
    const err = e as FlywireError
    return NextResponse.json({ error: `Flywire: ${err.message}` }, { status: err.status && err.status < 500 ? 400 : 502 })
  }
  await db.flywirePaymentRequest.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date() } })

  // Don't leave a dead link on the invoice — unless part of it (the deposit) was already paid
  // through it, in which case it's the record of how that invoice was paid.
  if (row.paymentId && row.amountPaidCents === 0) {
    await db.payment.updateMany({
      where: { id: row.paymentId, paymentLink: row.publicLink, status: { notIn: ['confirmed', 'refunded'] } },
      data: { paymentLink: null },
    })
  }

  const actorName = auth.session.user.name ?? auth.session.user.email ?? 'Unknown'
  logActivity({
    userId: auth.session.user.id, userName: actorName, userRole: auth.session.user.role ?? '',
    action: 'CANCEL', entity: 'FlywirePaymentRequest', entityId: id,
    detail: `Cancelled Flywire link ${row.reference}`,
  }, db).catch(() => {})
  emitTenantEvent(auth.session.user.tenantId, 'payments')
  return NextResponse.json({ ok: true })
}

const MAX_INSTALLMENTS = 12

/**
 * Edit an open link's plan: change amounts / due dates, add or remove payments, change expiry.
 * Paid installments are locked (sent back unchanged); the first installment always stays first
 * (it pays the link's own invoice). Flywire is updated first — only if it accepts are our rows
 * changed, then the whole plan is re-read from Flywire.
 */
async function updatePlan(
  db: PrismaClient, cfg: FlywireConfig, session: Session, id: string,
  body: { installments?: { id?: string | null; amount?: unknown; dueDate?: unknown }[]; expirationDate?: string | null },
) {
  const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })
  const row = await db.flywirePaymentRequest.findUnique({
    where: { id },
    include: { installments: { orderBy: { seq: 'asc' } }, booking: { select: { bookingCode: true } }, payment: { select: { invoiceNumber: true } } },
  })
  if (!row) return bad('Not found', 404)
  if (row.status !== 'ACTIVE') return bad(`Only an open link can be edited — this one is ${row.status.toLowerCase()}`)

  const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  const today = new Date().toISOString().slice(0, 10)
  const incoming = Array.isArray(body.installments) ? body.installments : []
  if (incoming.length < 1) return bad('The plan needs at least one payment')
  if (incoming.length > MAX_INSTALLMENTS) return bad(`At most ${MAX_INSTALLMENTS} payments on one link`)

  const byId = new Map(row.installments.map(i => [i.id, i]))
  const first = row.installments[0]
  if (first && incoming[0].id !== first.id) return bad('The first payment (deposit) must stay first')
  for (const i of row.installments) {
    if (i.status === 'PAID' && !incoming.some(x => x.id === i.id)) return bad(`${installmentLabel(i)} is already paid and can't be removed`)
  }

  const n = incoming.length
  type Item = { local: (typeof row.installments)[number] | null; amount: number; date: string | null; kind: string }
  const items: Item[] = []
  for (const [idx, x] of incoming.entries()) {
    const local = x.id ? byId.get(x.id) ?? null : null
    if (x.id && !local) return bad('One of the payments no longer exists — reopen the link and try again')
    const kind = n === 1 ? 'FULL' : idx === 0 ? 'DEPOSIT' : idx === n - 1 ? 'BALANCE' : 'INSTALLMENT'
    const name = installmentLabel({ kind, seq: idx + 1 })
    if (local?.status === 'PAID') {
      // Locked: whatever the client sent, keep what was paid.
      items.push({ local, amount: local.amountCents / 100, date: local.dueDate?.toISOString().slice(0, 10) ?? null, kind })
      continue
    }
    const amount = Math.round(Number(x.amount) * 100) / 100
    if (!(amount > 0)) return bad(`Enter the amount for ${name.toLowerCase()}`)
    const date = isDate(x.dueDate) ? x.dueDate : null
    if (n > 1 && !date) return bad(`${name} needs a due date`)
    // A new or moved date must be in the future; an overdue payment left as it was may stay.
    const unchanged = !!local && (local.dueDate?.toISOString().slice(0, 10) ?? null) === date
    if (date && date <= today && !unchanged) return bad(`${name} must be due tomorrow or later (Flywire needs future dates)`)
    items.push({ local, amount, date, kind })
  }
  if (n > 1) {
    for (let i = 1; i < n; i++) {
      if (items[i].date && items[i - 1].date && items[i].date! <= items[i - 1].date!) {
        return bad(`Due dates must go forward — ${installmentLabel({ kind: items[i].kind, seq: i + 1 })} is due on or before the payment before it`)
      }
    }
  }

  let expirationDate: string | null = null
  if (body.expirationDate) {
    if (!isDate(body.expirationDate)) return bad('Invalid expiry date')
    if (body.expirationDate <= today) return bad('Expiry date must be in the future')
    const lastDue = items[n - 1].date
    if (lastDue && body.expirationDate < lastDue) return bad('The link would expire before the last payment is due — pick a later expiry or none')
    expirationDate = body.expirationDate
  }

  const code = row.booking?.bookingCode ?? row.reference
  const describe = (kind: string, seq: number) =>
    kind === 'FULL' ? `${row.payment?.invoiceNumber ?? row.reference} — ${code}` : `${installmentLabel({ kind, seq })} — ${code}`

  // 1) Flywire first
  try {
    await updateFlywireRequest(cfg, row.flywireId, {
      installments: items.map((it, i) => ({
        id: it.local?.flywireInstallmentId ?? null,
        amountCents: toCents(it.amount),
        description: describe(it.kind, i + 1),
        date: it.date,
      })),
      expirationDate,
    })
  } catch (e) {
    const err = e as FlywireError
    console.error('[flywire] update failed', row.reference, err.status, err.body ?? err.message)
    return NextResponse.json({ error: `Flywire: ${err.message}` }, { status: err.status && err.status < 500 ? 400 : 502 })
  }

  // 2) Learn Flywire's ids for the new installments (matched by amount + date, unused ids only)
  const remote = (await getFlywireRequest(cfg, row.flywireId).catch(() => null))?.installments ?? []
  const known = new Set(items.map(it => it.local?.flywireInstallmentId).filter(Boolean) as string[])
  const unused = remote.filter(r => r.id != null && !known.has(String(r.id)))
  const remoteIdFor = (it: Item) => {
    const k = unused.findIndex(r => Number(r.amount) === toCents(it.amount) && (!it.date || String(r.date ?? '').slice(0, 10) === it.date))
    if (k === -1) return null
    return String(unused.splice(k, 1)[0].id)
  }

  // 3) Our rows — seq is unique per link, so park the survivors out of the way first.
  const keepIds = items.map(it => it.local?.id).filter(Boolean) as string[]
  const totalCents = items.reduce((s, it) => s + toCents(it.amount), 0)
  await db.$transaction(async tx => {
    await tx.flywireInstallment.deleteMany({ where: { requestId: row.id, id: { notIn: keepIds } } })
    for (const [i, it] of items.entries()) if (it.local) await tx.flywireInstallment.update({ where: { id: it.local.id }, data: { seq: 1000 + i } })
    for (const [i, it] of items.entries()) {
      const data = {
        seq: i + 1, kind: it.kind, description: describe(it.kind, i + 1),
        amountCents: toCents(it.amount), dueDate: it.date ? new Date(`${it.date}T00:00:00Z`) : null,
      }
      if (it.local) await tx.flywireInstallment.update({ where: { id: it.local.id }, data })
      else await tx.flywireInstallment.create({ data: { ...data, requestId: row.id, flywireInstallmentId: remoteIdFor(it), paymentId: null } })
    }
    await tx.flywirePaymentRequest.update({
      where: { id: row.id },
      data: {
        mode: n > 1 ? 'INSTALLMENTS' : 'SINGLE',
        amountCents: totalCents,
        expiresAt: expirationDate ? new Date(`${expirationDate}T00:00:00Z`) : null,
      },
    })
  })

  // The invoice carries what the first payment charges, while it's still unpaid and editable.
  const firstItem = items[0]
  if (row.paymentId && firstItem.local?.status !== 'PAID' && row.currency === 'USD') {
    await db.payment.updateMany({
      where: { id: row.paymentId, status: { in: ['requested', 'invoice_ready', 'rejected'] } },
      data: { amount: firstItem.amount },
    })
  }

  const actorName = session.user.name ?? session.user.email ?? 'Unknown'
  logActivity({
    userId: session.user.id, userName: actorName, userRole: session.user.role ?? '',
    action: 'UPDATE', entity: 'FlywirePaymentRequest', entityId: row.id,
    detail: `Edited Flywire link ${row.reference}: ${items.map((it, i) => `${installmentLabel({ kind: it.kind, seq: i + 1 })} ${it.amount.toFixed(2)}${it.date ? ` due ${it.date}` : ''}`).join(', ')}; expiry ${expirationDate ?? 'none'}`,
  }, db).catch(() => {})
  emitTenantEvent(session.user.tenantId, 'payments')

  // Re-read everything from Flywire so status/paid amounts are current.
  const fresh = await db.flywirePaymentRequest.findUnique({ where: { id: row.id } })
  if (fresh) await syncFlywireRequest(db, cfg, fresh, { tenantId: session.user.tenantId }).catch(() => {})
  const full = await db.flywirePaymentRequest.findUnique({ where: { id: row.id }, include: INCLUDE })
  return NextResponse.json({ ...full, invoiceAmount: firstItem.local?.status === 'PAID' ? null : firstItem.amount })
}
