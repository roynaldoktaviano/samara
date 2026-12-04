'use client'

// Chat › Response Time — how fast a new lead gets its first contact from the sales rep, and how
// fast customers get a reply on WhatsApp / Instagram / Messenger. Data: /api/stats/chat-response-time
// (see that route for how a lead's first contact and a chat "turn" are counted).
import { useEffect, useMemo, useState } from 'react'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'
import { Timer, Gauge, Zap, MessageCircleWarning, Info, UserPlus, Hourglass, ChevronRight } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatDate, formatNumber } from '@/lib/format'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { useTenantBrands } from '@/hooks/useTenantBrands'
import { cn } from '@/lib/utils'
import type { LeadResponseRep, LeadResponseReport, LeadSourceChannel, ResponseChannel, ResponseTimeRep, ResponseTimeReport } from '@/app/api/stats/chat-response-time/route'

const BAR = '#1a5f6e'
type Preset = '7d' | '30d' | 'month' | 'lastMonth' | 'custom'
const PRESETS: [Preset, string][] = [['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['month', 'This month'], ['lastMonth', 'Last month'], ['custom', 'Custom']]
const CHANNELS: [ResponseChannel | '', string][] = [['', 'All channels'], ['whatsapp', 'WhatsApp'], ['instagram', 'Instagram'], ['messenger', 'Messenger']]

// Local-date helpers — the range is picked in the viewer's own calendar days.
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const startOfDay = (s: string) => new Date(`${s}T00:00:00`)
function presetRange(p: Preset): [string, string] {
  const today = new Date()
  const back = (n: number) => { const d = new Date(today); d.setDate(d.getDate() - n); return d }
  if (p === '7d') return [ymd(back(6)), ymd(today)]
  if (p === 'month') return [ymd(new Date(today.getFullYear(), today.getMonth(), 1)), ymd(today)]
  if (p === 'lastMonth') return [ymd(new Date(today.getFullYear(), today.getMonth() - 1, 1)), ymd(new Date(today.getFullYear(), today.getMonth(), 0))]
  return [ymd(back(29)), ymd(today)]
}

/** 45s · 12m · 3h 20m · 2d 4h */
export function formatDuration(sec: number | null): string {
  if (sec === null) return '—'
  if (sec < 60) return `${Math.round(sec)}s`
  const m = Math.round(sec / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60), rm = m % 60
  if (h < 24) return rm ? `${h}h ${rm}m` : `${h}h`
  const d = Math.floor(h / 24), rh = h % 24
  return rh ? `${d}d ${rh}h` : `${d}d`
}
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—')

const LEAD_CHANNEL_LABEL: Record<LeadSourceChannel, string> = {
  WEBSITE_FORM: 'Website form', META_FORM: 'Meta form', WHATSAPP: 'WhatsApp', INSTAGRAM: 'Instagram', MESSENGER: 'Messenger', EMAIL: 'Email',
}

export default function ChatResponseTime({ onOpenLead }: { onOpenLead?: (leadId: string) => void } = {}) {
  const brands = useTenantBrands()
  const [preset, setPreset] = useState<Preset>('30d')
  const [[from, to], setRange] = useState<[string, string]>(() => presetRange('30d'))
  const [brand, setBrand] = useState('')
  const [channel, setChannel] = useState<ResponseChannel | ''>('')
  const [res, setRes] = useState<{ key: string; data: ResponseTimeReport | null; error: string | null; at: number } | null>(null)

  const key = `${from}|${to}|${brand}|${channel}`
  useEffect(() => {
    if (!from || !to || from > to) return
    let cancelled = false
    const end = startOfDay(to); end.setDate(end.getDate() + 1)
    const params = new URLSearchParams({ from: startOfDay(from).toISOString(), to: end.toISOString() })
    if (brand) params.set('brand', brand)
    if (channel) params.set('channel', channel)
    fetch(`/api/stats/chat-response-time?${params}`)
      .then(async r => {
        const d = await r.json().catch(() => ({}))
        if (!cancelled) setRes({ key, data: r.ok ? d : null, error: r.ok ? null : d.error ?? 'Could not load the report', at: Date.now() })
      })
      .catch(() => { if (!cancelled) setRes({ key, data: null, error: 'Could not load the report', at: Date.now() }) })
    return () => { cancelled = true }
  }, [key, from, to, brand, channel])
  const loading = res?.key !== key
  const data = loading ? null : res?.data ?? null
  const total = data?.total

  // KPI value: skeleton while loading, a dash if the request failed.
  const kpi = (fn: (t: ResponseTimeRep) => string) => (total ? fn(total) : loading ? null : '—')

  const pickPreset = (p: Preset) => { setPreset(p); if (p !== 'custom') setRange(presetRange(p)) }

  return (
    <div className="p-4 md:p-6 space-y-5">
      <div>
        <h1 className="text-xl font-semibold flex items-center gap-2"><Timer className="h-5 w-5 text-primary" /> Response Time</h1>
        <p className="text-sm text-muted-foreground">How fast new leads get their first contact, and how fast chats get a reply — per sales rep.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label="Period" className="w-auto" value={preset} onChange={e => pickPreset(e.target.value as Preset)}>
          {PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </NativeSelect>
        {preset === 'custom' && (
          <>
            <Input type="date" aria-label="From" className="w-auto" value={from} max={to} onChange={e => setRange([e.target.value, to])} />
            <span className="text-sm text-muted-foreground">to</span>
            <Input type="date" aria-label="To" className="w-auto" value={to} min={from} onChange={e => setRange([from, e.target.value])} />
          </>
        )}
        <NativeSelect aria-label="Channel" className="w-auto" value={channel} onChange={e => setChannel(e.target.value as ResponseChannel | '')}>
          {CHANNELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </NativeSelect>
        {brands.length > 1 && (
          <NativeSelect aria-label="Brand" className="w-auto" value={brand} onChange={e => setBrand(e.target.value)}>
            <option value="">All brands</option>
            {brands.map(b => <option key={b} value={b}>{WHATSAPP_BRAND_LABELS[b]}</option>)}
          </NativeSelect>
        )}
      </div>

      {res?.error && !loading && <p className="text-sm text-destructive">{res.error}</p>}

      <LeadSection report={data?.leads ?? null} loading={loading} fetchedAt={res?.at ?? 0} onOpenLead={onOpenLead} />

      <div className="pt-2">
        <h2 className="text-base font-semibold flex items-center gap-2"><Timer className="h-4 w-4 text-primary" /> Chat replies</h2>
        <p className="text-sm text-muted-foreground">Every customer message on WhatsApp, Instagram and Messenger, until our next reply.</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi icon={<Gauge className="h-4 w-4" />} label="Median response" value={kpi(t => formatDuration(t.medianSec))}
          hint={total ? `Average ${formatDuration(total.avgSec)} · 90% within ${formatDuration(total.p90Sec)}` : undefined} />
        <Kpi icon={<Zap className="h-4 w-4" />} label="Replied within 15 min" value={kpi(t => pct(t.within15m, t.answered))}
          hint={total ? `${formatNumber(total.within15m)} of ${formatNumber(total.answered)} replies` : undefined} />
        <Kpi icon={<Timer className="h-4 w-4" />} label="First reply to a new chat" value={kpi(t => formatDuration(t.firstMedianSec))}
          hint={total ? `Median of ${formatNumber(total.firstTurns)} new chats` : undefined} />
        <Kpi icon={<MessageCircleWarning className="h-4 w-4" />} label="Still unanswered" value={kpi(t => formatNumber(t.unanswered))}
          hint={total ? `of ${formatNumber(total.turns)} customer messages` : undefined} />
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Per sales rep</CardTitle></CardHeader>
        <CardContent className="p-0 md:px-6 md:pb-6">
          {loading ? <div className="p-4"><Skeleton className="h-40 w-full rounded-lg" /></div> : !data?.reps.length ? (
            <p className="text-sm text-muted-foreground text-center p-6">No customer messages in this period.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Sales</TableHead>
                    <TableHead className="text-right" title="Customer messages that needed a reply (follow-ups sent while waiting count once)">Messages</TableHead>
                    <TableHead className="text-right">Median</TableHead>
                    <TableHead className="text-right">Average</TableHead>
                    <TableHead className="text-right" title="90% of replies were at least this fast">90%</TableHead>
                    <TableHead className="text-right">≤ 5 min</TableHead>
                    <TableHead className="text-right">≤ 15 min</TableHead>
                    <TableHead className="text-right">≤ 1 h</TableHead>
                    <TableHead className="text-right">&gt; 24 h</TableHead>
                    <TableHead className="text-right" title="Median time to the first reply on a brand-new chat">First reply</TableHead>
                    <TableHead className="text-right">Unanswered</TableHead>
                    {!channel && <TableHead title="Median per channel">WA · IG · Messenger</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.reps.map(r => <RepRow key={r.id ?? 'unassigned'} r={r} showChannels={!channel} />)}
                  {data.reps.length > 1 && <RepRow r={data.total} showChannels={!channel} isTotal />}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <TrendCard report={data} loading={loading} />

      <p className="text-xs text-muted-foreground flex items-start gap-1.5">
        <Info className="h-3.5 w-3.5 shrink-0 mt-px" />
        <span>
          Clock starts at the customer&apos;s first unanswered message and stops at our next reply (from the ERP, Freshchat or the Instagram / Meta app).
          Messages are credited to the sales rep the chat is assigned to. Night-time messages count in full, so the median is the fairer number.
          Email isn&apos;t included — replies sent from the mailbox itself never reach the ERP.
        </span>
      </p>
    </div>
  )
}

function LeadSection({ report, loading, fetchedAt, onOpenLead }: { report: LeadResponseReport | null; loading: boolean; fetchedAt: number; onOpenLead?: (leadId: string) => void }) {
  const t = report?.total
  const kpi = (fn: (x: LeadResponseRep) => string) => (t ? fn(t) : loading ? null : '—')
  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-base font-semibold flex items-center gap-2"><UserPlus className="h-4 w-4 text-primary" /> New leads</h2>
        <p className="text-sm text-muted-foreground">From the moment an enquiry comes in to the sales rep&apos;s first contact.</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi icon={<Gauge className="h-4 w-4" />} label="Median first contact" value={kpi(x => formatDuration(x.medianSec))}
          hint={t ? `Average ${formatDuration(t.avgSec)} · 90% within ${formatDuration(t.p90Sec)}` : undefined} />
        <Kpi icon={<Zap className="h-4 w-4" />} label="Contacted within 1 hour" value={kpi(x => pct(x.within1h, x.contacted))}
          hint={t ? `${formatNumber(t.within1h)} of ${formatNumber(t.contacted)} contacted leads` : undefined} />
        <Kpi icon={<UserPlus className="h-4 w-4" />} label="New leads" value={kpi(x => formatNumber(x.leads))}
          hint={report?.byChannel.length ? report.byChannel.map(c => `${LEAD_CHANNEL_LABEL[c.channel]} ${c.leads}`).join(' · ') : undefined} />
        <Kpi icon={<Hourglass className="h-4 w-4" />} label="Not contacted yet" value={kpi(x => formatNumber(x.waiting))}
          hint={t ? 'Still in New Enquiry' : undefined} />
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Per sales rep</CardTitle></CardHeader>
        <CardContent className="p-0 md:px-6 md:pb-6">
          {loading ? <div className="p-4"><Skeleton className="h-32 w-full rounded-lg" /></div> : !report?.reps.length ? (
            <p className="text-sm text-muted-foreground text-center p-6">No new leads in this period.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Sales</TableHead>
                    <TableHead className="text-right">Leads</TableHead>
                    <TableHead className="text-right" title="Time to first contact">Median</TableHead>
                    <TableHead className="text-right">Average</TableHead>
                    <TableHead className="text-right" title="90% of leads were contacted at least this fast">90%</TableHead>
                    <TableHead className="text-right">≤ 15 min</TableHead>
                    <TableHead className="text-right">≤ 1 h</TableHead>
                    <TableHead className="text-right">≤ 4 h</TableHead>
                    <TableHead className="text-right">&gt; 24 h</TableHead>
                    <TableHead className="text-right">Not contacted</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.reps.map(r => <LeadRepRow key={r.id ?? 'unassigned'} r={r} />)}
                  {report.reps.length > 1 && <LeadRepRow r={report.total} isTotal />}
                </TableBody>
              </Table>
            </div>
          )}
          {!loading && !!report?.byChannel.length && (
            <p className="text-xs text-muted-foreground px-4 md:px-0 pt-3 pb-4 md:pb-0">
              Median by source: {report.byChannel.map(c => `${LEAD_CHANNEL_LABEL[c.channel]} ${formatDuration(c.medianSec)}`).join(' · ')}
            </p>
          )}
        </CardContent>
      </Card>

      {!loading && !!report?.waiting.length && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><Hourglass className="h-4 w-4 text-warning" /> Waiting for first contact</CardTitle>
          </CardHeader>
          <CardContent className="p-0 md:px-6 md:pb-6">
            <div className="divide-y">
              {report.waiting.map(w => {
                const waitSec = (fetchedAt - new Date(w.createdAt).getTime()) / 1000
                const open = onOpenLead && w.leadId ? () => onOpenLead(w.leadId!) : undefined
                return (
                  <button key={w.dealId} type="button" disabled={!open} onClick={open}
                    className={cn('w-full flex items-center gap-3 px-4 md:px-2 py-2.5 text-left text-sm', open && 'hover:bg-muted/50')}>
                    <span className="flex-1 min-w-0">
                      <span className="font-medium truncate block">{w.name}</span>
                      <span className="text-xs text-muted-foreground">{LEAD_CHANNEL_LABEL[w.channel]} · {formatDate(w.createdAt, 'datetimeShort')} · {w.ownerName ?? 'Unassigned'}</span>
                    </span>
                    <span className={cn('tabular-nums text-sm whitespace-nowrap', waitSec > 3600 ? 'text-destructive font-medium' : 'text-muted-foreground')}>
                      {formatDuration(waitSec)}
                    </span>
                    {open && <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />}
                  </button>
                )
              })}
            </div>
          </CardContent>
        </Card>
      )}

      <p className="text-xs text-muted-foreground flex items-start gap-1.5">
        <Info className="h-3.5 w-3.5 shrink-0 mt-px" />
        <span>
          Counts enquiries the customer started (website form, Meta form, WhatsApp, Instagram, Messenger, email), credited to the lead&apos;s sales rep.
          The clock stops the first time the lead leaves New Enquiry — our first message from the ERP, a stage moved by hand, or the same change synced from Freshsales.
          A reply sent from a personal mailbox or phone only counts once the stage is moved. Night-time leads count in full.
        </span>
      </p>
    </div>
  )
}

function LeadRepRow({ r, isTotal }: { r: LeadResponseRep; isTotal?: boolean }) {
  const slow = (r.medianSec ?? 0) > 4 * 3600
  return (
    <TableRow className={cn(isTotal && 'font-semibold bg-muted/40')}>
      <TableCell className={cn('whitespace-nowrap', !isTotal && r.id === null && 'text-muted-foreground italic')}>{isTotal ? 'All sales' : r.name}</TableCell>
      <TableCell className="text-right tabular-nums">{formatNumber(r.leads)}</TableCell>
      <TableCell className={cn('text-right tabular-nums', slow && !isTotal && 'text-destructive')}>{formatDuration(r.medianSec)}</TableCell>
      <TableCell className="text-right tabular-nums">{formatDuration(r.avgSec)}</TableCell>
      <TableCell className="text-right tabular-nums">{formatDuration(r.p90Sec)}</TableCell>
      <TableCell className="text-right tabular-nums">{pct(r.within15m, r.contacted)}</TableCell>
      <TableCell className="text-right tabular-nums">{pct(r.within1h, r.contacted)}</TableCell>
      <TableCell className="text-right tabular-nums">{pct(r.within4h, r.contacted)}</TableCell>
      <TableCell className="text-right tabular-nums">{r.over24h ? formatNumber(r.over24h) : '—'}</TableCell>
      <TableCell className={cn('text-right tabular-nums', r.waiting > 0 && !isTotal && 'text-warning font-medium')}>{r.waiting ? formatNumber(r.waiting) : '—'}</TableCell>
    </TableRow>
  )
}

function RepRow({ r, showChannels, isTotal }: { r: ResponseTimeRep; showChannels: boolean; isTotal?: boolean }) {
  const slow = (r.medianSec ?? 0) > 3600
  return (
    <TableRow className={cn(isTotal && 'font-semibold bg-muted/40')}>
      <TableCell className={cn('whitespace-nowrap', !isTotal && r.id === null && 'text-muted-foreground italic')}>{isTotal ? 'All sales' : r.name}</TableCell>
      <TableCell className="text-right tabular-nums">{formatNumber(r.turns)}</TableCell>
      <TableCell className={cn('text-right tabular-nums', slow && !isTotal && 'text-destructive')}>{formatDuration(r.medianSec)}</TableCell>
      <TableCell className="text-right tabular-nums">{formatDuration(r.avgSec)}</TableCell>
      <TableCell className="text-right tabular-nums">{formatDuration(r.p90Sec)}</TableCell>
      <TableCell className="text-right tabular-nums">{pct(r.within5m, r.answered)}</TableCell>
      <TableCell className="text-right tabular-nums">{pct(r.within15m, r.answered)}</TableCell>
      <TableCell className="text-right tabular-nums">{pct(r.within1h, r.answered)}</TableCell>
      <TableCell className="text-right tabular-nums">{r.over24h ? formatNumber(r.over24h) : '—'}</TableCell>
      <TableCell className="text-right tabular-nums" title={r.firstTurns ? `${r.firstTurns} new chats · average ${formatDuration(r.firstAvgSec)}` : undefined}>{formatDuration(r.firstMedianSec)}</TableCell>
      <TableCell className={cn('text-right tabular-nums', r.unanswered > 0 && !isTotal && 'text-warning font-medium')}>{r.unanswered ? formatNumber(r.unanswered) : '—'}</TableCell>
      {showChannels && (
        <TableCell className="whitespace-nowrap tabular-nums text-muted-foreground text-xs">
          {(['whatsapp', 'instagram', 'messenger'] as const).map(ch => r.byChannel[ch].turns ? formatDuration(r.byChannel[ch].medianSec) : '—').join(' · ')}
        </TableCell>
      )}
    </TableRow>
  )
}

function TrendCard({ report, loading }: { report: ResponseTimeReport | null; loading: boolean }) {
  const data = useMemo(() => (report?.days ?? []).map(d => ({ ...d, minutes: d.medianSec === null ? 0 : Math.round(d.medianSec / 6) / 10 })), [report])
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">Median response per day (minutes)</CardTitle></CardHeader>
      <CardContent>
        {loading ? <Skeleton className="h-48 w-full rounded-lg" /> : !data.length ? (
          <p className="text-sm text-muted-foreground text-center p-6">No data.</p>
        ) : (
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={data} margin={{ top: 16, right: 8, left: 0, bottom: 0 }} barCategoryGap="20%">
              <XAxis dataKey="day" tickFormatter={(d: string) => formatDate(`${d}T00:00:00Z`, 'short', { utc: true })} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={12} />
              <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} width={40} />
              <Tooltip cursor={{ fill: 'rgba(0,0,0,0.04)' }} content={({ active, payload }) => {
                if (!active || !payload?.length) return null
                const d = payload[0].payload as ResponseTimeReport['days'][number]
                return (
                  <div className="rounded-lg border bg-background shadow-md px-3 py-2 text-xs space-y-0.5">
                    <p className="font-medium">{formatDate(`${d.day}T00:00:00Z`, 'medium', { utc: true })}</p>
                    <p className="text-muted-foreground">Median {formatDuration(d.medianSec)} · {d.turns} message{d.turns === 1 ? '' : 's'}</p>
                  </div>
                )
              }} />
              <Bar dataKey="minutes" fill={BAR} radius={[4, 4, 0, 0]} maxBarSize={28} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </CardContent>
    </Card>
  )
}

function Kpi({ icon, label, value, hint }: { icon: React.ReactNode; label: string; value: string | null; hint?: string }) {
  return (
    <Card>
      <CardContent className="p-4 space-y-1">
        <p className="text-xs text-muted-foreground flex items-center gap-1.5">{icon}{label}</p>
        {value === null ? <Skeleton className="h-7 w-24" /> : <p className="text-2xl font-semibold tabular-nums">{value}</p>}
        {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  )
}
