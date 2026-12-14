'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, RefreshCw, Search, Film, Play, Eye, Clock, Wallet, ChevronDown, ChevronRight, Link2, MousePointerClick, FileText, UserPlus, MessageCircle, Inbox, MessagesSquare, Trophy } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDate, formatMoney } from '@/lib/format'
import { PageHeader, KpiCard } from '@/components/marketing/shared/MarketingUI'
import { formatWatch, costPer, ctr, type Totals } from '@/components/marketing/campaign/MetaAdsVideoStats'
import MetaCampaignPage from './MetaCampaignPage'

// Marketing › Meta Ads — every campaign of the connected Meta ad account(s), Active and Paused in
// their own sections (Paused greyed out), tagged by status / brand / funnel / objective / video, with
// plays, ThruPlays, watch time and spend over the picked period. Click a campaign → per-ad video
// detail. Data: MetaCampaign + MetaAdDailyStat, synced by src/lib/meta-ads-insights.ts.

interface Item {
  id: string; name: string; status: string | null; effectiveStatus: string | null; objective: string | null
  createdTime: string | null; startTime: string | null; stopTime: string | null; dailyBudget: number | null; lifetimeBudget: number | null
  brand: string | null; funnel: string | null; ads: number; videoAds: number
  erpCampaign: { id: string; name: string } | null
  totals: Totals
  /** ERP funnel of the enquiries traced to this campaign */
  erp: { enquiries: number; ac: number; won: number; revenueUsd: number }
}
interface ListResponse { lastSyncedAt: string | null; currency: string | null; usdPerUnit: number | null; campaigns: Item[] }

type Range = '7' | '30' | '90' | 'all'
type View = 'results' | 'video'
const RANGE_LABEL: Record<Range, string> = { '7': 'Last 7 days', '30': 'Last 30 days', '90': 'Last 90 days', all: 'All synced data' }

const int = (v: number) => Math.round(v).toLocaleString('en-US')
const isActive = (c: Item) => (c.effectiveStatus ?? c.status) === 'ACTIVE'

const OBJECTIVE_LABEL: Record<string, string> = {
  OUTCOME_AWARENESS: 'Awareness', OUTCOME_TRAFFIC: 'Traffic', OUTCOME_ENGAGEMENT: 'Engagement', OUTCOME_LEADS: 'Leads',
  OUTCOME_SALES: 'Sales', OUTCOME_APP_PROMOTION: 'App promotion', LINK_CLICKS: 'Traffic', VIDEO_VIEWS: 'Video views',
  REACH: 'Reach', BRAND_AWARENESS: 'Awareness', CONVERSIONS: 'Conversions', LEAD_GENERATION: 'Leads', POST_ENGAGEMENT: 'Engagement', MESSAGES: 'Messages',
}
const STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Active', PAUSED: 'Paused', CAMPAIGN_PAUSED: 'Paused', ADSET_PAUSED: 'Paused', ARCHIVED: 'Archived',
  IN_PROCESS: 'In review', WITH_ISSUES: 'With issues', DELETED: 'Deleted',
}

// Tag colours (theme tokens). Paused rows render every tag grey instead.
const TAG = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap'
const BRAND_TONE: Record<string, string> = {
  Samara: 'bg-info/15 text-info', Otium: 'bg-warning/15 text-warning', Mischief: 'bg-purple-100 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300', Siloina: 'bg-success/15 text-success',
}
const GREY = 'bg-muted text-muted-foreground'

function Tag({ children, tone, grey }: { children: React.ReactNode; tone: string; grey?: boolean }) {
  return <span className={`${TAG} ${grey ? GREY : tone}`}>{children}</span>
}

function rangeSince(r: Range) {
  if (r === 'all') return null
  return new Date(Date.now() - (Number(r) - 1) * 86_400_000).toISOString().slice(0, 10)
}

export default function MetaAdsPage() {
  const [range, setRange] = useState<Range>('30')
  const [data, setData] = useState<ListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [q, setQ] = useState('')
  const [brand, setBrand] = useState('all')
  const [onlyWithData, setOnlyWithData] = useState(false)
  const [pausedOpen, setPausedOpen] = useState(true)
  const [openId, setOpenId] = useState<string | null>(null)
  const [view, setView] = useState<View>('results')

  const load = useCallback(async () => {
    setLoading(true)
    const since = rangeSince(range)
    const res = await fetch(`/api/marketing/meta-ads/list${since ? `?since=${since}` : ''}`)
    if (res.ok) setData(await res.json())
    else toast.error('Could not load Meta campaigns')
    setLoading(false)
  }, [range])
  useEffect(() => { load() }, [load])

  const syncAll = async () => {
    setSyncing(true)
    const res = await fetch('/api/marketing/meta-ads/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ days: 7 }) })
    const body = await res.json().catch(() => ({}))
    if (res.ok) toast.success(`Synced from Meta — ${body.rows} ad×day rows (last 7 days)`)
    else toast.error(body.error ?? 'Sync failed')
    setSyncing(false)
    load()
  }



  const currency = data?.currency ?? 'IDR'
  const money = (v: number) => formatMoney(v, { currency, decimals: currency === 'IDR' ? 0 : 2 })

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    return (data?.campaigns ?? []).filter(c =>
      (!s || c.name.toLowerCase().includes(s) || c.id.includes(s))
      && (brand === 'all' || (brand === 'none' ? !c.brand : c.brand === brand))
      && (!onlyWithData || c.totals.impressions > 0))
  }, [data, q, brand, onlyWithData])

  const sortRows = (rows: Item[]) => [...rows].sort((a, b) => b.totals.spend - a.totals.spend || b.totals.plays - a.totals.plays || (b.createdTime ?? '').localeCompare(a.createdTime ?? ''))
  const active = sortRows(filtered.filter(isActive))
  const paused = sortRows(filtered.filter(c => !isActive(c)))

  const SUM_KEYS = ['plays', 'thruplays', 'p100', 'watchSec', 'spend', 'impressions', 'clicks', 'linkClicks', 'landingPageViews', 'leads', 'registrations', 'messagingStarted', 'postEngagement'] as const
  const sum = filtered.reduce((t, c) => {
    for (const k of SUM_KEYS) t[k] += c.totals[k]
    return t
  }, Object.fromEntries(SUM_KEYS.map(k => [k, 0])) as Record<typeof SUM_KEYS[number], number>)
  const fsum = filtered.reduce((t, c) => ({ enquiries: t.enquiries + c.erp.enquiries, ac: t.ac + c.erp.ac, won: t.won + c.erp.won, revenueUsd: t.revenueUsd + c.erp.revenueUsd }), { enquiries: 0, ac: 0, won: 0, revenueUsd: 0 })
  const spendUsd = data?.usdPerUnit ? sum.spend * data.usdPerUnit : null

  const brands = [...new Set((data?.campaigns ?? []).map(c => c.brand).filter(Boolean))] as string[]

  if (openId) return <MetaCampaignPage id={openId} onBack={() => { setOpenId(null); load() }} />

  return (
    <div className="p-4 md:p-6 space-y-5">
      <PageHeader
        eyebrow="MARKETING · MEASURE"
        title="Meta Ads"
        subtitle={`Every campaign in the connected Meta ad account — clicks, landing page views, leads, messages, video plays and spend.${data?.lastSyncedAt ? ` Last synced ${formatDate(data.lastSyncedAt)} ${new Date(data.lastSyncedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.` : ''}`}
        action={
          <Button size="sm" onClick={syncAll} disabled={syncing}>
            {syncing ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />} Sync from Meta
          </Button>
        }
      />

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <KpiCard icon={Wallet} label="Spend" value={money(sum.spend)} sub={RANGE_LABEL[range]} />
        <KpiCard icon={MousePointerClick} label="Link clicks" value={int(sum.linkClicks)} sub={`CTR ${ctr(sum)} · CPC ${costPer(sum.spend, sum.linkClicks, money)}`} />
        <KpiCard icon={FileText} label="Landing page views" value={int(sum.landingPageViews)} sub={`${costPer(sum.spend, sum.landingPageViews, money)} each`} />
        <KpiCard icon={Inbox} label="ERP enquiries" value={int(fsum.enquiries)} sub={`${costPer(sum.spend, fsum.enquiries, money)} each`} />
        <KpiCard icon={MessagesSquare} label="Active communication" value={int(fsum.ac)} sub={fsum.enquiries ? `${((fsum.ac / fsum.enquiries) * 100).toFixed(0)}% of enquiries` : undefined} />
        <KpiCard icon={Trophy} label="Booking won" value={int(fsum.won)} sub={`${formatMoney(fsum.revenueUsd, { currency: 'USD', decimals: 0 })}${spendUsd ? ` · ROAS ${(fsum.revenueUsd / spendUsd).toFixed(1)}×` : ''}`} />
      </div>
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 -mt-2">
        <KpiCard icon={Eye} label="Impressions" value={int(sum.impressions)} sub={`CPM ${costPer(sum.spend * 1000, sum.impressions, money)}`} />
        <KpiCard icon={UserPlus} label="Meta leads" value={int(sum.leads)} sub={`${costPer(sum.spend, sum.leads, money)} / lead`} />
        <KpiCard icon={MessageCircle} label="Messaging started" value={int(sum.messagingStarted)} sub={`${int(sum.registrations)} registrations`} />
        <KpiCard icon={Play} label="Video plays" value={int(sum.plays)} sub={sum.impressions ? `${((sum.plays / sum.impressions) * 100).toFixed(1)}% of impressions` : undefined} />
        <KpiCard icon={Film} label="ThruPlays" value={int(sum.thruplays)} sub={sum.plays ? `${((sum.thruplays / sum.plays) * 100).toFixed(1)}% of plays · ${costPer(sum.spend, sum.thruplays, money)} each` : undefined} />
        <KpiCard icon={Clock} label="Total watch time" value={formatWatch(sum.watchSec)} sub={`avg ${formatWatch(sum.plays ? sum.watchSec / sum.plays : 0)} / play · estimate`} />
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search campaign name or ID…" className="pl-8 h-9" />
        </div>
        <Select value={range} onValueChange={v => setRange(v as Range)}>
          <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(RANGE_LABEL) as Range[]).map(r => <SelectItem key={r} value={r}>{RANGE_LABEL[r]}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={brand} onValueChange={setBrand}>
          <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All brands</SelectItem>
            {brands.sort().map(b => <SelectItem key={b} value={b}>{b}</SelectItem>)}
            <SelectItem value="none">No brand in name</SelectItem>
          </SelectContent>
        </Select>
        <div className="inline-flex rounded-md border p-0.5 text-xs">
          {(['results', 'video'] as const).map(v => (
            <button key={v} onClick={() => setView(v)} className={`px-3 py-1.5 rounded ${view === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
              {v === 'results' ? 'Results' : 'Video'}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
          <input type="checkbox" checked={onlyWithData} onChange={e => setOnlyWithData(e.target.checked)} className="accent-primary" />
          Only campaigns that ran in this period
        </label>
      </div>

      {loading && !data ? (
        <div className="py-16 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : (data?.campaigns.length ?? 0) === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-16">No Meta campaigns yet — set the Meta Ads token and ad account IDs in Super Admin › Secrets, then press Sync from Meta.</p>
      ) : (
        <>
          <Section title="Active" count={active.length} tone="success" open>
            <CampaignTable rows={active} money={money} onOpen={setOpenId} view={view} />
          </Section>
          <Section title="Paused" count={paused.length} tone="muted" open={pausedOpen} onToggle={() => setPausedOpen(o => !o)}>
            <CampaignTable rows={paused} money={money} onOpen={setOpenId} view={view} grey />
          </Section>
        </>
      )}

    </div>
  )
}

function budgetText(c: Item, money: (v: number) => string) {
  if (c.dailyBudget) return `${money(c.dailyBudget)} / day`
  if (c.lifetimeBudget) return `${money(c.lifetimeBudget)} lifetime`
  return null
}

function Section({ title, count, tone, open, onToggle, children }: {
  title: string; count: number; tone: 'success' | 'muted'; open: boolean; onToggle?: () => void; children: React.ReactNode
}) {
  return (
    <div className={`border rounded-xl overflow-hidden ${tone === 'muted' ? 'bg-muted/30' : 'bg-card'}`}>
      <button
        type="button" onClick={onToggle} disabled={!onToggle}
        className={`w-full flex items-center gap-2 px-4 py-3 text-left border-b ${onToggle ? 'hover:bg-muted/40' : 'cursor-default'}`}
      >
        {onToggle && (open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />)}
        <span className={`h-2.5 w-2.5 rounded-full ${tone === 'success' ? 'bg-success' : 'bg-muted-foreground/50'}`} />
        <h2 className={`font-semibold text-sm ${tone === 'muted' ? 'text-muted-foreground' : ''}`}>{title}</h2>
        <span className={`${TAG} ${tone === 'success' ? 'bg-success/15 text-success' : GREY}`}>{count}</span>
      </button>
      {open && children}
    </div>
  )
}

function CampaignTags({ c, grey }: { c: Item; grey?: boolean }) {
  const st = c.effectiveStatus ?? c.status ?? ''
  return (
    <>
      <Tag tone={st === 'ACTIVE' ? 'bg-success/15 text-success' : st === 'WITH_ISSUES' ? 'bg-destructive/15 text-destructive' : GREY} grey={grey}>
        {STATUS_LABEL[st] ?? st.toLowerCase()}
      </Tag>
      {c.brand && <Tag tone={BRAND_TONE[c.brand] ?? 'bg-info/15 text-info'} grey={grey}>{c.brand}</Tag>}
      {c.funnel && <Tag tone="bg-primary/10 text-primary" grey={grey}>{c.funnel}</Tag>}
      {c.objective && <Tag tone="bg-info/10 text-info" grey={grey}>{OBJECTIVE_LABEL[c.objective] ?? c.objective.replace(/^OUTCOME_/, '').toLowerCase()}</Tag>}
      {c.videoAds > 0 && <Tag tone="bg-destructive/10 text-destructive" grey={grey}><Film className="h-2.5 w-2.5" /> Video {c.videoAds}/{c.ads}</Tag>}
      {c.erpCampaign && <Tag tone="bg-success/10 text-success" grey={grey}><Link2 className="h-2.5 w-2.5" /> ERP</Tag>}
    </>
  )
}

function CampaignTable({ rows, money, onOpen, view, grey }: { rows: Item[]; money: (v: number) => string; onOpen: (id: string) => void; view: View; grey?: boolean }) {
  if (rows.length === 0) return <p className="text-xs text-muted-foreground px-4 py-6 text-center">No campaigns here.</p>
  const sub = (v: string) => <span className="block text-[10px] text-muted-foreground">{v}</span>
  const pctOf = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—')
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-muted-foreground border-b">
            <th className="text-left font-medium py-2 px-4">Campaign</th>
            <th className="text-right font-medium px-2">Impressions</th>
            {view === 'results' ? (
              <>
                <th className="text-right font-medium px-2">Link clicks</th>
                <th className="text-right font-medium px-2">Landing page views</th>
                <th className="text-right font-medium px-2">Meta leads</th>
                <th className="text-right font-medium px-2 text-success">Enquiries</th>
                <th className="text-right font-medium px-2 text-success">AC</th>
                <th className="text-right font-medium px-2 text-success">Won</th>
              </>
            ) : (
              <>
                <th className="text-right font-medium px-2">Video plays</th>
                <th className="text-right font-medium px-2">ThruPlays</th>
                <th className="text-right font-medium px-2">Watched 100%</th>
                <th className="text-right font-medium px-2">Avg watch</th>
                <th className="text-right font-medium px-2">Total watch</th>
              </>
            )}
            <th className="text-right font-medium px-4">Spend</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map(c => {
            const t = c.totals
            const none = t.impressions === 0
            return (
              <tr key={c.id} onClick={() => onOpen(c.id)} className={`cursor-pointer hover:bg-muted/50 ${grey ? 'text-muted-foreground' : ''}`}>
                <td className="py-2.5 px-4">
                  <p className={`font-medium truncate max-w-[420px] ${grey ? '' : 'text-foreground'}`}>{c.name}</p>
                  <div className="flex items-center gap-1 flex-wrap mt-1"><CampaignTags c={c} grey={grey} /></div>
                </td>
                {none ? (
                  <td colSpan={view === 'results' ? 8 : 7} className="text-right px-4 text-[11px] text-muted-foreground italic">No delivery in this period</td>
                ) : (
                  <>
                    <td className="text-right px-2 tabular-nums">{int(t.impressions)}{sub(`CPM ${costPer(t.spend * 1000, t.impressions, money)}`)}</td>
                    {view === 'results' ? (
                      <>
                        <td className="text-right px-2 tabular-nums">{int(t.linkClicks)}{sub(`CTR ${ctr(t)}`)}</td>
                        <td className="text-right px-2 tabular-nums">{int(t.landingPageViews)}{sub(`${costPer(t.spend, t.landingPageViews, money)} each`)}</td>
                        <td className="text-right px-2 tabular-nums">{int(t.leads)}{sub(`${costPer(t.spend, t.leads, money)} / lead`)}</td>
                        <td className="text-right px-2 tabular-nums font-semibold">{int(c.erp.enquiries)}{sub(`${costPer(t.spend, c.erp.enquiries, money)} each`)}</td>
                        <td className="text-right px-2 tabular-nums">{int(c.erp.ac)}</td>
                        <td className="text-right px-2 tabular-nums">{c.erp.won ? <span className="font-semibold text-success">{c.erp.won}</span> : '0'}{c.erp.revenueUsd > 0 && sub(formatMoney(c.erp.revenueUsd, { currency: 'USD', decimals: 0 }))}</td>
                      </>
                    ) : (
                      <>
                        <td className="text-right px-2 tabular-nums font-semibold">{int(t.plays)}</td>
                        <td className="text-right px-2 tabular-nums">{int(t.thruplays)}{sub(pctOf(t.thruplays, t.plays))}</td>
                        <td className="text-right px-2 tabular-nums">{int(t.p100)}{sub(pctOf(t.p100, t.plays))}</td>
                        <td className="text-right px-2 tabular-nums">{formatWatch(t.plays ? t.watchSec / t.plays : 0)}</td>
                        <td className="text-right px-2 tabular-nums">{formatWatch(t.watchSec)}</td>
                      </>
                    )}
                    <td className="text-right px-4 tabular-nums">{money(t.spend)}</td>
                  </>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
