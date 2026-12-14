'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, Link2, Unlink, RefreshCw, Play, Search, Film } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDate, formatMoney } from '@/lib/format'
import type { CampaignChannel } from './campaignTypes'

// Meta Ads channel ↔ a real Meta campaign: the link picker + its video stats (plays, ThruPlays, how far
// people watched, watch time, spend), pulled by src/lib/meta-ads-insights.ts into MetaAdDailyStat.

export interface Totals {
  impressions: number; spend: number; plays: number; thruplays: number
  p25: number; p50: number; p75: number; p95: number; p100: number; watchSec: number
  clicks: number; linkClicks: number; landingPageViews: number; leads: number; registrations: number
  messagingStarted: number; postEngagement: number; reactions: number; comments: number; saves: number; shares: number
}
interface AdRow extends Totals { adId: string; adName: string | null; adsetName: string | null; videoId: string | null; thumbnailUrl: string | null }
interface Stats {
  campaignId: string; campaignName: string | null; currency: string | null; lastSyncedAt: string | null
  firstDate: string | null; lastDate: string | null
  totals: Totals; ads: AdRow[]; daily: (Totals & { date: string })[]
}
interface MetaCampaignOption { id: string; name: string; status: string | null; objective: string | null; accountId: string; accountName: string | null; brandLabel: string }

const int = (v: number) => Math.round(v).toLocaleString('en-US')
const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—')
/** spend ÷ count, as money — "—" when nothing to divide by */
export const costPer = (spend: number, count: number, money: (v: number) => string) => (count > 0 ? money(spend / count) : '—')
export const ctr = (t: Pick<Totals, 'linkClicks' | 'impressions'>) => pct(t.linkClicks, t.impressions)

/** 75 → "1m 15s", 5400 → "1h 30m", 12.4 → "12s" */
export function formatWatch(sec: number): string {
  if (!sec || sec < 0) return '0s'
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1).replace(/\.0$/, '') : Math.round(sec)}s`
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.round(sec % 60)
  if (h > 0) return `${h.toLocaleString('en-US')}h ${m}m`
  return `${m}m ${String(s).padStart(2, '0')}s`
}

function useMetaStats(campaignId: string | null, range: Range) {
  const [stats, setStats] = useState<Stats | null>(null)
  const [loading, setLoading] = useState(false)
  const load = useCallback(async () => {
    if (!campaignId) { setStats(null); return }
    setLoading(true)
    const qs = new URLSearchParams({ campaignId })
    const days = RANGE_DAYS[range]
    if (days) qs.set('since', new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10))
    const res = await fetch(`/api/marketing/meta-ads/stats?${qs}`)
    if (res.ok) setStats(await res.json())
    setLoading(false)
  }, [campaignId, range])
  useEffect(() => { load() }, [load])
  return { stats, loading, reload: load }
}

type Range = 'all' | '7' | '30' | '90'
const RANGE_DAYS: Record<Range, number | null> = { all: null, '7': 7, '30': 30, '90': 90 }
const RANGE_LABEL: Record<Range, string> = { all: 'All time', '7': 'Last 7 days', '30': 'Last 30 days', '90': 'Last 90 days' }

async function syncCampaign(externalCampaignId: string) {
  const res = await fetch('/api/marketing/meta-ads/sync', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ externalCampaignId }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? 'Sync failed')
  return body as { rows: number; spendUpdated: number }
}

// ── Channel card block ──────────────────────────────────────────────────────────────────────────

export function MetaAdsChannelBlock({ channel, onUpdate, onSynced }: {
  channel: CampaignChannel
  onUpdate: (p: Record<string, unknown>) => Promise<void>
  /** after a sync — the parent re-fetches (actual spend may have changed) */
  onSynced: () => void
}) {
  const linkedId = channel.externalCampaignId
  const [picking, setPicking] = useState(false)
  const [options, setOptions] = useState<MetaCampaignOption[] | null>(null)
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const { stats, loading, reload } = useMetaStats(linkedId, 'all')

  const startPicking = async () => {
    setPicking(true)
    if (options) return
    const res = await fetch('/api/marketing/meta-ads/campaigns')
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(body.error ?? 'Could not load Meta campaigns'); setPicking(false); return }
    setConfigured(body.configured); setOptions(body.campaigns ?? []); setErrors(body.errors ?? [])
  }

  const link = async (c: MetaCampaignOption) => {
    setBusy(true)
    await onUpdate({ externalCampaignId: c.id, externalAccountId: c.accountId, externalCampaignName: c.name })
    setPicking(false)
    try {
      const r = await syncCampaign(c.id)
      toast.success(`Linked — ${r.rows} day×ad rows pulled from Meta`)
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Sync failed') }
    setBusy(false)
    reload(); onSynced()
  }

  const sync = async () => {
    if (!linkedId) return
    setBusy(true)
    try { await syncCampaign(linkedId); toast.success('Synced from Meta') }
    catch (err) { toast.error(err instanceof Error ? err.message : 'Sync failed') }
    setBusy(false)
    reload(); onSynced()
  }

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    return (options ?? []).filter(o => !s || o.name.toLowerCase().includes(s) || o.id.includes(s))
  }, [options, q])

  if (linkedId) {
    const t = stats?.totals
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs text-muted-foreground">Meta campaign</Label>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" disabled={busy} onClick={sync}>
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Sync
            </Button>
            <Button
              variant="ghost" size="sm" className="h-6 w-6 p-0 text-muted-foreground" title="Unlink"
              onClick={() => onUpdate({ externalCampaignId: null, externalAccountId: null })}
            ><Unlink className="h-3 w-3" /></Button>
          </div>
        </div>
        <div className="rounded-lg bg-muted/40 p-2.5 text-xs space-y-2">
          <div className="min-w-0">
            <p className="font-medium truncate">{channel.externalCampaignName ?? stats?.campaignName ?? linkedId}</p>
            <p className="text-muted-foreground text-[11px]">
              ID {linkedId}{stats?.lastSyncedAt && <> · synced {formatDate(stats.lastSyncedAt)}</>}
            </p>
          </div>
          {loading && !stats ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
          ) : t && t.impressions > 0 ? (
            <div className="grid grid-cols-3 gap-x-3 gap-y-1.5">
              <Mini label="Link clicks" value={int(t.linkClicks)} sub={ctr(t)} />
              <Mini label="Landing page views" value={int(t.landingPageViews)} />
              <Mini label="Leads" value={int(t.leads)} />
              <Mini label="Video plays" value={int(t.plays)} />
              <Mini label="ThruPlays" value={int(t.thruplays)} sub={pct(t.thruplays, t.plays)} />
              <Mini label="Total watch time" value={formatWatch(t.watchSec)} sub="est." />
            </div>
          ) : (
            <p className="text-muted-foreground">No delivery data yet — press Sync after the ads start running.</p>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">Campaign in Meta Ads</Label>
      {!picking ? (
        <div className="space-y-1.5">
          <button onClick={startPicking} className="text-xs inline-flex items-center gap-1.5 hover:underline" style={{ color: 'var(--info)' }}>
            <Link2 className="h-3.5 w-3.5" /> Link a Meta campaign (pulls clicks, leads, video plays & spend)
          </button>
          <Input
            defaultValue={channel.externalCampaignName ?? ''} placeholder="…or just type its name, e.g. Otium — Raja Ampat Conversions"
            onBlur={e => onUpdate({ externalCampaignName: e.target.value })} className="h-8 text-sm"
          />
        </div>
      ) : options === null ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading Meta campaigns…</div>
      ) : configured === false ? (
        <div className="rounded-md border px-2.5 py-2 text-xs text-muted-foreground space-y-1">
          <p>Meta Ads isn&apos;t connected yet. An admin sets the <strong>Meta Ads Access Token</strong> and the brand&apos;s <strong>Ad Account IDs</strong> in Super Admin › Secrets › Meta Ads (stats).</p>
          <button className="underline" onClick={() => setPicking(false)}>Back</button>
        </div>
      ) : (
        <div className="rounded-md border overflow-hidden">
          <div className="flex items-center gap-1.5 border-b px-2">
            <Search className="h-3.5 w-3.5 text-muted-foreground" />
            <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search campaign name or ID…" className="h-8 flex-1 bg-transparent text-xs focus:outline-none" />
            <button className="text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setPicking(false)}>Cancel</button>
          </div>
          {errors.length > 0 && <p className="px-2.5 py-1.5 text-[11px] text-destructive border-b">{errors.join(' · ')}</p>}
          <div className="max-h-72 overflow-y-auto">
            {filtered.length === 0 && <p className="px-2.5 py-2 text-xs text-muted-foreground">No campaigns found.</p>}
            {([['Active', filtered.filter(c => c.status === 'ACTIVE')], ['Paused', filtered.filter(c => c.status !== 'ACTIVE')]] as const).map(([group, list]) => list.length > 0 && (
              <div key={group}>
                <div className={`sticky top-0 z-[1] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide border-b ${group === 'Active' ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground'}`}>
                  {group} · {list.length}
                </div>
                <div className={`divide-y ${group === 'Paused' ? 'bg-muted/30' : ''}`}>
                  {list.map(c => (
                    <button key={c.id} disabled={busy} onClick={() => link(c)} className={`w-full text-left px-2.5 py-1.5 hover:bg-muted/50 disabled:opacity-50 ${group === 'Paused' ? 'text-muted-foreground' : ''}`}>
                      <p className="text-xs font-medium truncate">{c.name}</p>
                      <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                        <span className={`rounded-full px-1.5 py-px text-[9px] font-semibold ${group === 'Active' ? 'bg-success/15 text-success' : 'bg-muted text-muted-foreground'}`}>{group}</span>
                        {c.objective && <span className={`rounded-full px-1.5 py-px text-[9px] font-semibold ${group === 'Active' ? 'bg-info/10 text-info' : 'bg-muted text-muted-foreground'}`}>{c.objective.replace(/^OUTCOME_/, '').toLowerCase()}</span>}
                        <span className="text-[10px] text-muted-foreground truncate">{c.accountName ?? c.accountId}</span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function Mini({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <span className="block text-[10px] text-muted-foreground">{label}</span>
      <strong className="text-[13px]">{value}</strong>{sub && <span className="ml-1 text-[10px] text-muted-foreground">{sub}</span>}
    </div>
  )
}

// ── Performance tab panel ───────────────────────────────────────────────────────────────────────

export function MetaAdsPerformancePanel({ channel }: { channel: CampaignChannel }) {
  return <MetaCampaignStatsPanel campaignId={channel.externalCampaignId} title={channel.externalCampaignName} />
}

/** Video + delivery stats of one Meta campaign (Campaign › Performance, and Marketing › Meta Ads detail). */
export function MetaCampaignStatsPanel({ campaignId, title, reloadKey, bare }: {
  campaignId: string | null; title?: string | null
  /** bump to re-read after a sync */
  reloadKey?: number
  /** no outer card / heading (inside a dialog that has its own) */
  bare?: boolean
}) {
  const [range, setRange] = useState<Range>('all')
  const { stats, loading, reload } = useMetaStats(campaignId, range)
  useEffect(() => { if (reloadKey) reload() }, [reloadKey, reload])
  const [adView, setAdView] = useState<'results' | 'video'>('results')
  const [dayMetric, setDayMetric] = useState<DayMetric>('linkClicks')
  const t = stats?.totals
  const cur = stats?.currency ?? 'IDR'
  const money = (v: number) => formatMoney(v, { currency: cur, decimals: cur === 'IDR' ? 0 : 2 })
  const dayValue = (d: Totals) => (dayMetric === 'spend' ? d.spend : d[dayMetric])
  const maxDay = Math.max(1, ...(stats?.daily ?? []).map(dayValue))
  const hasVideo = !!t && t.plays > 0

  return (
    <div className={bare ? 'space-y-5' : 'border rounded-xl bg-card p-5 space-y-5'}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          {!bare && <h2 className="font-semibold text-sm flex items-center gap-1.5"><Film className="h-4 w-4" /> Meta Ads</h2>}
          <p className="text-xs text-muted-foreground truncate">
            {!bare && (title ?? stats?.campaignName ?? campaignId)}
            {stats?.firstDate && <>{bare ? 'Data ' : ' · '}{formatDate(stats.firstDate)} – {formatDate(stats.lastDate)}</>}
          </p>
        </div>
        <Select value={range} onValueChange={v => setRange(v as Range)}>
          <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(RANGE_LABEL) as Range[]).map(r => <SelectItem key={r} value={r}>{RANGE_LABEL[r]}</SelectItem>)}</SelectContent>
        </Select>
      </div>

      {loading && !stats ? (
        <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : !t || t.impressions === 0 ? (
        <p className="text-sm text-muted-foreground py-6 text-center">No Meta delivery data for this period yet.</p>
      ) : (
        <>
          <div>
            <h3 className="text-xs font-semibold mb-2">Results</h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 border rounded-xl divide-x divide-y">
              <Kpi label="Impressions" value={int(t.impressions)} sub={`CPM ${costPer(t.spend * 1000, t.impressions, money)}`} />
              <Kpi label="Link clicks" value={int(t.linkClicks)} sub={`CTR ${ctr(t)} · CPC ${costPer(t.spend, t.linkClicks, money)}`} />
              <Kpi label="Landing page views" value={int(t.landingPageViews)} sub={`${pct(t.landingPageViews, t.linkClicks)} of clicks · ${costPer(t.spend, t.landingPageViews, money)} each`} />
              <Kpi label="Leads" value={int(t.leads)} sub={`${costPer(t.spend, t.leads, money)} / lead`} />
              <Kpi label="Complete registrations" value={int(t.registrations)} sub={t.registrations ? `${costPer(t.spend, t.registrations, money)} each` : undefined} />
              <Kpi label="Messaging started" value={int(t.messagingStarted)} sub={t.messagingStarted ? `${costPer(t.spend, t.messagingStarted, money)} each` : undefined} />
              <Kpi label="Post engagement" value={int(t.postEngagement)} sub={`${int(t.reactions)} reactions · ${int(t.comments)} comments · ${int(t.saves)} saves · ${int(t.shares)} shares`} />
              <Kpi label="Spend" value={money(t.spend)} sub={`${int(t.clicks)} clicks (all)`} />
            </div>
          </div>

          {hasVideo && (
            <div>
              <h3 className="text-xs font-semibold mb-2 flex items-center gap-1.5"><Film className="h-3.5 w-3.5" /> Video</h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border rounded-xl divide-x divide-y lg:divide-y-0">
                <Kpi label="Video plays" value={int(t.plays)} sub={`${pct(t.plays, t.impressions)} of impressions`} />
                <Kpi label="ThruPlays" value={int(t.thruplays)} sub={`${pct(t.thruplays, t.plays)} of plays`} />
                <Kpi label="Watched to end" value={int(t.p100)} sub={`${pct(t.p100, t.plays)} of plays`} />
                <Kpi label="Avg watch / play" value={formatWatch(t.plays ? t.watchSec / t.plays : 0)} />
                <Kpi label="Total watch time" value={formatWatch(t.watchSec)} sub="estimate (avg × plays)" />
                <Kpi label="Cost / ThruPlay" value={costPer(t.spend, t.thruplays, money)} />
              </div>
              <div className="space-y-1.5 mt-3">
                {([['Started', t.plays], ['25%', t.p25], ['50%', t.p50], ['75%', t.p75], ['95%', t.p95], ['100%', t.p100]] as const).map(([label, v]) => (
                  <div key={label} className="flex items-center gap-3 text-xs">
                    <span className="w-14 shrink-0 text-muted-foreground">{label}</span>
                    <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
                      <div className="h-full rounded-full" style={{ width: t.plays ? `${Math.min(100, (v / t.plays) * 100)}%` : '0%', background: 'var(--info)' }} />
                    </div>
                    <span className="w-28 text-right tabular-nums">{int(v)} <span className="text-muted-foreground">({pct(v, t.plays)})</span></span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {stats.daily.length > 1 && (
            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <h3 className="text-xs font-semibold">Per day</h3>
                <Select value={dayMetric} onValueChange={v => setDayMetric(v as DayMetric)}>
                  <SelectTrigger className="h-7 w-44 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{(Object.keys(DAY_METRICS) as DayMetric[]).map(k => <SelectItem key={k} value={k}>{DAY_METRICS[k]}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="flex items-end gap-px h-20">
                {stats.daily.map(d => (
                  <div
                    key={d.date} className="flex-1 min-w-[2px] rounded-t-sm bg-info/70 hover:bg-info"
                    style={{ height: `${Math.max(2, (dayValue(d) / maxDay) * 100)}%` }}
                    title={`${formatDate(d.date)} — ${int(d.linkClicks)} link clicks · ${int(d.landingPageViews)} LPV · ${int(d.leads)} leads · ${int(d.plays)} plays · ${money(d.spend)}`}
                  />
                ))}
              </div>
              <div className="flex justify-between text-[10px] text-muted-foreground mt-1">
                <span>{formatDate(stats.daily[0].date)}</span><span>{formatDate(stats.daily.at(-1)!.date)}</span>
              </div>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <h3 className="text-xs font-semibold">Per ad</h3>
              <div className="inline-flex rounded-md border p-0.5 text-[11px]">
                {(['results', 'video'] as const).map(v => (
                  <button key={v} onClick={() => setAdView(v)} className={`px-2.5 py-1 rounded ${adView === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                    {v === 'results' ? 'Results' : 'Video'}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-muted-foreground border-b">
                    <th className="text-left font-medium py-2 pr-2">Ad</th>
                    {adView === 'results' ? (
                      <>
                        <th className="text-right font-medium px-2">Impressions</th>
                        <th className="text-right font-medium px-2">Link clicks</th>
                        <th className="text-right font-medium px-2">CTR</th>
                        <th className="text-right font-medium px-2">LPV</th>
                        <th className="text-right font-medium px-2">Leads</th>
                        <th className="text-right font-medium px-2">Cost / lead</th>
                        <th className="text-right font-medium px-2">Messages</th>
                        <th className="text-right font-medium px-2">Engagement</th>
                      </>
                    ) : (
                      <>
                        <th className="text-right font-medium px-2">Plays</th>
                        <th className="text-right font-medium px-2">ThruPlays</th>
                        <th className="text-right font-medium px-2">25%</th>
                        <th className="text-right font-medium px-2">50%</th>
                        <th className="text-right font-medium px-2">75%</th>
                        <th className="text-right font-medium px-2">100%</th>
                        <th className="text-right font-medium px-2">Avg watch</th>
                        <th className="text-right font-medium px-2">Total watch</th>
                      </>
                    )}
                    <th className="text-right font-medium pl-2">Spend</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {[...stats.ads].sort((a, b) => (adView === 'results' ? b.spend - a.spend : b.plays - a.plays)).map(a => (
                    <tr key={a.adId}>
                      <td className="py-2 pr-2">
                        <div className="flex items-center gap-2 min-w-[180px]">
                          {a.thumbnailUrl ? (
                            <img src={a.thumbnailUrl} alt="" className="h-9 w-9 rounded object-cover shrink-0 bg-muted" />
                          ) : (
                            <span className="h-9 w-9 rounded bg-muted flex items-center justify-center shrink-0 text-muted-foreground"><Play className="h-3.5 w-3.5" /></span>
                          )}
                          <div className="min-w-0">
                            <p className="font-medium truncate max-w-[220px]">{a.adName ?? a.adId}</p>
                            <p className="text-[10px] text-muted-foreground truncate max-w-[220px]">{a.adsetName ?? ''}{a.videoId ? ' · video' : ''}</p>
                          </div>
                        </div>
                      </td>
                      {adView === 'results' ? (
                        <>
                          <td className="text-right px-2 tabular-nums">{int(a.impressions)}</td>
                          <td className="text-right px-2 tabular-nums">{int(a.linkClicks)}</td>
                          <td className="text-right px-2 tabular-nums">{ctr(a)}</td>
                          <td className="text-right px-2 tabular-nums">{int(a.landingPageViews)}</td>
                          <td className="text-right px-2 tabular-nums font-semibold">{int(a.leads)}</td>
                          <td className="text-right px-2 tabular-nums">{costPer(a.spend, a.leads, money)}</td>
                          <td className="text-right px-2 tabular-nums">{int(a.messagingStarted)}</td>
                          <td className="text-right px-2 tabular-nums">{int(a.postEngagement)}</td>
                        </>
                      ) : (
                        <>
                          <td className="text-right px-2 tabular-nums">{int(a.plays)}</td>
                          <td className="text-right px-2 tabular-nums">{int(a.thruplays)}</td>
                          <td className="text-right px-2 tabular-nums">{pct(a.p25, a.plays)}</td>
                          <td className="text-right px-2 tabular-nums">{pct(a.p50, a.plays)}</td>
                          <td className="text-right px-2 tabular-nums">{pct(a.p75, a.plays)}</td>
                          <td className="text-right px-2 tabular-nums">{pct(a.p100, a.plays)}</td>
                          <td className="text-right px-2 tabular-nums">{formatWatch(a.plays ? a.watchSec / a.plays : 0)}</td>
                          <td className="text-right px-2 tabular-nums">{formatWatch(a.watchSec)}</td>
                        </>
                      )}
                      <td className="text-right pl-2 tabular-nums">{money(a.spend)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            All counts are Meta&apos;s own (Ads Manager numbers, default attribution). Leads = website pixel leads + Meta instant-form leads. LPV = landing page views (the page actually loaded). Messages = messaging conversations started. Meta only gives the average watch time per play, so total watch time = average × plays (an estimate). Spend in the ad account&apos;s currency ({cur}).
          </p>
        </>
      )}
    </div>
  )
}

type DayMetric = 'linkClicks' | 'landingPageViews' | 'leads' | 'messagingStarted' | 'impressions' | 'plays' | 'thruplays' | 'spend'
const DAY_METRICS: Record<DayMetric, string> = {
  linkClicks: 'Link clicks', landingPageViews: 'Landing page views', leads: 'Leads', messagingStarted: 'Messaging started',
  impressions: 'Impressions', plays: 'Video plays', thruplays: 'ThruPlays', spend: 'Spend',
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="p-3 min-w-0">
      <span className="block text-[10px] text-muted-foreground uppercase tracking-wide">{label}</span>
      <strong className="text-base block truncate">{value}</strong>
      {sub && <span className="text-[10px] text-muted-foreground block truncate">{sub}</span>}
    </div>
  )
}
