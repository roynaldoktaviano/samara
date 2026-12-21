// Flywire (Travel B2B) payment links — Finance › Flywire Links + the "Create Flywire link"
// button in Payments › Generate Invoice.
//
// API: https://developers.flywire.com/travel-b2b/Content/resource_payment-requests.htm
//   POST /payment-requests            create → { id, publicLink, status, currency, ... }
//   GET  /payment-requests/{id}       details (the source of truth we sync from)
//   PATCH /payment-requests/{id}/status { statusChange: 'CANCEL' }
// Auth: X-Authentication-Key header. Amounts are integers in subunits (12025 = 120.25) of the
// portal's billing currency — the currency is fixed by the portal, not sent by us.
//
// Callbacks (notifications-payment-requests.htm) carry NO payment request id — only
// custom_fields (our booking_reference) + a status. So each link gets a unique reference
// (BOOKINGCODE-FW<n>), the webhook finds the row by it, then re-reads the request from the
// API. Signature: X-Flywire-Digest = base64(HMAC-SHA256(raw body, shared secret)).
import crypto from 'crypto'
import type { PrismaClient, FlywirePaymentRequest, FlywireInstallment as InstallmentRow, PaymentStatus } from '@prisma/client'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { sendPushToUsers } from '@/lib/push'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { logActivity } from '@/lib/activity'
import { getAgentCommissionPct } from '@/lib/agent-commission'
import { nextVal } from '@/lib/counter'

export const FLYWIRE_BASE_URLS = {
  sandbox: 'https://api-platform-sandbox.flywire.com/commercial/v1',
  production: 'https://api-platform.flywire.com/commercial/v1',
} as const

/** URL to paste into Flywire Dashboard › Settings › Webhooks for this tenant. */
export function flywireWebhookUrl(tenantSlug: string | undefined) {
  const base = (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || 'https://erp.samarayachting.com').replace(/\/+$/, '')
  return `${base}/api/webhooks/flywire?tenant=${tenantSlug || 'samara'}`
}

export type FlywireEnvironment = keyof typeof FLYWIRE_BASE_URLS

export type FlywireConfig = {
  configured: boolean
  apiKey: string | null
  sharedSecret: string | null
  recipientId: string | null
  environment: FlywireEnvironment
  baseUrl: string
  missing: string[]
}

export async function getFlywireConfig(tenantId: string): Promise<FlywireConfig> {
  const [apiKey, sharedSecret, recipientId, envRaw] = await Promise.all([
    getTenantSecret(tenantId, 'flywireApiKey'),
    getTenantSecret(tenantId, 'flywireSharedSecret'),
    getTenantSecret(tenantId, 'flywireRecipientId'),
    getTenantSecret(tenantId, 'flywireEnvironment'),
  ])
  const environment: FlywireEnvironment = envRaw?.trim().toLowerCase() === 'production' ? 'production' : 'sandbox'
  const missing = [
    !apiKey && 'API Key',
    !recipientId && 'Recipient ID',
  ].filter(Boolean) as string[]
  return {
    configured: missing.length === 0,
    apiKey, sharedSecret, recipientId: recipientId?.trim() || null,
    environment, baseUrl: FLYWIRE_BASE_URLS[environment], missing,
  }
}

export class FlywireError extends Error {
  constructor(message: string, public status: number, public body?: unknown) { super(message) }
}

async function flywireFetch<T>(cfg: FlywireConfig, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  if (!cfg.apiKey) throw new FlywireError('Flywire API Key is not set', 500)
  const res = await fetch(`${cfg.baseUrl}${path}`, {
    method: init.method ?? 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Authentication-Key': cfg.apiKey },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  })
  const text = await res.text()
  let json: unknown = null
  try { json = text ? JSON.parse(text) : null } catch { /* non-JSON error page */ }
  if (!res.ok) {
    throw new FlywireError(flywireErrorMessage(json, text, res.status), res.status, json ?? text)
  }
  return json as T
}

/** Best-effort human message out of whatever error shape Flywire returns. */
function flywireErrorMessage(json: unknown, text: string, status: number): string {
  const pick = (o: unknown): string | null => {
    if (!o || typeof o !== 'object') return null
    const r = o as Record<string, unknown>
    if (Array.isArray(r.errors) && r.errors.length) {
      return r.errors.map(e => (typeof e === 'string' ? e : pick(e) ?? JSON.stringify(e))).join('; ')
    }
    for (const k of ['message', 'detail', 'error_description', 'error', 'title']) {
      if (typeof r[k] === 'string' && r[k]) {
        const field = typeof r.field === 'string' ? `${r.field}: ` : typeof r.source === 'string' ? `${r.source}: ` : ''
        return field + (r[k] as string)
      }
    }
    return null
  }
  if (status === 401 || status === 403) return 'Flywire rejected the API key (check API Key and Environment)'
  return pick(json) ?? (text ? text.slice(0, 300) : `Flywire returned HTTP ${status}`)
}

// ── API shapes (only what we read) ──────────────────────────────────────────────

type FlywireInstallment = {
  id?: string | number
  amount?: number
  amountPaid?: number
  amountDue?: number
  status?: string
  date?: string | null
}

export type FlywireRequestDetails = {
  id: string
  publicLink: string | null
  status?: string
  currency?: string
  createTime?: string
  updateTime?: string
  expirationDate?: string | null
  installments?: FlywireInstallment[]
  payments?: { id?: string; status?: string }[]
  tags?: { name?: string; date?: string }[]
}

export type CreateFlywireInput = {
  reference: string
  /** In order — a single link has one. Either every installment has a date or none does. */
  installments: { amountCents: number; description: string; date?: string | null }[]
  /** Guest must save their card (needed for Flywire to charge dated installments itself). */
  requireSaveCard?: boolean
  payer: { firstName: string; lastName: string; email: string; phone?: string | null; country?: string | null }
  expirationDate?: string | null // YYYY-MM-DD
  sendEmail: boolean
}

export async function createFlywireRequest(cfg: FlywireConfig, input: CreateFlywireInput): Promise<FlywireRequestDetails> {
  const sender: Record<string, unknown> = {
    firstName: input.payer.firstName,
    lastName: input.payer.lastName,
    email: input.payer.email,
  }
  if (input.payer.phone) sender.phone = input.payer.phone
  if (input.payer.country) sender.address = { country: input.payer.country }

  const body: Record<string, unknown> = {
    recipient: { id: cfg.recipientId, fields: [{ id: 'booking_reference', value: input.reference }] },
    sender,
    installments: input.installments.map(i => ({
      amount: i.amountCents,
      serviceDescription: i.description,
      ...(i.date ? { date: i.date } : {}),
    })),
    // Flywire emails the payer by default — Finance usually sends the link over WhatsApp itself.
    createOptions: {
      sendCreateEmail: input.sendEmail,
      ...(input.requireSaveCard ? { requireSavePaymentMethod: true } : {}),
    },
  }
  if (input.expirationDate) body.expirationDate = input.expirationDate

  const res = await flywireFetch<FlywireRequestDetails>(cfg, '/payment-requests', { method: 'POST', body })
  if (!res?.id || !res.publicLink) {
    throw new FlywireError('Flywire did not return a payment link', 502, res)
  }
  return res
}

/**
 * Replace a link's installments (and expiry). Flywire treats the array as the whole plan: an
 * item with an id edits that installment, one without adds a new one, any id left out is
 * removed. Installments must always be sent (expiry alone is a 400), and leaving
 * expirationDate out removes the expiry. Verified on the sandbox 2026-12-21. Flywire emails the
 * payer after a successful edit.
 */
export async function updateFlywireRequest(cfg: FlywireConfig, flywireId: string, input: {
  installments: { id?: string | null; amountCents: number; description: string; date?: string | null }[]
  expirationDate?: string | null
}) {
  const body: Record<string, unknown> = {
    installments: input.installments.map(i => ({
      ...(i.id ? { id: Number.isFinite(Number(i.id)) ? Number(i.id) : i.id } : {}),
      amount: i.amountCents,
      serviceDescription: i.description,
      ...(i.date ? { date: i.date } : {}),
    })),
  }
  if (input.expirationDate) body.expirationDate = input.expirationDate
  await flywireFetch<unknown>(cfg, `/payment-requests/${encodeURIComponent(flywireId)}`, { method: 'PATCH', body })
}

export function getFlywireRequest(cfg: FlywireConfig, flywireId: string) {
  return flywireFetch<FlywireRequestDetails>(cfg, `/payment-requests/${encodeURIComponent(flywireId)}`)
}

export async function cancelFlywireRequest(cfg: FlywireConfig, flywireId: string) {
  await flywireFetch<unknown>(cfg, `/payment-requests/${encodeURIComponent(flywireId)}/status`, {
    method: 'PATCH', body: { statusChange: 'CANCEL' },
  })
}

/**
 * Connection check. GET /payment-requests (list) returns 404 on the demo portal, so instead we
 * read a request id that can't exist: a valid key gets 404 Not Found, a bad key 401 "Invalid API Key".
 */
export async function pingFlywire(cfg: FlywireConfig): Promise<void> {
  try {
    await flywireFetch<unknown>(cfg, '/payment-requests/00000000-0000-0000-0000-000000000000')
  } catch (e) {
    if (e instanceof FlywireError && e.status === 404) return
    throw e
  }
}

// ── Webhook signature ───────────────────────────────────────────────────────────

export function verifyFlywireDigest(rawBody: string, digestHeader: string | null, sharedSecret: string): boolean {
  if (!digestHeader) return false
  const expected = crypto.createHmac('sha256', sharedSecret).update(rawBody, 'utf8').digest()
  let given: Buffer
  try { given = Buffer.from(digestHeader.trim(), 'base64') } catch { return false }
  return given.length === expected.length && crypto.timingSafeEqual(given, expected)
}

/** booking_reference out of a callback's custom_fields — object map, {id,value}, or array of {id,value}. */
export function referenceFromCallback(payload: Record<string, unknown>): string | null {
  const cf = payload.custom_fields ?? payload.customFields ?? payload.fields
  const fromPair = (o: unknown) => {
    if (!o || typeof o !== 'object') return null
    const r = o as Record<string, unknown>
    if (r.id === 'booking_reference' && typeof r.value === 'string') return r.value
    if (typeof r.booking_reference === 'string') return r.booking_reference
    return null
  }
  if (Array.isArray(cf)) {
    for (const item of cf) { const v = fromPair(item); if (v) return v.trim() }
    return null
  }
  return fromPair(cf)?.trim() ?? null
}

// ── Helpers ─────────────────────────────────────────────────────────────────────

export const toCents = (amount: number) => Math.round(amount * 100)
export const fromCents = (cents: number) => cents / 100

/** Next unique reference for a booking: SL1-ST-0208-FW1, -FW2, … */
export async function nextFlywireReference(db: PrismaClient, bookingCode: string): Promise<string> {
  const existing = await db.flywirePaymentRequest.findMany({
    where: { reference: { startsWith: `${bookingCode}-FW` } },
    select: { reference: true },
  })
  const max = existing.reduce((m, r) => {
    const n = parseInt(r.reference.slice(bookingCode.length + 3), 10)
    return Number.isFinite(n) && n > m ? n : m
  }, 0)
  return `${bookingCode}-FW${max + 1}`
}

/** Splits "Anna Maria Rossi" → Anna Maria / Rossi when the guest has no first/last name on file. */
export function splitName(name: string, first?: string | null, last?: string | null) {
  if (first?.trim() && last?.trim()) return { firstName: first.trim(), lastName: last.trim() }
  const parts = name.trim().split(/\s+/)
  if (parts.length === 1) return { firstName: parts[0], lastName: parts[0] }
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] }
}

// ── Booking amounts ─────────────────────────────────────────────────────────────

/**
 * What the guest still owes on a booking, the same way Confirm Payment computes it
 * (src/app/api/payments/[id]/route.ts): agent bookings are net of commission and clawback on
 * the trip part (services excluded). All USD.
 */
export async function bookingAmounts(db: PrismaClient, bookingId: string) {
  const b = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      totalPrice: true, depositPaid: true, source: true, tripType: true, useB2BCommission: true,
      depositDueDate: true, finalDueDate: true,
      agent: { select: { name: true, commissionOpenTrip: true, commissionPrivateCharter: true, commissionB2B: true } },
      services: { select: { price: true, quantity: true } },
      clawbackEntries: { select: { amount: true } },
      payments: { where: { status: 'pending_confirmation' }, select: { id: true, amount: true } },
    },
  })
  if (!b) return null
  const isAgent = b.source === 'AGENT'
  const commPct = isAgent ? Math.max(0, Math.min(getAgentCommissionPct(b.agent, b.tripType, b.useB2BCommission), 100)) : 0
  const svcTotal = b.services.reduce((s, x) => s + x.price * (x.quantity ?? 1), 0)
  const trip = Math.max(0, b.totalPrice - svcTotal)
  const clawback = isAgent ? Math.abs(b.clawbackEntries.reduce((s, e) => s + Math.min(0, e.amount), 0)) : 0
  const commission = commPct > 0 ? Math.max(0, trip - clawback) * commPct / 100 : 0
  const totalDue = isAgent ? trip - clawback - commission + svcTotal : b.totalPrice
  const r2 = (n: number) => Math.round(n * 100) / 100
  return {
    publishedTotal: r2(b.totalPrice),
    agentName: isAgent ? b.agent?.name ?? null : null,
    commissionPct: commPct,
    commission: r2(commission),
    clawback: r2(clawback),
    totalDue: r2(totalDue),
    paid: r2(b.depositPaid),
    awaitingConfirmation: b.payments.map(p => ({ id: p.id, amount: r2(p.amount) })),
    remaining: r2(Math.max(0, totalDue - b.depositPaid)),
    depositDueDate: b.depositDueDate,
    finalDueDate: b.finalDueDate,
  }
}

// ── Sync ────────────────────────────────────────────────────────────────────────

type RequestWithInstallments = FlywirePaymentRequest & { installments: InstallmentRow[] }

/**
 * Re-reads one link from Flywire and stores status / amounts / viewed time, per installment.
 * Each installment that has just been paid runs onInstallmentPaid (moves its ERP invoice to
 * "Proof Submitted" so Finance confirms it, creating the balance invoice when needed); one that
 * just failed (e.g. a saved card declined on its due date) notifies Finance.
 */
export async function syncFlywireRequest(
  db: PrismaClient,
  cfg: FlywireConfig,
  row: FlywirePaymentRequest,
  ctx: { tenantId?: string | null; eventType?: string | null } = {},
): Promise<FlywirePaymentRequest> {
  const d = await getFlywireRequest(cfg, row.flywireId)
  const remote = d.installments ?? []
  const amountCents = remote.reduce((s, i) => s + (Number(i.amount) || 0), 0) || row.amountCents
  const amountPaidCents = remote.reduce((s, i) => s + (Number(i.amountPaid) || 0), 0)
  let status = (d.status ?? row.status).toUpperCase()
  // Flywire keeps an expired, unpaid request ACTIVE; our callback handler marks EXPIRED.
  if (status === 'ACTIVE' && (row.status === 'EXPIRED' || ctx.eventType === 'payment_request.expired')) status = 'EXPIRED'
  const seen = d.tags?.find(t => t.name === 'SEEN')?.date
  const now = new Date()

  const updated = await db.flywirePaymentRequest.update({
    where: { id: row.id },
    data: {
      status,
      amountCents,
      amountPaidCents,
      currency: d.currency ?? row.currency,
      publicLink: d.publicLink ?? row.publicLink,
      viewedAt: row.viewedAt ?? (seen ? new Date(seen) : ctx.eventType === 'payment_request.viewed' ? now : null),
      paidAt: status === 'PAID' && !row.paidAt ? now : row.paidAt,
      cancelledAt: status === 'CANCELLED' && !row.cancelledAt ? now : row.cancelledAt,
      expiresAt: d.expirationDate ? new Date(d.expirationDate) : row.expiresAt,
      lastSyncedAt: now,
      ...(ctx.eventType ? { lastEventType: ctx.eventType, lastEventAt: now } : {}),
    },
    include: { installments: { orderBy: { seq: 'asc' } } },
  })

  // Match by Flywire's installment id, else by position (they come back in the order sent).
  for (const local of updated.installments) {
    const r = remote.find(x => local.flywireInstallmentId && String(x.id) === local.flywireInstallmentId) ?? remote[local.seq - 1]
    if (!r) continue
    const amt = Number(r.amount) || local.amountCents
    const paidAmt = Number(r.amountPaid) || 0
    const instStatus = String(r.status ?? local.status).toUpperCase()
    const isPaid = instStatus === 'PAID' || (paidAmt > 0 && paidAmt >= amt)
    const becamePaid = isPaid && !local.paidAt
    const becameFailed = instStatus === 'FAILED' && local.status !== 'FAILED'
    const inst = await db.flywireInstallment.update({
      where: { id: local.id },
      data: {
        flywireInstallmentId: local.flywireInstallmentId ?? (r.id != null ? String(r.id) : null),
        amountCents: amt,
        amountPaidCents: paidAmt,
        status: isPaid ? 'PAID' : instStatus,
        ...(r.date ? { dueDate: new Date(r.date) } : {}),
        ...(becamePaid ? { paidAt: now } : {}),
        ...(becameFailed ? { failedAt: now } : {}),
      },
    })
    if (becamePaid) await onInstallmentPaid(db, updated, inst).catch(e => console.error('[flywire] onInstallmentPaid', updated.reference, e))
    if (becameFailed) await notifyFinance(db, updated, {
      title: 'Flywire payment failed ⚠️',
      body: `${installmentLabel(inst)} of ${fmtCents(inst.amountCents, updated.currency)} failed on ${updated.reference} — contact the guest or send a new link`,
      paymentId: inst.paymentId,
    }).catch(() => {})
  }

  if (ctx.tenantId) emitTenantEvent(ctx.tenantId, 'payments')
  return updated
}

const fmtCents = (cents: number, currency: string) =>
  `${currency} ${fromCents(cents).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** Deposit · Payment 2 · Payment 3 · … · Balance (or just Payment on a single link). */
export const installmentLabel = (i: { kind: string; seq: number }) =>
  i.kind === 'DEPOSIT' ? 'Deposit' : i.kind === 'BALANCE' ? 'Balance' : i.kind === 'INSTALLMENT' ? `Payment ${i.seq}` : 'Payment'

const OPEN_INVOICE: PaymentStatus[] = ['requested', 'invoice_ready', 'rejected']

/**
 * An installment was paid → put the money on an ERP invoice in "Proof Submitted", the same
 * state Sales' proof upload produces, so Finance checks it and presses Confirm Payment (which
 * books it on the booking: depositPaid, commission, booking status).
 *  - DEPOSIT / FULL: the invoice the link was created from.
 *  - INSTALLMENT (a middle payment) / BALANCE: an open DP / PELUNASAN invoice on the booking
 *    that Sales already asked for and no other installment uses, else a new INV-… invoice of
 *    that type is created here.
 */
async function onInstallmentPaid(db: PrismaClient, req: RequestWithInstallments, inst: InstallmentRow) {
  const paidUsd = fromCents(inst.amountPaidCents || inst.amountCents)
  const now = new Date()
  let paymentId = inst.paymentId

  if (!paymentId && (inst.kind === 'BALANCE' || inst.kind === 'INSTALLMENT') && req.bookingId) {
    const paymentType = inst.kind === 'BALANCE' ? 'PELUNASAN' : 'DP'
    const open = await db.payment.findFirst({
      where: {
        bookingId: req.bookingId, paymentType, status: { in: OPEN_INVOICE },
        id: { not: req.paymentId ?? undefined },
        flywireInstallments: { none: {} },
      },
      orderBy: { createdAt: 'asc' }, select: { id: true },
    })
    if (open) {
      paymentId = open.id
    } else if (req.currency === 'USD') {
      const booking = await db.booking.findUnique({ where: { id: req.bookingId }, select: { bookingCode: true, depositPaid: true } })
      const deposit = req.paymentId
        ? await db.payment.findUnique({ where: { id: req.paymentId }, select: { billToType: true, showNetAmount: true, showCommissionNote: true } })
        : null
      if (booking) {
        const n = await nextVal(`payment_inv:${booking.bookingCode}`, db)
        const created = await db.payment.create({
          data: {
            bookingId: req.bookingId,
            invoiceNumber: `INV-${booking.bookingCode}-${String(n).padStart(2, '0')}`,
            paymentType,
            paymentMethod: 'Flywire',
            amount: paidUsd,
            previouslyPaid: booking.depositPaid,
            paymentDate: now,
            currency: 'USD',
            status: 'pending_confirmation',
            paymentLink: req.publicLink,
            billToType: deposit?.billToType ?? null,
            showNetAmount: deposit?.showNetAmount ?? false,
            showCommissionNote: deposit?.showCommissionNote ?? false,
            notes: `${installmentLabel(inst)} paid via Flywire (${req.reference})`,
            submittedByName: 'Flywire',
            invoiceGeneratedBy: 'Flywire',
            invoiceGeneratedAt: now,
          },
          select: { id: true },
        })
        paymentId = created.id
      }
    }
    if (paymentId) await db.flywireInstallment.update({ where: { id: inst.id }, data: { paymentId } })
  }

  let invoiceNumber: string | null = null
  if (paymentId) {
    const p = await db.payment.findUnique({
      where: { id: paymentId },
      select: { id: true, status: true, invoiceNumber: true, booking: { select: { bookingCode: true } } },
    })
    if (p) {
      invoiceNumber = p.invoiceNumber
      if (OPEN_INVOICE.includes(p.status)) {
        // An invoice still at "Needs Invoice" gets its INV number now, like Generate Invoice would.
        let number = p.invoiceNumber
        if (p.status === 'requested') {
          const n = await nextVal(`payment_inv:${p.booking.bookingCode}`, db)
          number = `INV-${p.booking.bookingCode}-${String(n).padStart(2, '0')}`
        }
        await db.payment.update({
          where: { id: p.id },
          data: {
            invoiceNumber: number,
            status: 'pending_confirmation',
            paymentMethod: 'Flywire',
            paymentDate: now,
            paymentLink: req.publicLink,
            confirmedBy: null,
            confirmedAt: null,
            ...(p.status === 'requested' ? { invoiceGeneratedBy: 'Flywire', invoiceGeneratedAt: now } : {}),
            // The guest paid exactly this through Flywire — the invoice must carry it.
            ...(req.currency === 'USD' ? { amount: paidUsd } : {}),
          },
        })
        invoiceNumber = number
      }
    }
  }

  const label = installmentLabel(inst)
  logActivity({
    userId: 'flywire', userName: 'Flywire', userRole: 'SYSTEM',
    action: 'UPDATE', entity: 'Payment', entityId: paymentId ?? req.id,
    detail: `Flywire ${label.toLowerCase()} received ${fmtCents(inst.amountPaidCents || inst.amountCents, req.currency)} — ${req.reference}${invoiceNumber ? ` (${invoiceNumber})` : ''}`,
  }, db).catch(() => {})

  await notifyFinance(db, req, {
    title: `Flywire ${label.toLowerCase()} received 💳`,
    body: `${fmtCents(inst.amountPaidCents || inst.amountCents, req.currency)} paid for ${invoiceNumber ?? req.reference} — please confirm the payment`,
    paymentId,
  })
}

/** Finance/Admin/Owner + the booking's salesperson: push + bell notification. */
async function notifyFinance(db: PrismaClient, req: FlywirePaymentRequest, msg: { title: string; body: string; paymentId: string | null }) {
  const booking = req.bookingId ? await db.booking.findUnique({ where: { id: req.bookingId }, select: { salespersonId: true } }) : null
  const finance = await db.user.findMany({ where: { role: { in: ['FINANCE', 'ADMIN', 'OWNER'] } }, select: { id: true } }).catch(() => [])
  const recipients = [...new Set([...finance.map(u => u.id), ...(booking?.salespersonId ? [booking.salespersonId] : [])])]
  if (!recipients.length) return
  sendPushToUsers(db, recipients, { title: msg.title, body: msg.body, tag: `flywire:${req.id}` }).catch(() => {})
  // (userId, type, bookingId) is unique — reuse the row for a later installment on the same booking.
  for (const userId of recipients) {
    const existing = req.bookingId
      ? await db.notification.findFirst({ where: { userId, type: 'FLYWIRE_PAYMENT', bookingId: req.bookingId }, select: { id: true } })
      : null
    const data = { title: msg.title, body: msg.body, paymentId: msg.paymentId, isRead: false, createdAt: new Date() }
    await (existing
      ? db.notification.update({ where: { id: existing.id }, data })
      : db.notification.create({ data: { ...data, userId, type: 'FLYWIRE_PAYMENT', bookingId: req.bookingId } })
    ).catch(() => {})
  }
}
