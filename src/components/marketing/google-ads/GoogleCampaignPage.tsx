'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ChevronRight, ExternalLink, Folder, Loader2, RefreshCw, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDate, formatMoney } from '@/lib/format'
import {
  CHANNEL_LABEL, BRAND_TONE, Tag, StatusTag, isEnabled, int, pct, costPer, rangeSince, sumRows, emptyTotals,
  RANGE_LABEL, type Range, type GoogleTotals,
} from './googleAdsShared'

// Marketing › Google Ads › one campaign — totals, a daily spend / clicks strip, its ad groups (or asset
// groups for Performance Max) and the ads of the picked group with their copy.
// Data: /api/marketing/google-ads/campaign/[id] (daily rows per level, aggregated here).

type Level = 'CAMPAIGN' | 'AD_GROUP' | 'ASSET_GROUP' | 'AD'
interface Row extends GoogleTotals { level: Level; nodeId: string; adGroupId: string | null; date: string }
interface Group { kind: 'AD_GROUP' | 'ASSET_GROUP'; id: string; name: string; status: string | null; type: string | null; cpcBid: number | null; finalUrl: string | null }
interface Ad {
  key: string; adId: string; adGroupId: string; name: string | null; type: string | null; status: string | null
  approvalStatus: string | null; headlines: string[]; descriptions: string[]; finalUrl: string | null
}
interface Data {
  campaign: {
    id: string; name: string; customerId: string; accountName: string | null; status: string | null; primaryStatus: string | null
    channelType: string | null; channelSubType: string | null; biddingStrategy: string | null
    budgetAmount: number | null; budgetPeriod: string | null; brand: string | null; funnel: string | null
  }
  groups: Group[]; ads: Ad[]; rows: Row[]
  currency: string; usdPerUnit: number | null; lastSyncedAt: string | null
}

const label = (s: string | null | undefined) => (s ?? '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase())
const AD_TYPE_LABEL: Record<string, string> = {
  RESPONSIVE_SEARCH_AD: 'Responsive search', RESPONSIVE_DISPLAY_AD: 'Responsive display', VIDEO_RESPONSIVE_AD: 'Video responsive',
  VIDEO_AD: 'Video', EXPANDED_TEXT_AD: 'Expanded text', IMAGE_AD: 'Image', DEMAND_GEN_MULTI_ASSET_AD: 'Demand Gen multi-asset',
  DEMAND_GEN_VIDEO_RESPONSIVE_AD: 'Demand Gen video', DEMAND_GEN_CAROUSEL_AD: 'Demand Gen carousel', CALL_AD: 'Call',
}
const APPROVAL_TONE: Record<string, string> = {
  APPROVED: 'bg-success/10 text-success', APPROVED_LIMITED: 'bg-warning/15 text-warning', AREA_OF_INTEREST_ONLY: 'bg-warning/15 text-warning', DISAPPROVED: 'bg-destructive/15 text-destructive',
}

export default function GoogleCampaignPage({ id, onBack }: { id: string; onBack: () => void }) {
  const [range, setRange] = useState<Range>('30')
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [groupId, setGroupId] = useState<string | null>(null)
  const [q, setQ] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    const since = rangeSince(range)
    const res = await fetch(`/api/marketing/google-ads/campaign/${id}${since ? `?since=${since}` : ''}`)
    if (res.ok) setData(await res.json())
    else toast.error('Could not load this campaign')
    setLoading(false)
  }, [id, range])
  useEffect(() => { load() }, [load])
  useEffect(() => { window.scrollTo({ top: 0 }) }, [id])

  const sync = async () => {
    setSyncing(true)
    const res = await fetch('/api/marketing/google-ads/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ campaignId: id }) })
    const body = await res.json().catch(() => ({}))
    if (res.ok) {
      if (body.warnings?.length) toast.warning(`Synced, with warnings: ${body.warnings.join(' · ')}`)
      else toast.success(`Synced from Google Ads — ${int(body.rows ?? 0)} daily rows`)
    } else toast.error(body.error ?? 'Sync failed')
    setSyncing(false)
    load()
  }

  const agg = useMemo(() => {
    if (!data) return null
    const by = (level: Level) => {
      const m = new Map<string, Row[]>()
      for (const r of data.rows) if (r.level === level) m.set(r.nodeId, [...(m.get(r.nodeId) ?? []), r])
      return new Map([...m].map(([k, v]) => [k, sumRows(v)]))
    }
    const campaignRows = data.rows.filter(r => r.level === 'CAMPAIGN')
    const totals = sumRows(campaignRows)
    const perDay = new Map<string, GoogleTotals>()
    for (const r of campaignRows) perDay.set(r.date, sumRows([perDay.get(r.date) ?? emptyTotals(), r]))
    const groupTotals = new Map<string, GoogleTotals>([...by('AD_GROUP'), ...[...by('ASSET_GROUP')].map(([k, v]) => [`asset:${k}`, v] as const)])
    const adTotals = by('AD')
    // Groups from the tree + any only seen in the stats (removed since)
    const groups = [...data.groups]
    const known = new Set(groups.map(g => (g.kind === 'ASSET_GROUP' ? `asset:${g.id}` : g.id)))
    for (const k of groupTotals.keys()) if (!known.has(k)) {
      const asset = k.startsWith('asset:')
      groups.push({ kind: asset ? 'ASSET_GROUP' : 'AD_GROUP', id: asset ? k.slice(6) : k, name: `${asset ? 'Asset group' : 'Ad group'} ${asset ? k.slice(6) : k} (removed)`, status: 'REMOVED', type: null, cpcBid: null, finalUrl: null })
    }
    const gKey = (g: Group) => (g.kind === 'ASSET_GROUP' ? `asset:${g.id}` : g.id)
    groups.sort((a, b) => Number(isEnabled(b.status)) - Number(isEnabled(a.status)) || (groupTotals.get(gKey(b))?.cost ?? 0) - (groupTotals.get(gKey(a))?.cost ?? 0))
    return { totals, daily: [...perDay.entries()].sort(([a], [b]) => a.localeCompare(b)), groupTotals, adTotals, groups, gKey }
  }, [data])

  if (loading && !data) return <div className="p-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
  if (!data || !agg) return <div className="p-6"><Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1.5" /> Back</Button></div>

  const c = data.campaign
  const money = (v: number) => formatMoney(v, { currency: data.currency, decimals: data.currency === 'IDR' ? 0 : 2 })
  const t = agg.totals
  const isVideo = c.channelType === 'VIDEO' || t.videoViews > 0
  const s = q.trim().toLowerCase()
  const ads = data.ads
    .filter(a => !groupId || a.adGroupId === groupId)
    .filter(a => !s || [a.name, ...a.headlines, ...a.descriptions].some(x => (x ?? '').toLowerCase().includes(s)))
    .sort((a, b) => Number(isEnabled(b.status)) - Number(isEnabled(a.status)) || (agg.adTotals.get(b.key)?.cost ?? 0) - (agg.adTotals.get(a.key)?.cost ?? 0))
  const groupName = (gid: string) => data.groups.find(g => g.kind === 'AD_GROUP' && g.id === gid)?.name ?? gid
  const selectedGroup = groupId ? data.groups.find(g => g.kind === 'AD_GROUP' && g.id === groupId) : null
  const maxDayCost = Math.max(0, ...agg.daily.map(([, d]) => d.cost))

  return (
    <div className="p-4 md:p-6 space-y-4">
      {/* breadcrumb */}
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground min-w-0">
        <button onClick={onBack} className="inline-flex items-center gap-1 hover:text-foreground shrink-0"><ArrowLeft className="h-3.5 w-3.5" /> Google Ads</button>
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
            <StatusTag status={c.status} primaryStatus={c.primaryStatus} />
            {c.brand && <Tag tone={BRAND_TONE[c.brand] ?? 'bg-info/10 text-info'}>{c.brand}</Tag>}
            {c.funnel && <Tag tone="bg-primary/10 text-primary">{c.funnel}</Tag>}
            {c.channelType && <Tag tone="bg-muted text-foreground">{CHANNEL_LABEL[c.channelType] ?? label(c.channelType)}</Tag>}
            {c.biddingStrategy && <Tag tone="bg-muted text-foreground">{label(c.biddingStrategy)}</Tag>}
            <span className="text-[11px] text-muted-foreground">
              ID {c.id}{c.accountName && <> · {c.accountName}</>}
              {c.budgetAmount ? <> · {money(c.budgetAmount)}{c.budgetPeriod === 'DAILY' ? ' / day' : ' total'}</> : null}
              {data.lastSyncedAt && <> · synced {formatDate(data.lastSyncedAt)}</>}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Select value={range} onValueChange={v => setRange(v as Range)}>
            <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(RANGE_LABEL) as Range[]).map(r => <SelectItem key={r} value={r}>{RANGE_LABEL[r]}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" onClick={sync} disabled={syncing}>
            {syncing ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />} Sync
          </Button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Kpi label="Spend" value={money(t.cost)} />
        <Kpi label="Impressions" value={int(t.impressions)} sub={`CPM ${costPer(t.cost * 1000, t.impressions, money)}`} />
        <Kpi label="Clicks" value={int(t.clicks)} sub={`CTR ${pct(t.clicks, t.impressions)}`} />
        <Kpi label="Avg. CPC" value={costPer(t.cost, t.clicks, money)} />
        <Kpi label="Conversions" value={int(t.conversions)} sub={`${costPer(t.cost, t.conversions, money)} / conv. · CVR ${pct(t.conversions, t.interactions || t.clicks)}`} />
        <Kpi label="Conv. value" value={money(t.conversionsValue)} sub={t.cost > 0 && t.conversionsValue > 0 ? `ROAS ${(t.conversionsValue / t.cost).toFixed(2)}×` : `All conv. ${int(t.allConversions)}`} />
        {isVideo && (
          <>
            <Kpi label="Video views" value={int(t.videoViews)} sub={`${pct(t.videoViews, t.impressions)} view rate · CPV ${costPer(t.cost, t.videoViews, money)}`} />
            <Kpi label="Watched 25%" value={int(t.p25)} sub={pct(t.p25, t.impressions)} />
            <Kpi label="Watched 50%" value={int(t.p50)} sub={pct(t.p50, t.impressions)} />
            <Kpi label="Watched 75%" value={int(t.p75)} sub={pct(t.p75, t.impressions)} />
            <Kpi label="Watched 100%" value={int(t.p100)} sub={pct(t.p100, t.impressions)} />
          </>
        )}
      </div>

      {/* daily strip */}
      {agg.daily.length > 0 && (
        <div className="border rounded-xl bg-card p-4">
          <p className="text-xs font-semibold mb-3">Daily spend <span className="font-normal text-muted-foreground">· hover a day for clicks and conversions</span></p>
          <div className="flex items-end gap-[2px] h-24">
            {agg.daily.map(([date, d]) => (
              <div key={date} className="flex-1 min-w-[3px] h-full flex items-end" title={`${formatDate(date)} — ${money(d.cost)} · ${int(d.clicks)} clicks · ${int(d.conversions)} conv.`}>
                <div className="w-full rounded-t bg-primary/70 hover:bg-primary" style={{ height: `${maxDayCost > 0 ? Math.max(2, (d.cost / maxDayCost) * 100) : 2}%` }} />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-muted-foreground mt-1">
            <span>{formatDate(agg.daily[0][0])}</span><span>{formatDate(agg.daily.at(-1)![0])}</span>
          </div>
        </div>
      )}

      {/* groups */}
      <div className="border rounded-xl bg-card overflow-hidden">
        <div className="px-4 py-3 border-b flex items-center justify-between gap-2">
          <h2 className="font-semibold text-sm">{c.channelType === 'PERFORMANCE_MAX' ? 'Asset groups' : 'Ad groups'} <span className="text-muted-foreground font-normal">({agg.groups.length})</span></h2>
          {groupId && <button onClick={() => setGroupId(null)} className="text-xs text-primary hover:underline">Show ads of every ad group</button>}
        </div>
        {agg.groups.length === 0 ? (
          <p className="text-xs text-muted-foreground px-4 py-6 text-center">No ad groups synced for this campaign yet — press Sync.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-muted-foreground border-b">
                  <th className="text-left font-medium py-2 px-4">Name</th>
                  <th className="text-right font-medium px-2">Impressions</th>
                  <th className="text-right font-medium px-2">Clicks</th>
                  <th className="text-right font-medium px-2">Avg. CPC</th>
                  <th className="text-right font-medium px-2">Conversions</th>
                  <th className="text-right font-medium px-4">Spend</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {agg.groups.map(g => {
                  const gt = agg.groupTotals.get(agg.gKey(g)) ?? emptyTotals()
                  const clickable = g.kind === 'AD_GROUP'
                  const on = groupId === g.id && clickable
                  return (
                    <tr key={agg.gKey(g)} onClick={clickable ? () => setGroupId(on ? null : g.id) : undefined}
                      className={`${clickable ? 'cursor-pointer hover:bg-muted/50' : ''} ${on ? 'bg-primary/5' : ''} ${isEnabled(g.status) ? '' : 'text-muted-foreground'}`}>
                      <td className="py-2.5 px-4">
                        <p className="font-medium truncate max-w-[380px]">{g.name}</p>
                        <div className="flex items-center gap-1 mt-1 flex-wrap">
                          <StatusTag status={g.status} />
                          {g.type && <Tag tone="bg-muted text-foreground">{label(g.type)}</Tag>}
                          {g.kind === 'ASSET_GROUP' && <Tag tone="bg-info/10 text-info">Asset group</Tag>}
                          {g.cpcBid ? <span className="text-[10px] text-muted-foreground">Max CPC {money(g.cpcBid)}</span> : null}
                        </div>
                      </td>
                      <td className="text-right px-2 tabular-nums">{int(gt.impressions)}</td>
                      <td className="text-right px-2 tabular-nums">{int(gt.clicks)}<span className="block text-[10px] text-muted-foreground">CTR {pct(gt.clicks, gt.impressions)}</span></td>
                      <td className="text-right px-2 tabular-nums">{costPer(gt.cost, gt.clicks, money)}</td>
                      <td className="text-right px-2 tabular-nums font-semibold">{int(gt.conversions)}<span className="block text-[10px] text-muted-foreground font-normal">{costPer(gt.cost, gt.conversions, money)} / conv.</span></td>
                      <td className="text-right px-4 tabular-nums">{money(gt.cost)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ads */}
      {(data.ads.length > 0 || c.channelType !== 'PERFORMANCE_MAX') && (
        <div className="border rounded-xl bg-card overflow-hidden">
          <div className="px-4 py-3 border-b flex items-center justify-between gap-2 flex-wrap">
            <h2 className="font-semibold text-sm">
              Ads {selectedGroup && <span className="font-normal text-muted-foreground">in {selectedGroup.name}</span>} <span className="text-muted-foreground font-normal">({ads.length})</span>
            </h2>
            <div className="relative w-64">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search headline or description…" className="pl-8 h-8 text-xs" />
            </div>
          </div>
          {ads.length === 0 ? (
            <p className="text-xs text-muted-foreground px-4 py-6 text-center">No ads here.</p>
          ) : (
            <div className="divide-y">
              {ads.map(a => {
                const at = agg.adTotals.get(a.key) ?? emptyTotals()
                return (
                  <div key={a.key} className={`px-4 py-3 grid gap-3 md:grid-cols-[1fr_auto] ${isEnabled(a.status) ? '' : 'opacity-60'}`}>
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <StatusTag status={a.status} />
                        {a.type && <Tag tone="bg-muted text-foreground">{AD_TYPE_LABEL[a.type] ?? label(a.type)}</Tag>}
                        {a.approvalStatus && a.approvalStatus !== 'APPROVED' && <Tag tone={APPROVAL_TONE[a.approvalStatus] ?? 'bg-muted text-foreground'}>{label(a.approvalStatus)}</Tag>}
                        {!groupId && <span className="text-[10px] text-muted-foreground truncate">{groupName(a.adGroupId)}</span>}
                        <span className="text-[10px] text-muted-foreground">ID {a.adId}</span>
                      </div>
                      {a.name && <p className="text-xs font-medium">{a.name}</p>}
                      {a.headlines.length > 0 && (
                        <p className="text-sm text-info leading-snug">{a.headlines.slice(0, 3).join(' | ')}{a.headlines.length > 3 && <span className="text-[10px] text-muted-foreground"> +{a.headlines.length - 3} more headlines</span>}</p>
                      )}
                      {a.descriptions.length > 0 && <p className="text-xs text-muted-foreground leading-snug">{a.descriptions.slice(0, 2).join(' ')}</p>}
                      {(a.headlines.length > 3 || a.descriptions.length > 2) && (
                        <details className="text-[11px]">
                          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Every headline and description</summary>
                          <ul className="mt-1 space-y-0.5 list-disc pl-4">
                            {a.headlines.map((h, i) => <li key={`h${i}`}>{h}</li>)}
                            {a.descriptions.map((d, i) => <li key={`d${i}`} className="text-muted-foreground">{d}</li>)}
                          </ul>
                        </details>
                      )}
                      {a.finalUrl && (
                        <a href={a.finalUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground truncate max-w-full">
                          <ExternalLink className="h-3 w-3 shrink-0" /> <span className="truncate">{a.finalUrl}</span>
                        </a>
                      )}
                    </div>
                    <div className="grid grid-cols-4 md:grid-cols-2 gap-x-4 gap-y-1 text-[11px] md:text-right md:min-w-[220px] tabular-nums">
                      <Stat k="Impr." v={int(at.impressions)} />
                      <Stat k="Clicks" v={`${int(at.clicks)} · ${pct(at.clicks, at.impressions)}`} />
                      <Stat k="Conv." v={int(at.conversions)} />
                      <Stat k="Spend" v={money(at.cost)} />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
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

function Stat({ k, v }: { k: string; v: string }) {
  return <div><span className="text-muted-foreground">{k}</span> <span className="font-medium text-foreground">{v}</span></div>
}
