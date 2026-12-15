import { Prisma, type LeadStage, type PrismaClient } from '@prisma/client'
import { CONVERSION_STAGE_GROUPS, firstReachedAt } from '@/lib/deal-stage-history'
import { readFormAttribution } from '@/lib/form-attribution'

// ERP funnel per Meta campaign / ad set / ad: Enquiries → Active Communication → Booking won.
//
// An enquiry (Inquiry) is tied to a Meta node by, in order:
//   1. adSourceId — Click-to-WhatsApp referral = the ad id
//   2. the ids our Meta URL parameters carry: utm_campaign = campaign id, utm_term = ad set id,
//      utm_content = ad id (newer ads: {{campaign.id}} / {{adset.id}} / {{ad.id}})
//   3. the names they carry instead on older ads: utm_campaign = campaign name, utm_term = ad set
//      name, utm_content = ad name — matched case/space/dash-insensitively, ad set and ad names only
//      within their campaign (many ads are called "Ad 1")
// This submission's own touch (last*) is tried first, then the visitor's first touch (utm*).
// Instant-form leads (source META_LEAD_AD) carry the campaign / ad names the same way.
//
// Lead-magnet requests (a form with a PDF) count as enquiries too, source LEAD_MAGNET: once the guest
// is a lead the request is already an Inquiry (src/lib/lead-magnet-lead.ts); before that it's only a
// LeadMagnetSend, matched by the UTMs of its tracking (this request's own, then the first touch) —
// one enquiry per request either way, never both. Funnel.leadMagnet says how many of them they are.
//
// AC = a deal of the enquiry (its own deal, else its lead's deals) reached In Active Communication or
// later (stage history, or its current stage); Won = a deal is Closed Won; revenue = its amountUsd.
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
const isId = (s: string | null | undefined) => !!s && /^\d{10,}$/.test(s.trim())

export interface MetaIndex {
  campaigns: Map<string, { id: string; name: string }>
  campaignsByName: Map<string, string[]>
  campaignsByLoose: Map<string, string[]>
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
  for (const c of campaigns) {
    campaignsByName.set(normName(c.name), [...(campaignsByName.get(normName(c.name)) ?? []), c.id])
    campaignsByLoose.set(looseName(c.name), [...(campaignsByLoose.get(looseName(c.name)) ?? []), c.id])
  }
  return {
    campaigns: new Map(campaigns.map(c => [c.id, c])),
    campaignsByName,
    campaignsByLoose,
    adsets: new Map(adsets.map(a => [a.id, a])),
    ads: new Map(ads.map(a => [a.adId, { id: a.adId, campaignId: a.campaignId, adsetId: a.adsetId, name: a.name }])),
  }
}

export interface MetaMatch { campaignId: string; adsetId: string | null; adId: string | null; via: 'ad-id' | 'utm-id' | 'utm-name' }

function matchTouch(ix: MetaIndex, camp: string | null, term: string | null, content: string | null): MetaMatch | null {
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
  if (!campaignId && camp) {
    const exact = ix.campaignsByName.get(normName(camp)) ?? []
    const ids = exact.length ? exact : (looseName(camp).length >= 6 ? ix.campaignsByLoose.get(looseName(camp)) ?? [] : [])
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
    if (hits.length === 1) { adId = hits[0].id; adsetId ??= hits[0].adsetId }
    else if (hits.length > 1 && !adsetId) {
      const sets = new Set(hits.map(h => h.adsetId))
      if (sets.size === 1) adsetId = hits[0].adsetId
    }
  }
  return { campaignId, adsetId, adId, via }
}

export function matchInquiry(ix: MetaIndex, i: {
  adSourceId: string | null
  lastCampaign: string | null; lastTerm: string | null; lastContent: string | null
  utmCampaign: string | null; utmTerm: string | null; utmContent: string | null
}): MetaMatch | null {
  if (i.adSourceId && ix.ads.has(i.adSourceId)) {
    const ad = ix.ads.get(i.adSourceId)!
    return { campaignId: ad.campaignId, adsetId: ad.adsetId, adId: ad.id, via: 'ad-id' }
  }
  return matchTouch(ix, i.lastCampaign, i.lastTerm, i.lastContent) ?? matchTouch(ix, i.utmCampaign, i.utmTerm, i.utmContent)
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
      ],
    },
    select: {
      id: true, createdAt: true, source: true, utmSource: true, lastSource: true, leadId: true, dealId: true, adSourceId: true,
      lastCampaign: true, lastTerm: true, lastContent: true, utmCampaign: true, utmTerm: true, utmContent: true,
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
      where: { ...((opts.since || untilEnd) && { createdAt: { ...(opts.since && { gte: opts.since }), ...(untilEnd && { lt: untilEnd }) } }), tracking: { not: Prisma.AnyNull } },
      select: { id: true, createdAt: true, name: true, email: true, leadId: true, dealId: true, tracking: true },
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
    if (!a || TEST_SOURCE.test(a.current.source ?? a.firstTouch?.source ?? '')) continue
    const m = matchTouch(ix, a.current.campaign, a.current.term, a.current.content)
      ?? (a.firstTouch ? matchTouch(ix, a.firstTouch.campaign, a.firstTouch.term, a.firstTouch.content) : null)
    if (m && (!opts.campaignId || m.campaignId === opts.campaignId)) {
      matched.push({
        inq: {
          id: send.id, createdAt: send.createdAt, source: LEAD_MAGNET_INQUIRY_SOURCE, utmSource: a.current.source ?? a.firstTouch?.source ?? null,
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

  const STAGE_RANK: LeadStage[] = ['NEW', 'INITIAL_MESSAGE_SENT', 'ACTIVE_COMMUNICATION', 'FOLLOW_UP_1', 'FOLLOW_UP_2', 'BOOKING_CONFIRMATION', 'INVOICE_SENT', 'CLOSED_LOST', 'CLOSED_WON']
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

/** leadMagnet: how many of the enquiries are lead-magnet (PDF) requests */
export interface Funnel { enquiries: number; leadMagnet: number; ac: number; won: number; revenueUsd: number }
export const emptyFunnel = (): Funnel => ({ enquiries: 0, leadMagnet: 0, ac: 0, won: 0, revenueUsd: 0 })

/** Funnel totals of a set of enquiries — AC / Won per distinct lead, revenue per distinct deal. */
export function funnelOf(list: AttributedEnquiry[]): Funnel {
  const acKeys = new Set<string>(), wonKeys = new Set<string>(), wonDeals = new Map<string, number>()
  for (const e of list) {
    const key = e.leadId ?? e.id
    if (e.ac) acKeys.add(key)
    if (e.won) wonKeys.add(key)
    for (const d of e.wonDeals) wonDeals.set(d.id, d.usd)
  }
  return { enquiries: list.length, leadMagnet: list.filter(e => e.source === LEAD_MAGNET_INQUIRY_SOURCE).length, ac: acKeys.size, won: wonKeys.size, revenueUsd: [...wonDeals.values()].reduce((s, v) => s + v, 0) }
}

/** Funnel per key (campaignId / adsetId / adId). */
export function funnelBy(list: AttributedEnquiry[], key: 'campaignId' | 'adsetId' | 'adId'): Map<string, Funnel> {
  const groups = new Map<string, AttributedEnquiry[]>()
  for (const e of list) { const k = e[key]; if (k) groups.set(k, [...(groups.get(k) ?? []), e]) }
  return new Map([...groups].map(([k, v]) => [k, funnelOf(v)]))
}
