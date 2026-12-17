import { Prisma, type LeadStage, type PrismaClient } from '@prisma/client'
import { CONVERSION_STAGE_GROUPS, firstReachedAt } from '@/lib/deal-stage-history'
import { readFormAttribution } from '@/lib/form-attribution'
import { countEnquiryChannels, type EnquiryChannels } from '@/lib/enquiry-channels'

// ERP funnel per Meta campaign / ad set / ad: Enquiries → Active Communication → Booking won.
//
// An enquiry (Inquiry) is tied to a Meta node by, in order:
//   1. adSourceId — Click-to-WhatsApp referral = the ad id
//   2. the ids our Meta URL parameters carry: utm_campaign = campaign id, utm_term = ad set id,
//      utm_content = ad id (newer ads: {{campaign.id}} / {{adset.id}} / {{ad.id}})
//   3. the names they carry instead on older ads: utm_campaign = campaign name, utm_term = ad set
//      name, utm_content = ad name — matched case/space/dash-insensitively, ad set and ad names only
//      within their campaign (many ads are called "Ad 1"). Meta keeps sending the name a campaign had
//      when the ad was published, so a renamed campaign's old name is also matched by its words in any
//      order ("A | B - lead" = "A | lead | B"), when only one campaign has exactly those words. Ad names
//      may end in the placement ("…_Facebook_Mobile_Reels"), which is ignored.
// A name is only used when the page / landing / referrer URLs of the same enquiry don't carry the ids
// (Meta adds utm_id = campaign id to the link): ids survive a rename, names don't. When the enquiry has
// no campaign at all (guest clicked on to another page and the form lost its UTMs), those URLs alone
// tie it to the campaign.
// This submission's own touch (last*) is tried first, then the visitor's first touch (utm*).
// Instant-form leads (source META_LEAD_AD) carry the campaign / ad names the same way.
//
// Lead-magnet requests (a form with a PDF) count as enquiries too, source LEAD_MAGNET: once the guest
// is a lead the request is already an Inquiry (src/lib/lead-magnet-lead.ts); before that it's only a
// LeadMagnetSend, matched by the UTMs of its tracking (this request's own, then the first touch) —
// one enquiry per request either way, never both. Funnel.channels says how many of them they are.
//
// AC = a deal of the enquiry (its own deal, else its lead's deals) reached In Active Communication or
// a booking stage (stage history, or its current stage; 1st / 2nd Follow-Up alone isn't AC); Won = a deal is Closed Won; revenue = its amountUsd.
// Test deals are left out. Counts: enquiries; AC and Won per distinct lead; revenue per distinct deal.

/** = LEAD_MAGNET_INQUIRY_SOURCE (src/lib/lead-magnet-lead.ts — not imported: it pulls in the form intake) */
const LEAD_MAGNET_INQUIRY_SOURCE = 'LEAD_MAGNET'
const AC = new Set<LeadStage>(CONVERSION_STAGE_GROUPS.AC)
const TEST_SOURCE = /^(test|testt|qa|qa_.*|qa\d+|bot-.*)$/i

export const normName = (s: string | null | undefined) => (s ?? '')
  .toLowerCase()
  .replace(/[‒-―]/g, '-')
  .replace(/\s*([/|+-])\s*/g, '$1')
  .replace(/\s+/g, ' ')
  .trim()
/** Looser key: '+' as space (URL-encoded UTMs), then letters and digits only. */
export const looseName = (s: string | null | undefined) => (s ?? '').replace(/\+/g, ' ').toLowerCase().replace(/[^a-z0-9]/g, '')
/** Same words whatever their order / separators: "A | B - c" = "c | A | B". Null under 4 words (too generic). */
const wordKey = (s: string | null | undefined) => {
  const words = (s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  return words.length >= 4 ? words.sort().join(' ') : null
}
/** "Reels dune_Facebook_Mobile_Reels" → "Reels dune" (our links use {{ad.name}}_{{placement}}) */
const withoutPlacement = (s: string) => s.replace(/_(?:(?:facebook|instagram|messenger|threads|whatsapp|audience_network)(?:_[a-z]+)*|an|others)$/i, '')
const isId = (s: string | null | undefined) => !!s && /^\d{10,}$/.test(s.trim())

export interface MetaIndex {
  campaigns: Map<string, { id: string; name: string }>
  campaignsByName: Map<string, string[]>
  campaignsByLoose: Map<string, string[]>
  campaignsByWords: Map<string, string[]>
  adsets: Map<string, { id: string; campaignId: string; name: string }>
  ads: Map<string, { id: string; campaignId: string; adsetId: string | null; name: string | null }>
}

export async function loadMetaIndex(db: PrismaClient): Promise<MetaIndex> {
  const [campaigns, adsets, ads] = await Promise.all([
    db.metaCampaign.findMany({ select: { id: true, name: true } }),
    db.metaAdSet.findMany({ select: { id: true, campaignId: true, name: true } }),
    db.metaAd.findMany({ select: { adId: true, campaignId: true, adsetId: true, name: true } }),
  ])
  const campaignsByName = new Map<string, string[]>()
  const campaignsByLoose = new Map<string, string[]>()
  const campaignsByWords = new Map<string, string[]>()
  for (const c of campaigns) {
    const words = wordKey(c.name)
    if (words) campaignsByWords.set(words, [...(campaignsByWords.get(words) ?? []), c.id])
    campaignsByName.set(normName(c.name), [...(campaignsByName.get(normName(c.name)) ?? []), c.id])
    campaignsByLoose.set(looseName(c.name), [...(campaignsByLoose.get(looseName(c.name)) ?? []), c.id])
  }
  return {
    campaigns: new Map(campaigns.map(c => [c.id, c])),
    campaignsByName,
    campaignsByLoose,
    campaignsByWords,
    adsets: new Map(adsets.map(a => [a.id, a])),
    ads: new Map(ads.map(a => [a.adId, { id: a.adId, campaignId: a.campaignId, adsetId: a.adsetId, name: a.name }])),
  }
}

export interface MetaMatch { campaignId: string; adsetId: string | null; adId: string | null; via: 'ad-id' | 'utm-id' | 'url-id' | 'utm-name' }

interface UrlIds { campaign: string | null; term: string | null; content: string | null; campaignId: string; adsetId: string | null; adId: string | null }

/** The Meta ids in the links of one enquiry (form page, landing page, referrer), known campaigns only. */
function metaIdsInUrls(ix: MetaIndex, urls: (string | null | undefined)[]): UrlIds[] {
  const out: UrlIds[] = []
  for (const u of urls) {
    if (!u || !/[?&](?:utm_id|ad_id|adset_id|utm_campaign|utm_term|utm_content)=\d{10,}/.test(u)) continue
    let sp: URLSearchParams
    try { sp = new URL(u).searchParams } catch { continue }
    const known = <T,>(m: Map<string, T>, ...keys: string[]) => {
      for (const k of keys) { const hit = m.get(sp.get(k)?.trim() ?? ''); if (hit) return hit }
      return undefined
    }
    const ad = known(ix.ads, 'ad_id', 'utm_content')
    const adset = known(ix.adsets, 'adset_id', 'utm_term')
    const campaignId = ad?.campaignId ?? adset?.campaignId ?? known(ix.campaigns, 'utm_id', 'utm_campaign')?.id
    if (!campaignId) continue
    out.push({
      campaign: sp.get('utm_campaign'), term: sp.get('utm_term'), content: sp.get('utm_content'), campaignId, adId: ad?.id ?? null,
      adsetId: ad?.adsetId ?? (adset?.campaignId === campaignId ? adset.id : null),
    })
  }
  return out
}

/** urlIds: ids found in a link of the same touch — used when the UTMs themselves hold no id */
function matchTouch(ix: MetaIndex, camp: string | null, term: string | null, content: string | null, urlIds?: UrlIds): MetaMatch | null {
  // ad id / ad set id alone are enough
  if (isId(content) && ix.ads.has(content!.trim())) {
    const ad = ix.ads.get(content!.trim())!
    return { campaignId: ad.campaignId, adsetId: ad.adsetId, adId: ad.id, via: 'utm-id' }
  }
  let campaignId: string | null = null
  let via: MetaMatch['via'] = 'utm-name'
  if (isId(camp) && ix.campaigns.has(camp!.trim())) { campaignId = camp!.trim(); via = 'utm-id' }
  let adsetId: string | null = null
  if (isId(term) && ix.adsets.has(term!.trim())) {
    adsetId = term!.trim()
    campaignId ??= ix.adsets.get(adsetId)!.campaignId
  }
  if (!campaignId && urlIds) {
    campaignId = urlIds.campaignId
    via = 'url-id'
    adsetId ??= urlIds.adsetId
    if (urlIds.adId) return { campaignId, adsetId, adId: urlIds.adId, via }
  }
  if (!campaignId && camp) {
    const exact = ix.campaignsByName.get(normName(camp)) ?? []
    const ids = exact.length ? exact : (looseName(camp).length >= 6 ? ix.campaignsByLoose.get(looseName(camp)) ?? [] : [])
    if (!ids.length) {
      const renamed = ix.campaignsByWords.get(wordKey(camp.replace(/\+/g, ' ')) ?? '') ?? []
      if (renamed.length === 1) campaignId = renamed[0]
    }
    if (ids.length) campaignId = ids.length === 1 ? ids[0] : (ids.find(id => [...ix.ads.values()].some(a => a.campaignId === id)) ?? ids[0])
  }
  if (!campaignId) return null
  if (!adsetId && term) {
    const n = normName(term), l = looseName(term)
    let hits = [...ix.adsets.values()].filter(a => a.campaignId === campaignId && normName(a.name) === n)
    if (!hits.length && l) hits = [...ix.adsets.values()].filter(a => a.campaignId === campaignId && looseName(a.name) === l)
    if (hits.length === 1) adsetId = hits[0].id
  }
  let adId: string | null = null
  if (content) {
    const n = normName(content), l = looseName(content)
    const inScope = [...ix.ads.values()].filter(a => a.campaignId === campaignId && (!adsetId || a.adsetId === adsetId))
    let hits = inScope.filter(a => normName(a.name) === n)
    if (!hits.length && l) hits = inScope.filter(a => looseName(a.name) === l)
    const bare = looseName(withoutPlacement(content.replace(/[+ ]/g, ' ').trim()))
    if (!hits.length && bare) hits = inScope.filter(a => looseName(a.name) === bare)
    if (hits.length === 1) { adId = hits[0].id; adsetId ??= hits[0].adsetId }
    else if (hits.length > 1 && !adsetId) {
      const sets = new Set(hits.map(h => h.adsetId))
      if (sets.size === 1) adsetId = hits[0].adsetId
    }
  }
  return { campaignId, adsetId, adId, via }
}

interface Touch { campaign: string | null; term: string | null; content: string | null }

/** This submission's own touch, then the visitor's first one, each with the ids of its own link; with no
 *  campaign in either, the links alone. */
function matchTouches(ix: MetaIndex, current: Touch | null, first: Touch | null, urls: (string | null | undefined)[]): MetaMatch | null {
  const ids = metaIdsInUrls(ix, urls)
  for (const t of [current, first]) {
    if (!t) continue
    const sameCampaign = t.campaign ? ids.filter(u => u.campaign && looseName(u.campaign) === looseName(t.campaign)) : []
    const sameAd = sameCampaign.find(u => looseName(u.content) === looseName(t.content) && looseName(u.term) === looseName(t.term))
    // a link to another ad of the same campaign only tells the campaign
    const own = sameAd ?? (sameCampaign.length ? { ...sameCampaign[0], adsetId: null, adId: null } : undefined)
    const m = matchTouch(ix, t.campaign, t.term, t.content, own)
    if (m) return m
  }
  if (current?.campaign || first?.campaign || !ids.length) return null
  return matchTouch(ix, null, ids[0].term, ids[0].content, ids[0])
}

export function matchInquiry(ix: MetaIndex, i: {
  adSourceId: string | null
  lastCampaign: string | null; lastTerm: string | null; lastContent: string | null
  utmCampaign: string | null; utmTerm: string | null; utmContent: string | null
  url?: string | null; landingUrl?: string | null; referrer?: string | null; firstLandingUrl?: string | null; firstReferrer?: string | null
}): MetaMatch | null {
  if (i.adSourceId && ix.ads.has(i.adSourceId)) {
    const ad = ix.ads.get(i.adSourceId)!
    return { campaignId: ad.campaignId, adsetId: ad.adsetId, adId: ad.id, via: 'ad-id' }
  }
  return matchTouches(ix,
    { campaign: i.lastCampaign, term: i.lastTerm, content: i.lastContent },
    { campaign: i.utmCampaign, term: i.utmTerm, content: i.utmContent },
    [i.url, i.landingUrl, i.referrer, i.firstLandingUrl, i.firstReferrer])
}

export interface AttributedEnquiry extends MetaMatch {
  id: string
  createdAt: Date
  name: string | null
  source: string
  utmSource: string | null
  leadId: string | null
  dealId: string | null
  stage: LeadStage | null
  ac: boolean
  won: boolean
  wonUsd: number
  wonDeals: { id: string; usd: number }[]
}

/** Every enquiry in the range that maps to a Meta campaign (optionally just one campaign's). */
export async function attributedEnquiries(db: PrismaClient, opts: { since?: Date; until?: Date; campaignId?: string } = {}): Promise<AttributedEnquiry[]> {
  const ix = await loadMetaIndex(db)
  const untilEnd = opts.until ? new Date(opts.until.getTime() + 24 * 60 * 60 * 1000) : undefined
  const inquiries = await db.inquiry.findMany({
    where: {
      ...((opts.since || untilEnd) && { createdAt: { ...(opts.since && { gte: opts.since }), ...(untilEnd && { lt: untilEnd }) } }),
      OR: [
        { adSourceId: { not: null } }, { utmCampaign: { not: null } }, { lastCampaign: { not: null } },
        { utmContent: { not: null } }, { lastContent: { not: null } }, { utmTerm: { not: null } }, { lastTerm: { not: null } },
        // UTMs lost on the way to the form, but the link still names the campaign
        { url: { contains: 'utm_id=' } }, { landingUrl: { contains: 'utm_id=' } }, { referrer: { contains: 'utm_id=' } },
        { firstLandingUrl: { contains: 'utm_id=' } }, { firstReferrer: { contains: 'utm_id=' } },
      ],
    },
    select: {
      id: true, createdAt: true, source: true, utmSource: true, lastSource: true, leadId: true, dealId: true, adSourceId: true,
      lastCampaign: true, lastTerm: true, lastContent: true, utmCampaign: true, utmTerm: true, utmContent: true,
      url: true, landingUrl: true, referrer: true, firstLandingUrl: true, firstReferrer: true,
      lead: { select: { name: true } },
    },
  })
  type Row = {
    id: string; createdAt: Date; source: string; utmSource: string | null
    leadId: string | null; dealId: string | null; name: string | null
  }
  const matched: { inq: Row; m: MetaMatch }[] = []
  for (const inq of inquiries) {
    if (TEST_SOURCE.test(inq.lastSource ?? inq.utmSource ?? '')) continue
    const m = matchInquiry(ix, inq)
    if (m && (!opts.campaignId || m.campaignId === opts.campaignId)) {
      matched.push({ inq: { ...inq, utmSource: inq.lastSource ?? inq.utmSource, name: inq.lead?.name ?? null }, m })
    }
  }

  // Lead-magnet requests not (yet) an Inquiry. The Inquiry made from one keeps the request's
  // createdAt, so the same range finds it.
  const [sends, madeInquiries] = await Promise.all([
    db.leadMagnetSend.findMany({
      where: { ...((opts.since || untilEnd) && { createdAt: { ...(opts.since && { gte: opts.since }), ...(untilEnd && { lt: untilEnd }) } }), OR: [{ tracking: { not: Prisma.AnyNull } }, { pageUrl: { contains: 'utm_id=' } }] },
      select: { id: true, createdAt: true, name: true, email: true, leadId: true, dealId: true, tracking: true, pageUrl: true },
    }),
    db.inquiry.findMany({
      where: { source: LEAD_MAGNET_INQUIRY_SOURCE, ...((opts.since || untilEnd) && { createdAt: { ...(opts.since && { gte: opts.since }), ...(untilEnd && { lt: untilEnd }) } }) },
      select: { rawPayload: true },
    }),
  ])
  const asInquiry = new Set(madeInquiries.map(i => (i.rawPayload as Record<string, unknown> | null)?.leadMagnetSendId).filter(Boolean))
  for (const send of sends) {
    if (asInquiry.has(send.id)) continue
    const a = readFormAttribution(send.tracking)
    if (TEST_SOURCE.test(a?.current.source ?? a?.firstTouch?.source ?? '')) continue
    const m = matchTouches(ix, a?.current ?? null, a?.firstTouch ?? null, [send.pageUrl, a?.pageUrl, a?.landingUrl, a?.referrer, a?.firstTouch?.landingUrl, a?.firstTouch?.referrer])
    if (m && (!opts.campaignId || m.campaignId === opts.campaignId)) {
      matched.push({
        inq: {
          id: send.id, createdAt: send.createdAt, source: LEAD_MAGNET_INQUIRY_SOURCE, utmSource: a?.current.source ?? a?.firstTouch?.source ?? null,
          leadId: send.leadId, dealId: send.dealId, name: send.name || send.email,
        },
        m,
      })
    }
  }

  // Deals: the enquiry's own, else every deal of its lead
  const leadIds = [...new Set(matched.map(x => x.inq.leadId).filter(Boolean))] as string[]
  const ownIds = [...new Set(matched.map(x => x.inq.dealId).filter(Boolean))] as string[]
  const deals = await db.deal.findMany({
    where: { OR: [{ id: { in: ownIds } }, { leadId: { in: leadIds } }] },
    select: { id: true, leadId: true, stage: true, amountUsd: true, isTest: true },
  })
  const dealById = new Map(deals.map(d => [d.id, d]))
  const dealsByLead = new Map<string, typeof deals>()
  for (const d of deals) if (d.leadId) dealsByLead.set(d.leadId, [...(dealsByLead.get(d.leadId) ?? []), d])
  const acAt = await firstReachedAt(db, deals.map(d => d.id), 'AC')

  // In Active (customer answered) outranks the follow-ups (customer silent)
  const STAGE_RANK: LeadStage[] = ['NEW', 'INITIAL_MESSAGE_SENT', 'FOLLOW_UP_1', 'FOLLOW_UP_2', 'ACTIVE_COMMUNICATION', 'BOOKING_CONFIRMATION', 'INVOICE_SENT', 'CLOSED_LOST', 'CLOSED_WON']
  const out: AttributedEnquiry[] = []
  for (const { inq, m } of matched) {
    const own = inq.dealId ? dealById.get(inq.dealId) : undefined
    const cands = (own ? [own] : (inq.leadId ? dealsByLead.get(inq.leadId) ?? [] : []))
    const real = cands.filter(d => !d.isTest)
    if (cands.length && !real.length) continue // only test deals → a test enquiry
    const won = real.filter(d => d.stage === 'CLOSED_WON')
    const top = [...real].sort((a, b) => STAGE_RANK.indexOf(b.stage) - STAGE_RANK.indexOf(a.stage))[0]
    out.push({
      ...m,
      id: inq.id, createdAt: inq.createdAt, name: inq.name, source: inq.source, utmSource: inq.utmSource,
      leadId: inq.leadId, dealId: top?.id ?? null, stage: top?.stage ?? null,
      ac: real.some(d => acAt.has(d.id) || AC.has(d.stage)),
      won: won.length > 0,
      wonUsd: won.reduce((s, d) => s + (d.amountUsd ?? 0), 0),
      wonDeals: won.map(d => ({ id: d.id, usd: d.amountUsd ?? 0 })),
    })
  }
  return out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
}

/** channels: the enquiries split by how the guest got in touch (lead form / lead magnet / WA, IG, FB) */
export interface Funnel { enquiries: number; channels: EnquiryChannels; ac: number; won: number; revenueUsd: number }
export const emptyFunnel = (): Funnel => ({ enquiries: 0, channels: countEnquiryChannels([]), ac: 0, won: 0, revenueUsd: 0 })

/** Funnel totals of a set of enquiries — AC / Won per distinct lead, revenue per distinct deal. */
export function funnelOf(list: AttributedEnquiry[]): Funnel {
  const acKeys = new Set<string>(), wonKeys = new Set<string>(), wonDeals = new Map<string, number>()
  for (const e of list) {
    const key = e.leadId ?? e.id
    if (e.ac) acKeys.add(key)
    if (e.won) wonKeys.add(key)
    for (const d of e.wonDeals) wonDeals.set(d.id, d.usd)
  }
  return { enquiries: list.length, channels: countEnquiryChannels(list), ac: acKeys.size, won: wonKeys.size, revenueUsd: [...wonDeals.values()].reduce((s, v) => s + v, 0) }
}

/** Funnel per key (campaignId / adsetId / adId). */
export function funnelBy(list: AttributedEnquiry[], key: 'campaignId' | 'adsetId' | 'adId'): Map<string, Funnel> {
  const groups = new Map<string, AttributedEnquiry[]>()
  for (const e of list) { const k = e[key]; if (k) groups.set(k, [...(groups.get(k) ?? []), e]) }
  return new Map([...groups].map(([k, v]) => [k, funnelOf(v)]))
}
