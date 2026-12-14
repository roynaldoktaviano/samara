import type { PrismaClient } from '@prisma/client'
import { getTenantSecret, type TenantSecretKey } from '@/lib/tenant-secrets'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { usdRate } from '@/lib/deal-classify'

// Meta Ads → ERP, read-only: per-ad daily delivery + video stats (Insights API) into MetaAdDailyStat,
// shown on a campaign's Meta Ads channel (Marketing › Campaigns). Nothing is ever written to Meta.
//
// Config (Super Admin › Secrets › Meta Ads): one System User token with ads_read, plus the ad
// account IDs per brand. Brands are the tenant's own (tenantBrands) — a Siloina tenant only ever
// reads the Siloina accounts.
//
// When: daily job (instrumentation-node.ts → /api/marketing/meta-ads/sync) re-pulls the last
// SYNC_DAYS days of every configured account (Meta keeps adjusting recent days), and linking a
// campaign / pressing Sync pulls that campaign's whole life. Each pulled range replaces what was
// stored for it, so re-running is harmless.

const DAY_MS = 24 * 60 * 60 * 1000
export const SYNC_DAYS = 7
/** Meta refuses big daily-breakdown requests ("intermittent error") — the account pull is cut into
 *  chunks of this many days (30 failed on the Samara account, 179 campaigns, 14 Dec 2026). */
const CHUNK_DAYS = 7

const apiVersion = () => process.env.META_ADS_API_VERSION || process.env.META_CAPI_API_VERSION || 'v21.0'
const graph = (path: string) => `https://graph.facebook.com/${apiVersion()}/${path}`

const ACCOUNT_KEY: Record<WhatsappBrand, TenantSecretKey> = {
  SAMARA: 'metaAdsSamaraAccountIds',
  MISCHIEF: 'metaAdsMischiefAccountIds',
  OTIUM: 'metaAdsOtiumAccountIds',
  SILOINA: 'metaAdsSiloinaAccountIds',
}

export interface MetaAdsAccount { accountId: string; brand: WhatsappBrand }
export interface MetaAdsConfig { token: string | null; accounts: MetaAdsAccount[] }

/** "123, act_456" → ["act_123", "act_456"] */
export function parseAccountIds(raw: string | null | undefined): string[] {
  return (raw ?? '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean)
    .map(s => (s.startsWith('act_') ? s : `act_${s.replace(/\D/g, '')}`)).filter(s => s !== 'act_')
}

export async function metaAdsConfig(tenantId: string, brands: readonly WhatsappBrand[]): Promise<MetaAdsConfig> {
  const token = await getTenantSecret(tenantId, 'metaAdsAccessToken')
  const accounts: MetaAdsAccount[] = []
  const seen = new Set<string>()
  for (const brand of brands) {
    for (const accountId of parseAccountIds(await getTenantSecret(tenantId, ACCOUNT_KEY[brand]))) {
      if (seen.has(accountId)) continue // an account shared by two brands is read once (first brand wins)
      seen.add(accountId)
      accounts.push({ accountId, brand })
    }
  }
  return { token, accounts }
}

export class MetaAdsError extends Error {
  constructor(message: string, readonly code?: number) { super(message) }
}

type Json = Record<string, unknown>

/** Meta's transient codes: 1 unknown / 2 service unavailable (also "intermittent error"). */
const TRANSIENT = new Set([1, 2])

async function graphGet(url: string, token: string): Promise<Json> {
  const u = new URL(url)
  if (!u.searchParams.has('access_token')) u.searchParams.set('access_token', token)
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(u, { cache: 'no-store' })
    const body = (await res.json().catch(() => ({}))) as Json
    const err = body.error as { message?: string; code?: number; error_user_msg?: string; is_transient?: boolean } | undefined
    if (res.ok && !err) return body
    const transient = res.status >= 500 || err?.is_transient || (err?.code != null && TRANSIENT.has(err.code))
    if (transient && attempt < 3) { await new Promise(r => setTimeout(r, 3000 * attempt)); continue }
    throw new MetaAdsError(`Meta: ${err?.error_user_msg || err?.message || `HTTP ${res.status}`}`, err?.code)
  }
}

/** Every page of a Graph list (follows paging.next). */
async function graphList(url: string, token: string, maxPages = 200): Promise<Json[]> {
  const out: Json[] = []
  let next: string | undefined = url
  for (let i = 0; next && i < maxPages; i++) {
    const body = await graphGet(next, token)
    out.push(...((body.data as Json[]) ?? []))
    next = (body.paging as { next?: string } | undefined)?.next
  }
  return out
}

const BASE_FIELDS = [
  'account_id', 'account_currency', 'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
  'impressions', 'spend',
]
const INSIGHT_FIELDS = [
  ...BASE_FIELDS,
  'video_play_actions', 'video_thruplay_watched_actions',
  'video_p25_watched_actions', 'video_p50_watched_actions', 'video_p75_watched_actions', 'video_p95_watched_actions', 'video_p100_watched_actions',
  'video_avg_time_watched_actions',
].join(',')

/** Meta's action lists ([{action_type, value}]) → one number (all action types added up). */
function actionSum(v: unknown): number {
  if (!Array.isArray(v)) return 0
  return v.reduce((s, a) => s + (Number((a as { value?: unknown }).value) || 0), 0)
}
const n = (v: unknown) => Number(v) || 0
const ymd = (d: Date) => d.toISOString().slice(0, 10)

function toRow(r: Json) {
  return {
    accountId: `act_${String(r.account_id ?? '').replace(/^act_/, '')}`,
    campaignId: String(r.campaign_id),
    campaignName: (r.campaign_name as string) ?? null,
    adsetId: (r.adset_id as string) ?? null,
    adsetName: (r.adset_name as string) ?? null,
    adId: String(r.ad_id),
    adName: (r.ad_name as string) ?? null,
    date: new Date(`${r.date_start as string}T00:00:00Z`),
    currency: (r.account_currency as string) ?? null,
    impressions: Math.round(n(r.impressions)),
    spend: n(r.spend),
    videoPlays: Math.round(actionSum(r.video_play_actions)),
    thruplays: Math.round(actionSum(r.video_thruplay_watched_actions)),
    p25: Math.round(actionSum(r.video_p25_watched_actions)),
    p50: Math.round(actionSum(r.video_p50_watched_actions)),
    p75: Math.round(actionSum(r.video_p75_watched_actions)),
    p95: Math.round(actionSum(r.video_p95_watched_actions)),
    p100: Math.round(actionSum(r.video_p100_watched_actions)),
    avgWatchSec: actionSum(r.video_avg_time_watched_actions),
  }
}

type Range = { since: string; until: string } | 'maximum'

async function fetchInsights(nodeId: string, token: string, range: Range, fields = INSIGHT_FIELDS) {
  const u = new URL(graph(`${nodeId}/insights`))
  u.searchParams.set('level', 'ad')
  u.searchParams.set('time_increment', '1')
  u.searchParams.set('fields', fields)
  u.searchParams.set('limit', '200')
  if (range === 'maximum') u.searchParams.set('date_preset', 'maximum')
  else u.searchParams.set('time_range', JSON.stringify(range))
  return (await graphList(u.toString(), token)).filter(r => r.ad_id && r.date_start).map(toRow)
}

type StatRow = ReturnType<typeof toRow>

async function saveRows(db: PrismaClient, rows: StatRow[]) {
  for (let i = 0; i < rows.length; i += 1000) {
    await db.metaAdDailyStat.createMany({ data: rows.slice(i, i + 1000), skipDuplicates: true })
  }
}

/** Creative (video id + thumbnail) of every ad of these campaigns — best effort, never fails a sync.
 *  Per campaign through its /ads edge (Meta dropped the ?ids= batch lookup in v26). */
async function refreshAds(db: PrismaClient, token: string, campaigns: { campaignId: string; accountId: string }[]) {
  for (const { campaignId, accountId } of campaigns) {
    try {
      const u = new URL(graph(`${campaignId}/ads`))
      u.searchParams.set('fields', 'id,name,creative{video_id,thumbnail_url,image_url,object_story_spec{video_data{video_id,image_url}}}')
      u.searchParams.set('limit', '100')
      for (const ad of await graphList(u.toString(), token, 20)) {
        const creative = (ad.creative ?? {}) as Json
        const spec = (creative.object_story_spec ?? {}) as { video_data?: { video_id?: string; image_url?: string } }
        const videoId = (creative.video_id as string) || spec.video_data?.video_id || null
        const thumbnailUrl = (creative.thumbnail_url as string) || spec.video_data?.image_url || (creative.image_url as string) || null
        const adId = String(ad.id)
        const data = { accountId, campaignId, name: (ad.name as string) ?? null, videoId, thumbnailUrl }
        await db.metaAd.upsert({ where: { adId }, create: { adId, ...data }, update: data })
      }
    } catch (err) {
      console.error('[meta-ads] creative lookup failed for campaign', campaignId, err instanceof Error ? err.message : err)
    }
  }
}

/**
 * One campaign's ad × day rows. The video fields are asked per campaign: on the Samara account an
 * account-wide level=ad pull with any video field fails every time ("Service temporarily
 * unavailable", subcode 1504043, 14 Dec 2026) while the same pull per campaign works. Meta also
 * refuses some campaigns' bigger ranges, so a failing range is halved until it goes through; a
 * single day that still fails keeps its delivery (impressions / spend) without video numbers, and a
 * day that fails even then is skipped (listed in `failedDays`).
 */
async function fetchCampaignRows(campaignId: string, token: string, range: Range): Promise<{ rows: StatRow[]; videoFailed: boolean; failedDays: string[] }> {
  const out = { rows: [] as StatRow[], videoFailed: false, failedDays: [] as string[] }
  const concrete = range === 'maximum' ? await campaignLifeRange(campaignId, token) : range
  if (!concrete) return out
  const walk = async (since: string, until: string): Promise<void> => {
    try { out.rows.push(...await fetchInsights(campaignId, token, { since, until })); return }
    catch (err) { if (!(err instanceof MetaAdsError)) throw err }
    if (since !== until) {
      const days = Math.round((Date.parse(until) - Date.parse(since)) / DAY_MS) + 1
      const mid = ymd(new Date(Date.parse(since) + (Math.ceil(days / 2) - 1) * DAY_MS))
      await walk(since, mid)
      await walk(ymd(new Date(Date.parse(mid) + DAY_MS)), until)
      return
    }
    out.videoFailed = true
    try { out.rows.push(...await fetchInsights(campaignId, token, { since, until }, BASE_FIELDS.join(','))) }
    catch { out.failedDays.push(since) }
  }
  await walk(concrete.since, concrete.until)
  if (out.videoFailed || out.failedDays.length) console.error('[meta-ads] campaign', campaignId, 'video missing on some days; skipped days:', out.failedDays.join(', ') || 'none')
  return out
}

/** A campaign's whole life as a date range (start → stop or today), at most Meta's 37 months back. */
async function campaignLifeRange(campaignId: string, token: string): Promise<{ since: string; until: string } | null> {
  const c = await graphGet(graph(`${campaignId}?fields=start_time,created_time,stop_time`), token)
  const today = Date.now()
  const startAt = Date.parse(String(c.start_time ?? c.created_time ?? ''))
  if (!Number.isFinite(startAt)) return null
  const floor = today - 36 * 30 * DAY_MS
  const stopAt = Date.parse(String(c.stop_time ?? ''))
  const until = Number.isFinite(stopAt) ? Math.min(stopAt, today) : today
  const since = Math.max(startAt, floor)
  if (since > until) return null
  return { since: ymd(new Date(since)), until: ymd(new Date(until)) }
}

/** Campaign ids of an account that delivered in the range (cheap: campaign level, no video fields). */
async function deliveredCampaignIds(accountId: string, token: string, range: { since: string; until: string }) {
  const u = new URL(graph(`${accountId}/insights`))
  u.searchParams.set('level', 'campaign')
  u.searchParams.set('fields', 'campaign_id')
  u.searchParams.set('time_range', JSON.stringify(range))
  u.searchParams.set('limit', '500')
  return [...new Set((await graphList(u.toString(), token)).map(r => String(r.campaign_id)).filter(Boolean))]
}

/** Re-pull one account's last `days` days (replaces what was stored for those days). */
export async function syncAccount(db: PrismaClient, token: string, accountId: string, days = SYNC_DAYS) {
  await syncCampaignList(db, token, accountId)
  const until = new Date()
  const start = new Date(until.getTime() - (days - 1) * DAY_MS)
  let total = 0
  const videoFailed: string[] = []
  const failedDays: string[] = []
  for (let from = start; from <= until; from = new Date(from.getTime() + CHUNK_DAYS * DAY_MS)) {
    const to = new Date(Math.min(until.getTime(), from.getTime() + (CHUNK_DAYS - 1) * DAY_MS))
    const range = { since: ymd(from), until: ymd(to) }
    const rows: StatRow[] = []
    for (const cid of await deliveredCampaignIds(accountId, token, range)) {
      const r = await fetchCampaignRows(cid, token, range)
      rows.push(...r.rows)
      if (r.videoFailed) videoFailed.push(cid)
      failedDays.push(...r.failedDays.map(d => `${cid}@${d}`))
    }
    // Meta's date_start is the ad account's own calendar day, always within since…until — so the
    // stored rows of exactly those days are what this pull replaces.
    await db.metaAdDailyStat.deleteMany({ where: { accountId, date: { gte: new Date(`${range.since}T00:00:00Z`), lte: new Date(`${range.until}T00:00:00Z`) } } })
    await saveRows(db, rows)
    total += rows.length
  }
  await refreshAds(db, token, await db.metaAdDailyStat.findMany({ where: { accountId }, distinct: ['campaignId'], select: { campaignId: true, accountId: true } }))
  return { rows: total, videoFailed: [...new Set(videoFailed)], failedDays }
}

/** Pull one campaign's whole life (on link / Sync / opening it on Meta Ads). */
export async function syncCampaign(db: PrismaClient, token: string, campaignId: string) {
  const { rows } = await fetchCampaignRows(campaignId, token, 'maximum')
  await db.metaAdDailyStat.deleteMany({ where: { campaignId } })
  await saveRows(db, rows)
  if (rows[0]) await refreshAds(db, token, [{ campaignId, accountId: rows[0].accountId }])
  return rows.length
}

/** Every campaign of the account (name, status, objective, budget, dates) → MetaCampaign. */
export async function syncCampaignList(db: PrismaClient, token: string, accountId: string) {
  const u = new URL(graph(`${accountId}/campaigns`))
  u.searchParams.set('fields', 'id,name,status,effective_status,objective,created_time,start_time,stop_time,daily_budget,lifetime_budget,buying_type')
  u.searchParams.set('limit', '200')
  const list = await graphList(u.toString(), token, 20)
  const date = (v: unknown) => (typeof v === 'string' && v ? new Date(v) : null)
  const budget = (v: unknown) => (v == null || v === '' ? null : Number(v))
  for (const c of list) {
    const data = {
      accountId,
      name: String(c.name ?? c.id),
      status: (c.status as string) ?? null,
      effectiveStatus: (c.effective_status as string) ?? null,
      objective: (c.objective as string) ?? null,
      createdTime: date(c.created_time),
      startTime: date(c.start_time),
      stopTime: date(c.stop_time),
      dailyBudget: budget(c.daily_budget),
      lifetimeBudget: budget(c.lifetime_budget),
    }
    await db.metaCampaign.upsert({ where: { id: String(c.id) }, create: { id: String(c.id), ...data }, update: data })
  }
  return list.length
}

/**
 * Keeps CampaignChannel.actualSpend (IDR, the Campaign screens' currency) equal to the linked Meta
 * campaign's lifetime spend, asked of Meta directly (not summed from our rows, which may not reach
 * back to the campaign's start). No FX rate for the account's currency → left as it is.
 */
export async function refreshLinkedSpend(db: PrismaClient, token: string, channelIds?: string[]) {
  const channels = await db.campaignChannel.findMany({
    where: { type: 'META_ADS', externalCampaignId: { not: null }, ...(channelIds && { id: { in: channelIds } }) },
    select: { id: true, externalCampaignId: true },
  })
  const idrPerUsd = await usdRate(db, 'IDR').then(r => (r ? 1 / r : null))
  let updated = 0
  for (const ch of channels) {
    try {
      const u = new URL(graph(`${ch.externalCampaignId}/insights`))
      u.searchParams.set('date_preset', 'maximum')
      u.searchParams.set('fields', 'spend,account_currency')
      const row = ((await graphGet(u.toString(), token)).data as Json[] | undefined)?.[0]
      const spend = n(row?.spend)
      const currency = String(row?.account_currency ?? 'IDR').toUpperCase()
      let idr: number | null = null
      if (currency === 'IDR') idr = spend
      else {
        const usdPer = await usdRate(db, currency)
        if (usdPer && idrPerUsd) idr = spend * usdPer * idrPerUsd
      }
      if (idr == null) continue
      await db.campaignChannel.update({ where: { id: ch.id }, data: { actualSpend: Math.round(idr) } })
      updated++
    } catch (err) {
      console.error('[meta-ads] spend refresh failed for', ch.externalCampaignId, err instanceof Error ? err.message : err)
    }
  }
  return updated
}

export interface MetaCampaignOption {
  id: string
  name: string
  status: string | null
  objective: string | null
  accountId: string
  accountName: string | null
  brand: WhatsappBrand
  brandLabel: string
}

/** Every campaign of the tenant's configured accounts — the Link picker. */
export async function listMetaCampaigns(cfg: MetaAdsConfig): Promise<{ campaigns: MetaCampaignOption[]; errors: string[] }> {
  const campaigns: MetaCampaignOption[] = []
  const errors: string[] = []
  if (!cfg.token) return { campaigns, errors }
  for (const acc of cfg.accounts) {
    try {
      const info = await graphGet(graph(`${acc.accountId}?fields=name`), cfg.token).catch(() => ({} as Json))
      const u = new URL(graph(`${acc.accountId}/campaigns`))
      u.searchParams.set('fields', 'id,name,effective_status,objective,created_time')
      u.searchParams.set('limit', '200')
      const list = await graphList(u.toString(), cfg.token, 10)
      for (const c of list) {
        campaigns.push({
          id: String(c.id), name: String(c.name ?? c.id), status: (c.effective_status as string) ?? null,
          objective: (c.objective as string) ?? null, accountId: acc.accountId, accountName: (info.name as string) ?? null,
          brand: acc.brand, brandLabel: WHATSAPP_BRAND_LABELS[acc.brand],
        })
      }
    } catch (err) {
      errors.push(`${acc.accountId}: ${err instanceof Error ? err.message : 'failed'}`)
    }
  }
  return { campaigns, errors }
}

/** Daily job for one tenant: last SYNC_DAYS days of every account, then linked channels' spend. */
export async function syncMetaAdsTenant(db: PrismaClient, cfg: MetaAdsConfig) {
  if (!cfg.token) return { ok: false as const, reason: 'Meta Ads access token not set' }
  if (!cfg.accounts.length) return { ok: false as const, reason: 'No Meta ad account IDs set' }
  const perAccount: { accountId: string; rows?: number; videoFailed?: string[]; error?: string }[] = []
  for (const a of cfg.accounts) {
    try { perAccount.push({ accountId: a.accountId, ...(await syncAccount(db, cfg.token, a.accountId)) }) }
    catch (err) { perAccount.push({ accountId: a.accountId, error: err instanceof Error ? err.message : 'failed' }) }
  }
  const spendUpdated = await refreshLinkedSpend(db, cfg.token)
  return { ok: true as const, perAccount, spendUpdated }
}

// ── Read side (Campaign screens) ────────────────────────────────────────────────────────────────

export interface VideoTotals {
  impressions: number
  spend: number
  plays: number
  thruplays: number
  p25: number
  p50: number
  p75: number
  p95: number
  p100: number
  /** Σ avgWatchSec × plays — Meta gives only the average, so this is an estimate */
  watchSec: number
}

const emptyTotals = (): VideoTotals => ({ impressions: 0, spend: 0, plays: 0, thruplays: 0, p25: 0, p50: 0, p75: 0, p95: 0, p100: 0, watchSec: 0 })

function add(t: VideoTotals, r: { impressions: number; spend: number; videoPlays: number; thruplays: number; p25: number; p50: number; p75: number; p95: number; p100: number; avgWatchSec: number }) {
  t.impressions += r.impressions; t.spend += r.spend; t.plays += r.videoPlays; t.thruplays += r.thruplays
  t.p25 += r.p25; t.p50 += r.p50; t.p75 += r.p75; t.p95 += r.p95; t.p100 += r.p100
  t.watchSec += r.avgWatchSec * r.videoPlays
}

export async function campaignVideoStats(db: PrismaClient, campaignId: string, range?: { since?: Date; until?: Date }) {
  const rows = await db.metaAdDailyStat.findMany({
    where: { campaignId, ...((range?.since || range?.until) && { date: { ...(range.since && { gte: range.since }), ...(range.until && { lte: range.until }) } }) },
    orderBy: { date: 'asc' },
  })
  const ads = await db.metaAd.findMany({ where: { campaignId } })
  const adInfo = new Map(ads.map(a => [a.adId, a]))

  const totals = emptyTotals()
  const perAd = new Map<string, VideoTotals & { adId: string; adName: string | null; adsetName: string | null }>()
  const perDay = new Map<string, VideoTotals>()
  for (const r of rows) {
    add(totals, r)
    const a = perAd.get(r.adId) ?? { ...emptyTotals(), adId: r.adId, adName: r.adName, adsetName: r.adsetName }
    add(a, r); perAd.set(r.adId, a)
    const d = ymd(r.date)
    const day = perDay.get(d) ?? emptyTotals()
    add(day, r); perDay.set(d, day)
  }
  const lastSync = rows.reduce<Date | null>((m, r) => (!m || r.syncedAt > m ? r.syncedAt : m), null)
  return {
    campaignId,
    campaignName: rows.at(-1)?.campaignName ?? null,
    currency: rows.at(-1)?.currency ?? null,
    lastSyncedAt: lastSync,
    firstDate: rows[0] ? ymd(rows[0].date) : null,
    lastDate: rows.at(-1) ? ymd(rows.at(-1)!.date) : null,
    totals,
    ads: [...perAd.values()]
      .map(a => ({ ...a, videoId: adInfo.get(a.adId)?.videoId ?? null, thumbnailUrl: adInfo.get(a.adId)?.thumbnailUrl ?? null, adName: adInfo.get(a.adId)?.name ?? a.adName }))
      .sort((x, y) => y.plays - x.plays || y.spend - x.spend),
    daily: [...perDay.entries()].map(([date, t]) => ({ date, ...t })),
  }
}

export type CampaignVideoStats = Awaited<ReturnType<typeof campaignVideoStats>>

/** "Campaign family" tags read from a campaign name — the Samara account mixes every brand. */
export function campaignNameTags(name: string): { brand: string | null; funnel: string | null } {
  const brand = /\b(otium|otm)\b/i.test(name) ? 'Otium' : /mischief/i.test(name) ? 'Mischief' : /siloina/i.test(name) ? 'Siloina' : /samara/i.test(name) ? 'Samara' : null
  const funnel = /\btofu\b/i.test(name) ? 'TOFU' : /\bmofu\b/i.test(name) ? 'MOFU' : /\bbofu\b/i.test(name) ? 'BOFU' : /retarget/i.test(name) ? 'Retargeting' : /boost/i.test(name) ? 'Boost' : null
  return { brand, funnel }
}

/** Every stored Meta campaign + its totals over the range (Marketing › Meta Ads list). */
export async function metaCampaignList(db: PrismaClient, range?: { since?: Date; until?: Date }) {
  const dateWhere = (range?.since || range?.until) ? { date: { ...(range.since && { gte: range.since }), ...(range.until && { lte: range.until }) } } : {}
  const [campaigns, rows, ads, linked, lastRow] = await Promise.all([
    db.metaCampaign.findMany({ orderBy: { createdTime: 'desc' } }),
    db.metaAdDailyStat.findMany({
      where: dateWhere,
      select: { campaignId: true, impressions: true, spend: true, videoPlays: true, thruplays: true, p25: true, p50: true, p75: true, p95: true, p100: true, avgWatchSec: true, currency: true },
    }),
    db.metaAd.groupBy({ by: ['campaignId'], _count: { _all: true, videoId: true } }),
    db.campaignChannel.findMany({ where: { type: 'META_ADS', externalCampaignId: { not: null } }, select: { externalCampaignId: true, campaign: { select: { id: true, name: true } } } }),
    db.metaAdDailyStat.findFirst({ orderBy: { syncedAt: 'desc' }, select: { syncedAt: true } }),
  ])
  const totals = new Map<string, VideoTotals>()
  let currency: string | null = null
  for (const r of rows) {
    const t = totals.get(r.campaignId) ?? emptyTotals()
    add(t, r); totals.set(r.campaignId, t)
    currency ??= r.currency
  }
  const adCount = new Map(ads.map(a => [a.campaignId, { ads: a._count._all, videoAds: a._count.videoId }]))
  const erp = new Map(linked.map(l => [l.externalCampaignId!, l.campaign]))
  return {
    lastSyncedAt: lastRow?.syncedAt ?? null,
    currency,
    campaigns: campaigns.map(c => ({
      id: c.id, name: c.name, status: c.status, effectiveStatus: c.effectiveStatus, objective: c.objective,
      createdTime: c.createdTime, startTime: c.startTime, stopTime: c.stopTime, dailyBudget: c.dailyBudget, lifetimeBudget: c.lifetimeBudget,
      ...campaignNameTags(c.name),
      ads: adCount.get(c.id)?.ads ?? 0, videoAds: adCount.get(c.id)?.videoAds ?? 0,
      erpCampaign: erp.get(c.id) ?? null,
      totals: totals.get(c.id) ?? emptyTotals(),
    })),
  }
}

export type MetaCampaignListItem = Awaited<ReturnType<typeof metaCampaignList>>['campaigns'][number]
