'use client'

import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, XCircle, FlaskConical, DollarSign, Download, Loader2, Search } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { formatNumber } from '@/lib/format'
import { PageHeader, KpiCard } from '@/components/marketing/shared/MarketingUI'

// Marketing › Meta CAPI Log — every event the ERP pushed (or tried to push) to the Meta Conversions API:
// AC / Invoice / Purchase per deal, live on stage change + the daily 00:00 catch-up, with Meta's answer.
// API: /api/marketing/meta-capi/log (src/lib/meta-capi.ts logs it).

type Status = 'SENT' | 'TEST' | 'FAILED'
interface LogRow {
  id: string
  sentAt: string
  brand: string
  eventName: string | null
  eventId: string
  stage: string | null
  eventTime: string | null
  value: number | null
  currency: string | null
  status: Status | string
  trigger: string
  dataset: string | null
  product: string | null
  dealId: string | null
  freshsalesDealId: string | null
  guest: string | null
  keys: Record<string, boolean>
  eventsReceived: number | null
  fbtraceId: string | null
  error: string | null
}
interface RunError { id: string; startedAt: string; message: string | null }

const STATUS_TONE: Record<string, StatusTone> = { SENT: 'success', TEST: 'info', FAILED: 'destructive' }
const STATUS_LABEL: Record<string, string> = { SENT: 'Sent', TEST: 'Test', FAILED: 'Failed' }
const KEY_LABEL: [string, string][] = [['em', 'Email'], ['ph', 'Phone'], ['fbc', 'fbc'], ['fbp', 'fbp'], ['lead_id', 'Lead ID']]
const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase()

const witaTime = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Makassar', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
const witaToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
const daysAgo = (n: number) => new Date(Date.now() + 8 * 3600_000 - n * 86400_000).toISOString().slice(0, 10)
/** "2026-11-30T13:54:21+08:00" → "30 Nov 2026, 13:54" (already WITA) */
const eventTimeLabel = (s: string | null) => (s ? witaTime(s) : '—')

export default function MetaCapiLog() {
  const [from, setFrom] = useState(() => daysAgo(7))
  const [to, setTo] = useState(witaToday)
  const [brand, setBrand] = useState('ALL')
  const [event, setEvent] = useState('ALL')
  const [status, setStatus] = useState<'ALL' | Status>('ALL')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<LogRow[]>([])
  const [runErrors, setRunErrors] = useState<RunError[]>([])
  const [truncated, setTruncated] = useState(false)
  // Loading = the shown rows are not for the current filters yet
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)

  // Search fires after typing stops
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t) }, [search])

  const query = useMemo(() => {
    const p = new URLSearchParams()
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (brand !== 'ALL') p.set('brand', brand)
    if (event !== 'ALL') p.set('event', event)
    if (status !== 'ALL') p.set('status', status)
    if (q) p.set('q', q)
    return p.toString()
  }, [from, to, brand, event, status, q])

  useEffect(() => {
    let stale = false
    fetch(`/api/marketing/meta-capi/log?${query}`)
      .then(async res => {
        const data = await res.json().catch(() => ({}))
        if (stale) return
        if (!res.ok) { setError(data.error ?? 'Failed to load the Meta CAPI log'); setRows([]); setRunErrors([]); return }
        setRows(data.rows); setRunErrors(data.runErrors ?? []); setTruncated(!!data.truncated); setError('')
      })
      .catch(() => { if (!stale) setError('Failed to load the Meta CAPI log') })
      .finally(() => { if (!stale) setLoadedQuery(query) })
    return () => { stale = true }
  }, [query])

  const loading = loadedQuery !== query

  const kpi = useMemo(() => {
    const sent = rows.filter(r => r.status === 'SENT')
    return {
      sent: sent.length,
      failed: rows.filter(r => r.status === 'FAILED').length,
      test: rows.filter(r => r.status === 'TEST').length,
      value: sent.reduce((n, r) => n + (r.value ?? 0), 0),
      byEvent: ['AC', 'Invoice', 'Purchase'].map(e => `${e} ${formatNumber(sent.filter(r => r.eventName === e).length)}`).join(' · '),
    }
  }, [rows])

  const download = async () => {
    setExporting(true)
    try { await exportXlsx(rows, `meta-capi-log_${from || 'start'}_${to || 'today'}`) }
    catch { setError('Download failed') } finally { setExporting(false) }
  }

  return (
    <div className="p-4 md:p-6 space-y-6">
      <PageHeader
        eyebrow="MARKETING REPORTS"
        title="Meta CAPI Log"
        subtitle="Every AC / Invoice / Purchase event pushed to the Meta Conversions API — live when a deal changes stage, plus a daily 00:00 catch-up — with Meta's response. Times in WITA."
        action={
          <Button className="h-9" onClick={download} disabled={!rows.length || exporting}>
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Download xlsx
          </Button>
        }
      />

      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="mcl-from" className="text-xs text-muted-foreground">From</Label>
          <Input id="mcl-from" type="date" value={from} onChange={e => setFrom(e.target.value)} className="h-9 w-40" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="mcl-to" className="text-xs text-muted-foreground">To</Label>
          <Input id="mcl-to" type="date" value={to} onChange={e => setTo(e.target.value)} className="h-9 w-40" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Brand</Label>
          <Select value={brand} onValueChange={setBrand}>
            <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All brands</SelectItem>
              <SelectItem value="SAMARA">Samara</SelectItem>
              <SelectItem value="OTIUM">Otium</SelectItem>
              <SelectItem value="MISCHIEF">Mischief</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Event</Label>
          <Select value={event} onValueChange={setEvent}>
            <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All events</SelectItem>
              <SelectItem value="AC">AC</SelectItem>
              <SelectItem value="Invoice">Invoice</SelectItem>
              <SelectItem value="Purchase">Purchase</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Status</Label>
          <Select value={status} onValueChange={v => setStatus(v as typeof status)}>
            <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All statuses</SelectItem>
              <SelectItem value="SENT">Sent</SelectItem>
              <SelectItem value="FAILED">Failed</SelectItem>
              <SelectItem value="TEST">Test</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="mcl-q" className="text-xs text-muted-foreground">Search</Label>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input id="mcl-q" value={search} onChange={e => setSearch(e.target.value)} placeholder="Event ID, deal ID or guest" className="h-9 w-64 pl-8" />
          </div>
        </div>
        <Button variant="outline" className="h-9" onClick={() => { setFrom(''); setTo('') }}>All time</Button>
      </div>

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <KpiCard icon={CheckCircle2} label="Sent" value={formatNumber(kpi.sent)} sub={kpi.byEvent} />
        <KpiCard icon={XCircle} label="Failed" value={formatNumber(kpi.failed)} sub="Retried automatically on the next run" />
        <KpiCard icon={FlaskConical} label="Test events" value={formatNumber(kpi.test)} sub="Sent to Events Manager › Test Events" />
        <KpiCard icon={DollarSign} label="Value sent" value={`$${formatNumber(kpi.value)}`} sub="Sent events only, USD" />
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {runErrors.length > 0 && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 space-y-1">
          <p className="text-xs font-semibold text-destructive">Runs that failed before sending anything</p>
          {runErrors.slice(0, 5).map(r => (
            <p key={r.id} className="text-xs text-muted-foreground"><span className="tabular-nums">{witaTime(r.startedAt)}</span> — {r.message ?? 'Failed'}</p>
          ))}
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <p className="text-sm text-muted-foreground p-6">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground p-12 text-center">No events in this period. Events are logged once META_CAPI_ENABLED is on.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Pushed at (WITA)</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Brand</TableHead>
                    <TableHead>Event</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                    <TableHead>Guest / deal</TableHead>
                    <TableHead>Event ID</TableHead>
                    <TableHead>Event time</TableHead>
                    <TableHead>Match keys</TableHead>
                    <TableHead>Meta response</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(r => (
                    <TableRow key={r.id}>
                      <TableCell className="text-sm whitespace-nowrap tabular-nums">
                        {witaTime(r.sentAt)}
                        <div className="text-xs text-muted-foreground">{r.trigger === 'LIVE' ? 'Live (stage change)' : r.trigger === 'DAILY' ? 'Daily catch-up' : r.trigger}</div>
                      </TableCell>
                      <TableCell><StatusBadge tone={STATUS_TONE[r.status] ?? 'neutral'}>{STATUS_LABEL[r.status] ?? r.status}</StatusBadge></TableCell>
                      <TableCell className="text-sm whitespace-nowrap">
                        {titleCase(r.brand)}
                        {r.dataset && <div className="text-xs text-muted-foreground font-mono">{r.dataset}</div>}
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">
                        <div className="font-medium">{r.eventName ?? '—'}</div>
                        <div className="text-xs text-muted-foreground">{r.stage}{r.product && !r.stage?.endsWith(r.product) ? ` · ${r.product}` : ''}</div>
                      </TableCell>
                      <TableCell className="text-sm text-right tabular-nums whitespace-nowrap">{r.value != null ? `${formatNumber(r.value, { decimals: 2 })} ${r.currency ?? ''}` : '—'}</TableCell>
                      <TableCell className="text-sm max-w-[220px]">
                        <div className="truncate" title={r.guest ?? undefined}>{r.guest ?? '—'}</div>
                        {r.freshsalesDealId && <div className="text-xs text-muted-foreground font-mono">{r.freshsalesDealId}</div>}
                      </TableCell>
                      <TableCell className="text-xs font-mono whitespace-nowrap">{r.eventId}</TableCell>
                      <TableCell className="text-xs tabular-nums whitespace-nowrap">{eventTimeLabel(r.eventTime)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1 max-w-[180px]">
                          {KEY_LABEL.filter(([k]) => r.keys?.[k]).map(([k, label]) => (
                            <span key={k} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{label}</span>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs max-w-[280px]">
                        {r.error
                          ? <div className="text-destructive line-clamp-2" title={r.error}>{r.error}</div>
                          : r.eventsReceived != null ? <div>Received ({formatNumber(r.eventsReceived)} in batch)</div> : <div className="text-muted-foreground">—</div>}
                        {r.fbtraceId && <div className="text-muted-foreground font-mono truncate" title="fbtrace_id — quote it to Meta support">{r.fbtraceId}</div>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {truncated && <p className="text-xs text-muted-foreground p-3">Showing the latest 5,000 events — narrow the dates to see older ones.</p>}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

async function exportXlsx(rows: LogRow[], filename: string) {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Meta CAPI')
  ws.columns = [
    { header: 'Pushed at (WITA)', key: 'sentAt', width: 20 },
    { header: 'Trigger', key: 'trigger', width: 10 },
    { header: 'Status', key: 'status', width: 9 },
    { header: 'Brand', key: 'brand', width: 10 },
    { header: 'Dataset', key: 'dataset', width: 18 },
    { header: 'Event', key: 'eventName', width: 10 },
    { header: 'Stage', key: 'stage', width: 9 },
    { header: 'Product', key: 'product', width: 8 },
    { header: 'Value', key: 'value', width: 12 },
    { header: 'Currency', key: 'currency', width: 9 },
    { header: 'Event ID', key: 'eventId', width: 32 },
    { header: 'Event time', key: 'eventTime', width: 26 },
    { header: 'Guest', key: 'guest', width: 28 },
    { header: 'Freshsales deal', key: 'fs', width: 16 },
    { header: 'Match keys', key: 'keys', width: 26 },
    { header: 'Events received', key: 'received', width: 10 },
    { header: 'fbtrace_id', key: 'fbtrace', width: 24 },
    { header: 'Error', key: 'error', width: 60 },
  ]
  for (const r of rows) {
    ws.addRow({
      sentAt: witaTime(r.sentAt), trigger: r.trigger, status: STATUS_LABEL[r.status] ?? r.status, brand: titleCase(r.brand), dataset: r.dataset ?? '',
      eventName: r.eventName ?? '', stage: r.stage ?? '', product: r.product ?? '', value: r.value, currency: r.currency ?? '', eventId: r.eventId,
      eventTime: r.eventTime ?? '', guest: r.guest ?? '', fs: r.freshsalesDealId ?? '',
      keys: KEY_LABEL.filter(([k]) => r.keys?.[k]).map(([, l]) => l).join(', '),
      received: r.eventsReceived, fbtrace: r.fbtraceId ?? '', error: r.error ?? '',
    })
  }
  const h = ws.getRow(1)
  h.font = { bold: true }
  h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1EDE3' } }
  ws.views = [{ state: 'frozen', ySplit: 1 }]
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } }
  const buf = await wb.xlsx.writeBuffer()
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a')
  a.href = url; a.download = `${filename}.xlsx`; a.click()
  URL.revokeObjectURL(url)
}
