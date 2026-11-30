'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Download, CheckCircle2, XCircle, Rows3, History, Loader2 } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { formatNumber } from '@/lib/format'
import { PageHeader, KpiCard } from '@/components/marketing/shared/MarketingUI'

// Marketing › Sheet Sync Log — every run of the scheduled attribution → Google Sheet jobs
// (instrumentation-node.ts → /api/marketing/{offline-sheets,offline-feed,google-ads-conversions}/sync),
// with the rows each run wrote, downloadable as xlsx. API: /api/marketing/sheet-sync-log

type Job = 'OFFLINE_SHEETS' | 'OFFLINE_FEED' | 'GOOGLE_ADS_CONVERSIONS' | 'META_CAPI'
type Status = 'SUCCESS' | 'FAILED' | 'SKIPPED'

interface Run {
  id: string
  job: Job
  brand: string | null
  status: Status
  dryRun: boolean
  startedAt: string
  finishedAt: string
  rowsWritten: number
  rowsAlreadyThere: number
  rowsSkipped: number
  message: string | null
  detail: Record<string, unknown> | null
  _count?: { rows: number }
}

interface LogRow {
  id: string
  runId: string
  tab: string
  orderId: string
  conversionName: string | null
  stage: string | null
  conversionTime: string | null
  value: number | null
  currency: string | null
  row: Record<string, unknown>
}

type JobMeta = Record<Job, { label: string; schedule: string }>

const STATUS_TONE: Record<Status, StatusTone> = { SUCCESS: 'success', FAILED: 'destructive', SKIPPED: 'neutral' }
const SHORT_JOB: Record<Job, string> = { OFFLINE_SHEETS: 'Offline Sheets', OFFLINE_FEED: 'Offline Feed', GOOGLE_ADS_CONVERSIONS: 'Google Ads Conv.', META_CAPI: 'Meta CAPI' }
const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase()

/** "30 Nov 2026, 00:00" in WITA — the schedule is defined in WITA, so the log is too. */
const witaTime = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Makassar', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

const witaToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
const daysAgo = (n: number) => new Date(Date.now() + 8 * 3600_000 - n * 86400_000).toISOString().slice(0, 10)

const durationLabel = (r: Run) => {
  const ms = new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

export default function SheetSyncLog() {
  const [from, setFrom] = useState(() => daysAgo(30))
  const [to, setTo] = useState(witaToday)
  const [job, setJob] = useState<'ALL' | Job>('ALL')
  const [status, setStatus] = useState<'ALL' | Status>('ALL')
  const [runs, setRuns] = useState<Run[]>([])
  const [jobs, setJobs] = useState<JobMeta | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [detail, setDetail] = useState<Record<string, LogRow[]>>({})
  const [exporting, setExporting] = useState<string | null>(null)

  const query = useMemo(() => {
    const p = new URLSearchParams()
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (job !== 'ALL') p.set('job', job)
    if (status !== 'ALL') p.set('status', status)
    return p.toString()
  }, [from, to, job, status])

  useEffect(() => {
    let stale = false
    fetch(`/api/marketing/sheet-sync-log?${query}`)
      .then(async res => {
        const data = await res.json().catch(() => ({}))
        if (stale) return
        if (!res.ok) { setError(data.error ?? 'Failed to load the sync log'); setRuns([]); return }
        setRuns(data.runs); setJobs(data.jobs); setTruncated(!!data.truncated); setError('')
      })
      .catch(() => { if (!stale) setError('Failed to load the sync log') })
      .finally(() => { if (!stale) setLoading(false) })
    return () => { stale = true }
  }, [query])

  const update = (fn: () => void) => { setLoading(true); setExpanded(null); fn() }

  const toggle = async (r: Run) => {
    if (expanded === r.id) { setExpanded(null); return }
    setExpanded(r.id)
    if (!detail[r.id] && (r._count?.rows ?? 0) > 0) {
      const res = await fetch(`/api/marketing/sheet-sync-log/${r.id}`)
      if (res.ok) { const d = await res.json(); setDetail(prev => ({ ...prev, [r.id]: d.rows })) }
    }
  }

  const kpi = useMemo(() => ({
    total: runs.length,
    success: runs.filter(r => r.status === 'SUCCESS').length,
    failed: runs.filter(r => r.status === 'FAILED').length,
    rows: runs.filter(r => !r.dryRun && r.job !== 'GOOGLE_ADS_CONVERSIONS').reduce((n, r) => n + r.rowsWritten, 0),
  }), [runs])

  const downloadAll = async () => {
    setExporting('all')
    try {
      const res = await fetch(`/api/marketing/sheet-sync-log?${query}&rows=1`)
      if (!res.ok) throw new Error()
      const data = await res.json()
      await exportXlsx(data.runs, data.rows ?? [], data.jobs, `sheet-sync-log_${from || 'start'}_${to || 'today'}`)
    } catch { setError('Download failed') } finally { setExporting(null) }
  }

  const downloadRun = async (r: Run) => {
    setExporting(r.id)
    try {
      const res = await fetch(`/api/marketing/sheet-sync-log/${r.id}`)
      if (!res.ok) throw new Error()
      const d = await res.json()
      const stamp = new Date(new Date(r.startedAt).getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace(/[T:]/g, '-')
      await exportXlsx([r], d.rows, jobs, `sheet-sync_${r.job.toLowerCase()}${r.brand ? `_${r.brand.toLowerCase()}` : ''}_${stamp}`)
    } catch { setError('Download failed') } finally { setExporting(null) }
  }

  return (
    <div className="p-4 md:p-6 space-y-6">
      <PageHeader
        eyebrow="MARKETING REPORTS"
        title="Sheet Sync Log"
        subtitle="Every scheduled run that pushes attribution / offline conversions to Google Sheets, with the rows each run wrote. Times in WITA."
        action={
          <Button className="h-9" onClick={downloadAll} disabled={!runs.length || exporting === 'all'}>
            {exporting === 'all' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Download xlsx
          </Button>
        }
      />

      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="ssl-from" className="text-xs text-muted-foreground">From</Label>
          <Input id="ssl-from" type="date" value={from} onChange={e => update(() => setFrom(e.target.value))} className="h-9 w-40" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="ssl-to" className="text-xs text-muted-foreground">To</Label>
          <Input id="ssl-to" type="date" value={to} onChange={e => update(() => setTo(e.target.value))} className="h-9 w-40" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Job</Label>
          <Select value={job} onValueChange={v => update(() => setJob(v as typeof job))}>
            <SelectTrigger className="h-9 w-[230px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All jobs</SelectItem>
              {(Object.keys(SHORT_JOB) as Job[]).map(j => <SelectItem key={j} value={j}>{jobs?.[j]?.label ?? SHORT_JOB[j]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Status</Label>
          <Select value={status} onValueChange={v => update(() => setStatus(v as typeof status))}>
            <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All statuses</SelectItem>
              <SelectItem value="SUCCESS">Success</SelectItem>
              <SelectItem value="FAILED">Failed</SelectItem>
              <SelectItem value="SKIPPED">Skipped</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" className="h-9" onClick={() => update(() => { setFrom(''); setTo('') })}>All time</Button>
      </div>

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <KpiCard icon={History} label="Runs" value={formatNumber(kpi.total)} sub={truncated ? 'Showing the latest 2,000' : undefined} />
        <KpiCard icon={CheckCircle2} label="Success" value={formatNumber(kpi.success)} />
        <KpiCard icon={XCircle} label="Failed" value={formatNumber(kpi.failed)} />
        <KpiCard icon={Rows3} label="Rows written" value={formatNumber(kpi.rows)} sub="Offline Sheets + new Offline Feed rows, excl. dry runs" />
      </div>

      {jobs && (
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
          {(Object.keys(jobs) as Job[]).map(j => <span key={j}><span className="font-medium text-foreground">{jobs[j].label}</span> · {jobs[j].schedule}</span>)}
        </div>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <p className="text-sm text-muted-foreground p-6">Loading…</p>
          ) : runs.length === 0 ? (
            <p className="text-sm text-muted-foreground p-12 text-center">No runs logged in this period. Runs are logged from the next scheduled sync onwards.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8" />
                    <TableHead>Run at (WITA)</TableHead>
                    <TableHead>Job</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Written</TableHead>
                    <TableHead className="text-right">Already there</TableHead>
                    <TableHead className="text-right">Skipped</TableHead>
                    <TableHead>Message</TableHead>
                    <TableHead className="w-10" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map(r => {
                    const open = expanded === r.id
                    const rowCount = r._count?.rows ?? 0
                    return (
                      <Fragment key={r.id}>
                        <TableRow className="cursor-pointer" onClick={() => toggle(r)}>
                          <TableCell className="pr-0">
                            {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                          </TableCell>
                          <TableCell className="text-sm whitespace-nowrap tabular-nums">{witaTime(r.startedAt)}</TableCell>
                          <TableCell className="text-sm whitespace-nowrap">
                            <div className="font-medium">{SHORT_JOB[r.job] ?? r.job}</div>
                            {r.brand && <div className="text-xs text-muted-foreground">{titleCase(r.brand)}</div>}
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              <StatusBadge tone={STATUS_TONE[r.status]}>{titleCase(r.status)}</StatusBadge>
                              {r.dryRun && <StatusBadge tone="info">Dry run</StatusBadge>}
                            </div>
                          </TableCell>
                          <TableCell className="text-right text-sm tabular-nums font-medium">{formatNumber(r.rowsWritten)}</TableCell>
                          <TableCell className="text-right text-sm tabular-nums text-muted-foreground">{formatNumber(r.rowsAlreadyThere)}</TableCell>
                          <TableCell className="text-right text-sm tabular-nums text-muted-foreground">{formatNumber(r.rowsSkipped)}</TableCell>
                          <TableCell className="text-sm text-muted-foreground max-w-[360px] truncate" title={r.message ?? undefined}>{r.message ?? '—'}</TableCell>
                          <TableCell onClick={e => e.stopPropagation()}>
                            {rowCount > 0 && (
                              <Button size="icon" variant="ghost" className="h-8 w-8" title={`Download the ${rowCount} rows of this run`} onClick={() => downloadRun(r)} disabled={exporting === r.id}>
                                {exporting === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                        {open && (
                          <TableRow className="hover:bg-transparent">
                            <TableCell colSpan={9} className="bg-muted/20">
                              <RunDetail run={r} rows={detail[r.id]} />
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function RunDetail({ run, rows }: { run: Run; rows?: LogRow[] }) {
  const skipped = Array.isArray(run.detail?.skipped) ? (run.detail!.skipped as { orderId: string; action: string; reason: string }[]) : []
  const rowCount = run._count?.rows ?? 0
  return (
    <div className="space-y-4 py-2">
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        <span>Started {witaTime(run.startedAt)}</span>
        <span>Duration {durationLabel(run)}</span>
        {run.message && <span className="text-foreground">{run.message}</span>}
      </div>

      {run.job === 'GOOGLE_ADS_CONVERSIONS' && (
        <p className="text-xs text-muted-foreground">This job rewrites the whole sheet with the last 90 days every 3 hours, so only the run is logged, not the rows.</p>
      )}

      {rowCount > 0 && (
        rows ? (
          <div className="overflow-x-auto rounded-md border bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tab</TableHead>
                  <TableHead>Order ID</TableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead>Conversion name</TableHead>
                  <TableHead>Conversion time</TableHead>
                  <TableHead className="text-right">Value</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(x => (
                  <TableRow key={x.id}>
                    <TableCell className="text-xs">{x.tab}</TableCell>
                    <TableCell className="text-xs font-mono">{x.orderId}</TableCell>
                    <TableCell className="text-xs">{x.stage ?? '—'}</TableCell>
                    <TableCell className="text-xs">{x.conversionName ?? '—'}</TableCell>
                    <TableCell className="text-xs tabular-nums whitespace-nowrap">{x.conversionTime ?? '—'}</TableCell>
                    <TableCell className="text-xs text-right tabular-nums whitespace-nowrap">{x.value != null ? `${formatNumber(x.value, { decimals: 2 })} ${x.currency ?? ''}` : '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : <p className="text-xs text-muted-foreground">Loading rows…</p>
      )}

      {rowCount === 0 && run.job !== 'GOOGLE_ADS_CONVERSIONS' && run.status === 'SUCCESS' && (
        <p className="text-xs text-muted-foreground">No new rows in this run.</p>
      )}

      {skipped.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-semibold">Skipped ({skipped.length})</p>
          <div className="max-h-56 overflow-y-auto rounded-md border bg-background">
            <Table>
              <TableBody>
                {skipped.map((s, i) => (
                  <TableRow key={`${s.orderId}-${s.action}-${i}`}>
                    <TableCell className="text-xs font-mono">{s.orderId}</TableCell>
                    <TableCell className="text-xs">{s.action}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{s.reason}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── xlsx export ────────────────────────────────────────────────────────────
// Sheet "Runs" = one row per run, "Rows" = every row written (with all sheet columns),
// "Skipped" = deals not written and why. exceljs is loaded only when a download button is clicked.
async function exportXlsx(runs: Run[], rows: LogRow[], jobs: JobMeta | null, filename: string) {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  const style = (ws: import('exceljs').Worksheet) => {
    const h = ws.getRow(1)
    h.font = { bold: true }
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1EDE3' } }
    ws.views = [{ state: 'frozen', ySplit: 1 }]
    if (ws.columnCount) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } }
  }
  const runById = new Map(runs.map(r => [r.id, r]))
  const jobLabel = (j: Job) => jobs?.[j]?.label ?? SHORT_JOB[j] ?? j

  const wsRuns = wb.addWorksheet('Runs')
  wsRuns.columns = [
    { header: 'Run at (WITA)', key: 'at', width: 20 },
    { header: 'Job', key: 'job', width: 40 },
    { header: 'Brand', key: 'brand', width: 11 },
    { header: 'Status', key: 'status', width: 10 },
    { header: 'Dry run', key: 'dry', width: 8 },
    { header: 'Rows written', key: 'written', width: 13 },
    { header: 'Already there', key: 'there', width: 13 },
    { header: 'Skipped', key: 'skipped', width: 9 },
    { header: 'Duration', key: 'duration', width: 10 },
    { header: 'Message', key: 'message', width: 70 },
    { header: 'Run ID', key: 'id', width: 28 },
  ]
  for (const r of runs) {
    wsRuns.addRow({
      at: witaTime(r.startedAt), job: jobLabel(r.job), brand: r.brand ? titleCase(r.brand) : '', status: titleCase(r.status),
      dry: r.dryRun ? 'Yes' : '', written: r.rowsWritten, there: r.rowsAlreadyThere, skipped: r.rowsSkipped,
      duration: durationLabel(r), message: r.message ?? '', id: r.id,
    })
  }
  style(wsRuns)

  // Rows: fixed columns first, then every original sheet column (the union across jobs, in first-seen order).
  const extra: string[] = []
  const seen = new Set<string>()
  for (const x of rows) for (const k of Object.keys(x.row ?? {})) if (!seen.has(k)) { seen.add(k); extra.push(k) }
  const wsRows = wb.addWorksheet('Rows')
  wsRows.columns = [
    { header: 'Run at (WITA)', key: '_at', width: 20 },
    { header: 'Job', key: '_job', width: 16 },
    { header: 'Brand', key: '_brand', width: 10 },
    { header: 'Dry run', key: '_dry', width: 8 },
    { header: 'Tab', key: '_tab', width: 10 },
    ...extra.map(k => ({ header: k, key: `c:${k}`, width: Math.min(Math.max(k.length + 2, 12), 40) })),
  ]
  for (const x of rows) {
    const r = runById.get(x.runId)
    const values: Record<string, unknown> = {
      _at: r ? witaTime(r.startedAt) : '', _job: r ? SHORT_JOB[r.job] : '', _brand: r?.brand ? titleCase(r.brand) : '', _dry: r?.dryRun ? 'Yes' : '', _tab: x.tab,
    }
    for (const k of extra) values[`c:${k}`] = x.row?.[k] ?? ''
    wsRows.addRow(values)
  }
  style(wsRows)

  const skipped = runs.flatMap(r => (Array.isArray(r.detail?.skipped) ? (r.detail!.skipped as { orderId: string; action: string; reason: string }[]) : []).map(s => ({ r, s })))
  if (skipped.length) {
    const ws = wb.addWorksheet('Skipped')
    ws.columns = [
      { header: 'Run at (WITA)', key: 'at', width: 20 },
      { header: 'Brand', key: 'brand', width: 10 },
      { header: 'Deal / Order ID', key: 'orderId', width: 36 },
      { header: 'Action', key: 'action', width: 10 },
      { header: 'Reason', key: 'reason', width: 60 },
    ]
    for (const { r, s } of skipped) ws.addRow({ at: witaTime(r.startedAt), brand: r.brand ? titleCase(r.brand) : '', orderId: s.orderId, action: s.action, reason: s.reason })
    style(ws)
  }

  const buf = await wb.xlsx.writeBuffer()
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  a.download = `${filename}.xlsx`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
