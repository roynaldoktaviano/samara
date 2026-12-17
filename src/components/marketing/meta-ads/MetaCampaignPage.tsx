'use client'

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ArrowLeft, ChevronDown, ChevronRight, ExternalLink, Film, Folder, Image as ImageIcon, Instagram, LayoutGrid, Link2,
  Loader2, MessageCircle, Play, RefreshCw, Search, Target, Users, Facebook, MousePointerClick, ArrowRight,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDate, formatMoney } from '@/lib/format'
import { formatWatch, costPer, ctr, type Totals } from '@/components/marketing/campaign/MetaAdsVideoStats'
import { EnquiryBreakdown } from '@/components/marketing/meta-ads/EnquiryBreakdown'
import EnquiryChatDialog, { type EnquiryLead, type EnquiryLinks } from '@/components/marketing/meta-ads/EnquiryChatDialog'
import { countEnquiryChannels } from '@/lib/enquiry-channels'

// Marketing › Meta Ads › one campaign — Ads-Manager-style tree on the left (campaign → ad sets → ads),
// the selected node on the right: full funnel (Meta clicks → landing page views → ERP enquiries →
// Active Communication → Booking won), results, video, its children and its enquiries.
// Data: /api/marketing/meta-ads/campaign/[id] (stats aggregated here per node).

type Range = '7' | '30' | '90' | 'all'
const RANGE_LABEL: Record<Range, string> = { '7': 'Last 7 days', '30': 'Last 30 days', '90': 'Last 90 days', all: 'All synced data' }

interface Row extends Record<string, unknown> {
  adId: string; adName: string | null; adsetId: string | null; adsetName: string | null; date: string
  impressions: number; spend: number; clicks: number; linkClicks: number; landingPageViews: number; leads: number; registrations: number
  messagingStarted: number; postEngagement: number; reactions: number; comments: number; saves: number; shares: number
  videoPlays: number; thruplays: number; p25: number; p50: number; p75: number; p95: number; p100: number; avgWatchSec: number
}
interface AdSet {
  id: string; name: string; status: string | null; effectiveStatus: string | null; optimizationGoal: string | null; billingEvent: string | null
  dailyBudget: number | null; lifetimeBudget: number | null; startTime: string | null; endTime: string | null
  targeting: Targeting | null
}
interface Targeting {
  age_min?: number; age_max?: number; genders?: number[]
  geo_locations?: { countries?: string[]; regions?: { name: string }[]; cities?: { name: string }[] }
  flexible_spec?: Record<string, { id: string; name: string }[]>[]
  custom_audiences?: { name: string }[]; excluded_custom_audiences?: { name: string }[]; publisher_platforms?: string[]
}
interface Ad {
  adId: string; adsetId: string | null; name: string | null; status: string | null; effectiveStatus: string | null; createdTime: string | null
  objectType: string | null; title: string | null; body: string | null; callToAction: string | null; linkUrl: string | null
  videoId: string | null; thumbnailUrl: string | null; instagramUrl: string | null; postId: string | null; previewUrl: string | null
}
interface Enquiry {
  id: string; createdAt: string; name: string | null; source: string; utmSource: string | null
  campaignId: string; adsetId: string | null; adId: string | null; via: string
  stage: string | null; ac: boolean; won: boolean; wonUsd: number; wonDeals: { id: string; usd: number }[]; leadId: string | null
}
interface Data {
  campaign: {
    id: string; name: string; status: string | null; effectiveStatus: string | null; objective: string | null; createdTime: string | null
    dailyBudget: number | null; lifetimeBudget: number | null; brand: string | null; funnel: string | null
  }
  erpCampaign: { id: string; name: string } | null
  adsets: AdSet[]; ads: Ad[]; rows: Row[]; enquiries: Enquiry[]
  currency: string; usdPerUnit: number | null; lastSyncedAt: string | null
}

type Sel = { level: 'campaign' } | { level: 'adset'; id: string } | { level: 'ad'; id: string }

const int = (v: number) => Math.round(v).toLocaleString('en-US')
const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—')
const usd = (v: number) => formatMoney(v, { currency: 'USD', decimals: 0 })
const isOn = (s: string | null | undefined) => s === 'ACTIVE'
const label = (s: string | null | undefined) => (s ?? '').replace(/^OUTCOME_/, '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase())

const STAGE_LABEL: Record<string, string> = {
  NEW: 'New enquiry', INITIAL_MESSAGE_SENT: 'Initial message', ACTIVE_COMMUNICATION: 'Active communication', FOLLOW_UP_1: 'Follow-up 1',
  FOLLOW_UP_2: 'Follow-up 2', BOOKING_CONFIRMATION: 'Booking confirmation', INVOICE_SENT: 'Invoice sent', CLOSED_WON: 'Won', CLOSED_LOST: 'Lost',
}
const SOURCE_LABEL: Record<string, string> = { LEAD_MAGNET: 'Lead magnet (PDF)', META_LEAD_AD: 'Instant form', CF7: 'Website form', WHATSAPP: 'WhatsApp', WHATSAPP_AD: 'WhatsApp ad', WHATSAPP_DIRECT: 'WhatsApp', INSTAGRAM_AD: 'Instagram DM', MESSENGER_AD: 'Messenger' }

const SUM_KEYS = ['impressions', 'spend', 'clicks', 'linkClicks', 'landingPageViews', 'leads', 'registrations', 'messagingStarted', 'postEngagement', 'reactions', 'comments', 'saves', 'shares', 'p25', 'p50', 'p75', 'p95', 'p100', 'thruplays'] as const
function sum(rows: Row[]): Totals {
  const t = { plays: 0, watchSec: 0 } as Totals
  for (const k of SUM_KEYS) t[k] = 0
  for (const r of rows) {
    for (const k of SUM_KEYS) t[k] += r[k]
    t.plays += r.videoPlays
    t.watchSec += r.avgWatchSec * r.videoPlays
  }
  return t
}
function funnel(list: Enquiry[]) {
  const ac = new Set<string>(), won = new Set<string>(), deals = new Map<string, number>()
  for (const e of list) {
    const k = e.leadId ?? e.id
    if (e.ac) ac.add(k)
    if (e.won) won.add(k)
    for (const d of e.wonDeals) deals.set(d.id, d.usd)
  }
  return { enquiries: list.length, channels: countEnquiryChannels(list), ac: ac.size, won: won.size, revenueUsd: [...deals.values()].reduce((s, v) => s + v, 0) }
}

function rangeSince(r: Range) {
  return r === 'all' ? null : new Date(Date.now() - (Number(r) - 1) * 86_400_000).toISOString().slice(0, 10)
}

export default function MetaCampaignPage({ id, onBack, links }: { id: string; onBack: () => void; links?: EnquiryLinks }) {
  const [range, setRange] = useState<Range>('all')
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [sel, setSel] = useState<Sel>({ level: 'campaign' })
  const [tab, setTab] = useState<NodeTab>('funnel')
  const [q, setQ] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const load = useCallback(async () => {
    setLoading(true)
    const since = rangeSince(range)
    const res = await fetch(`/api/marketing/meta-ads/campaign/${id}${since ? `?since=${since}` : ''}`)
    if (res.ok) setData(await res.json())
    else toast.error('Could not load this campaign')
    setLoading(false)
  }, [id, range])
  useEffect(() => { load() }, [load])
  useEffect(() => { window.scrollTo({ top: 0 }) }, [id])

  const sync = async () => {
    setSyncing(true)
    const res = await fetch('/api/marketing/meta-ads/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ externalCampaignId: id }) })
    const body = await res.json().catch(() => ({}))
    if (res.ok) toast.success(`Synced from Meta — ${body.rows} ad×day rows, whole campaign`)
    else toast.error(body.error ?? 'Sync failed')
    setSyncing(false)
    load()
  }

  // ── tree: ad sets and ads from the structure, plus any only seen in the stats rows ──
  const tree = useMemo(() => {
    if (!data) return null
    const adsets = new Map<string, AdSet>(data.adsets.map(a => [a.id, a]))
    const ads = new Map<string, Ad>(data.ads.map(a => [a.adId, a]))
    for (const r of data.rows) {
      if (r.adsetId && !adsets.has(r.adsetId)) adsets.set(r.adsetId, { id: r.adsetId, name: r.adsetName ?? r.adsetId, status: null, effectiveStatus: null, optimizationGoal: null, billingEvent: null, dailyBudget: null, lifetimeBudget: null, startTime: null, endTime: null, targeting: null })
      if (!ads.has(r.adId)) ads.set(r.adId, { adId: r.adId, adsetId: r.adsetId, name: r.adName, status: null, effectiveStatus: null, createdTime: null, objectType: null, title: null, body: null, callToAction: null, linkUrl: null, videoId: null, thumbnailUrl: null, instagramUrl: null, postId: null, previewUrl: null })
    }
    const rowsByAd = new Map<string, Row[]>(), rowsBySet = new Map<string, Row[]>()
    for (const r of data.rows) {
      rowsByAd.set(r.adId, [...(rowsByAd.get(r.adId) ?? []), r])
      if (r.adsetId) rowsBySet.set(r.adsetId, [...(rowsBySet.get(r.adsetId) ?? []), r])
    }
    const totalsAd = new Map([...ads.keys()].map(k => [k, sum(rowsByAd.get(k) ?? [])]))
    const totalsSet = new Map([...adsets.keys()].map(k => [k, sum(rowsBySet.get(k) ?? [])]))
    const order = <T,>(list: T[], on: (x: T) => boolean, spend: (x: T) => number) => list.sort((a, b) => Number(on(b)) - Number(on(a)) || spend(b) - spend(a))
    const sets = order([...adsets.values()], a => isOn(a.effectiveStatus), a => totalsSet.get(a.id)?.spend ?? 0)
    const adsOf = (setId: string | null) => order([...ads.values()].filter(a => a.adsetId === setId), a => isOn(a.effectiveStatus), a => totalsAd.get(a.adId)?.spend ?? 0)
    return { adsets, ads, sets, adsOf, totalsAd, totalsSet, rowsByAd, rowsBySet, orphanAds: adsOf(null) }
  }, [data])

  if (loading && !data) return <div className="p-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
  if (!data || !tree) return <div className="p-6"><Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1.5" /> Back</Button></div>

  const c = data.campaign
  const campaignOn = isOn(c.effectiveStatus ?? c.status)
  const money = (v: number) => formatMoney(v, { currency: data.currency, decimals: data.currency === 'IDR' ? 0 : 2 })
  const enqCount = (pred: (e: Enquiry) => boolean) => data.enquiries.filter(pred).length
  const s = q.trim().toLowerCase()
  const matchQ = (name: string | null | undefined) => !s || (name ?? '').toLowerCase().includes(s)

  const toggle = (setId: string) => setCollapsed(prev => { const n = new Set(prev); if (n.has(setId)) n.delete(setId); else n.add(setId); return n })

  return (
    <div className="p-4 md:p-6 space-y-4">
      {/* breadcrumb */}
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground min-w-0">
        <button onClick={onBack} className="inline-flex items-center gap-1 hover:text-foreground shrink-0"><ArrowLeft className="h-3.5 w-3.5" /> Meta Ads</button>
        <ChevronRight className="h-3 w-3 shrink-0" />
        <span className="truncate text-foreground font-medium">{c.name}</span>
      </div>

      {/* header */}
      <div className="border rounded-xl bg-card p-4 sm:p-5 flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0 space-y-2">
          <div className="flex items-center gap-2">
            <span className="h-9 w-9 rounded-lg bg-info/10 text-info flex items-center justify-center shrink-0"><Folder className="h-4.5 w-4.5" /></span>
            <h1 className="text-lg sm:text-xl font-bold tracking-tight leading-snug">{c.name}</h1>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <StatusPill status={c.effectiveStatus ?? c.status} />
            {c.brand && <Pill tone="bg-info/10 text-info">{c.brand}</Pill>}
            {c.funnel && <Pill tone="bg-primary/10 text-primary">{c.funnel}</Pill>}
            {c.objective && <Pill tone="bg-muted text-foreground">{label(c.objective)}</Pill>}
            <span className="text-[11px] text-muted-foreground">
              ID {c.id}{c.createdTime && <> · created {formatDate(c.createdTime)}</>}
              {c.dailyBudget ? <> · {money(c.dailyBudget)} / day</> : c.lifetimeBudget ? <> · {money(c.lifetimeBudget)} lifetime</> : null}
              {data.lastSyncedAt && <> · synced {formatDate(data.lastSyncedAt)}</>}
            </span>
          </div>
          {data.erpCampaign && (
            <p className="text-xs text-muted-foreground inline-flex items-center gap-1"><Link2 className="h-3 w-3" /> ERP campaign: <strong className="text-foreground">{data.erpCampaign.name}</strong></p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Select value={range} onValueChange={v => setRange(v as Range)}>
            <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(RANGE_LABEL) as Range[]).map(r => <SelectItem key={r} value={r}>{RANGE_LABEL[r]}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" variant="outline" className="h-9" onClick={sync} disabled={syncing}>
            {syncing ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />} Sync
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-4 items-start">
        {/* ── tree ── */}
        <aside className="border rounded-xl bg-card overflow-hidden flex flex-col lg:sticky lg:top-4 lg:h-[calc(100vh-2rem)]">
          <div className="p-2 border-b">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search" className="pl-8 h-8 text-xs" />
            </div>
          </div>
          <div className="py-1.5 max-h-[70vh] lg:max-h-none flex-1 min-h-0 overflow-y-auto text-[12px]">
            <TreeRow
              depth={0} icon={<Folder className="h-3.5 w-3.5" />} name={c.name} on={campaignOn}
              active={sel.level === 'campaign'} onClick={() => setSel({ level: 'campaign' })}
              metric={sum(data.rows).spend} money={money} enquiries={data.enquiries.length}
            />
            {tree.sets.filter(a => matchQ(a.name) || tree.adsOf(a.id).some(ad => matchQ(ad.name))).map(a => {
              const open = !collapsed.has(a.id) || !!s
              const setOn = campaignOn && isOn(a.effectiveStatus)
              return (
                <div key={a.id}>
                  <TreeRow
                    depth={1} icon={<LayoutGrid className="h-3.5 w-3.5" />} name={a.name} on={setOn}
                    active={sel.level === 'adset' && sel.id === a.id} onClick={() => setSel({ level: 'adset', id: a.id })}
                    chevron={open ? 'open' : 'closed'} onChevron={() => toggle(a.id)}
                    metric={tree.totalsSet.get(a.id)?.spend ?? 0} money={money} enquiries={enqCount(e => e.adsetId === a.id)}
                  />
                  {open && tree.adsOf(a.id).filter(ad => matchQ(ad.name) || matchQ(a.name)).map(ad => (
                    <TreeRow
                      key={ad.adId} depth={2} thumb={ad.thumbnailUrl} icon={ad.videoId ? <Film className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
                      name={ad.name ?? ad.adId} on={setOn && isOn(ad.effectiveStatus)}
                      active={sel.level === 'ad' && sel.id === ad.adId} onClick={() => setSel({ level: 'ad', id: ad.adId })}
                      metric={tree.totalsAd.get(ad.adId)?.spend ?? 0} money={money} enquiries={enqCount(e => e.adId === ad.adId)}
                    />
                  ))}
                </div>
              )
            })}
            {tree.orphanAds.filter(ad => matchQ(ad.name)).map(ad => (
              <TreeRow
                key={ad.adId} depth={1} thumb={ad.thumbnailUrl} icon={<ImageIcon className="h-3.5 w-3.5" />} name={ad.name ?? ad.adId} on={campaignOn && isOn(ad.effectiveStatus)}
                active={sel.level === 'ad' && sel.id === ad.adId} onClick={() => setSel({ level: 'ad', id: ad.adId })}
                metric={tree.totalsAd.get(ad.adId)?.spend ?? 0} money={money} enquiries={enqCount(e => e.adId === ad.adId)}
              />
            ))}
          </div>
          <div className="border-t px-3 py-2 text-[10px] text-muted-foreground flex items-center gap-3">
            <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-success" /> Active</span>
            <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/40" /> Paused</span>
            <span className="ml-auto">spend · enquiries</span>
          </div>
        </aside>

        {/* ── selected node ── */}
        <main className="min-w-0 space-y-4">
          {sel.level === 'campaign' && (
            <NodeView
              kind="Campaign" title={c.name} status={c.effectiveStatus ?? c.status} rows={data.rows} enquiries={data.enquiries}
              money={money} usdPerUnit={data.usdPerUnit} showAdset showAd tab={tab} onTab={setTab} links={links}
              info={c.objective ? [['Objective', label(c.objective)]] : []}
              childLabel="Ad sets" childCount={tree.sets.length}
            >
              <ChildTable
                title="Ad sets" icon={<LayoutGrid className="h-3.5 w-3.5" />}
                items={tree.sets.map(a => ({
                  id: a.id, name: a.name, on: campaignOn && isOn(a.effectiveStatus), sub: a.optimizationGoal ? label(a.optimizationGoal) : null,
                  t: tree.totalsSet.get(a.id)!, f: funnel(data.enquiries.filter(e => e.adsetId === a.id)),
                  onOpen: () => setSel({ level: 'adset', id: a.id }),
                }))}
                money={money}
                unmatched={data.enquiries.filter(e => !e.adsetId).length}
              />
            </NodeView>
          )}

          {sel.level === 'adset' && (() => {
            const a = tree.adsets.get(sel.id)
            if (!a) return null
            const rows = tree.rowsBySet.get(a.id) ?? []
            return (
              <NodeView
                kind="Ad set" title={a.name} status={campaignOn ? a.effectiveStatus : 'PAUSED'} rows={rows} enquiries={data.enquiries.filter(e => e.adsetId === a.id)}
                money={money} usdPerUnit={data.usdPerUnit} showAd tab={tab} onTab={setTab} links={links}
                childLabel="Ads" childCount={tree.adsOf(a.id).length}
                info={[
                  ...(a.optimizationGoal ? [['Optimization', label(a.optimizationGoal)] as [string, string]] : []),
                  ...(a.dailyBudget ? [['Budget', `${money(a.dailyBudget)} / day`] as [string, string]] : a.lifetimeBudget ? [['Budget', `${money(a.lifetimeBudget)} lifetime`] as [string, string]] : []),
                  ...(a.startTime ? [['Schedule', `${formatDate(a.startTime)}${a.endTime ? ` – ${formatDate(a.endTime)}` : ' · ongoing'}`] as [string, string]] : []),
                ]}
                extra={a.targeting && <TargetingCard t={a.targeting} />} extraLabel="Audience"
              >
                <ChildTable
                  title="Ads" icon={<ImageIcon className="h-3.5 w-3.5" />}
                  items={tree.adsOf(a.id).map(ad => ({
                    id: ad.adId, name: ad.name ?? ad.adId, thumb: ad.thumbnailUrl, on: campaignOn && isOn(a.effectiveStatus) && isOn(ad.effectiveStatus),
                    sub: ad.videoId ? 'Video' : ad.objectType ? label(ad.objectType) : null,
                    t: tree.totalsAd.get(ad.adId)!, f: funnel(data.enquiries.filter(e => e.adId === ad.adId)),
                    onOpen: () => setSel({ level: 'ad', id: ad.adId }),
                  }))}
                  money={money}
                  unmatched={data.enquiries.filter(e => e.adsetId === a.id && !e.adId).length}
                  unmatchedLabel="Enquiries from this ad set not matched to one ad"
                />
              </NodeView>
            )
          })()}

          {sel.level === 'ad' && (() => {
            const ad = tree.ads.get(sel.id)
            if (!ad) return null
            const a = ad.adsetId ? tree.adsets.get(ad.adsetId) : undefined
            const on = campaignOn && (!a || isOn(a.effectiveStatus)) && isOn(ad.effectiveStatus)
            return (
              <NodeView
                kind="Ad" title={ad.name ?? ad.adId} status={on ? 'ACTIVE' : (ad.effectiveStatus === 'ACTIVE' ? 'PAUSED' : ad.effectiveStatus)}
                rows={tree.rowsByAd.get(ad.adId) ?? []} enquiries={data.enquiries.filter(e => e.adId === ad.adId)}
                money={money} usdPerUnit={data.usdPerUnit} tab={tab} onTab={setTab} links={links}
                info={[
                  ...(a ? [['Ad set', a.name] as [string, string]] : []),
                  ...(ad.createdTime ? [['Created', formatDate(ad.createdTime)] as [string, string]] : []),
                ]}
                extra={<CreativeCard ad={ad} />} extraLabel="Creative"
                onUp={a ? () => setSel({ level: 'adset', id: a.id }) : undefined}
              />
            )
          })()}
        </main>
      </div>
    </div>
  )
}

// ── tree row ──────────────────────────────────────────────────────────────────────────────────────

function TreeRow({ depth, icon, thumb, name, on, active, onClick, chevron, onChevron, metric, money, enquiries }: {
  depth: number; icon: React.ReactNode; thumb?: string | null; name: string; on: boolean; active: boolean; onClick: () => void
  chevron?: 'open' | 'closed'; onChevron?: () => void; metric: number; money: (v: number) => string; enquiries: number
}) {
  return (
    <div
      onClick={onClick}
      className={`group relative flex items-center gap-1.5 pr-2 py-1.5 cursor-pointer select-none border-l-2 ${active ? 'bg-primary/10 border-primary' : 'border-transparent hover:bg-muted/60'} ${on ? '' : 'text-muted-foreground'}`}
      style={{ paddingLeft: 8 + depth * 16 }}
    >
      {chevron ? (
        <button onClick={e => { e.stopPropagation(); onChevron?.() }} className="h-4 w-4 flex items-center justify-center text-muted-foreground hover:text-foreground shrink-0">
          {chevron === 'open' ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </button>
      ) : depth > 0 ? <span className="w-4 shrink-0" /> : null}
      {thumb ? (
        <img src={thumb} alt="" className={`h-5 w-5 rounded object-cover shrink-0 ${on ? '' : 'grayscale opacity-60'}`} />
      ) : (
        <span className={`shrink-0 ${on ? 'text-info' : ''}`}>{icon}</span>
      )}
      <span className={`flex-1 min-w-0 truncate ${active ? 'font-semibold text-foreground' : depth === 0 ? 'font-medium' : ''}`} title={name}>{name}</span>
      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${on ? 'bg-success' : 'bg-muted-foreground/40'}`} />
      <span className="text-[10px] tabular-nums text-muted-foreground shrink-0 text-right leading-tight">
        {metric > 0 ? compactMoney(metric, money) : '—'}
        {enquiries > 0 && <span className={`ml-1 rounded px-1 font-semibold ${on ? 'bg-success/15 text-success' : 'bg-muted'}`}>{enquiries}</span>}
      </span>
    </div>
  )
}

function compactMoney(v: number, money: (v: number) => string) {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}jt`
  if (v >= 1000) return `${Math.round(v / 1000)}k`
  return money(v)
}

// ── node view ─────────────────────────────────────────────────────────────────────────────────────

type NodeTab = 'funnel' | 'overview' | 'children' | 'enquiries' | 'details'

function NodeView({ kind, title, status, rows, enquiries, money, usdPerUnit, info, extra, extraLabel, children, childLabel, childCount, showAdset, showAd, onUp, tab, onTab, links }: {
  kind: 'Campaign' | 'Ad set' | 'Ad'; title: string; status: string | null; rows: Row[]; enquiries: Enquiry[]
  money: (v: number) => string; usdPerUnit: number | null; info: [string, string][]
  extra?: React.ReactNode; extraLabel?: string; children?: React.ReactNode; childLabel?: string; childCount?: number
  showAdset?: boolean; showAd?: boolean; onUp?: () => void
  /** kept by the page, so the same tab stays open while moving through the tree */
  tab: NodeTab; onTab: (t: NodeTab) => void
  links?: EnquiryLinks
}) {
  const t = useMemo(() => sum(rows), [rows])
  const f = useMemo(() => funnel(enquiries), [enquiries])
  const on = isOn(status)
  const spendUsd = usdPerUnit ? t.spend * usdPerUnit : null
  const roas = spendUsd && spendUsd > 0 ? f.revenueUsd / spendUsd : null
  const KindIcon = kind === 'Campaign' ? Folder : kind === 'Ad set' ? LayoutGrid : ImageIcon
  const tabs: [NodeTab, string, number?][] = [
    ['funnel', 'Funnel'],
    ['overview', 'Overview'],
    ...(children ? [['children', childLabel ?? 'Items', childCount] as [NodeTab, string, number?]] : []),
    ['enquiries', 'Enquiries', enquiries.length],
    ...(extra ? [['details', extraLabel ?? 'Details'] as [NodeTab, string, number?]] : []),
  ]
  const current: NodeTab = tabs.some(x => x[0] === tab) ? tab : 'funnel'

  return (
    <>
      <div className={`border rounded-xl p-4 sm:p-5 space-y-3 ${on ? 'bg-card' : 'bg-muted/30'}`}>
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              <KindIcon className="h-3 w-3" /> {kind}
              {onUp && <button onClick={onUp} className="ml-2 normal-case tracking-normal font-medium text-info hover:underline">↑ ad set</button>}
            </div>
            <h2 className={`text-base font-semibold mt-1 leading-snug ${on ? '' : 'text-muted-foreground'}`}>{title}</h2>
          </div>
          <StatusPill status={status} />
        </div>
        {info.length > 0 && (
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
            {info.map(([k, v]) => <span key={k}><span className="text-muted-foreground">{k}</span> <strong className="font-medium">{v}</strong></span>)}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1 border-b overflow-x-auto">
        {tabs.map(([k, l, n]) => (
          <button
            key={k} onClick={() => onTab(k)}
            className={`shrink-0 px-3 py-2 text-xs font-medium border-b-2 -mb-px transition-colors ${current === k ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {l}{n != null && <span className={`ml-1.5 rounded-full px-1.5 py-px text-[10px] ${current === k ? 'bg-primary/10 text-primary' : 'bg-muted'}`}>{n}</span>}
          </button>
        ))}
      </div>

      {current === 'funnel' && <FunnelView t={t} f={f} money={money} spendUsd={spendUsd} roas={roas} />}

      {current === 'overview' && <>
      {/* full funnel */}
      <div className="border rounded-xl bg-card p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
          <h3 className="text-sm font-semibold">Full funnel — Meta to booking</h3>
          <div className="flex items-center gap-3 text-xs">
            <span><span className="text-muted-foreground">Spend</span> <strong>{money(t.spend)}</strong>{spendUsd != null && <span className="text-muted-foreground"> ≈ {usd(spendUsd)}</span>}</span>
            <span><span className="text-muted-foreground">Revenue</span> <strong>{usd(f.revenueUsd)}</strong></span>
            <span className={`rounded-full px-2 py-0.5 font-semibold ${roas == null ? 'bg-muted text-muted-foreground' : roas >= 1 ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning'}`}>ROAS {roas == null ? '—' : `${roas.toFixed(1)}×`}</span>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2">
          <Step group="meta" label="Impressions" value={int(t.impressions)} sub={`CPM ${costPer(t.spend * 1000, t.impressions, money)}`} />
          <Step group="meta" label="Link clicks" value={int(t.linkClicks)} sub={`CTR ${ctr(t)}`} rate={pct(t.linkClicks, t.impressions)} />
          <Step group="meta" label="Landing page views" value={int(t.landingPageViews)} sub={`${costPer(t.spend, t.landingPageViews, money)} each`} rate={pct(t.landingPageViews, t.linkClicks)} warn={lpvLow(t)} />
          <Step group="erp" label="Enquiries" value={int(f.enquiries)} sub={<EnquiryBreakdown channels={f.channels} />} wrap rate={t.landingPageViews ? pct(f.enquiries, t.landingPageViews) : undefined} />
          <Step group="erp" label="Active communication" value={int(f.ac)} sub={`${costPer(t.spend, f.ac, money)} each`} rate={pct(f.ac, f.enquiries)} />
          <Step group="erp" label="Booking won" value={int(f.won)} sub={f.won ? `${costPer(t.spend, f.won, money)} each · ${usd(f.revenueUsd)}` : 'no booking yet'} rate={pct(f.won, f.ac)} highlight />
        </div>
        <div className="flex items-center gap-4 mt-3 text-[11px] text-muted-foreground flex-wrap">
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-info/60" /> Meta (Ads Manager numbers)</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-success/60" /> ERP (enquiries matched by the ad&apos;s UTM / ID)</span>
          <span>Meta counted <strong className="text-foreground">{int(t.leads)}</strong> leads · {int(t.messagingStarted)} messaging conversations</span>
        </div>
      </div>

      {/* results + video */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="border rounded-xl bg-card p-4">
          <h3 className="text-xs font-semibold mb-2 flex items-center gap-1.5"><MousePointerClick className="h-3.5 w-3.5" /> Results</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-y-3 gap-x-4">
            <Metric label="Meta leads" value={int(t.leads)} sub={`${costPer(t.spend, t.leads, money)} / lead`} />
            <Metric label="Messaging started" value={int(t.messagingStarted)} />
            <Metric label="Registrations" value={int(t.registrations)} />
            <Metric label="All clicks" value={int(t.clicks)} sub={`CPC ${costPer(t.spend, t.linkClicks, money)}`} />
            <Metric label="Post engagement" value={int(t.postEngagement)} />
            <Metric label="Reactions · comments" value={`${int(t.reactions)} · ${int(t.comments)}`} sub={`${int(t.saves)} saves · ${int(t.shares)} shares`} />
          </div>
        </div>
        <div className="border rounded-xl bg-card p-4">
          <h3 className="text-xs font-semibold mb-2 flex items-center gap-1.5"><Film className="h-3.5 w-3.5" /> Video</h3>
          {t.plays > 0 ? (
            <>
              <div className="grid grid-cols-3 gap-y-3 gap-x-4">
                <Metric label="Plays" value={int(t.plays)} sub={`${pct(t.plays, t.impressions)} of impressions`} />
                <Metric label="ThruPlays" value={int(t.thruplays)} sub={`${pct(t.thruplays, t.plays)} · ${costPer(t.spend, t.thruplays, money)} each`} />
                <Metric label="Avg / total watch" value={formatWatch(t.plays ? t.watchSec / t.plays : 0)} sub={`${formatWatch(t.watchSec)} total (est.)`} />
              </div>
              <div className="flex items-end gap-1.5 h-16 mt-3">
                {([['Start', t.plays], ['25%', t.p25], ['50%', t.p50], ['75%', t.p75], ['95%', t.p95], ['100%', t.p100]] as const).map(([l, v]) => (
                  <div key={l} className="flex-1 flex flex-col items-center gap-1 h-full justify-end" title={`${l}: ${int(v)} (${pct(v, t.plays)})`}>
                    <div className="w-full rounded-t bg-info/70" style={{ height: `${Math.max(3, (v / t.plays) * 100)}%` }} />
                    <span className="text-[9px] text-muted-foreground">{l}</span>
                  </div>
                ))}
              </div>
            </>
          ) : <p className="text-xs text-muted-foreground py-4">No video plays — image / carousel ads, or no delivery in this period.</p>}
        </div>
      </div>

      </>}

      {current === 'children' && children}
      {current === 'enquiries' && <EnquiryList list={enquiries} showAdset={showAdset} showAd={showAd} links={links} />}
      {current === 'details' && extra}
    </>
  )
}

function Step({ group, label, value, sub, rate, highlight, warn, wrap }: { group: 'meta' | 'erp'; label: string; value: string; sub?: ReactNode; wrap?: boolean; rate?: string; highlight?: boolean; warn?: boolean }) {
  return (
    <div className={`relative rounded-lg border p-3 ${group === 'meta' ? 'bg-info/5 border-info/20' : highlight ? 'bg-success/10 border-success/30' : 'bg-success/5 border-success/20'}`}>
      {rate && <span className={`absolute -top-2 right-2 rounded-full border px-1.5 text-[9px] font-semibold inline-flex items-center gap-0.5 ${warn ? 'bg-warning/15 border-warning/40 text-warning' : 'bg-card text-muted-foreground'}`} title={warn ? 'Below 60% — check page speed, the pixel and the ad link' : undefined}><ArrowRight className="h-2.5 w-2.5" />{rate}</span>}
      <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">{label}</span>
      <strong className="text-lg block leading-tight mt-0.5">{value}</strong>
      {sub && <span className={`block text-[10px] text-muted-foreground mt-0.5 ${wrap ? '' : 'truncate'}`}>{sub}</span>}
    </div>
  )
}

// ── funnel (stacked cone) ─────────────────────────────────────────────────────────────────────────
// The same six steps as the Overview's "Full funnel", drawn as a cone: every layer is narrower than
// the one above by position, not by value (impressions dwarf bookings), and the numbers sit on the right.

const FUNNEL_COLORS = ['#E3B94C', '#B9AE62', '#8FA87F', '#649A8E', '#447F87', '#2F5F70']
const F_W = 300, F_STEP = 74, F_H = 50, F_RY = 10, F_LINE = 70
/** Landing page views per link click below this → slow page, broken pixel or a wrong link */
const LPV_RATIO_WARN = 0.6
const lpvLow = (t: Pick<Totals, 'linkClicks' | 'landingPageViews'>) => t.linkClicks > 0 && t.landingPageViews / t.linkClicks < LPV_RATIO_WARN

function FunnelView({ t, f, money, spendUsd, roas }: {
  t: Totals; f: ReturnType<typeof funnel>; money: (v: number) => string; spendUsd: number | null; roas: number | null
}) {
  const steps: { label: string; group: 'Meta' | 'ERP'; value: number; prev?: number; sub: ReactNode }[] = [
    { label: 'Impressions', group: 'Meta', value: t.impressions, sub: `CPM ${costPer(t.spend * 1000, t.impressions, money)}` },
    { label: 'Link clicks', group: 'Meta', value: t.linkClicks, prev: t.impressions, sub: `CPC ${costPer(t.spend, t.linkClicks, money)}` },
    { label: 'Landing page views', group: 'Meta', value: t.landingPageViews, prev: t.linkClicks, sub: `${costPer(t.spend, t.landingPageViews, money)} each` },
    { label: 'Enquiries', group: 'ERP', value: f.enquiries, prev: t.landingPageViews, sub: <EnquiryBreakdown channels={f.channels} /> },
    { label: 'Active communication', group: 'ERP', value: f.ac, prev: f.enquiries, sub: `${costPer(t.spend, f.ac, money)} each` },
    { label: 'Booking won', group: 'ERP', value: f.won, prev: f.ac, sub: f.won ? `${costPer(t.spend, f.won, money)} each · ${usd(f.revenueUsd)}` : 'no booking yet' },
  ]
  const n = steps.length
  const cx = F_W / 2
  const topW = (i: number) => F_W - i * ((F_W - 90) / (n - 1))
  const botW = (i: number) => (i === n - 1 ? 34 : topW(i + 1) - 14)
  const svgW = F_W + F_LINE
  const height = n * F_STEP + 34
  const mid = (i: number) => i * F_STEP + F_RY + F_H / 2

  return (
    <div className="border rounded-xl bg-card p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
        <h3 className="text-sm font-semibold">Funnel — Meta to booking</h3>
        <div className="flex items-center gap-3 text-xs">
          <span><span className="text-muted-foreground">Spend</span> <strong>{money(t.spend)}</strong>{spendUsd != null && <span className="text-muted-foreground"> ≈ {usd(spendUsd)}</span>}</span>
          <span><span className="text-muted-foreground">Revenue</span> <strong>{usd(f.revenueUsd)}</strong></span>
          <span className={`rounded-full px-2 py-0.5 font-semibold ${roas == null ? 'bg-muted text-muted-foreground' : roas >= 1 ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning'}`}>ROAS {roas == null ? '—' : `${roas.toFixed(1)}×`}</span>
        </div>
      </div>
      <div className="overflow-x-auto">
        <div className="relative mx-auto" style={{ width: svgW + 260, height }}>
          <svg width={svgW} height={height} viewBox={`0 0 ${svgW} ${height}`} className="absolute left-0 top-0" aria-hidden>
            <defs>
              <linearGradient id="funnel-shade" x1="0" x2="1" y1="0" y2="0">
                <stop offset="0" stopColor="#000" stopOpacity="0.22" />
                <stop offset="0.45" stopColor="#fff" stopOpacity="0.12" />
                <stop offset="1" stopColor="#000" stopOpacity="0.28" />
              </linearGradient>
            </defs>
            {/* spout */}
            <path d={`M ${cx - 11} ${(n - 1) * F_STEP + F_RY + F_H} L ${cx - 9} ${height - 4} Q ${cx} ${height} ${cx + 9} ${height - 4} L ${cx + 11} ${(n - 1) * F_STEP + F_RY + F_H} Z`} fill={FUNNEL_COLORS[n - 1]} />
            {steps.map((s, i) => {
              const color = FUNNEL_COLORS[i]
              const yT = i * F_STEP + F_RY, yB = yT + F_H
              const wT = topW(i), wB = botW(i)
              const xL = cx - wT / 2, xR = cx + wT / 2, bL = cx - wB / 2, bR = cx + wB / 2
              const body = `M ${xL} ${yT} L ${bL} ${yB} A ${wB / 2} ${F_RY * (wB / wT)} 0 0 0 ${bR} ${yB} L ${xR} ${yT} Z`
              const edge = cx + (wT + wB) / 4
              return (
                <g key={s.label}>
                  <path d={body} fill={color} />
                  <path d={body} fill="url(#funnel-shade)" />
                  <ellipse cx={cx} cy={yT} rx={wT / 2} ry={F_RY} fill={color} />
                  <ellipse cx={cx} cy={yT} rx={wT / 2} ry={F_RY} fill="#000" fillOpacity={0.18} />
                  <ellipse cx={cx} cy={yT + 1} rx={wT / 2 - 4} ry={F_RY - 3} fill={color} fillOpacity={0.9} />
                  <text x={cx} y={mid(i) + 8} textAnchor="middle" fontSize="22" fontWeight="700" fill="#fff" fillOpacity={0.55}>{i + 1}</text>
                  <polyline points={`${edge + 4},${mid(i)} ${edge + 18},${mid(i)} ${svgW - 6},${mid(i)}`} fill="none" stroke={color} strokeWidth={1.5} />
                  <circle cx={svgW - 5} cy={mid(i)} r={4} fill={color} />
                </g>
              )
            })}
          </svg>
          {steps.map((s, i) => (
            <div key={s.label} className="absolute -translate-y-1/2 pl-3" style={{ left: svgW, top: mid(i), width: 260 }}>
              <div className="flex items-center gap-1.5">
                <span className="h-4 w-4 rounded-full text-[9px] font-bold text-white inline-flex items-center justify-center shrink-0" style={{ background: FUNNEL_COLORS[i] }}>{i + 1}</span>
                <span className="text-sm font-semibold">{s.label}</span>
                <span className={`rounded px-1 text-[9px] font-semibold ${s.group === 'Meta' ? 'bg-info/10 text-info' : 'bg-success/10 text-success'}`}>{s.group}</span>
              </div>
              <div className="flex items-baseline gap-2 flex-wrap">
                <strong className="text-lg leading-tight tabular-nums">{int(s.value)}</strong>
                {s.prev != null && (s.label === 'Landing page views' ? (
                  <span
                    className={`rounded-full px-1.5 py-px text-[10px] font-semibold ${!t.linkClicks ? 'bg-muted text-muted-foreground' : lpvLow(t) ? 'bg-warning/15 text-warning' : 'bg-success/15 text-success'}`}
                    title="Landing page views per link click — 70–90% is healthy; below 60% means a slow page, a broken pixel or a wrong ad link"
                  >LPV / click {pct(s.value, s.prev)}</span>
                ) : <span className="text-[11px] font-semibold text-muted-foreground inline-flex items-center gap-0.5"><ArrowRight className="h-3 w-3" />{pct(s.value, s.prev)}</span>)}
              </div>
              {s.label === 'Landing page views' && lpvLow(t) && <span className="block text-[10px] font-medium text-warning">Low — check page speed, the pixel and the ad link</span>}
              <span className={`block text-[10px] text-muted-foreground ${s.label === 'Enquiries' ? '' : 'truncate'}`}>{s.sub}</span>
            </div>
          ))}
        </div>
      </div>
      <p className="mt-3 text-[11px] text-muted-foreground">
        Layers narrow by step, not by count. The % is the share of the step above.
        Meta = Ads Manager numbers; ERP = enquiries matched by the ad&apos;s UTM / ID.
      </p>
    </div>
  )
}

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <span className="block text-[10px] text-muted-foreground">{label}</span>
      <strong className="text-sm block truncate">{value}</strong>
      {sub && <span className="block text-[10px] text-muted-foreground truncate">{sub}</span>}
    </div>
  )
}

// ── children table ────────────────────────────────────────────────────────────────────────────────

function ChildTable({ title, icon, items, money, unmatched, unmatchedLabel }: {
  title: string; icon: React.ReactNode; money: (v: number) => string
  items: { id: string; name: string; thumb?: string | null; on: boolean; sub: string | null; t: Totals; f: ReturnType<typeof funnel>; onOpen: () => void }[]
  unmatched: number; unmatchedLabel?: string
}) {
  if (!items.length) return null
  return (
    <div className="border rounded-xl bg-card overflow-hidden">
      <div className="px-4 py-3 border-b flex items-center gap-1.5 text-sm font-semibold">{icon} {title} <span className="text-xs text-muted-foreground font-normal">({items.length})</span></div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-muted-foreground border-b bg-muted/30">
              <th className="text-left font-medium py-2 px-4">Name</th>
              <th className="text-right font-medium px-2">Spend</th>
              <th className="text-right font-medium px-2">Link clicks</th>
              <th className="text-right font-medium px-2">LPV</th>
              <th className="text-right font-medium px-2">Plays</th>
              <th className="text-right font-medium px-2 text-success">Enquiries</th>
              <th className="text-right font-medium px-2 text-success">AC</th>
              <th className="text-right font-medium px-2 text-success">Won</th>
              <th className="text-right font-medium px-4">Cost / enquiry</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {items.map(i => (
              <tr key={i.id} onClick={i.onOpen} className={`cursor-pointer hover:bg-muted/50 ${i.on ? '' : 'text-muted-foreground bg-muted/20'}`}>
                <td className="py-2 px-4">
                  <div className="flex items-center gap-2 min-w-[200px]">
                    {i.thumb !== undefined && (i.thumb
                      ? <img src={i.thumb} alt="" className={`h-9 w-9 rounded object-cover shrink-0 ${i.on ? '' : 'grayscale opacity-60'}`} />
                      : <span className="h-9 w-9 rounded bg-muted flex items-center justify-center shrink-0"><Play className="h-3.5 w-3.5" /></span>)}
                    <div className="min-w-0">
                      <p className={`font-medium truncate max-w-[260px] ${i.on ? 'text-foreground' : ''}`}>{i.name}</p>
                      <p className="text-[10px] text-muted-foreground flex items-center gap-1">
                        <span className={`h-1.5 w-1.5 rounded-full ${i.on ? 'bg-success' : 'bg-muted-foreground/40'}`} /> {i.on ? 'Active' : 'Paused'}{i.sub && ` · ${i.sub}`}
                      </p>
                    </div>
                  </div>
                </td>
                <td className="text-right px-2 tabular-nums">{money(i.t.spend)}</td>
                <td className="text-right px-2 tabular-nums">{int(i.t.linkClicks)}<span className="block text-[10px] text-muted-foreground">CTR {ctr(i.t)}</span></td>
                <td className="text-right px-2 tabular-nums">{int(i.t.landingPageViews)}</td>
                <td className="text-right px-2 tabular-nums">{int(i.t.plays)}</td>
                <td className="text-right px-2 tabular-nums font-semibold">{int(i.f.enquiries)}<EnquiryBreakdown channels={i.f.channels} stacked /></td>
                <td className="text-right px-2 tabular-nums">{int(i.f.ac)}</td>
                <td className="text-right px-2 tabular-nums">{i.f.won ? <span className="font-semibold text-success">{i.f.won}</span> : '0'}{i.f.revenueUsd > 0 && <span className="block text-[10px] text-muted-foreground">{usd(i.f.revenueUsd)}</span>}</td>
                <td className="text-right px-4 tabular-nums">{costPer(i.t.spend, i.f.enquiries, money)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {unmatched > 0 && (
        <p className="px-4 py-2 text-[11px] text-muted-foreground border-t">
          + {unmatched} {unmatchedLabel ?? 'enquiries from this campaign not matched to one ad set'} (their UTM only names the campaign) — counted in the totals above.
        </p>
      )}
    </div>
  )
}

// ── ad set targeting ──────────────────────────────────────────────────────────────────────────────

function TargetingCard({ t }: { t: Targeting }) {
  const interests = (t.flexible_spec ?? []).flatMap(group => Object.entries(group).flatMap(([kind, list]) => (Array.isArray(list) ? list.map(x => ({ kind, name: x.name })) : [])))
  const geo = [...(t.geo_locations?.countries ?? []), ...(t.geo_locations?.regions ?? []).map(r => r.name), ...(t.geo_locations?.cities ?? []).map(c => c.name)]
  const gender = !t.genders?.length ? 'All genders' : t.genders.includes(1) && !t.genders.includes(2) ? 'Men' : t.genders.includes(2) && !t.genders.includes(1) ? 'Women' : 'All genders'
  return (
    <div className="border rounded-xl bg-card p-4 space-y-3">
      <h3 className="text-xs font-semibold flex items-center gap-1.5"><Target className="h-3.5 w-3.5" /> Audience</h3>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div><span className="block text-[10px] text-muted-foreground">Age · gender</span><strong className="font-medium">{t.age_min ?? 18}–{t.age_max ?? '65+'} · {gender}</strong></div>
        <div className="sm:col-span-2"><span className="block text-[10px] text-muted-foreground">Locations</span><strong className="font-medium">{geo.length ? geo.join(', ') : '—'}</strong></div>
      </div>
      {interests.length > 0 && (
        <div>
          <span className="block text-[10px] text-muted-foreground mb-1">Detailed targeting</span>
          <div className="flex flex-wrap gap-1">{interests.map((x, i) => <span key={i} className="rounded-full bg-muted px-2 py-0.5 text-[11px]">{x.name}</span>)}</div>
        </div>
      )}
      {(t.custom_audiences?.length || t.excluded_custom_audiences?.length) ? (
        <div className="flex flex-wrap gap-1 items-center">
          <Users className="h-3 w-3 text-muted-foreground" />
          {(t.custom_audiences ?? []).map((a, i) => <span key={`i${i}`} className="rounded-full bg-info/10 text-info px-2 py-0.5 text-[11px]">{a.name}</span>)}
          {(t.excluded_custom_audiences ?? []).map((a, i) => <span key={`e${i}`} className="rounded-full bg-destructive/10 text-destructive px-2 py-0.5 text-[11px] line-through">{a.name}</span>)}
        </div>
      ) : null}
      {t.publisher_platforms?.length ? <p className="text-[11px] text-muted-foreground">Placements: {t.publisher_platforms.map(p => label(p)).join(', ')}</p> : null}
    </div>
  )
}

// ── ad creative ───────────────────────────────────────────────────────────────────────────────────

function CreativeCard({ ad }: { ad: Ad }) {
  const [more, setMore] = useState(false)
  const long = (ad.body?.length ?? 0) > 280
  return (
    <div className="border rounded-xl bg-card overflow-hidden">
      <div className="px-4 py-3 border-b flex items-center gap-1.5 text-sm font-semibold"><ImageIcon className="h-3.5 w-3.5" /> Ad creative</div>
      <div className="grid grid-cols-1 md:grid-cols-[260px_minmax(0,1fr)] gap-4 p-4">
        <div className="relative rounded-lg overflow-hidden bg-muted aspect-square">
          {ad.thumbnailUrl
            ? <img src={ad.thumbnailUrl} alt="" className="h-full w-full object-cover" />
            : <div className="h-full w-full flex items-center justify-center text-muted-foreground"><ImageIcon className="h-8 w-8" /></div>}
          {ad.videoId && (
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="h-12 w-12 rounded-full bg-black/55 text-white flex items-center justify-center"><Play className="h-5 w-5 ml-0.5" /></span>
            </span>
          )}
          {ad.objectType && <span className="absolute top-2 left-2 rounded-full bg-black/60 text-white px-2 py-0.5 text-[10px] font-semibold">{ad.videoId ? 'Video' : label(ad.objectType)}</span>}
        </div>
        <div className="min-w-0 space-y-3">
          {ad.title && <h4 className="font-semibold text-sm">{ad.title}</h4>}
          {ad.body ? (
            <div>
              <p className={`text-xs whitespace-pre-line leading-relaxed ${!more && long ? 'line-clamp-[8]' : ''}`}>{ad.body}</p>
              {long && <button onClick={() => setMore(m => !m)} className="text-[11px] text-info hover:underline mt-1">{more ? 'Show less' : 'Show more'}</button>}
            </div>
          ) : <p className="text-xs text-muted-foreground">No copy read from Meta for this ad (dynamic creative or not synced yet — press Sync).</p>}
          <div className="flex items-center gap-2 flex-wrap">
            {ad.callToAction && <span className="rounded-md bg-primary text-primary-foreground px-3 py-1 text-[11px] font-semibold">{label(ad.callToAction)}</span>}
            {ad.linkUrl && <a href={ad.linkUrl} target="_blank" rel="noreferrer" className="text-[11px] text-info hover:underline truncate max-w-[340px] inline-flex items-center gap-1"><Link2 className="h-3 w-3 shrink-0" />{ad.linkUrl.replace(/^https?:\/\//, '')}</a>}
          </div>
          <div className="flex items-center gap-2 flex-wrap pt-1">
            {ad.previewUrl && <LinkBtn href={ad.previewUrl} icon={<ExternalLink className="h-3 w-3" />}>Preview on Meta</LinkBtn>}
            {ad.postId && <LinkBtn href={`https://www.facebook.com/${ad.postId}`} icon={<Facebook className="h-3 w-3" />}>Facebook post</LinkBtn>}
            {ad.instagramUrl && <LinkBtn href={ad.instagramUrl} icon={<Instagram className="h-3 w-3" />}>Instagram post</LinkBtn>}
          </div>
        </div>
      </div>
    </div>
  )
}

function LinkBtn({ href, icon, children }: { href: string; icon: React.ReactNode; children: React.ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] hover:bg-muted">{icon}{children}</a>
}

// ── enquiries ─────────────────────────────────────────────────────────────────────────────────────

function EnquiryList({ list, showAdset, showAd, links }: { list: Enquiry[]; showAdset?: boolean; showAd?: boolean; links?: EnquiryLinks }) {
  const [all, setAll] = useState(false)
  const [chat, setChat] = useState<EnquiryLead | null>(null)
  // A lead opens its conversations; a PDF request that isn't a lead yet has none, so it opens the request
  const openerOf = (e: Enquiry): (() => void) | undefined => {
    const { leadId } = e
    if (leadId) return () => setChat({ leadId, name: e.name, via: `${SOURCE_LABEL[e.source] ?? label(e.source)} · ${formatDate(e.createdAt)}` })
    const openRequest = links?.onOpenLeadMagnet
    return e.source === 'LEAD_MAGNET' && openRequest ? () => openRequest(e.id) : undefined
  }
  const shown = all ? list : list.slice(0, 15)
  return (
    <div className="border rounded-xl bg-card overflow-hidden">
      <div className="px-4 py-3 border-b flex items-center justify-between gap-2">
        <span className="text-sm font-semibold inline-flex items-center gap-1.5"><Users className="h-3.5 w-3.5" /> Enquiries <span className="text-xs text-muted-foreground font-normal">({list.length})</span></span>
        <span className="text-[11px] text-muted-foreground">matched by the ad&apos;s UTM parameters / IDs{list.some(e => e.source === 'LEAD_MAGNET') && ` · ${list.filter(e => e.source === 'LEAD_MAGNET').length} lead magnet`}</span>
      </div>
      {list.length === 0 ? (
        <p className="text-xs text-muted-foreground px-4 py-6 text-center">No ERP enquiry traced to this {showAdset ? 'campaign' : showAd ? 'ad set' : 'ad'} in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-muted-foreground border-b bg-muted/30">
                <th className="text-left font-medium py-2 px-4">Date</th>
                <th className="text-left font-medium px-2">Guest</th>
                <th className="text-left font-medium px-2">Came in via</th>
                {(showAdset || showAd) && <th className="text-left font-medium px-2">Ad</th>}
                <th className="text-left font-medium px-2">Stage</th>
                <th className="text-right font-medium px-4">Won</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {shown.map(e => {
                const open = openerOf(e)
                return (
                <tr key={e.id} onClick={open} className={open && 'cursor-pointer hover:bg-muted/40'}>
                  <td className="py-2 px-4 whitespace-nowrap text-muted-foreground">{formatDate(e.createdAt)}</td>
                  <td className="px-2 font-medium">{open
                    ? <button type="button" onClick={ev => { ev.stopPropagation(); open() }} title={e.leadId ? 'Open chat' : 'Open lead magnet request'} className="inline-flex items-center gap-1.5 text-left hover:underline">{e.name ?? '—'}{e.leadId && <MessageCircle className="h-3 w-3 shrink-0 text-muted-foreground" />}</button>
                    : e.name ?? '—'}</td>
                  <td className="px-2">{SOURCE_LABEL[e.source] ?? label(e.source)}{e.utmSource && <span className="text-muted-foreground"> · {e.utmSource}</span>}</td>
                  {(showAdset || showAd) && <td className="px-2 text-muted-foreground">{e.adId ? 'matched' : e.adsetId ? 'ad set only' : 'campaign only'}</td>}
                  <td className="px-2">{e.source === 'LEAD_MAGNET' && !e.leadId ? <span className="text-muted-foreground">Subscriber, not a lead yet</span> : <StagePill stage={e.stage} ac={e.ac} won={e.won} />}</td>
                  <td className="text-right px-4 tabular-nums">{e.won ? <strong className="text-success">{usd(e.wonUsd)}</strong> : '—'}</td>
                </tr>
                )
              })}
            </tbody>
          </table>
          {list.length > 15 && (
            <button onClick={() => setAll(a => !a)} className="w-full py-2 text-[11px] text-info hover:bg-muted/40 border-t">{all ? 'Show less' : `Show all ${list.length}`}</button>
          )}
        </div>
      )}
      <EnquiryChatDialog enquiry={chat} onClose={() => setChat(null)} onOpenConversation={links?.onOpenConversation} onOpenLead={links?.onOpenLead} />
    </div>
  )
}

// ── pills ─────────────────────────────────────────────────────────────────────────────────────────

function Pill({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap ${tone}`}>{children}</span>
}

function StatusPill({ status }: { status: string | null | undefined }) {
  const on = isOn(status)
  return (
    <Pill tone={on ? 'bg-success/15 text-success' : status === 'WITH_ISSUES' ? 'bg-destructive/15 text-destructive' : 'bg-muted text-muted-foreground'}>
      <span className={`h-1.5 w-1.5 rounded-full ${on ? 'bg-success' : 'bg-muted-foreground/50'}`} />
      {on ? 'Active' : status ? label(status.replace(/^(CAMPAIGN|ADSET)_/, '')) : 'Unknown'}
    </Pill>
  )
}

function StagePill({ stage, ac, won }: { stage: string | null; ac: boolean; won: boolean }) {
  if (!stage) return <span className="text-muted-foreground">No deal</span>
  const tone = won ? 'bg-success/15 text-success' : stage === 'CLOSED_LOST' ? 'bg-destructive/10 text-destructive' : ac ? 'bg-info/15 text-info' : 'bg-muted text-muted-foreground'
  return <Pill tone={tone}>{STAGE_LABEL[stage] ?? stage}</Pill>
}
