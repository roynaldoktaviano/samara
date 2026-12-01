import type { Prisma, PrismaClient, WhatsappBrand } from '@prisma/client'
import { BRAND_TAB, computeOfflineFeed, feedTime, type FeedCandidate, type GoogleAction } from '@/lib/ad-offline-feed'
import { BRAND_SHEETS, fixedValueUsd, sheetDealId, sheetOrderId, SHEET_BRANDS, type SheetBrand, type SheetSkip } from '@/lib/ad-offline-sheets'
import { usdRate } from '@/lib/deal-classify'
import { logSheetSyncRun } from '@/lib/sheet-sync-log'

// ERP → Meta Conversions API: the same conversions as the Google offline sheets (src/lib/ad-offline-sheets.ts),
// posted straight to each brand's Meta dataset — no sheet.
//
// Event spec (Roy / Jay, 30 Nov 2026):
//   Stage ERP       event_name  value (USD)                                      event_id
//   AC              AC          brand's fixed AC value (BRAND_SHEETS.acValueUsd) Order ID of the AC row in the Google sheet
//   Invoice         Invoice     invoice amount                                   Order ID of the INV row
//   Booking won     Purchase    booking amount                                   bare deal ID (= Google Booking sheet)
//   Qualified lead  QualifiedLead  brand's fixed AC value                        Order ID of the QL row ({brand}-{dealID}-{PC|OT}-QL)
//                   — sales ticked "Qualified lead" in the chat lead panel (Deal.qualifiedLeadAt), Won or Lost (Roy, 1 Dec 2026)
//   action_source "system_generated", currency "USD", custom_data: event_source "crm", lead_event_source
//   "Samara Yachting ERP", brand, product (PC / OT), stage (AC_PC, INV_OT, …). Dataset = the deal's brand.
//
// Which deals / events qualify is computeOfflineFeed's (test deals, agent bookings, consent denied,
// never-upload, Low match … never sent). On top of that, for Meta:
//   - no EU / EEA / UK / CH guest at all, even with a banner grant (handover §7)
//   - a Meta identifier is needed (fbc / fbp / lead_id / email / phone) — only a GCLID is not enough
//   - phone hash = SHA-256 of the digits without "+" (Meta's normalisation); fbc built from the fbclid when no cookie
//   - events up to 7 days old (Meta rejects older ones, and one bad event fails its whole batch)
//
// When: live — every minute for the deals whose stage just changed (/api/marketing/meta-capi/live) — and
// a daily 00:00 catch-up (/api/marketing/offline-sheets/sync). Each event once (AdUploadLedger platform
// META, action = stage, orderId = event_id). Every attempt is logged (SheetSyncRun job META_CAPI, one row
// per event with Meta's response) → Marketing › Meta CAPI Log.

const DAY_MS = 24 * 60 * 60 * 1000
const CAPI_MAX_AGE_MS = 7 * DAY_MS

export const META_EVENT_NAME: Record<GoogleAction, string> = {
  AC_PC: 'AC',
  AC_OT: 'AC',
  INV_PC: 'Invoice',
  INV_OT: 'Invoice',
  BOOKING: 'Purchase',
  QL_PC: 'QualifiedLead',
  QL_OT: 'QualifiedLead',
}

/** Dataset (pixel) per brand — the brand is decided by the dataset the event is posted to. META_CAPI_PIXEL_<BRAND> overrides. */
export const META_CAPI_DATASETS: Partial<Record<WhatsappBrand, string>> = {
  SAMARA: '692165228229735',
  OTIUM: '1802591740883862',
  MISCHIEF: '673029178353710',
}
export const metaDatasetId = (brand: WhatsappBrand) => process.env[`META_CAPI_PIXEL_${brand}`] || META_CAPI_DATASETS[brand] || null
const apiVersion = () => process.env.META_CAPI_API_VERSION || 'v21.0'
const LEAD_EVENT_SOURCE = 'Samara Yachting ERP'

/** One Meta conversion — a Google sheet row in Meta terms. */
export interface MetaConversion {
  brand: SheetBrand
  /** AC_PC / INV_OT / BOOKING … (= the Google Stage) */
  stage: GoogleAction
  eventName: string
  /** = the Google sheet Order ID (AC / INV: {brand}-{dealID}-{PC|OT}-{AC|INV}; Booking: bare deal ID) */
  eventId: string
  /** custom_data.order_id — the bare deal ID (Freshsales format, sheetDealId), the same for every event
   *  of one deal (AC / Invoice / Purchase), so Meta sees one order per deal. Dedup stays on eventId. */
  orderId: string
  dealId: string
  product: 'PC' | 'OT' | null
  at: Date
  valueUsd: number
  ids: FeedCandidate['meta']
  userAgent: string
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** The brand's Meta conversions from already computed feed candidates. */
async function metaConversions(db: PrismaClient, candidates: FeedCandidate[], brand: SheetBrand, now: Date) {
  const cfg = BRAND_SHEETS[brand]
  const events: MetaConversion[] = [], skipped: SheetSkip[] = []
  const rates = new Map<string, number | null>()
  const rateOf = async (cur: string) => {
    if (!rates.has(cur)) rates.set(cur, await usdRate(db, cur))
    return rates.get(cur) ?? null
  }
  for (const c of candidates) {
    if (c.brand !== brand) continue
    // Same action set as the brand's Google sheets (e.g. Mischief has no OT)
    if (!cfg.conversionName[c.action]) { skipped.push({ orderId: c.orderId, action: c.action, reason: `No ${brand} conversion for ${c.action}` }); continue }
    const orderId = sheetOrderId(c, brand)
    if (!orderId) { skipped.push({ orderId: c.orderId, action: c.action, reason: sheetDealId(c.orderId) ? 'No trip type (PC/OT) for the Order ID' : 'Deal ID not in Freshsales / ERP-<n> format' }); continue }
    const m = c.meta
    if (m.eea) { skipped.push({ orderId, action: c.action, reason: 'EU/EEA/UK/CH guest — never sent to Meta' }); continue }
    if (!(m.fbc || m.fbp || m.leadId || m.em || m.ph)) { skipped.push({ orderId, action: c.action, reason: 'No Meta identifier (only Google click IDs)' }); continue }
    if (now.getTime() - c.conversionTime.getTime() > CAPI_MAX_AGE_MS) { skipped.push({ orderId, action: c.action, reason: 'Older than 7 days (Meta rejects it)' }); continue }
    let valueUsd = fixedValueUsd(cfg, c.action)
    if (valueUsd == null) {
      const v = Number(c.row.Conversion_Value), cur = String(c.row.Conversion_Currency || 'USD').toUpperCase()
      const rate = await rateOf(cur)
      if (!(v > 0) || rate == null) { skipped.push({ orderId, action: c.action, reason: rate == null ? `No USD rate for ${cur}` : 'No amount' }); continue }
      valueUsd = v * rate
    }
    events.push({
      brand, stage: c.action, eventName: META_EVENT_NAME[c.action], eventId: orderId, orderId: sheetDealId(c.orderId)!, dealId: c.dealId, product: c.tripSuffix,
      at: c.conversionTime, valueUsd: round2(valueUsd), ids: m, userAgent: String(c.row.User_Agent ?? ''),
    })
  }
  events.sort((a, b) => a.at.getTime() - b.at.getTime())
  return { events, skipped }
}

/** The CAPI event body Meta receives. */
export function metaCapiEvent(e: MetaConversion) {
  const u = e.ids
  return {
    event_name: e.eventName,
    event_time: Math.floor(e.at.getTime() / 1000),
    event_id: e.eventId,
    action_source: 'system_generated',
    user_data: {
      ...(u.em && { em: [u.em] }), ...(u.ph && { ph: [u.ph] }),
      ...(u.fbc && { fbc: u.fbc }), ...(u.fbp && { fbp: u.fbp }),
      ...(u.leadId && { lead_id: u.leadId }),
      ...(e.userAgent && { client_user_agent: e.userAgent }),
    },
    custom_data: {
      value: e.valueUsd, currency: 'USD', order_id: e.orderId,
      event_source: 'crm', lead_event_source: LEAD_EVENT_SOURCE,
      brand: BRAND_TAB[e.brand] ?? e.brand, ...(e.product && { product: e.product }), stage: e.stage,
    },
  }
}

export const META_CAPI_COLUMNS = ['dataset', 'brand', 'event_name', 'event_time', 'event_id', 'order_id', 'stage', 'product', 'value', 'currency', 'em', 'ph', 'fbc', 'fbp', 'lead_id'] as const
/** Flat preview row (offline-feed sheet "Meta (draft)" tab / CSV). */
export function metaCapiRow(e: MetaConversion): Record<(typeof META_CAPI_COLUMNS)[number], string | number> {
  return {
    dataset: metaDatasetId(e.brand) ?? '', brand: BRAND_TAB[e.brand] ?? e.brand, event_name: e.eventName, event_time: feedTime(e.at),
    event_id: e.eventId, order_id: e.orderId, stage: e.stage, product: e.product ?? '', value: e.valueUsd, currency: 'USD',
    em: e.ids.em, ph: e.ids.ph, fbc: e.ids.fbc, fbp: e.ids.fbp, lead_id: e.ids.leadId,
  }
}

/** Every CAPI event the given brands would send now (≤ 7 days old), before the ledger. */
export async function buildMetaCapiEvents(db: PrismaClient, brands: readonly string[] = SHEET_BRANDS, now = new Date(), dealIds?: string[]) {
  const { candidates } = await computeOfflineFeed(db, now, { dealIds })
  const events: MetaConversion[] = [], skipped: (SheetSkip & { brand: string })[] = []
  for (const brand of SHEET_BRANDS.filter(b => brands.includes(b) && metaDatasetId(b))) {
    const r = await metaConversions(db, candidates, brand, now)
    events.push(...r.events)
    skipped.push(...r.skipped.map(s => ({ ...s, brand })))
  }
  return { events, skipped }
}

/** Deals whose stage changed (history row or migrated deal's stageUpdatedAt) or that were ticked Qualified lead in the last `windowMs`. */
export async function recentlyChangedDealIds(db: PrismaClient, windowMs: number) {
  const since = new Date(Date.now() - windowMs)
  const [changes, deals] = await Promise.all([
    db.dealStageChange.findMany({ where: { createdAt: { gte: since } }, select: { dealId: true }, distinct: ['dealId'] }),
    db.deal.findMany({ where: { OR: [{ stageUpdatedAt: { gte: since } }, { qualifiedLeadAt: { gte: since } }] }, select: { id: true } }),
  ])
  return [...new Set([...changes.map(c => c.dealId), ...deals.map(d => d.id)])]
}

export type MetaSendStatus = 'SENT' | 'TEST' | 'FAILED'
export interface MetaSendResult {
  event: MetaConversion
  status: MetaSendStatus
  /** Meta's answer for the batch the event went in */
  eventsReceived: number | null
  fbtraceId: string | null
  error: string | null
}

/** Posts one batch to a dataset; returns Meta's answer. */
async function postBatch(dataset: string, token: string, batch: MetaConversion[], testCode: string) {
  try {
    const res = await fetch(`https://graph.facebook.com/${apiVersion()}/${dataset}/events?access_token=${encodeURIComponent(token)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: batch.map(metaCapiEvent), ...(testCode && { test_event_code: testCode }) }),
    })
    const body = await res.json().catch(() => ({})) as {
      events_received?: number; fbtrace_id?: string
      error?: { message?: string; error_user_msg?: string; code?: number; error_subcode?: number; fbtrace_id?: string }
    }
    if (!res.ok || body.error) {
      const e = body.error
      const msg = e ? `${e.error_user_msg || e.message || 'Error'}${e.code ? ` (code ${e.code}${e.error_subcode ? `/${e.error_subcode}` : ''})` : ''}` : `HTTP ${res.status}`
      return { ok: false as const, eventsReceived: null, fbtraceId: e?.fbtrace_id ?? body.fbtrace_id ?? null, error: msg }
    }
    return { ok: true as const, eventsReceived: body.events_received ?? null, fbtraceId: body.fbtrace_id ?? null, error: null }
  } catch (err) {
    return { ok: false as const, eventsReceived: null, fbtraceId: null, error: err instanceof Error ? err.message : 'Network error' }
  }
}

/**
 * Sends the new CAPI events to each brand's dataset with the one token META_CAPI_TOKEN.
 * dryRun: only says what would be sent. META_CAPI_TEST_CODE: events go to Events Manager › Test Events
 * and are NOT recorded in the ledger, so the real send still happens later. A failed event is not
 * ledgered either — the next run tries it again.
 */
export async function sendMetaCapi(db: PrismaClient, brands: readonly string[], opts: { dryRun?: boolean; dealIds?: string[] } = {}) {
  const token = process.env.META_CAPI_TOKEN
  if (!token && !opts.dryRun) return { ok: false as const, reason: 'META_CAPI_TOKEN is not set' }
  const testCode = process.env.META_CAPI_TEST_CODE || ''
  const { events, skipped } = await buildMetaCapiEvents(db, brands, new Date(), opts.dealIds)
  const done = new Set((await db.adUploadLedger.findMany({ where: { platform: 'META' }, select: { action: true, orderId: true } })).map(l => `${l.action}|${l.orderId}`))
  const todo = events.filter(e => !done.has(`${e.stage}|${e.eventId}`))
  const results: MetaSendResult[] = []
  if (!opts.dryRun) {
    for (const brand of new Set(todo.map(e => e.brand))) {
      const dataset = metaDatasetId(brand)!
      const mine = todo.filter(e => e.brand === brand)
      // Small batches: one bad event makes Meta reject its whole batch.
      for (let i = 0; i < mine.length; i += 100) {
        const batch = mine.slice(i, i + 100)
        const r = await postBatch(dataset, token!, batch, testCode)
        if (!r.ok) console.error('[meta-capi]', brand, r.error, r.fbtraceId ?? '')
        for (const e of batch) results.push({ event: e, status: !r.ok ? 'FAILED' : testCode ? 'TEST' : 'SENT', eventsReceived: r.eventsReceived, fbtraceId: r.fbtraceId, error: r.error })
        if (!r.ok || testCode) continue
        for (const e of batch) {
          await db.adUploadLedger.create({
            data: { platform: 'META', action: e.stage, brand: e.brand, orderId: e.eventId, dealId: e.dealId, row: metaCapiEvent(e) as unknown as Prisma.InputJsonValue, conversionTime: e.at },
          }).catch(() => {}) // raced with another run
        }
      }
    }
  }
  return {
    ok: true as const, test: !!testCode, dryRun: !!opts.dryRun,
    /** dryRun: the events that would be sent; else every attempt with its outcome */
    pending: todo, results, alreadySent: events.length - todo.length, skipped,
  }
}

/**
 * Logs one CAPI run (SheetSyncRun job META_CAPI) with one row per event attempted — status, dataset,
 * Meta's events_received / fbtrace_id / error, which match keys went along. Read by Marketing › Meta CAPI Log.
 */
export async function logMetaCapiRun(db: PrismaClient, p: {
  trigger: 'LIVE' | 'DAILY'; startedAt: Date; result: Awaited<ReturnType<typeof sendMetaCapi>>
}) {
  const r = p.result
  if (!r.ok) {
    await logSheetSyncRun(db, { job: 'META_CAPI', status: 'FAILED', startedAt: p.startedAt, message: `${p.trigger === 'LIVE' ? 'Live' : 'Daily'}: ${r.reason}` })
    return
  }
  const sent = r.results.filter(x => x.status !== 'FAILED').length
  const failed = r.results.length - sent
  const firstError = r.results.find(x => x.error)?.error
  const verb = r.dryRun ? 'would be sent' : r.test ? 'sent to Test Events' : 'sent'
  const attempted = r.dryRun
    ? r.pending.map(e => ({ event: e, status: 'DRY_RUN', eventsReceived: null, fbtraceId: null, error: null }))
    : r.results
  await logSheetSyncRun(db, {
    job: 'META_CAPI', status: failed && !sent ? 'FAILED' : 'SUCCESS', dryRun: r.dryRun, startedAt: p.startedAt,
    rowsWritten: r.dryRun ? r.pending.length : sent, rowsAlreadyThere: r.alreadySent, rowsSkipped: r.skipped.length,
    message: `${p.trigger === 'LIVE' ? 'Live' : 'Daily'}: ${r.dryRun ? r.pending.length : sent} event(s) ${verb}${failed ? ` — ${failed} failed: ${firstError}` : ''}`,
    detail: { trigger: p.trigger, skipped: r.skipped },
    rows: attempted.map(x => ({
      tab: x.event.brand, orderId: x.event.eventId, conversionName: x.event.eventName, stage: x.event.stage,
      conversionTime: feedTime(x.event.at), value: x.event.valueUsd, currency: 'USD',
      row: {
        status: x.status, trigger: p.trigger, dataset: metaDatasetId(x.event.brand), dealId: x.event.dealId, product: x.event.product,
        keys: { em: !!x.event.ids.em, ph: !!x.event.ids.ph, fbc: !!x.event.ids.fbc, fbp: !!x.event.ids.fbp, lead_id: !!x.event.ids.leadId },
        eventsReceived: x.eventsReceived, fbtraceId: x.fbtraceId, error: x.error,
      },
    })),
  })
}
