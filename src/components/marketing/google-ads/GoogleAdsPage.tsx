'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, RefreshCw, Search, ChevronDown, ChevronRight, Film } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDate, formatMoney } from '@/lib/format'
import { PageHeader } from '@/components/marketing/shared/MarketingUI'
import GoogleCampaignPage from './GoogleCampaignPage'
import {
  CHANNEL_LABEL, BRAND_TONE, GREY, TAG, Tag, StatusTag, isEnabled, int, pct, costPer, rangeSince,
  RANGE_LABEL, type Range, type GoogleTotals,
} from './googleAdsShared'

// Marketing › Google Ads — every campaign of the connected Google Ads account(s), Enabled and Paused
// in their own sections, tagged by status / brand / funnel / campaign type, with impressions, clicks,
// conversions and cost over the picked period. Click a campaign → its ad groups and ads.
// Data: GoogleAdsCampaign + GoogleAdsDailyStat, synced by src/lib/google-ads-insights.ts.

interface Item {
  id: string; name: string; customerId: string; accountName: string | null; currency: string
  status: string | null; servingStatus: string | null; primaryStatus: string | null
  channelType: string | null; channelSubType: string | null; biddingStrategy: string | null
  budgetAmount: number | null; budgetPeriod: string | null
  brand: string | null; funnel: string | null; groups: number
  totals: GoogleTotals
}
interface ListResponse {
  lastSyncedAt: string | null; currency: string; mixedCurrency: boolean; usdPerUnit: number | null
  accounts: { customerId: string; name: string | null; currency: string | null; brand: string | null }[]
  campaigns: Item[]
}

type View = 'results' | 'video'

export default function GoogleAdsPage() {
  const [range, setRange] = useState<Range>('30')
  const [data, setData] = useState<ListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [q, setQ] = useState('')
  const [brand, setBrand] = useState('all')
  const [account, setAccount] = useState('all')
  const [type, setType] = useState('all')
  const [onlyWithData, setOnlyWithData] = useState(false)
  const [pausedOpen, setPausedOpen] = useState(true)
  const [openId, setOpenId] = useState<string | null>(null)
  const [view, setView] = useState<View>('results')

  const load = useCallback(async () => {
    setLoading(true)
    const since = rangeSince(range)
    const res = await fetch(`/api/marketing/google-ads/list${since ? `?since=${since}` : ''}`)
    if (res.ok) setData(await res.json())
    else toast.error('Could not load Google Ads campaigns')
    setLoading(false)
  }, [range])
  useEffect(() => { load() }, [load])

  const syncAll = async () => {
    setSyncing(true)
    const res = await fetch('/api/marketing/google-ads/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ days: 30 }) })
    const body = await res.json().catch(() => ({}))
    if (res.ok) {
      const failed = (body.perAccount ?? []).filter((a: { error?: string }) => a.error)
      if (failed.length) toast.warning(`Synced with errors — ${failed.map((a: { customerId: string; error: string }) => `${a.customerId}: ${a.error}`).join(' · ')}`)
      else toast.success(`Synced from Google Ads — ${int(body.rows ?? 0)} daily rows (last 30 days)`)
    } else toast.error(body.error ?? 'Sync failed')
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
      && (account === 'all' || c.customerId === account)
      && (type === 'all' || c.channelType === type)
      && (!onlyWithData || c.totals.impressions > 0 || c.totals.cost > 0))
  }, [data, q, brand, account, type, onlyWithData])

  const sortRows = (rows: Item[]) => [...rows].sort((a, b) => b.totals.cost - a.totals.cost || b.totals.clicks - a.totals.clicks || a.name.localeCompare(b.name))
  const enabled = sortRows(filtered.filter(c => isEnabled(c.status)))
  const paused = sortRows(filtered.filter(c => !isEnabled(c.status)))

  const brands = [...new Set((data?.campaigns ?? []).map(c => c.brand).filter(Boolean))] as string[]
  const types = [...new Set((data?.campaigns ?? []).map(c => c.channelType).filter(Boolean))] as string[]

  // Period totals of what's on screen
  const sum = useMemo(() => {
    const t = { impressions: 0, clicks: 0, cost: 0, conversions: 0, conversionsValue: 0 }
    for (const c of filtered) { t.impressions += c.totals.impressions; t.clicks += c.totals.clicks; t.cost += c.totals.cost; t.conversions += c.totals.conversions; t.conversionsValue += c.totals.conversionsValue }
    return t
  }, [filtered])

  if (openId) return <GoogleCampaignPage id={openId} onBack={() => { setOpenId(null); load() }} />

  return (
    <div className="p-4 md:p-6 space-y-5">
      <PageHeader
        eyebrow="MARKETING · MEASURE"
        title="Google Ads"
        subtitle={`Every campaign in the connected Google Ads accounts. Open one for its ad groups and ads.${data?.lastSyncedAt ? ` Last synced ${formatDate(data.lastSyncedAt)} ${new Date(data.lastSyncedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.` : ''}`}
        action={
          <Button size="sm" onClick={syncAll} disabled={syncing}>
            {syncing ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />} Sync from Google
          </Button>
        }
      />

      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search campaign name or ID…" className="pl-8 h-9" />
        </div>
        <Select value={range} onValueChange={v => setRange(v as Range)}>
          <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(RANGE_LABEL) as Range[]).map(r => <SelectItem key={r} value={r}>{RANGE_LABEL[r]}</SelectItem>)}</SelectContent>
        </Select>
        {(data?.accounts.length ?? 0) > 1 && (
          <Select value={account} onValueChange={setAccount}>
            <SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All accounts</SelectItem>
              {data!.accounts.map(a => <SelectItem key={a.customerId} value={a.customerId}>{a.name ?? a.customerId}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Select value={brand} onValueChange={setBrand}>
          <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All brands</SelectItem>
            {brands.sort().map(b => <SelectItem key={b} value={b}>{b}</SelectItem>)}
            <SelectItem value="none">No brand</SelectItem>
          </SelectContent>
        </Select>
        <Select value={type} onValueChange={setType}>
          <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All campaign types</SelectItem>
            {types.sort().map(t => <SelectItem key={t} value={t}>{CHANNEL_LABEL[t] ?? t}</SelectItem>)}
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

      {data?.mixedCurrency && (
        <p className="text-xs text-warning">The connected accounts use different currencies — totals below add them up as {currency}; each campaign row is in its own account&apos;s currency.</p>
      )}

      {loading && !data ? (
        <div className="py-16 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : (data?.campaigns.length ?? 0) === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-16">No Google Ads campaigns yet — set the Google Ads credentials and customer IDs in Super Admin › Secrets › Google Ads, then press Sync from Google.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Kpi label="Spend" value={money(sum.cost)} />
            <Kpi label="Impressions" value={int(sum.impressions)} />
            <Kpi label="Clicks" value={int(sum.clicks)} sub={`CTR ${pct(sum.clicks, sum.impressions)} · CPC ${costPer(sum.cost, sum.clicks, money)}`} />
            <Kpi label="Conversions" value={int(sum.conversions)} sub={`${costPer(sum.cost, sum.conversions, money)} / conv.`} />
            <Kpi label="Conv. value" value={money(sum.conversionsValue)} sub={sum.cost > 0 ? `ROAS ${(sum.conversionsValue / sum.cost).toFixed(2)}×` : undefined} />
          </div>
          <Section title="Enabled" count={enabled.length} tone="success" open>
            <CampaignTable rows={enabled} onOpen={setOpenId} view={view} />
          </Section>
          <Section title="Paused" count={paused.length} tone="muted" open={pausedOpen} onToggle={() => setPausedOpen(o => !o)}>
            <CampaignTable rows={paused} onOpen={setOpenId} view={view} grey />
          </Section>
        </>
      )}
    </div>
  )
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="border rounded-xl bg-card p-3">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="text-lg font-bold tabular-nums leading-tight mt-0.5">{value}</p>
      {sub && <p className="text-[10px] text-muted-foreground mt-0.5">{sub}</p>}
    </div>
  )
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
  return (
    <>
      <StatusTag status={c.status} primaryStatus={c.primaryStatus} grey={grey} />
      {c.brand && <Tag tone={BRAND_TONE[c.brand] ?? 'bg-info/15 text-info'} grey={grey}>{c.brand}</Tag>}
      {c.funnel && <Tag tone="bg-primary/10 text-primary" grey={grey}>{c.funnel}</Tag>}
      {c.channelType && (
        <Tag tone="bg-info/10 text-info" grey={grey}>
          {c.channelType === 'VIDEO' && <Film className="h-2.5 w-2.5" />}{CHANNEL_LABEL[c.channelType] ?? c.channelType.toLowerCase()}
        </Tag>
      )}
      {c.accountName && <span className="text-[10px] text-muted-foreground truncate max-w-[180px]">{c.accountName}</span>}
    </>
  )
}

function CampaignTable({ rows, onOpen, view, grey }: { rows: Item[]; onOpen: (id: string) => void; view: View; grey?: boolean }) {
  if (rows.length === 0) return <p className="text-xs text-muted-foreground px-4 py-6 text-center">No campaigns here.</p>
  const sub = (v: string) => <span className="block text-[10px] text-muted-foreground">{v}</span>
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-muted-foreground border-b">
            <th className="text-left font-medium py-2 px-4">Campaign</th>
            <th className="text-right font-medium px-2">Impressions</th>
            {view === 'results' ? (
              <>
                <th className="text-right font-medium px-2">Clicks</th>
                <th className="text-right font-medium px-2">Avg. CPC</th>
                <th className="text-right font-medium px-2">Conversions</th>
                <th className="text-right font-medium px-2">Conv. value</th>
              </>
            ) : (
              <>
                <th className="text-right font-medium px-2">Views</th>
                <th className="text-right font-medium px-2">Watched 25%</th>
                <th className="text-right font-medium px-2">Watched 50%</th>
                <th className="text-right font-medium px-2">Watched 100%</th>
              </>
            )}
            <th className="text-right font-medium px-2">Budget</th>
            <th className="text-right font-medium px-4">Spend</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map(c => {
            const t = c.totals
            const money = (v: number) => formatMoney(v, { currency: c.currency, decimals: c.currency === 'IDR' ? 0 : 2 })
            const none = t.impressions === 0 && t.cost === 0
            const budget = c.budgetAmount ? `${money(c.budgetAmount)}${c.budgetPeriod === 'DAILY' ? ' / day' : ' total'}` : '—'
            return (
              <tr key={c.id} onClick={() => onOpen(c.id)} className={`cursor-pointer hover:bg-muted/50 ${grey ? 'text-muted-foreground' : ''}`}>
                <td className="py-2.5 px-4">
                  <p className={`font-medium truncate max-w-[420px] ${grey ? '' : 'text-foreground'}`}>{c.name}</p>
                  <div className="flex items-center gap-1 flex-wrap mt-1"><CampaignTags c={c} grey={grey} /></div>
                </td>
                {none ? (
                  <td colSpan={5} className="text-right px-4 text-[11px] text-muted-foreground italic">No delivery in this period</td>
                ) : (
                  <>
                    <td className="text-right px-2 tabular-nums">{int(t.impressions)}{sub(`CPM ${costPer(t.cost * 1000, t.impressions, money)}`)}</td>
                    {view === 'results' ? (
                      <>
                        <td className="text-right px-2 tabular-nums">{int(t.clicks)}{sub(`CTR ${pct(t.clicks, t.impressions)}`)}</td>
                        <td className="text-right px-2 tabular-nums">{costPer(t.cost, t.clicks, money)}</td>
                        <td className="text-right px-2 tabular-nums font-semibold">{int(t.conversions)}{sub(`${costPer(t.cost, t.conversions, money)} / conv.`)}</td>
                        <td className="text-right px-2 tabular-nums">{money(t.conversionsValue)}{t.cost > 0 && t.conversionsValue > 0 && sub(`ROAS ${(t.conversionsValue / t.cost).toFixed(2)}×`)}</td>
                      </>
                    ) : (
                      <>
                        <td className="text-right px-2 tabular-nums font-semibold">{int(t.videoViews)}{sub(`${pct(t.videoViews, t.impressions)} view rate`)}</td>
                        <td className="text-right px-2 tabular-nums">{int(t.p25)}{sub(pct(t.p25, t.impressions))}</td>
                        <td className="text-right px-2 tabular-nums">{int(t.p50)}{sub(pct(t.p50, t.impressions))}</td>
                        <td className="text-right px-2 tabular-nums">{int(t.p100)}{sub(pct(t.p100, t.impressions))}</td>
                      </>
                    )}
                  </>
                )}
                <td className="text-right px-2 tabular-nums text-muted-foreground">{budget}</td>
                <td className="text-right px-4 tabular-nums">{money(t.cost)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
