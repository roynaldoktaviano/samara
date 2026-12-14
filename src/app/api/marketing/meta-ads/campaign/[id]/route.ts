import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { roleMatches } from '@/lib/role-utils'
import { usdRate } from '@/lib/deal-classify'
import { campaignNameTags } from '@/lib/meta-ads-insights'
import { attributedEnquiries } from '@/lib/meta-ads-attribution'

const ALLOWED = ['ADMIN', 'MARKETING', 'SUPER_ADMIN']

// Marketing › Meta Ads › one campaign: its tree (ad sets → ads + creative), the stored ad × day stats
// over ?since / ?until (the page aggregates them per node) and the enquiries tied to it, each with
// its AC / Won outcome (src/lib/meta-ads-attribution.ts). DB only, no Meta call.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const id = (await params).id.replace(/\D/g, '')
  const sp = req.nextUrl.searchParams
  const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : undefined)
  const since = day(sp.get('since')), until = day(sp.get('until'))
  const db = await getDb(session)

  const campaign = await db.metaCampaign.findUnique({ where: { id } })
  if (!campaign) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const [adsets, ads, rows, enquiries, erp] = await Promise.all([
    db.metaAdSet.findMany({ where: { campaignId: id }, orderBy: { name: 'asc' } }),
    db.metaAd.findMany({ where: { campaignId: id }, orderBy: { name: 'asc' } }),
    db.metaAdDailyStat.findMany({
      where: { campaignId: id, ...((since || until) && { date: { ...(since && { gte: since }), ...(until && { lte: until }) } }) },
      orderBy: { date: 'asc' },
      select: {
        adId: true, adName: true, adsetId: true, adsetName: true, date: true, currency: true, syncedAt: true,
        impressions: true, spend: true, clicks: true, linkClicks: true, landingPageViews: true, leads: true, registrations: true,
        messagingStarted: true, postEngagement: true, reactions: true, comments: true, saves: true, shares: true,
        videoPlays: true, thruplays: true, p25: true, p50: true, p75: true, p95: true, p100: true, avgWatchSec: true,
      },
    }),
    attributedEnquiries(db, { since, until, campaignId: id }),
    db.campaignChannel.findFirst({ where: { type: 'META_ADS', externalCampaignId: id }, select: { campaign: { select: { id: true, name: true } } } }),
  ])
  const currency = rows.at(-1)?.currency ?? 'IDR'
  return NextResponse.json({
    campaign: { ...campaign, ...campaignNameTags(campaign.name) },
    erpCampaign: erp?.campaign ?? null,
    adsets, ads,
    rows: rows.map(r => ({ ...r, date: r.date.toISOString().slice(0, 10) })),
    enquiries,
    currency,
    usdPerUnit: await usdRate(db, currency),
    lastSyncedAt: rows.reduce<Date | null>((m, r) => (!m || r.syncedAt > m ? r.syncedAt : m), null),
  })
}
