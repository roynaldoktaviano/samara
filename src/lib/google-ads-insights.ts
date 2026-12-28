import type { PrismaClient } from '@prisma/client'
import { getTenantSecret, type TenantSecretKey } from '@/lib/tenant-secrets'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { usdRate } from '@/lib/deal-classify'
import { campaignNameTags } from '@/lib/meta-ads-insights'

// Google Ads → ERP, read-only: campaigns, ad groups / asset groups, ads and their daily stats, pulled
// with GAQL over the Google Ads REST API into GoogleAdsCampaign / GoogleAdGroup / GoogleAd /
// GoogleAdsDailyStat — Marketing › Google Ads. Nothing is ever written to Google Ads.
//
// Config (Super Admin › Secrets › Google Ads): developer token (Basic access), an OAuth client
// (id + secret) and a refresh token of a user who can see the accounts, the manager (MCC) id as
// login-customer-id, and the ad account ids per brand. Brands are the tenant's own (tenantBrands).
//
// When: daily job (instrumentation-node.ts → /api/marketing/google-ads/sync) re-pulls the last
// SYNC_DAYS days of every configured account (Google keeps revising recent days: conversions land
// days after the click), and Sync on a campaign pulls that campaign's last ~3 years. Each pulled
// range replaces what was stored for it, so re-running is harmless.
//
// Stats are read at four levels, each its own GAQL query: campaign (covers every campaign type —
// the totals), ad group, asset group (Performance Max) and ad. Asset groups are best effort.

const DAY_MS = 24 * 60 * 60 * 1000
export const SYNC_DAYS = 14
/** How far back "Sync" on one campaign reaches. */
const CAMPAIGN_LIFE_DAYS = 3 * 365

const apiVersion = () => process.env.GOOGLE_ADS_API_VERSION || 'v26'
const api = (path: string) => `https://googleads.googleapis.com/${apiVersion()}/${path}`

const CUSTOMER_KEY: Record<WhatsappBrand, TenantSecretKey> = {
  SAMARA: 'googleAdsSamaraCustomerIds',
  MISCHIEF: 'googleAdsMischiefCustomerIds',
  OTIUM: 'googleAdsOtiumCustomerIds',
  SILOINA: 'googleAdsSiloinaCustomerIds',
}

export interface GoogleAdsAccountCfg { customerId: string; brand: WhatsappBrand }
export interface GoogleAdsCreds { developerToken: string; clientId: string; clientSecret: string; refreshToken: string; loginCustomerId: string | null }
export interface GoogleAdsConfig { creds: GoogleAdsCreds | null; missing: string[]; accounts: GoogleAdsAccountCfg[] }

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')

/** "123-456-7890, 9876543210" → ["1234567890", "9876543210"] */
export function parseCustomerIds(raw: string | null | undefined): string[] {
  return (raw ?? '').split(/[\s,;]+/).map(digits).filter(s => s.length >= 6)
}

export async function googleAdsConfig(tenantId: string, brands: readonly WhatsappBrand[]): Promise<GoogleAdsConfig> {
  const [developerToken, clientId, clientSecret, refreshToken, login] = await Promise.all([
    getTenantSecret(tenantId, 'googleAdsDeveloperToken'),
    getTenantSecret(tenantId, 'googleAdsClientId'),
    getTenantSecret(tenantId, 'googleAdsClientSecret'),
    getTenantSecret(tenantId, 'googleAdsRefreshToken'),
    getTenantSecret(tenantId, 'googleAdsLoginCustomerId'),
  ])
  const missing = [
    !developerToken && 'Developer Token', !clientId && 'OAuth Client ID', !clientSecret && 'OAuth Client Secret', !refreshToken && 'Refresh Token',
  ].filter(Boolean) as string[]
  const accounts: GoogleAdsAccountCfg[] = []
  const seen = new Set<string>()
  for (const brand of brands) {
    for (const customerId of parseCustomerIds(await getTenantSecret(tenantId, CUSTOMER_KEY[brand]))) {
      if (seen.has(customerId)) continue // an account shared by two brands is read once (first brand wins)
      seen.add(customerId)
      accounts.push({ customerId, brand })
    }
  }
  const creds = missing.length ? null : {
    developerToken: developerToken!.trim(), clientId: clientId!.trim(), clientSecret: clientSecret!.trim(), refreshToken: refreshToken!.trim(),
    loginCustomerId: digits(login) || null,
  }
  return { creds, missing, accounts }
}

export class GoogleAdsError extends Error {
  constructor(message: string, readonly status?: number, readonly unrecognizedField?: boolean) { super(message) }
}

// ── Auth ──────────────────────────────────────────────────────────────────────────────────────────

/** Access tokens live 1 h; one per OAuth client + refresh token, reused until 1 min before expiry. */
const tokenCache = new Map<string, { token: string; expiresAt: number }>()

async function accessToken(c: GoogleAdsCreds): Promise<string> {
  const key = `${c.clientId}:${c.refreshToken.slice(-12)}`
  const hit = tokenCache.get(key)
  if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }),
    cache: 'no-store',
  })
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string }
  if (!res.ok || !body.access_token) {
    // invalid_grant = refresh token revoked / expired (a Testing-mode OAuth app's tokens die after 7 days)
    throw new GoogleAdsError(`Google OAuth: ${body.error_description || body.error || `HTTP ${res.status}`}${body.error === 'invalid_grant' ? ' — the refresh token is expired or revoked, make a new one' : ''}`, res.status)
  }
  tokenCache.set(key, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 })
  return body.access_token
}

// ── GAQL ──────────────────────────────────────────────────────────────────────────────────────────

type Json = Record<string, unknown>

interface GoogleErrorBody {
  error?: {
    code?: number; message?: string; status?: string
    details?: { errors?: { message?: string; errorCode?: Record<string, string> }[] }[]
  }
}

function errorOf(body: GoogleErrorBody, status: number) {
  const e = body.error
  const inner = e?.details?.flatMap(d => d.errors ?? []) ?? []
  const msg = inner.map(x => x.message).filter(Boolean).join(' · ') || e?.message || `HTTP ${status}`
  const codes = inner.flatMap(x => Object.values(x.errorCode ?? {}))
  const unrecognized = codes.some(c => c === 'UNRECOGNIZED_FIELD' || c === 'INVALID_FIELD_NAME' || c === 'PROHIBITED_FIELD_IN_SELECT_CLAUSE')
    || /unrecognized field|invalid field/i.test(msg)
  const hint = codes.includes('DEVELOPER_TOKEN_NOT_APPROVED') ? ' — the developer token only has Test access; apply for Basic access in API Center'
    : codes.includes('USER_PERMISSION_DENIED') ? ' — check the Login Customer ID (MCC) and that the refresh token\'s user can see this account'
    : ''
  return new GoogleAdsError(`Google Ads: ${msg}${hint}`, status, unrecognized)
}

/** Every row of a GAQL query (follows nextPageToken; a page is up to 10 000 rows). */
async function gaql(c: GoogleAdsCreds, customerId: string, query: string, maxPages = 100): Promise<Json[]> {
  const out: Json[] = []
  let pageToken: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const body = await searchPage(c, customerId, query, pageToken)
    out.push(...((body.results as Json[]) ?? []))
    pageToken = body.nextPageToken as string | undefined
    if (!pageToken) break
  }
  return out
}

async function searchPage(c: GoogleAdsCreds, customerId: string, query: string, pageToken?: string): Promise<Json> {
  for (let attempt = 1; ; attempt++) {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await accessToken(c)}`,
      'developer-token': c.developerToken,
      'Content-Type': 'application/json',
    }
    if (c.loginCustomerId) headers['login-customer-id'] = c.loginCustomerId
    const res = await fetch(api(`customers/${customerId}/googleAds:search`), {
      method: 'POST', headers, cache: 'no-store',
      body: JSON.stringify({ query, ...(pageToken && { pageToken }) }),
    })
    const body = (await res.json().catch(() => ({}))) as Json & GoogleErrorBody
    if (res.ok && !body.error) return body
    const status = body.error?.status
    // Throttled (RESOURCE_EXHAUSTED / 429) or Google-side trouble: back off and retry a couple of times
    if ((res.status === 429 || status === 'RESOURCE_EXHAUSTED') && attempt < 3) { await sleep(30_000 * attempt); continue }
    if ((res.status >= 500 || status === 'UNAVAILABLE' || status === 'INTERNAL') && attempt < 3) { await sleep(3_000 * attempt); continue }
    // A stale cached access token: drop it and retry once
    if (res.status === 401 && attempt === 1) { tokenCache.clear(); continue }
    throw errorOf(body, res.status)
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const n = (v: unknown) => Number(v) || 0
const str = (v: unknown) => (v == null || v === '' ? null : String(v))
const micros = (v: unknown) => n(v) / 1_000_000
const get = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Json)[k] : undefined), o)

// ── Account, campaigns, tree ─────────────────────────────────────────────────────────────────────

async function syncAccountInfo(db: PrismaClient, c: GoogleAdsCreds, acc: GoogleAdsAccountCfg) {
  const [row] = await gaql(c, acc.customerId, 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer LIMIT 1')
  const data = {
    name: str(get(row, 'customer.descriptiveName')), currency: str(get(row, 'customer.currencyCode')),
    timeZone: str(get(row, 'customer.timeZone')), brand: acc.brand,
  }
  await db.googleAdsAccount.upsert({ where: { customerId: acc.customerId }, create: { customerId: acc.customerId, ...data }, update: data })
  return data
}

/** Every non-removed campaign of the account → GoogleAdsCampaign. */
async function syncCampaignList(db: PrismaClient, c: GoogleAdsCreds, customerId: string) {
  const rows = await gaql(c, customerId, `
    SELECT campaign.id, campaign.name, campaign.status, campaign.serving_status, campaign.primary_status,
      campaign.advertising_channel_type, campaign.advertising_channel_sub_type, campaign.bidding_strategy_type,
      campaign_budget.amount_micros, campaign_budget.total_amount_micros, campaign_budget.period
    FROM campaign WHERE campaign.status != 'REMOVED'`)
  for (const r of rows) {
    const id = String(get(r, 'campaign.id'))
    const amount = get(r, 'campaignBudget.amountMicros') ?? get(r, 'campaignBudget.totalAmountMicros')
    const data = {
      customerId,
      name: String(get(r, 'campaign.name') ?? id),
      status: str(get(r, 'campaign.status')),
      servingStatus: str(get(r, 'campaign.servingStatus')),
      primaryStatus: str(get(r, 'campaign.primaryStatus')),
      channelType: str(get(r, 'campaign.advertisingChannelType')),
      channelSubType: str(get(r, 'campaign.advertisingChannelSubType')),
      biddingStrategy: str(get(r, 'campaign.biddingStrategyType')),
      budgetAmount: amount == null ? null : micros(amount),
      budgetPeriod: str(get(r, 'campaignBudget.period')),
    }
    await db.googleAdsCampaign.upsert({ where: { id }, create: { id, ...data }, update: data })
  }
  return rows.length
}

const whereCampaign = (campaignId?: string) => (campaignId ? ` AND campaign.id = ${digits(campaignId)}` : '')

/** Text of an AdTextAsset list ([{text}]). */
const texts = (v: unknown) => (Array.isArray(v) ? v.map(x => String((x as Json)?.text ?? '')).filter(Boolean) : [])

/**
 * Ad groups, asset groups and ads (with copy) of the account (or of one campaign) → the tree tables.
 * Best effort per part: a failure is logged and never fails the stats sync.
 */
async function syncStructure(db: PrismaClient, c: GoogleAdsCreds, customerId: string, campaignId?: string) {
  const errors: string[] = []
  try {
    const rows = await gaql(c, customerId, `
      SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.type, ad_group.cpc_bid_micros, campaign.id
      FROM ad_group WHERE ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED'${whereCampaign(campaignId)}`)
    for (const r of rows) {
      const id = String(get(r, 'adGroup.id'))
      const bid = get(r, 'adGroup.cpcBidMicros')
      const data = {
        campaignId: String(get(r, 'campaign.id')), customerId, name: String(get(r, 'adGroup.name') ?? id),
        status: str(get(r, 'adGroup.status')), type: str(get(r, 'adGroup.type')), cpcBid: bid == null ? null : micros(bid),
      }
      await db.googleAdGroup.upsert({ where: { kind_id: { kind: 'AD_GROUP', id } }, create: { kind: 'AD_GROUP', id, ...data }, update: data })
    }
  } catch (err) { errors.push(`ad groups: ${msgOf(err)}`) }

  try {
    const rows = await gaql(c, customerId, `
      SELECT asset_group.id, asset_group.name, asset_group.status, asset_group.final_urls, campaign.id
      FROM asset_group WHERE asset_group.status != 'REMOVED' AND campaign.status != 'REMOVED'${whereCampaign(campaignId)}`)
    for (const r of rows) {
      const id = String(get(r, 'assetGroup.id'))
      const urls = get(r, 'assetGroup.finalUrls')
      const data = {
        campaignId: String(get(r, 'campaign.id')), customerId, name: String(get(r, 'assetGroup.name') ?? id),
        status: str(get(r, 'assetGroup.status')), finalUrl: Array.isArray(urls) ? str(urls[0]) : null,
      }
      await db.googleAdGroup.upsert({ where: { kind_id: { kind: 'ASSET_GROUP', id } }, create: { kind: 'ASSET_GROUP', id, ...data }, update: data })
    }
  } catch (err) { errors.push(`asset groups: ${msgOf(err)}`) }

  try {
    const rows = await gaql(c, customerId, `
      SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.status,
        ad_group_ad.policy_summary.approval_status,
        ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions,
        ad_group_ad.ad.responsive_display_ad.headlines, ad_group_ad.ad.responsive_display_ad.long_headline,
        ad_group_ad.ad.responsive_display_ad.descriptions,
        ad_group_ad.ad.video_responsive_ad.headlines, ad_group_ad.ad.video_responsive_ad.long_headlines,
        ad_group_ad.ad.video_responsive_ad.descriptions,
        ad_group.id, campaign.id
      FROM ad_group_ad
      WHERE ad_group_ad.status != 'REMOVED' AND ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED'${whereCampaign(campaignId)}`)
    for (const r of rows) {
      const ad = (get(r, 'adGroupAd.ad') ?? {}) as Json
      const adId = String(ad.id)
      const adGroupId = String(get(r, 'adGroup.id'))
      const rsa = (ad.responsiveSearchAd ?? {}) as Json, rda = (ad.responsiveDisplayAd ?? {}) as Json, vra = (ad.videoResponsiveAd ?? {}) as Json
      const longHeadline = str((rda.longHeadline as Json | undefined)?.text)
      const urls = ad.finalUrls
      const data = {
        campaignId: String(get(r, 'campaign.id')), customerId,
        name: str(ad.name), type: str(ad.type), status: str(get(r, 'adGroupAd.status')),
        approvalStatus: str(get(r, 'adGroupAd.policySummary.approvalStatus')),
        headlines: [...texts(rsa.headlines), ...texts(rda.headlines), ...(longHeadline ? [longHeadline] : []), ...texts(vra.headlines), ...texts(vra.longHeadlines)],
        descriptions: [...texts(rsa.descriptions), ...texts(rda.descriptions), ...texts(vra.descriptions)],
        finalUrl: Array.isArray(urls) ? str(urls[0]) : null,
      }
      await db.googleAd.upsert({ where: { adGroupId_adId: { adGroupId, adId } }, create: { adGroupId, adId, ...data }, update: data })
    }
  } catch (err) { errors.push(`ads: ${msgOf(err)}`) }

  if (errors.length) console.error('[google-ads] structure', customerId, campaignId ?? '', errors.join(' | '))
  return errors
}

const msgOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

// ── Stats ────────────────────────────────────────────────────────────────────────────────────────

type Level = 'CAMPAIGN' | 'AD_GROUP' | 'ASSET_GROUP' | 'AD'
const LEVELS: { level: Level; from: string; ids: string; where?: string; optional?: boolean }[] = [
  { level: 'CAMPAIGN', from: 'campaign', ids: 'campaign.id' },
  { level: 'AD_GROUP', from: 'ad_group', ids: 'campaign.id, ad_group.id' },
  { level: 'AD', from: 'ad_group_ad', ids: 'campaign.id, ad_group.id, ad_group_ad.ad.id' },
  // Performance Max only; metrics on asset_group are newer — a refusal just leaves PMax without the split
  { level: 'ASSET_GROUP', from: 'asset_group', ids: 'campaign.id, asset_group.id', optional: true },
]

const BASE_METRICS = ['metrics.impressions', 'metrics.clicks', 'metrics.interactions', 'metrics.cost_micros', 'metrics.conversions', 'metrics.conversions_value', 'metrics.all_conversions']
const QUARTILES = ['metrics.video_quartile_p25_rate', 'metrics.video_quartile_p50_rate', 'metrics.video_quartile_p75_rate', 'metrics.video_quartile_p100_rate']
/**
 * Video-view metric names to try, newest first: Google renamed video_views in a 2025 release. The
 * first one Google accepts is remembered for the process; [] = ask without video views.
 */
const VIDEO_VIEW_FIELDS = ['metrics.video_trueview_views', 'metrics.video_views']
let videoFieldIdx = 0

/** Asset groups get the base metrics only (no video), so a refusal there never moves videoFieldIdx. */
function metricFields(level: Level) {
  if (level === 'ASSET_GROUP') return BASE_METRICS
  const view = VIDEO_VIEW_FIELDS[videoFieldIdx]
  return [...BASE_METRICS, ...(view ? [view] : []), ...QUARTILES]
}

/** A level's rows; walks down the video metric names when Google calls one unrecognized. */
async function levelRows(c: GoogleAdsCreds, customerId: string, spec: typeof LEVELS[number], since: string, until: string, campaignId?: string) {
  for (;;) {
    const q = `SELECT ${spec.ids}, segments.date, ${metricFields(spec.level).join(', ')} FROM ${spec.from}
      WHERE segments.date BETWEEN '${since}' AND '${until}'${whereCampaign(campaignId)}`
    try { return await gaql(c, customerId, q) } catch (err) {
      if (spec.level !== 'ASSET_GROUP' && err instanceof GoogleAdsError && err.unrecognizedField && videoFieldIdx < VIDEO_VIEW_FIELDS.length) { videoFieldIdx++; continue }
      throw err
    }
  }
}

function toRow(level: Level, r: Json, customerId: string, currency: string | null) {
  const campaignId = String(get(r, 'campaign.id'))
  const adGroupId = str(get(r, 'adGroup.id'))
  const nodeId = level === 'CAMPAIGN' ? campaignId
    : level === 'AD_GROUP' ? String(adGroupId)
    : level === 'ASSET_GROUP' ? String(get(r, 'assetGroup.id'))
    : `${adGroupId}~${get(r, 'adGroupAd.ad.id')}`
  const m = (get(r, 'metrics') ?? {}) as Json
  const impressions = Math.round(n(m.impressions))
  const q = (k: string) => Math.round(n(m[k]) * impressions)
  return {
    customerId, campaignId, level, nodeId, adGroupId: level === 'AD' || level === 'AD_GROUP' ? adGroupId : null,
    date: new Date(`${String(get(r, 'segments.date'))}T00:00:00Z`),
    currency,
    impressions,
    clicks: Math.round(n(m.clicks)),
    interactions: Math.round(n(m.interactions)),
    cost: micros(m.costMicros),
    conversions: n(m.conversions),
    conversionsValue: n(m.conversionsValue),
    allConversions: n(m.allConversions),
    videoViews: Math.round(n(m.videoTrueviewViews ?? m.videoViews)),
    // Quartile rates are a share of impressions — stored as counts so they add up across days / nodes
    p25: q('videoQuartileP25Rate'), p50: q('videoQuartileP50Rate'), p75: q('videoQuartileP75Rate'), p100: q('videoQuartileP100Rate'),
  }
}

type StatRow = ReturnType<typeof toRow>

/**
 * Pull since…until (account calendar days) for every level and replace the stored rows of exactly
 * that range (of the account, or of one campaign). An optional level that fails keeps its old rows.
 */
async function pullStats(db: PrismaClient, c: GoogleAdsCreds, customerId: string, currency: string | null, since: string, until: string, campaignId?: string) {
  const errors: string[] = []
  let total = 0
  for (const spec of LEVELS) {
    let rows: StatRow[]
    try {
      rows = (await levelRows(c, customerId, spec, since, until, campaignId)).map(r => toRow(spec.level, r, customerId, currency))
    } catch (err) {
      if (!spec.optional) throw err
      errors.push(`${spec.level.toLowerCase()} stats: ${msgOf(err)}`)
      continue
    }
    const range = { gte: new Date(`${since}T00:00:00Z`), lte: new Date(`${until}T00:00:00Z`) }
    await db.$transaction(async tx => {
      await tx.googleAdsDailyStat.deleteMany({ where: { customerId, level: spec.level, date: range, ...(campaignId && { campaignId }) } })
      for (let i = 0; i < rows.length; i += 1000) await tx.googleAdsDailyStat.createMany({ data: rows.slice(i, i + 1000), skipDuplicates: true })
    }, { timeout: 120_000 })
    total += rows.length
  }
  return { rows: total, errors }
}

/** Today as YYYY-MM-DD in WITA (UTC+8) — close enough to the accounts' own day; the next sync fixes the edge. */
function todayYmd() { return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10) }
const minusDays = (ymd: string, d: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) - d * DAY_MS).toISOString().slice(0, 10)

/** Re-pull one account: info, campaign list, tree, and the last `days` days of stats. */
export async function syncAccount(db: PrismaClient, c: GoogleAdsCreds, acc: GoogleAdsAccountCfg, days = SYNC_DAYS) {
  const info = await syncAccountInfo(db, c, acc)
  const campaigns = await syncCampaignList(db, c, acc.customerId)
  const structureErrors = await syncStructure(db, c, acc.customerId)
  const until = todayYmd()
  const stats = await pullStats(db, c, acc.customerId, info.currency, minusDays(until, days - 1), until)
  return { campaigns, rows: stats.rows, warnings: [...structureErrors, ...stats.errors] }
}

/** Pull one campaign's last ~3 years + its tree (Sync on the campaign page). */
export async function syncCampaign(db: PrismaClient, c: GoogleAdsCreds, campaignId: string) {
  const id = digits(campaignId)
  const camp = await db.googleAdsCampaign.findUnique({ where: { id }, select: { customerId: true } })
  if (!camp) throw new GoogleAdsError('Campaign not found — sync its account first')
  const account = await db.googleAdsAccount.findUnique({ where: { customerId: camp.customerId }, select: { currency: true } })
  const warnings = await syncStructure(db, c, camp.customerId, id)
  const until = todayYmd()
  const stats = await pullStats(db, c, camp.customerId, account?.currency ?? null, minusDays(until, CAMPAIGN_LIFE_DAYS), until, id)
  return { rows: stats.rows, warnings: [...warnings, ...stats.errors] }
}

/** Daily job for one tenant: last SYNC_DAYS days of every configured account. */
export async function syncGoogleAdsTenant(db: PrismaClient, cfg: GoogleAdsConfig, days = SYNC_DAYS) {
  if (!cfg.creds) return { ok: false as const, reason: `Google Ads not connected — missing ${cfg.missing.join(', ')}` }
  if (!cfg.accounts.length) return { ok: false as const, reason: 'No Google Ads customer IDs set' }
  const perAccount: { customerId: string; campaigns?: number; rows?: number; warnings?: string[]; error?: string }[] = []
  for (const a of cfg.accounts) {
    try { perAccount.push({ customerId: a.customerId, ...(await syncAccount(db, cfg.creds, a, days)) }) }
    catch (err) { perAccount.push({ customerId: a.customerId, error: msgOf(err) }) }
  }
  return { ok: true as const, perAccount }
}

// ── Read side (Marketing › Google Ads) ───────────────────────────────────────────────────────────

export interface GoogleTotals {
  impressions: number; clicks: number; interactions: number; cost: number
  conversions: number; conversionsValue: number; allConversions: number
  videoViews: number; p25: number; p50: number; p75: number; p100: number
}
const SUM_KEYS = ['impressions', 'clicks', 'interactions', 'cost', 'conversions', 'conversionsValue', 'allConversions', 'videoViews', 'p25', 'p50', 'p75', 'p100'] as const
export const emptyGoogleTotals = (): GoogleTotals => Object.fromEntries(SUM_KEYS.map(k => [k, 0])) as unknown as GoogleTotals
export function addGoogleTotals(t: GoogleTotals, r: GoogleTotals) { for (const k of SUM_KEYS) t[k] += r[k] }

type DayRange = { since?: Date; until?: Date }
const dateWhere = (range?: DayRange) => (range?.since || range?.until)
  ? { date: { ...(range.since && { gte: range.since }), ...(range.until && { lte: range.until }) } } : {}

/** Brand tag: the one in the campaign name, else the brand the account is configured under. */
function brandOf(name: string, accountBrand: string | null | undefined) {
  const tags = campaignNameTags(name)
  return { brand: tags.brand ?? (accountBrand ? WHATSAPP_BRAND_LABELS[accountBrand as WhatsappBrand] ?? accountBrand : null), funnel: tags.funnel }
}

/** Every stored Google campaign + its totals over the range (list page). DB only. */
export async function googleCampaignList(db: PrismaClient, range?: DayRange) {
  const [campaigns, accounts, sums, groups, lastRow] = await Promise.all([
    db.googleAdsCampaign.findMany({ orderBy: { name: 'asc' } }),
    db.googleAdsAccount.findMany(),
    db.googleAdsDailyStat.groupBy({
      by: ['campaignId'], where: { level: 'CAMPAIGN', ...dateWhere(range) },
      _sum: { impressions: true, clicks: true, interactions: true, cost: true, conversions: true, conversionsValue: true, allConversions: true, videoViews: true, p25: true, p50: true, p75: true, p100: true },
    }),
    db.googleAdGroup.groupBy({ by: ['campaignId'], _count: { _all: true } }),
    db.googleAdsDailyStat.findFirst({ orderBy: { syncedAt: 'desc' }, select: { syncedAt: true } }),
  ])
  const acc = new Map(accounts.map(a => [a.customerId, a]))
  const totals = new Map(sums.map(s => [s.campaignId, { ...emptyGoogleTotals(), ...Object.fromEntries(Object.entries(s._sum).map(([k, v]) => [k, v ?? 0])) } as GoogleTotals]))
  const groupCount = new Map(groups.map(g => [g.campaignId, g._count._all]))
  // One currency for the page: the accounts' (they are normally all the same); mixed → per-row currency is still shown
  const currencies = [...new Set(accounts.map(a => a.currency).filter(Boolean))] as string[]
  const currency = currencies[0] ?? 'IDR'
  return {
    lastSyncedAt: lastRow?.syncedAt ?? null,
    currency,
    mixedCurrency: currencies.length > 1,
    usdPerUnit: await usdRate(db, currency),
    accounts: accounts.map(a => ({ customerId: a.customerId, name: a.name, currency: a.currency, brand: a.brand })),
    campaigns: campaigns.map(c => ({
      id: c.id, name: c.name, customerId: c.customerId, accountName: acc.get(c.customerId)?.name ?? null,
      currency: acc.get(c.customerId)?.currency ?? currency,
      status: c.status, servingStatus: c.servingStatus, primaryStatus: c.primaryStatus,
      channelType: c.channelType, channelSubType: c.channelSubType, biddingStrategy: c.biddingStrategy,
      budgetAmount: c.budgetAmount, budgetPeriod: c.budgetPeriod,
      ...brandOf(c.name, acc.get(c.customerId)?.brand),
      groups: groupCount.get(c.id) ?? 0,
      totals: totals.get(c.id) ?? emptyGoogleTotals(),
    })),
  }
}

export type GoogleCampaignListItem = Awaited<ReturnType<typeof googleCampaignList>>['campaigns'][number]

/** One campaign: its tree and its daily rows per level over the range (campaign page). DB only. */
export async function googleCampaignDetail(db: PrismaClient, campaignId: string, range?: DayRange) {
  const id = digits(campaignId)
  const campaign = await db.googleAdsCampaign.findUnique({ where: { id } })
  if (!campaign) return null
  const [account, groups, ads, rows] = await Promise.all([
    db.googleAdsAccount.findUnique({ where: { customerId: campaign.customerId } }),
    db.googleAdGroup.findMany({ where: { campaignId: id }, orderBy: { name: 'asc' } }),
    db.googleAd.findMany({ where: { campaignId: id } }),
    db.googleAdsDailyStat.findMany({ where: { campaignId: id, ...dateWhere(range) }, orderBy: { date: 'asc' } }),
  ])
  const currency = account?.currency ?? rows.at(-1)?.currency ?? 'IDR'
  const strip = (r: typeof rows[number]) => {
    const t = emptyGoogleTotals()
    for (const k of SUM_KEYS) t[k] = r[k]
    return { level: r.level as Level, nodeId: r.nodeId, adGroupId: r.adGroupId, date: r.date.toISOString().slice(0, 10), ...t }
  }
  return {
    campaign: { ...campaign, ...brandOf(campaign.name, account?.brand), accountName: account?.name ?? null },
    groups: groups.map(g => ({ kind: g.kind, id: g.id, name: g.name, status: g.status, type: g.type, cpcBid: g.cpcBid, finalUrl: g.finalUrl })),
    ads: ads.map(a => ({
      key: `${a.adGroupId}~${a.adId}`, adId: a.adId, adGroupId: a.adGroupId, name: a.name, type: a.type, status: a.status,
      approvalStatus: a.approvalStatus, headlines: a.headlines, descriptions: a.descriptions, finalUrl: a.finalUrl,
    })),
    rows: rows.map(strip),
    currency,
    usdPerUnit: await usdRate(db, currency),
    lastSyncedAt: rows.reduce<Date | null>((m, r) => (!m || r.syncedAt > m ? r.syncedAt : m), null),
  }
}

export type GoogleCampaignDetail = NonNullable<Awaited<ReturnType<typeof googleCampaignDetail>>>
