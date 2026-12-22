'use client'

// Finance › Flywire Links — every Flywire payment link made from the ERP, its live status
// (updated by Flywire callbacks), and one-click create / copy / WhatsApp / cancel.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { StatusBadge } from '@/components/ui/status-badge'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { toast } from 'sonner'
import {
  Link2, Plus, RefreshCw, Search, Copy, ExternalLink, MessageCircle, MoreHorizontal, Ban, Eye, CheckCircle2,
  Clock, AlertTriangle, Settings2, Loader2, XCircle, PlugZap, ChevronRight, Pencil,
} from 'lucide-react'
import { formatDate } from '@/lib/format'
import CreateFlywireLinkDialog, { shareMessage, waShareUrl } from './CreateFlywireLinkDialog'
import FlywireLinkDetail, { type DetailTab } from './FlywireLinkDetail'
import { type Row, type Installment, kindLabel, money, payerName, rowStatus } from './shared'

type Config = {
  configured: boolean
  missing: string[]
  environment: 'sandbox' | 'production'
  recipientId: string | null
  webhookSecretSet: boolean
  webhookUrl: string
}

type Summary = {
  byStatus: { status: string; currency: string; _count: { _all: number }; _sum: { amountCents: number | null; amountPaidCents: number | null } }[]
  paidThisMonth: { currency: string; _count: { _all: number }; _sum: { amountPaidCents: number | null } }[]
}

const FILTERS = [
  { key: 'ALL', label: 'All' },
  { key: 'ACTIVE', label: 'Waiting' },
  { key: 'PAID', label: 'Paid' },
  { key: 'EXPIRED', label: 'Expired' },
  { key: 'CANCELLED', label: 'Cancelled' },
  { key: 'FAILED', label: 'Failed' },
] as const


export default function FlywireLinks() {
  const confirm = useConfirm()
  const [rows, setRows] = useState<Row[]>([])
  const [config, setConfig] = useState<Config | null>(null)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<string>('ALL')
  const [search, setSearch] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [openLink, setOpenLink] = useState<{ id: string; tab: DetailTab } | null>(null)
  const [refreshing, setRefreshing] = useState<Set<string>>(new Set())
  const [setupOpen, setSetupOpen] = useState(false)
  const [testing, setTesting] = useState(false)

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams()
      if (filter !== 'ALL') params.set('status', filter)
      if (search.trim()) params.set('q', search.trim())
      const res = await fetch(`/api/finance/flywire?${params}`)
      if (!res.ok) throw new Error()
      const json = await res.json()
      setRows(json.rows); setConfig(json.config); setSummary(json.summary)
    } catch {
      toast.error('Failed to load Flywire links')
    } finally {
      setLoading(false)
    }
  }, [filter, search])

  useEffect(() => {
    const t = setTimeout(load, search ? 250 : 0)
    return () => clearTimeout(t)
  }, [load, search])

  // Callbacks update rows server-side; poll quietly while something is still waiting.
  const hasWaiting = rows.some(r => r.status === 'ACTIVE')
  useEffect(() => {
    if (!hasWaiting) return
    const t = setInterval(load, 30_000)
    return () => clearInterval(t)
  }, [hasWaiting, load])

  const stats = useMemo(() => {
    const by = (s: string) => summary?.byStatus.filter(x => x.status === s) ?? []
    const outstanding = (list: Summary['byStatus']) =>
      list.map(x => money((x._sum.amountCents ?? 0) - (x._sum.amountPaidCents ?? 0), x.currency)).join(' + ') || money(0, 'USD')
    const count = (list: { _count: { _all: number } }[]) => list.reduce((s, x) => s + x._count._all, 0)
    const waiting = by('ACTIVE')
    const paidMonth = summary?.paidThisMonth ?? []
    const viewed = rows.filter(r => r.status === 'ACTIVE' && r.viewedAt).length
    return {
      waitingCount: count(waiting), waitingAmount: `${outstanding(waiting)} still to collect`,
      paidMonthCount: count(paidMonth),
      paidMonthAmount: paidMonth.map(x => money(x._sum.amountPaidCents ?? 0, x.currency)).join(' + ') || money(0, 'USD'),
      viewed,
      closedCount: count([...by('EXPIRED'), ...by('CANCELLED'), ...by('FAILED')]),
    }
  }, [summary, rows])

  // The detail page is its own "page": it gets a browser-history entry so Back returns to the list.
  const openDetail = (r: Row, tab: DetailTab = 'details') => {
    setOpenLink({ id: r.id, tab })
    window.history.pushState({ ...window.history.state, erpView: 'finance-flywire', flywireId: r.id }, '')
    window.scrollTo({ top: 0 })
  }
  const closeDetail = () => {
    if (window.history.state?.flywireId) window.history.back()
    else setOpenLink(null)
  }
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const fid = e.state?.flywireId as string | undefined
      setOpenLink(fid ? { id: fid, tab: 'details' } : null)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  const onDetailChanged = useCallback((u: Row) => setRows(prev => prev.map(x => (x.id === u.id ? { ...x, ...u } : x))), [])

  const syncAll = async () => {
    setSyncing(true)
    try {
      const res = await fetch('/api/finance/flywire/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'active' }) })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      toast.success(json.changed ? `${json.changed} link(s) updated` : `All ${json.checked} open link(s) are up to date`)
      if (json.errors?.length) toast.error(json.errors[0])
      load()
    } catch (e) {
      toast.error((e as Error).message || 'Sync failed')
    } finally {
      setSyncing(false)
    }
  }

  const testConnection = async () => {
    setTesting(true)
    try {
      const res = await fetch('/api/finance/flywire/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'test' }) })
      const json = await res.json()
      if (json.ok) toast.success(`Connected to Flywire (${json.environment})`)
      else toast.error(`Flywire: ${json.error}`)
    } finally {
      setTesting(false)
    }
  }

  const cancelLink = async (r: Row) => {
    const ok = await confirm({
      title: r.amountPaidCents > 0 ? `Cancel the rest of ${r.reference}?` : `Cancel link ${r.reference}?`,
      description: r.amountPaidCents > 0
        ? `${money(r.amountPaidCents, r.currency)} is already paid and stays paid. The guest won't be able to pay the remaining ${money(r.amountCents - r.amountPaidCents, r.currency)} with this link anymore. This can't be undone — you can create a new link for the balance afterwards.`
        : `The guest won't be able to pay ${money(r.amountCents, r.currency)} with this link anymore. This can't be undone — you can create a new link afterwards.`,
      confirmLabel: 'Cancel link',
      cancelLabel: 'Keep it',
      destructive: true,
    })
    if (!ok) return
    const res = await fetch(`/api/finance/flywire/${r.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(json.error || 'Failed to cancel'); return }
    toast.success('Link cancelled')
    load()
  }

  const copy = async (text: string, label = 'Link copied') => {
    try { await navigator.clipboard.writeText(text); toast.success(label) } catch { toast.error('Could not copy') }
  }

  const notReady = config && !config.configured

  /** Ask Flywire for this link's latest state (paid? opened?) and show what changed. */
  const refreshRow = async (r: Row) => {
    setRefreshing(prev => new Set(prev).add(r.id))
    try {
      const res = await fetch(`/api/finance/flywire/${r.id}?sync=1`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      if (json.syncError) throw new Error(json.syncError)
      setRows(prev => prev.map(x => x.id === json.id ? { ...x, ...json } : x))
      const newlyPaid = (json.installments as Installment[]).filter(i => i.status === 'PAID' && r.installments.find(o => o.id === i.id)?.status !== 'PAID')
      if (newlyPaid.length) toast.success(`${newlyPaid.map(i => kindLabel(i.kind, i.seq)).join(' + ')} paid ✓ — confirm it in Payments`)
      else if (json.status !== r.status) toast.success(`Status: ${rowStatus(json).label}`)
      else toast.info(`${r.reference}: no new payment yet`)
    } catch (e) {
      toast.error(`Couldn't check Flywire: ${(e as Error).message}`)
    } finally {
      setRefreshing(prev => { const n = new Set(prev); n.delete(r.id); return n })
    }
  }

  const iconBtn = 'h-7 w-7 text-muted-foreground hover:text-foreground'

  if (openLink) {
    return (
      <FlywireLinkDetail
        key={openLink.id}
        id={openLink.id}
        initial={rows.find(r => r.id === openLink.id) ?? null}
        initialTab={openLink.tab}
        onBack={closeDetail}
        onChanged={onDetailChanged}
      />
    )
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-bold tracking-tight flex items-center gap-2">
            <Link2 className="h-5 w-5 text-primary" /> Flywire Links
            {config && (
              <StatusBadge tone={config.environment === 'production' ? 'success' : 'warning'} size="sm" dot>
                {config.environment === 'production' ? 'Live' : 'Sandbox'}
              </StatusBadge>
            )}
          </h1>
          <p className="text-xs text-muted-foreground">Payment links for invoices. Paid ones land in Payments as &ldquo;Proof Submitted&rdquo; — just Confirm.</p>
        </div>
        <div className="flex gap-1.5">
          <Button variant="ghost" size="sm" className="h-8" onClick={() => setSetupOpen(true)}><Settings2 className="h-4 w-4 mr-1.5" /> Setup</Button>
          <Button variant="outline" size="sm" className="h-8" onClick={syncAll} disabled={syncing || !!notReady}>
            <RefreshCw className={`h-4 w-4 mr-1.5 ${syncing ? 'animate-spin' : ''}`} /> Refresh all
          </Button>
          <Button size="sm" className="h-8" onClick={() => setCreateOpen(true)} disabled={!!notReady}>
            <Plus className="h-4 w-4 mr-1.5" /> New link
          </Button>
        </div>
      </div>

      {notReady && (
        <div className="rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 flex gap-2 text-xs">
          <AlertTriangle className="h-4 w-4 text-warning shrink-0" />
          <span><b>Flywire isn&apos;t connected yet</b> — missing {config!.missing.join(', ')} (Super Admin › Secrets › Flywire).</span>
        </div>
      )}

      {/* Summary strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 rounded-lg border bg-card divide-y lg:divide-y-0 lg:divide-x overflow-hidden">
        <StatTile icon={Clock} tone="text-warning" label="Waiting" value={String(stats.waitingCount)} sub={stats.waitingAmount} active={filter === 'ACTIVE'} onClick={() => setFilter('ACTIVE')} />
        <StatTile icon={Eye} tone="text-info" label="Opened by guest" value={String(stats.viewed)} sub="of the waiting links" active={false} onClick={() => setFilter('ACTIVE')} />
        <StatTile icon={CheckCircle2} tone="text-success" label="Paid this month" value={String(stats.paidMonthCount)} sub={stats.paidMonthAmount} active={filter === 'PAID'} onClick={() => setFilter('PAID')} />
        <StatTile icon={XCircle} tone="text-muted-foreground" label="Expired / cancelled" value={String(stats.closedCount)} sub="no longer payable" active={filter === 'EXPIRED'} onClick={() => setFilter('EXPIRED')} />
      </div>

      {/* Table */}
      <div className="rounded-lg border bg-card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <div className="relative w-64">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input className="h-8 pl-8 text-sm" placeholder="Booking, invoice, guest…" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="flex gap-0.5 rounded-md bg-muted p-0.5">
            {FILTERS.map(f => (
              <button key={f.key} onClick={() => setFilter(f.key)}
                className={`px-2 py-1 text-xs font-medium rounded transition-colors ${filter === f.key ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                {f.label}
              </button>
            ))}
          </div>
          <span className="ml-auto text-xs text-muted-foreground">{rows.length} link{rows.length === 1 ? '' : 's'}</span>
        </div>

        <Table>
          <TableHeader>
            <TableRow className="bg-muted/30 hover:bg-muted/30">
              <TableHead className="h-8 text-xs">Guest</TableHead>
              <TableHead className="h-8 text-xs">Paid</TableHead>
              <TableHead className="h-8 text-xs">Next payment</TableHead>
              <TableHead className="h-8 text-xs">Status</TableHead>
              <TableHead className="h-8 w-px" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-10"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading…</TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-12 text-center">
                  <Link2 className="h-7 w-7 mx-auto text-muted-foreground/40" />
                  <p className="text-sm font-medium mt-2">No payment links {filter !== 'ALL' || search ? 'match this filter' : 'yet'}</p>
                  {filter === 'ALL' && !search && !notReady && (
                    <Button size="sm" className="mt-3" onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4 mr-1.5" /> Create the first one</Button>
                  )}
                </TableCell>
              </TableRow>
            ) : rows.map(r => {
              const busy = refreshing.has(r.id)
              const next = r.status === 'ACTIVE' ? r.installments.find(i => i.status !== 'PAID') : null
              const toConfirm = r.installments.some(i => i.status === 'PAID' && i.payment?.status === 'pending_confirmation')
              const st = toConfirm ? { label: 'To confirm', tone: 'info' as const } : rowStatus(r)
              const pct = r.amountCents > 0 ? Math.min(100, (r.amountPaidCents / r.amountCents) * 100) : 0
              return (
                <TableRow key={r.id} className="cursor-pointer hover:bg-muted/30" onClick={() => openDetail(r)}>
                  {/* Guest */}
                  <TableCell className="py-2.5">
                    <div className="text-sm font-medium truncate max-w-64">{r.booking?.customer.name ?? payerName(r)}</div>
                    <div className="text-[11px] text-muted-foreground">{r.booking?.bookingCode ?? r.reference}</div>
                  </TableCell>
                  {/* Paid */}
                  <TableCell className="py-2.5 whitespace-nowrap">
                    <div className="text-sm tabular-nums">
                      <span className="font-semibold">{money(r.amountPaidCents, r.currency)}</span>
                      <span className="text-muted-foreground"> / {money(r.amountCents, r.currency)}</span>
                    </div>
                    <div className="mt-1 h-1 w-32 rounded-full bg-muted overflow-hidden">
                      <div className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
                    </div>
                  </TableCell>
                  {/* Next payment */}
                  <TableCell className="py-2.5 text-sm whitespace-nowrap">
                    {next ? (
                      <>
                        <span className="tabular-nums">{money(next.amountCents - next.amountPaidCents, r.currency)}</span>
                        <span className="text-muted-foreground"> · {next.dueDate ? formatDate(next.dueDate, 'short', { utc: true }) : kindLabel(next.kind, next.seq)}</span>
                      </>
                    ) : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  {/* Status */}
                  <TableCell className="py-2.5">
                    <StatusBadge tone={st.tone} size="sm">{st.label}</StatusBadge>
                  </TableCell>
                  {/* Actions */}
                  <TableCell className="py-2.5" onClick={e => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-0.5">
                      {r.status === 'ACTIVE' && (
                        <Button variant="ghost" size="icon" className={iconBtn} title="Copy link" onClick={() => copy(r.publicLink)}>
                          <Copy className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <RowMenu row={r} busy={busy} disabled={!!notReady}
                        onCheck={() => refreshRow(r)} onOpen={() => openDetail(r)} onEdit={() => openDetail(r, 'installments')}
                        onCancel={() => cancelLink(r)} onCopy={() => copy(r.publicLink)} />
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>

      {/* Setup drawer */}
      <Sheet open={setupOpen} onOpenChange={setSetupOpen}>
        <SheetContent className="sm:max-w-md overflow-y-auto">
          <SheetHeader>
            <SheetTitle>Flywire setup</SheetTitle>
            <SheetDescription>What the ERP needs to talk to Flywire.</SheetDescription>
          </SheetHeader>
          {config && (
            <div className="px-4 pb-6 space-y-4 text-sm">
              <SetupItem ok={!config.missing.includes('API Key')} title="API Key" hint="From Flywire's secure email. Super Admin › Secrets › Flywire." />
              <SetupItem ok={!!config.recipientId} title={`Recipient ID${config.recipientId ? `: ${config.recipientId}` : ''}`} hint="The portal code (demo: D0398)." />
              <SetupItem ok={config.webhookSecretSet} title="Shared Secret (for callbacks)" hint="Without it, paid/viewed updates from Flywire are rejected — you'd have to press Sync statuses." />
              <SetupItem ok title={`Environment: ${config.environment === 'production' ? 'Live' : 'Sandbox'}`} hint={config.environment === 'production' ? 'Real payments.' : 'Test cards only — set Flywire Environment to "production" when going live.'} />

              <div className="rounded-lg border p-3 space-y-2">
                <p className="font-medium">Callback URL</p>
                <p className="text-xs text-muted-foreground">Flywire Dashboard › Settings › Webhooks › Add New Webhook. Tick: viewed, payment guaranteed, fully paid, installment paid, installment failed, expired.</p>
                <div className="flex gap-2">
                  <Input readOnly value={config.webhookUrl} className="text-xs font-mono" onFocus={e => e.currentTarget.select()} />
                  <Button variant="outline" size="icon" onClick={() => copy(config.webhookUrl, 'Callback URL copied')}><Copy className="h-4 w-4" /></Button>
                </div>
              </div>

              <Button className="w-full" variant="outline" onClick={testConnection} disabled={testing || !config.configured}>
                {testing ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <PlugZap className="h-4 w-4 mr-1.5" />} Test connection
              </Button>
            </div>
          )}
        </SheetContent>
      </Sheet>

      <CreateFlywireLinkDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        environment={config?.environment}
        onCreated={() => load()}
      />
    </div>
  )
}

function StatTile({ icon: Icon, tone, label, value, sub, active, onClick }: { icon: React.ElementType; tone: string; label: string; value: string; sub: string; active: boolean; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`text-left px-3 py-2.5 transition-colors hover:bg-muted/40 ${active ? 'bg-muted/50' : ''}`}>
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Icon className={`h-3.5 w-3.5 ${tone}`} />{label}</div>
      <div className="flex items-baseline gap-2 mt-0.5">
        <span className="text-lg font-bold leading-none">{value}</span>
        <span className="text-[11px] text-muted-foreground truncate">{sub}</span>
      </div>
    </button>
  )
}

function SetupItem({ ok, title, hint }: { ok: boolean; title: string; hint: string }) {
  return (
    <div className="flex gap-2.5">
      {ok ? <CheckCircle2 className="h-4 w-4 text-success shrink-0 mt-0.5" /> : <AlertTriangle className="h-4 w-4 text-warning shrink-0 mt-0.5" />}
      <div>
        <p className="font-medium">{title}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
    </div>
  )
}

function RowMenu({ row, busy, disabled, onCheck, onOpen, onEdit, onCancel, onCopy }: {
  row: Row; busy: boolean; disabled: boolean
  onCheck: () => void; onOpen: () => void; onEdit: () => void; onCancel: () => void; onCopy: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MoreHorizontal className="h-3.5 w-3.5" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onCheck} disabled={busy || disabled}><RefreshCw className="h-4 w-4 mr-2" /> Check payment</DropdownMenuItem>
        <DropdownMenuItem onClick={onOpen}><ChevronRight className="h-4 w-4 mr-2" /> Open details</DropdownMenuItem>
        {row.status === 'ACTIVE' && <DropdownMenuItem onClick={onEdit}><Pencil className="h-4 w-4 mr-2" /> Edit plan</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onCopy}><Copy className="h-4 w-4 mr-2" /> Copy link</DropdownMenuItem>
        {row.status === 'ACTIVE' && (
          <DropdownMenuItem asChild>
            <a href={waShareUrl(row.payerPhone, shareMessage(row, row.payment?.invoiceNumber))} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4 mr-2" /> Send on WhatsApp</a>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild><a href={row.publicLink} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4 mr-2" /> Open link</a></DropdownMenuItem>
        {['ACTIVE', 'EXPIRED'].includes(row.status) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={onCancel}><Ban className="h-4 w-4 mr-2" /> Cancel link</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
