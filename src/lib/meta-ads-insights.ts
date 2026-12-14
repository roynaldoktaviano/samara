import type { PrismaClient } from '@prisma/client'
import { getTenantSecret, type TenantSecretKey } from '@/lib/tenant-secrets'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { usdRate } from '@/lib/deal-classify'
import { attributedEnquiries, emptyFunnel, funnelBy } from '@/lib/meta-ads-attribution'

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
/** Meta's throttling codes (app / user / ad account level). */
const RATE_LIMIT = new Set([4, 17, 32, 613, 80000, 80003, 80004, 80014])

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
    // Rate limited ("too many calls from this ad account"): back off for real — seen when reading the
    // structure of all 179 Samara campaigns in one go (14 Dec 2026)
    if (err?.code != null && RATE_LIMIT.has(err.code) && attempt < 3) { await new Promise(r => setTimeout(r, 30_000 * attempt)); continue }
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
  'impressions', 'spend', 'clicks', 'inline_link_clicks', 'actions',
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

/** Meta's actions list → {action_type: count} */
function actionMap(v: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (Array.isArray(v)) for (const a of v as { action_type?: string; value?: unknown }[]) if (a.action_type) out[a.action_type] = (out[a.action_type] ?? 0) + (Number(a.value) || 0)
  return out
}
/** First action type present (Meta reports some results under several names — never added up). */
const pick = (m: Record<string, number>, ...types: string[]) => Math.round(types.map(t => m[t]).find(v => v != null) ?? 0)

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
    ...resultsOf(r),
  }
}

/** The result columns of an already-parsed row. */
function pickResults(r: StatRow) {
  const { clicks, linkClicks, landingPageViews, leads, registrations, messagingStarted, postEngagement, reactions, comments, saves, shares, actions } = r
  return { clicks, linkClicks, landingPageViews, leads, registrations, messagingStarted, postEngagement, reactions, comments, saves, shares, actions }
}

function resultsOf(r: Json) {
  const m = actionMap(r.actions)
  return {
    clicks: Math.round(n(r.clicks)),
    linkClicks: Math.round(n(r.inline_link_clicks)) || pick(m, 'link_click'),
    landingPageViews: pick(m, 'landing_page_view', 'omni_landing_page_view'),
    // 'lead' = Meta's own total (website pixel leads + instant-form leads); the others only when it's missing
    leads: pick(m, 'lead') || pick(m, 'offsite_conversion.fb_pixel_lead') + pick(m, 'onsite_conversion.lead_grouped'),
    registrations: pick(m, 'complete_registration', 'omni_complete_registration', 'offsite_conversion.fb_pixel_complete_registration'),
    messagingStarted: pick(m, 'onsite_conversion.messaging_conversation_started_7d'),
    postEngagement: pick(m, 'post_engagement'),
    reactions: pick(m, 'post_reaction'),
    comments: pick(m, 'comment'),
    saves: pick(m, 'onsite_conversion.post_save'),
    shares: pick(m, 'post'),
    actions: Object.keys(m).length ? m : undefined,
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

const AD_FIELDS = [
  'id', 'name', 'adset_id', 'status', 'effective_status', 'created_time', 'preview_shareable_link',
  'creative.thumbnail_width(480).thumbnail_height(480){id,title,body,call_to_action_type,object_type,thumbnail_url,image_url,video_id,instagram_permalink_url,effective_object_story_id,link_url,object_story_spec,asset_feed_spec}',
].join(',')
const ADSET_FIELDS = 'id,name,status,effective_status,optimization_goal,billing_event,destination_type,daily_budget,lifetime_budget,start_time,end_time,targeting{age_min,age_max,genders,geo_locations{countries,regions{name},cities{name}},flexible_spec,custom_audiences{name},excluded_custom_audiences{name},publisher_platforms}'

const dateOrNull = (v: unknown) => (typeof v === 'string' && v ? new Date(v) : null)
const numOrNull = (v: unknown) => (v == null || v === '' ? null : Number(v))

/** The copy / CTA / link / media of an ad's creative — from whichever spec Meta filled. */
function creativeOf(c: Json) {
  type Cta = { type?: string; value?: { link?: string } }
  const spec = (c.object_story_spec ?? {}) as {
    link_data?: { link?: string; message?: string; name?: string; picture?: string; call_to_action?: Cta }
    video_data?: { video_id?: string; image_url?: string; title?: string; message?: string; call_to_action?: Cta }
  }
  const feed = (c.asset_feed_spec ?? {}) as { bodies?: { text?: string }[]; titles?: { text?: string }[]; link_urls?: { website_url?: string }[]; call_to_action_types?: string[]; videos?: { video_id?: string; thumbnail_url?: string }[] }
  const ld = spec.link_data, vd = spec.video_data
  return {
    creativeId: (c.id as string) ?? null,
    objectType: (c.object_type as string) ?? null,
    title: (c.title as string) || vd?.title || ld?.name || feed.titles?.[0]?.text || null,
    body: (c.body as string) || vd?.message || ld?.message || feed.bodies?.[0]?.text || null,
    callToAction: (c.call_to_action_type as string) || vd?.call_to_action?.type || ld?.call_to_action?.type || feed.call_to_action_types?.[0] || null,
    linkUrl: (c.link_url as string) || vd?.call_to_action?.value?.link || ld?.call_to_action?.value?.link || ld?.link || feed.link_urls?.[0]?.website_url || null,
    videoId: (c.video_id as string) || vd?.video_id || feed.videos?.[0]?.video_id || null,
    thumbnailUrl: (c.thumbnail_url as string) || vd?.image_url || ld?.picture || (c.image_url as string) || feed.videos?.[0]?.thumbnail_url || null,
    instagramUrl: (c.instagram_permalink_url as string) ?? null,
    postId: (c.effective_object_story_id as string) ?? null,
  }
}

/**
 * Ad sets + ads (with their creative) of these campaigns → MetaAdSet / MetaAd — the campaign tree.
 * Best effort per campaign: a failure is logged and never fails the stats sync.
 */
async function syncStructure(db: PrismaClient, token: string, campaigns: { campaignId: string; accountId: string }[]) {
  for (const { campaignId, accountId } of campaigns) {
    try {
      const us = new URL(graph(`${campaignId}/adsets`))
      us.searchParams.set('fields', ADSET_FIELDS)
      us.searchParams.set('limit', '100')
      for (const a of await graphList(us.toString(), token, 20)) {
        const id = String(a.id)
        const data = {
          campaignId, accountId, name: String(a.name ?? id),
          status: (a.status as string) ?? null, effectiveStatus: (a.effective_status as string) ?? null,
          optimizationGoal: (a.optimization_goal as string) ?? null, billingEvent: (a.billing_event as string) ?? null,
          destinationType: (a.destination_type as string) ?? null,
          dailyBudget: numOrNull(a.daily_budget), lifetimeBudget: numOrNull(a.lifetime_budget),
          startTime: dateOrNull(a.start_time), endTime: dateOrNull(a.end_time),
          targeting: (a.targeting as object) ?? undefined,
        }
        await db.metaAdSet.upsert({ where: { id }, create: { id, ...data }, update: data })
      }
    } catch (err) {
      console.error('[meta-ads] ad set lookup failed for campaign', campaignId, err instanceof Error ? err.message : err)
    }
    try {
      const u = new URL(graph(`${campaignId}/ads`))
      u.searchParams.set('fields', AD_FIELDS)
      u.searchParams.set('limit', '100')
      for (const ad of await graphList(u.toString(), token, 20)) {
        const adId = String(ad.id)
        const data = {
          accountId, campaignId, adsetId: (ad.adset_id as string) ?? null, name: (ad.name as string) ?? null,
          status: (ad.status as string) ?? null, effectiveStatus: (ad.effective_status as string) ?? null,
          createdTime: dateOrNull(ad.created_time), previewUrl: (ad.preview_shareable_link as string) ?? null,
          ...creativeOf((ad.creative ?? {}) as Json),
        }
        await db.metaAd.upsert({ where: { adId }, create: { adId, ...data }, update: data })
      }
    } catch (err) {
      console.error('[meta-ads] ad lookup failed for campaign', campaignId, err instanceof Error ? err.message : err)
    }
  }
}

/** Re-read one campaign's ad sets / ads / creatives (no stats). */
export async function syncCampaignStructure(db: PrismaClient, token: string, campaignId: string, accountId: string) {
  await syncStructure(db, token, [{ campaignId, accountId }])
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
    // One day still refused. Seen 14 Dec 2026: an instant-form campaign whose ad-level `actions` fail on
    // some days while video + delivery go through — so drop `actions` first and try them per ad.
    const NO_ACTIONS = INSIGHT_FIELDS.split(',').filter(f => f !== 'actions').join(',')
    try {
      const rows = await fetchInsights(campaignId, token, { since, until }, NO_ACTIONS)
      for (const r of rows) {
        try {
          const one = await fetchInsights(r.adId, token, { since, until }, 'ad_id,clicks,inline_link_clicks,actions')
          if (one[0]) Object.assign(r, { ...resultsOf({}), ...pickResults(one[0]) })
        } catch { /* this ad's results stay 0 for the day */ }
      }
      out.rows.push(...rows)
      return
    } catch { /* fall through */ }
    out.videoFailed = true
    try { out.rows.push(...await fetchInsights(campaignId, token, { since, until }, BASE_FIELDS.filter(f => f !== 'actions').join(','))) }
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
  const deliveredIds: string[] = []
  for (let from = start; from <= until; from = new Date(from.getTime() + CHUNK_DAYS * DAY_MS)) {
    const to = new Date(Math.min(until.getTime(), from.getTime() + (CHUNK_DAYS - 1) * DAY_MS))
    const range = { since: ymd(from), until: ymd(to) }
    const rows: StatRow[] = []
    const ids = await deliveredCampaignIds(accountId, token, range)
    deliveredIds.push(...ids.filter(i => !deliveredIds.includes(i)))
    for (const cid of ids) {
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
  // Tree of every campaign that delivered in the window (paused ones keep their last-read structure)
  await syncStructure(db, token, deliveredIds.map(campaignId => ({ campaignId, accountId })))
  return { rows: total, videoFailed: [...new Set(videoFailed)], failedDays }
}

/** Pull one campaign's whole life (on link / Sync / opening it on Meta Ads). */
export async function syncCampaign(db: PrismaClient, token: string, campaignId: string) {
  const { rows } = await fetchCampaignRows(campaignId, token, 'maximum')
  await db.metaAdDailyStat.deleteMany({ where: { campaignId } })
  await saveRows(db, rows)
  const accountId = rows[0]?.accountId ?? (await db.metaCampaign.findUnique({ where: { id: campaignId }, select: { accountId: true } }))?.accountId
  if (accountId) await syncStructure(db, token, [{ campaignId, accountId }])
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
  clicks: number
  linkClicks: number
  landingPageViews: number
  leads: number
  registrations: number
  messagingStarted: number
  postEngagement: number
  reactions: number
  comments: number
  saves: number
  shares: number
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

const RESULT_KEYS = ['clicks', 'linkClicks', 'landingPageViews', 'leads', 'registrations', 'messagingStarted', 'postEngagement', 'reactions', 'comments', 'saves', 'shares'] as const
type ResultKey = typeof RESULT_KEYS[number]

const emptyTotals = (): VideoTotals => ({
  clicks: 0, linkClicks: 0, landingPageViews: 0, leads: 0, registrations: 0, messagingStarted: 0, postEngagement: 0, reactions: 0, comments: 0, saves: 0, shares: 0,
  impressions: 0, spend: 0, plays: 0, thruplays: 0, p25: 0, p50: 0, p75: 0, p95: 0, p100: 0, watchSec: 0 })

function add(t: VideoTotals, r: { impressions: number; spend: number; videoPlays: number; thruplays: number; p25: number; p50: number; p75: number; p95: number; p100: number; avgWatchSec: number } & Record<ResultKey, number>) {
  for (const k of RESULT_KEYS) t[k] += r[k]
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
  const [campaigns, rows, ads, linked, lastRow, enquiries] = await Promise.all([
    db.metaCampaign.findMany({ orderBy: { createdTime: 'desc' } }),
    db.metaAdDailyStat.findMany({
      where: dateWhere,
      select: {
        campaignId: true, impressions: true, spend: true, videoPlays: true, thruplays: true, p25: true, p50: true, p75: true, p95: true, p100: true, avgWatchSec: true, currency: true,
        clicks: true, linkClicks: true, landingPageViews: true, leads: true, registrations: true, messagingStarted: true, postEngagement: true, reactions: true, comments: true, saves: true, shares: true,
      },
    }),
    db.metaAd.groupBy({ by: ['campaignId'], _count: { _all: true, videoId: true } }),
    db.campaignChannel.findMany({ where: { type: 'META_ADS', externalCampaignId: { not: null } }, select: { externalCampaignId: true, campaign: { select: { id: true, name: true } } } }),
    db.metaAdDailyStat.findFirst({ orderBy: { syncedAt: 'desc' }, select: { syncedAt: true } }),
    attributedEnquiries(db, { since: range?.since, until: range?.until }),
  ])
  const funnels = funnelBy(enquiries, 'campaignId')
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
    usdPerUnit: await usdRate(db, currency ?? 'IDR'),
    campaigns: campaigns.map(c => ({
      id: c.id, name: c.name, status: c.status, effectiveStatus: c.effectiveStatus, objective: c.objective,
      createdTime: c.createdTime, startTime: c.startTime, stopTime: c.stopTime, dailyBudget: c.dailyBudget, lifetimeBudget: c.lifetimeBudget,
      ...campaignNameTags(c.name),
      ads: adCount.get(c.id)?.ads ?? 0, videoAds: adCount.get(c.id)?.videoAds ?? 0,
      erpCampaign: erp.get(c.id) ?? null,
      totals: totals.get(c.id) ?? emptyTotals(),
      erp: funnels.get(c.id) ?? emptyFunnel(),
    })),
  }
}

export type MetaCampaignListItem = Awaited<ReturnType<typeof metaCampaignList>>['campaigns'][number]
