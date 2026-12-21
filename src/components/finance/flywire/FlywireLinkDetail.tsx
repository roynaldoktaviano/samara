'use client'

// Finance › Flywire Links › Request details — one payment link on its own page, laid out like
// Flywire's own: Details (amounts, expiry, link, payer), Installments & Payments (edit the plan
// in place: amounts, due dates, add / remove payments) and History.

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { toast } from 'sonner'
import {
  AlertTriangle, ArrowLeft, Ban, CheckCircle2, ChevronRight, Copy, Divide, ExternalLink, Eye, Hourglass, Loader2,
  MessageCircle, MoreHorizontal, Pencil, Plus, PlusCircle, RefreshCw, Trash2, X,
} from 'lucide-react'
import { formatDate, formatMoney } from '@/lib/format'
import { shareMessage, waShareUrl, type BookingAmounts } from './CreateFlywireLinkDialog'
import { type Installment, type Row, EVENT_LABEL, instStatus, kindLabel, money, payerName, rowStatus } from './shared'

export type DetailTab = 'details' | 'installments' | 'history'
type Activity = { id: string; action: string; userName: string; detail: string | null; createdAt: string }
type Detail = Row & { activity?: Activity[]; recipientId?: string | null; syncError?: string | null }
type PlanItem = { id: string | null; amount: number; dueDate: string | null }

const MAX_INSTALLMENTS = 12
const r2 = (n: number) => Math.round(n * 100) / 100
const parseAmt = (v: string) => parseFloat(v.replace(/,/g, '')) || 0
const ymd = (d: Date) => d.toISOString().slice(0, 10)
const plusDays = (n: number, from = new Date()) => { const d = new Date(from); d.setDate(d.getDate() + n); return ymd(d) }
const midDate = (a: string, b: string) => ymd(new Date((new Date(a).getTime() + new Date(b).getTime()) / 2))
const kindAt = (i: number, n: number) => (n === 1 ? 'FULL' : i === 0 ? 'DEPOSIT' : i === n - 1 ? 'BALANCE' : 'INSTALLMENT')
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '')
const currentPlan = (d: Row): PlanItem[] => d.installments.map(i => ({ id: i.id, amount: i.amountCents / 100, dueDate: day(i.dueDate) || null }))

export default function FlywireLinkDetail({ id, initial, initialTab = 'details', onBack, onChanged }: {
  id: string
  initial: Row | null
  initialTab?: DetailTab
  onBack: () => void
  onChanged: (row: Row) => void
}) {
  const confirm = useConfirm()
  const [data, setData] = useState<Detail | null>(initial)
  const [tab, setTab] = useState<DetailTab>(initialTab)
  const [syncing, setSyncing] = useState(true)
  const [amounts, setAmounts] = useState<BookingAmounts | null>(null)

  // First open: re-read from Flywire so the page shows the latest payments.
  useEffect(() => {
    let alive = true
    fetch(`/api/finance/flywire/${id}?sync=1`)
      .then(async r => ({ ok: r.ok, json: await r.json() }))
      .then(({ ok, json }) => {
        if (!alive) return
        if (!ok) { toast.error(json.error || 'Could not load this link'); return }
        setData(json)
        onChanged(json)
        if (json.syncError) toast.error(`Couldn't refresh from Flywire: ${json.syncError}`)
      })
      .catch(() => alive && toast.error('Could not load this link'))
      .finally(() => alive && setSyncing(false))
    return () => { alive = false }
  }, [id])

  // The booking's money picture, to show whether the plan still settles it.
  const paymentId = data?.payment?.id
  useEffect(() => {
    if (!paymentId) return
    let alive = true
    fetch(`/api/finance/flywire/lookup?paymentId=${encodeURIComponent(paymentId)}`)
      .then(r => (r.ok ? r.json() : []))
      .then((rows: { amounts: BookingAmounts | null }[]) => alive && setAmounts(rows[0]?.amounts ?? null))
      .catch(() => {})
    return () => { alive = false }
  }, [paymentId])

  /** Ask Flywire for the latest state and say what changed. */
  const refresh = useCallback(async () => {
    if (!data) return
    setSyncing(true)
    try {
      const res = await fetch(`/api/finance/flywire/${id}?sync=1`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      if (json.syncError) throw new Error(json.syncError)
      const newlyPaid = (json.installments as Installment[]).filter(i => i.status === 'PAID' && data.installments.find(o => o.id === i.id)?.status !== 'PAID')
      if (newlyPaid.length) toast.success(`${newlyPaid.map(i => kindLabel(i.kind, i.seq)).join(' + ')} paid ✓ — confirm it in Payments`)
      else if (json.status !== data.status) toast.success(`Status: ${rowStatus(json).label}`)
      else toast.info('No new payment yet')
      setData(json)
      onChanged(json)
    } catch (e) {
      toast.error(`Couldn't check Flywire: ${(e as Error).message}`)
    } finally {
      setSyncing(false)
    }
  }, [data, id, onChanged])

  /** Send a new plan / expiry to Flywire, then reload the page's data (incl. history). */
  const save = useCallback(async (installments: PlanItem[], expirationDate: string | null, success: string) => {
    const res = await fetch(`/api/finance/flywire/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update', installments, expirationDate }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error || 'Failed to save')
    toast.success(success)
    const fresh = await fetch(`/api/finance/flywire/${id}`).then(r => (r.ok ? r.json() : json)).catch(() => json)
    setData(fresh)
    onChanged(fresh)
  }, [id, onChanged])

  const cancelLink = async () => {
    if (!data) return
    const ok = await confirm({
      title: data.amountPaidCents > 0 ? `Cancel the rest of ${data.reference}?` : `Cancel link ${data.reference}?`,
      description: data.amountPaidCents > 0
        ? `${money(data.amountPaidCents, data.currency)} is already paid and stays paid. The guest won't be able to pay the remaining ${money(data.amountCents - data.amountPaidCents, data.currency)} with this link anymore. This can't be undone.`
        : `The guest won't be able to pay ${money(data.amountCents, data.currency)} with this link anymore. This can't be undone — you can create a new link afterwards.`,
      confirmLabel: 'Cancel link',
      cancelLabel: 'Keep it',
      destructive: true,
    })
    if (!ok) return
    const res = await fetch(`/api/finance/flywire/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(json.error || 'Failed to cancel'); return }
    toast.success('Link cancelled')
    const fresh = await fetch(`/api/finance/flywire/${id}`).then(r => r.json()).catch(() => null)
    if (fresh) { setData(fresh); onChanged(fresh) }
  }

  const copy = async (text: string, label = 'Link copied') => {
    try { await navigator.clipboard.writeText(text); toast.success(label) } catch { toast.error('Could not copy') }
  }

  const crumbs = (
    <div className="flex items-center gap-1.5 text-sm">
      <button type="button" onClick={onBack} className="flex items-center gap-1 text-primary hover:underline">
        <ArrowLeft className="h-4 w-4" /> Flywire Links
      </button>
      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
      <span className="font-medium">Request details</span>
    </div>
  )

  if (!data) {
    return (
      <div className="space-y-4">
        {crumbs}
        <div className="rounded-lg border bg-card py-16 text-center text-sm text-muted-foreground">
          {syncing ? <><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading…</> : 'This link could not be loaded.'}
        </div>
      </div>
    )
  }

  const st = rowStatus(data)
  const StIcon = st.icon
  const active = data.status === 'ACTIVE'
  const toConfirm = data.installments.filter(i => i.status === 'PAID' && i.payment?.status === 'pending_confirmation')
  const TABS: { key: DetailTab; label: string }[] = [
    { key: 'details', label: 'Details' },
    { key: 'installments', label: data.mode === 'INSTALLMENTS' ? `Installments & Payments (${data.installments.length})` : 'Installments & Payments' },
    { key: 'history', label: 'History' },
  ]

  return (
    <div className="space-y-4">
      {crumbs}

      {/* Title + actions */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-bold tracking-tight flex flex-wrap items-center gap-2">
            {data.booking?.customer.name ?? payerName(data)}
            <StatusBadge tone={st.tone} size="sm"><StIcon />{st.label}</StatusBadge>
            {data.environment !== 'production' && <StatusBadge tone="warning" size="sm" dot>Sandbox</StatusBadge>}
          </h1>
          <p className="text-xs text-muted-foreground">
            {data.reference}{data.booking ? ` · ${data.booking.bookingCode}` : ''}{data.payment ? ` · ${data.payment.invoiceNumber}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button variant="outline" size="sm" className="h-8" onClick={refresh} disabled={syncing}>
            <RefreshCw className={`h-4 w-4 mr-1.5 ${syncing ? 'animate-spin' : ''}`} /> Check payment
          </Button>
          {active && (
            <Button size="sm" className="h-8 bg-success hover:bg-success/90 text-success-foreground" asChild>
              <a href={waShareUrl(data.payerPhone, shareMessage(data, data.payment?.invoiceNumber))} target="_blank" rel="noreferrer">
                <MessageCircle className="h-4 w-4 mr-1.5" /> WhatsApp
              </a>
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="h-8 w-8"><MoreHorizontal className="h-4 w-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => copy(data.publicLink)}><Copy className="h-4 w-4 mr-2" /> Copy link</DropdownMenuItem>
              <DropdownMenuItem onClick={() => copy(shareMessage(data, data.payment?.invoiceNumber), 'Message copied')}><Copy className="h-4 w-4 mr-2" /> Copy message for guest</DropdownMenuItem>
              <DropdownMenuItem asChild><a href={data.publicLink} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4 mr-2" /> Open payment page</a></DropdownMenuItem>
              {['ACTIVE', 'EXPIRED'].includes(data.status) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={cancelLink}><Ban className="h-4 w-4 mr-2" /> Cancel link</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {toConfirm.length > 0 && (
        <div className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs flex gap-2">
          <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
          <span>
            <b className="text-success">Next step:</b> open Payments › {toConfirm.map(i => i.payment!.invoiceNumber).join(' and ')} and press <b>Confirm Payment</b> — that books it onto the booking.
          </span>
        </div>
      )}

      {/* Tabs */}
      <div className="rounded-lg border bg-card">
        <div className="flex gap-1 overflow-x-auto border-b px-3">
          {TABS.map(t => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)}
              className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide transition-colors ${tab === t.key ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="p-5">
          {tab === 'details' && <DetailsTab data={data} onSave={save} onCopy={copy} />}
          {tab === 'installments' && (
            <PlanEditor
              key={data.installments.map(i => `${i.id}:${i.amountCents}:${day(i.dueDate)}:${i.status}`).join('|')}
              data={data} amounts={amounts} onSave={save}
            />
          )}
          {tab === 'history' && <HistoryTab data={data} />}
        </div>
      </div>
    </div>
  )
}

/* ─────────────────────────────── Details ─────────────────────────────── */

function Field({ label, children, className = '' }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 text-sm">{children}</div>
    </div>
  )
}

function DetailsTab({ data, onSave, onCopy }: {
  data: Detail
  onSave: (plan: PlanItem[], expiry: string | null, success: string) => Promise<void>
  onCopy: (text: string) => void
}) {
  const st = rowStatus(data)
  const dues = data.installments.map(i => day(i.dueDate)).filter(Boolean)
  const remaining = data.amountCents - data.amountPaidCents
  const na = <span className="text-muted-foreground">N/A</span>

  return (
    <div className="space-y-6">
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Payment for">
          <span className="font-medium">{data.booking?.bookingCode ?? '—'}</span>
          {data.description && <div className="text-xs text-muted-foreground">{data.description}</div>}
        </Field>
        <Field label="Status">
          <span className="flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${data.status === 'ACTIVE' ? 'bg-primary' : data.status === 'PAID' ? 'bg-success' : data.status === 'FAILED' ? 'bg-destructive' : 'bg-muted-foreground'}`} />{st.label}</span>
        </Field>
        <Field label="Invoice">
          {data.payment ? <>{data.payment.invoiceNumber} <span className="text-xs text-muted-foreground">· {data.payment.status.replace(/_/g, ' ')}</span></> : na}
        </Field>
        <Field label="Created">
          {formatDate(data.createdAt, 'datetimeShort')}
          <div className="text-xs text-muted-foreground">by {data.createdByName ?? 'Finance'}</div>
        </Field>
      </div>

      <div className="grid gap-5 border-t pt-5 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Total amount"><span className="text-2xl font-bold tabular-nums">{money(data.amountCents, data.currency)}</span></Field>
        <Field label="Remaining amount">
          <span className="text-base font-semibold tabular-nums">{money(remaining, data.currency)}</span>
          {data.amountPaidCents > 0 && <div className="text-xs text-success">{money(data.amountPaidCents, data.currency)} paid</div>}
        </Field>
        <Field label="Number of installments">{data.installments.length}</Field>
        <Field label="Start date — End date">
          {dues.length ? <>{formatDate(dues[0], 'medium', { utc: true })} <span className="text-muted-foreground">—</span> {formatDate(dues[dues.length - 1], 'medium', { utc: true })}</> : na}
        </Field>
      </div>

      <ExpiryEditor key={data.expiresAt ?? 'none'} data={data} onSave={onSave} />

      <Field label="Payment request link">
        <div className="flex max-w-3xl items-center gap-1 rounded-md bg-muted/50 py-1 pl-3 pr-1">
          <span className="min-w-0 flex-1 truncate font-mono text-xs">{data.publicLink}</span>
          <Button variant="ghost" size="icon" className="h-7 w-7" title="Copy link" onClick={() => onCopy(data.publicLink)}><Copy className="h-3.5 w-3.5" /></Button>
          <Button variant="ghost" size="icon" className="h-7 w-7" title="Open payment page" asChild>
            <a href={data.publicLink} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" /></a>
          </Button>
        </div>
      </Field>

      <div className="grid gap-5 border-t pt-5 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Booking reference (Flywire)"><span className="font-mono text-xs">{data.reference}</span></Field>
        <Field label="Card for later payments">{data.autoCharge ? 'Saved — later payments charge it automatically' : 'Guest pays each payment from the link'}</Field>
        <Field label="Last checked with Flywire">{data.lastSyncedAt ? formatDate(data.lastSyncedAt, 'datetimeShort') : na}</Field>
      </div>

      <div className="grid gap-5 border-t pt-5 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Sender">{payerName(data)}</Field>
        <Field label="Email"><span className="break-all">{data.payerEmail ?? na}</span></Field>
        <Field label="Telephone">{data.payerPhone ?? na}</Field>
        <Field label="Opened by guest">{data.viewedAt ? formatDate(data.viewedAt, 'datetimeShort') : <span className="text-muted-foreground">Not yet</span>}</Field>
      </div>
    </div>
  )
}

function ExpiryEditor({ data, onSave }: { data: Detail; onSave: (plan: PlanItem[], expiry: string | null, success: string) => Promise<void> }) {
  const original = day(data.expiresAt)
  const [expiry, setExpiry] = useState(original)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = data.status === 'ACTIVE'
  const dues = data.installments.map(i => day(i.dueDate)).filter(Boolean)
  const lastDue = dues[dues.length - 1] || null
  const changed = expiry !== original
  const bad = !!expiry && (expiry <= ymd(new Date()) || (!!lastDue && expiry < lastDue))

  if (!active) {
    return <Field label="Expiration date">{original ? formatDate(original, 'medium', { utc: true }) : 'Never'}</Field>
  }

  const submit = async () => {
    setSaving(true); setError(null)
    try {
      await onSave(currentPlan(data), expiry || null, expiry ? `Link now expires ${formatDate(expiry, 'medium', { utc: true })}` : 'Link no longer expires')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Field label="Expiration date">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Input type="date" className="h-9 w-44 pr-8" value={expiry} min={lastDue ?? plusDays(1)} onChange={e => setExpiry(e.target.value)} />
          {expiry && (
            <button type="button" title="No expiry" onClick={() => setExpiry('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-primary hover:text-primary/70">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        {!expiry && <span className="text-xs text-muted-foreground">Never expires</span>}
        {lastDue && (
          <button type="button" onClick={() => setExpiry(plusDays(7, new Date(lastDue)))} className="rounded-full border px-2 py-0.5 text-[11px] hover:bg-muted">7 days after last payment</button>
        )}
        {changed && (
          <span className="flex gap-1.5">
            <Button size="sm" className="h-8" onClick={submit} disabled={saving || bad}>{saving && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Save</Button>
            <Button size="sm" variant="ghost" className="h-8" onClick={() => { setExpiry(original); setError(null) }} disabled={saving}>Cancel</Button>
          </span>
        )}
      </div>
      {bad && <p className="mt-1 text-[11px] text-destructive">Pick a future date, not before the last payment is due{lastDue ? ` (${formatDate(lastDue, 'medium', { utc: true })})` : ''}.</p>}
      {error && <p className="mt-1 text-[11px] text-destructive">{error}</p>}
    </Field>
  )
}

/* ─────────────────────────── Installments & Payments ─────────────────────────── */

type Part = { id: string | null; amount: string; due: string; inst: Installment | null }

function PlanEditor({ data, amounts, onSave }: {
  data: Detail
  amounts: BookingAmounts | null
  onSave: (plan: PlanItem[], expiry: string | null, success: string) => Promise<void>
}) {
  const initialParts = (): Part[] => data.installments.map(i => ({ id: i.id, amount: (i.amountCents / 100).toFixed(2), due: day(i.dueDate), inst: i }))
  const [parts, setParts] = useState<Part[]>(initialParts)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const editable = data.status === 'ACTIVE'
  const closed = ['CANCELLED', 'EXPIRED'].includes(data.status)
  const isLocked = (p: Part) => p.inst?.status === 'PAID'
  const n = parts.length
  const nums = parts.map(p => parseAmt(p.amount))
  const total = r2(nums.reduce((s, x) => s + x, 0))
  const paid = r2(parts.reduce((s, p) => s + (isLocked(p) ? (p.inst!.amountPaidCents || p.inst!.amountCents) / 100 : 0), 0))
  // Still to come in for the booking: unpaid payments + paid ones Finance hasn't confirmed yet.
  const stillFromPlan = r2(parts.reduce((s, p, i) => s + (isLocked(p) && p.inst?.payment?.status === 'confirmed' ? 0 : nums[i]), 0))
  const diff = amounts ? r2(stillFromPlan - amounts.remaining) : null
  const today = ymd(new Date())

  const dateError = (p: Part, i: number) => {
    if (isLocked(p)) return null
    if (n > 1 && !p.due) return 'Pick a due date'
    const unchanged = !!p.inst && day(p.inst.dueDate) === p.due
    if (p.due && p.due <= today && !unchanged) return 'Must be tomorrow or later'
    if (i > 0 && p.due && parts[i - 1].due && p.due <= parts[i - 1].due) return 'Must be after the payment before'
    return null
  }
  const anyDateError = parts.some((p, i) => dateError(p, i))
  const amountsOk = nums.every(x => x > 0)
  const changed = JSON.stringify(parts.map(p => [p.id, parseAmt(p.amount).toFixed(2), p.due]))
    !== JSON.stringify(initialParts().map(p => [p.id, parseAmt(p.amount).toFixed(2), p.due]))

  // If the plan now runs past the link's expiry, move the expiry along with it.
  const lastDue = parts[n - 1]?.due || null
  const expiry = day(data.expiresAt) || null
  const newExpiry = expiry && lastDue && expiry < lastDue ? plusDays(7, new Date(lastDue)) : expiry

  const setPart = (i: number, patch: Partial<Part>) => setParts(prev => prev.map((p, j) => (j === i ? { ...p, ...patch } : p)))

  /** New payment before the last unpaid one: takes half of it, due halfway. */
  const addPart = () => {
    if (n >= MAX_INSTALLMENTS) return
    const last = parts[n - 1]
    if (isLocked(last) || n === 1) {
      const from = last.due && last.due > today ? last.due : today
      setParts([
        ...parts.map((p, i) => (i === 0 && !p.due && !isLocked(p) ? { ...p, due: plusDays(1) } : p)),
        { id: null, amount: '', due: plusDays(30, new Date(from)), inst: null },
      ])
      return
    }
    const prevDue = parts[n - 2].due && parts[n - 2].due > today ? parts[n - 2].due : plusDays(1)
    const half = r2(parseAmt(last.amount) / 2)
    const added: Part = { id: null, amount: half.toFixed(2), due: last.due && last.due > prevDue ? midDate(prevDue, last.due) : plusDays(15, new Date(prevDue)), inst: null }
    setParts([...parts.slice(0, -1), added, { ...last, amount: r2(parseAmt(last.amount) - half).toFixed(2) }])
  }

  /** Spread the unpaid payments after the first evenly, keeping their total. */
  const splitEvenly = () => {
    const idx = parts.map((_, i) => i).filter(i => i > 0 && !isLocked(parts[i]))
    if (idx.length < 2) return
    const sum = r2(idx.reduce((s, i) => s + nums[i], 0))
    const each = Math.floor((sum / idx.length) * 100) / 100
    setParts(parts.map((p, i) => (!idx.includes(i) ? p : { ...p, amount: (i === idx[idx.length - 1] ? r2(sum - each * (idx.length - 1)) : each).toFixed(2) })))
  }

  const submit = async () => {
    setSaving(true); setError(null)
    try {
      await onSave(parts.map((p, i) => ({ id: p.id, amount: nums[i], dueDate: p.due || null })), newExpiry, 'Payment plan updated — Flywire emails the guest the new plan')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const splittable = parts.filter((p, i) => i > 0 && !isLocked(p)).length > 1

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              <th className="w-10 pb-2 font-medium">#</th>
              <th className="pb-2 font-medium">Payment</th>
              <th className="pb-2 font-medium">Due date</th>
              <th className="pb-2 font-medium">Status</th>
              <th className="pb-2 font-medium">Invoice</th>
              <th className="pb-2 text-right font-medium">Amount</th>
              {editable && <th className="w-8 pb-2" />}
            </tr>
          </thead>
          <tbody className="divide-y">
            {parts.map((p, i) => {
              const locked = isLocked(p)
              const is = instStatus(p.inst?.status ?? 'NOT_INITIATED')
              const err = editable ? dateError(p, i) : null
              const removable = editable && !locked && i > 0
              return (
                <tr key={p.id ?? `new-${i}`} className={locked ? 'bg-success/5' : ''}>
                  <td className="py-2.5 align-top">
                    <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-semibold ${locked ? 'bg-success/15 text-success' : 'bg-muted text-muted-foreground'}`}>
                      {locked ? '✓' : i + 1}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 align-top">
                    <div className="mt-0.5 font-medium">{kindLabel(kindAt(i, n), i + 1)}</div>
                    {!p.id && <span className="rounded bg-primary/10 px-1 text-[10px] font-medium text-primary">new</span>}
                  </td>
                  <td className="py-2.5 pr-3 align-top">
                    {editable && !locked ? (
                      <>
                        <Input type="date" className={`h-8 w-40 ${err ? 'border-destructive' : ''}`} value={p.due} min={plusDays(1)} onChange={e => setPart(i, { due: e.target.value })} />
                        {err && <div className="mt-0.5 text-[10px] text-destructive">{err}</div>}
                      </>
                    ) : (
                      <span className="mt-0.5 inline-block">{p.due ? formatDate(p.due, 'medium', { utc: true }) : '—'}</span>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 align-top">
                    <div className="mt-0.5 flex items-center gap-1.5">
                      <span className={`h-2 w-2 rounded-full ${closed && !locked ? 'bg-muted-foreground/40' : is.bar}`} />
                      <span>{!p.inst ? 'Not created yet' : closed && !locked ? (data.status === 'EXPIRED' ? 'Expired' : 'Cancelled') : is.label}</span>
                    </div>
                    {p.inst?.paidAt && <div className="text-[11px] text-muted-foreground">{formatDate(p.inst.paidAt, 'datetimeShort')}</div>}
                  </td>
                  <td className="py-2.5 pr-3 align-top text-xs">
                    <div className="mt-1">
                      {p.inst?.payment
                        ? <>{p.inst.payment.invoiceNumber}{p.inst.payment.status === 'pending_confirmation' ? <span className="text-success"> · to confirm</span> : p.inst.payment.status === 'confirmed' ? <span className="text-muted-foreground"> · confirmed</span> : ''}</>
                        : <span className="text-muted-foreground">{i > 0 ? 'made when paid' : '—'}</span>}
                    </div>
                  </td>
                  <td className="py-2.5 text-right align-top">
                    {editable && !locked ? (
                      <div className="ml-auto flex w-44 overflow-hidden rounded-md border focus-within:ring-2 focus-within:ring-ring">
                        <span className="flex items-center border-r bg-muted px-2 text-xs text-muted-foreground">{data.currency}</span>
                        <input inputMode="decimal" className="h-8 w-full bg-transparent px-2 text-right text-sm font-semibold tabular-nums outline-none" value={p.amount} onChange={e => setPart(i, { amount: e.target.value })} />
                      </div>
                    ) : (
                      <span className="mt-0.5 inline-block font-semibold tabular-nums">{formatMoney(parseAmt(p.amount), { currency: data.currency })}</span>
                    )}
                  </td>
                  {editable && (
                    <td className="py-2.5 pl-1 align-top">
                      {removable && (
                        <button type="button" onClick={() => setParts(parts.filter((_, j) => j !== i))} className="mt-1.5 text-muted-foreground hover:text-destructive" title="Remove this payment">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4 border-t pt-4">
        <div className="flex flex-wrap gap-2">
          {editable && (
            <>
              <Button type="button" variant="outline" size="sm" className="h-8" onClick={addPart} disabled={n >= MAX_INSTALLMENTS}>
                <Plus className="h-3.5 w-3.5 mr-1" /> Add installment
              </Button>
              {splittable && (
                <Button type="button" variant="outline" size="sm" className="h-8" onClick={splitEvenly}>
                  <Divide className="h-3.5 w-3.5 mr-1" /> Split evenly
                </Button>
              )}
            </>
          )}
        </div>
        <div className="w-full max-w-sm space-y-1 text-xs">
          <div className="flex justify-between"><span className="text-muted-foreground">Plan total</span><span className="font-semibold tabular-nums">{formatMoney(total, { currency: data.currency })}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Paid</span><span className="tabular-nums text-success">{formatMoney(paid, { currency: data.currency })}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Remaining</span><span className="tabular-nums">{formatMoney(r2(total - paid), { currency: data.currency })}</span></div>
          {amounts && editable && (
            <div className={`flex justify-between border-t pt-1 font-medium ${diff !== null && Math.abs(diff) < 0.01 ? 'text-success' : 'text-warning'}`}>
              <span>{diff !== null && Math.abs(diff) < 0.01 ? '✓ Plan settles the booking' : `Booking still to collect ${formatMoney(amounts.remaining, { currency: data.currency })}`}</span>
              <span>{diff === null || Math.abs(diff) < 0.01 ? '' : diff > 0 ? `${formatMoney(diff, { currency: data.currency })} over` : `${formatMoney(-diff, { currency: data.currency })} short`}</span>
            </div>
          )}
        </div>
      </div>

      {editable && changed && (
        <div className="sticky bottom-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background/95 px-4 py-2.5 shadow-md backdrop-blur">
          <div className="text-xs">
            <p className="font-medium flex items-center gap-1.5"><Pencil className="h-3.5 w-3.5 text-primary" /> Unsaved changes to the plan</p>
            <p className="text-muted-foreground">
              Same link — Flywire emails the guest the new plan.
              {newExpiry !== expiry && newExpiry ? ` Link expiry moves to ${formatDate(newExpiry, 'medium', { utc: true })}.` : ''}
              {!amountsOk ? ' Every payment needs an amount.' : ''}
            </p>
            {error && <p className="mt-0.5 text-destructive flex items-center gap-1"><AlertTriangle className="h-3 w-3" />{error}</p>}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => { setParts(initialParts()); setError(null) }} disabled={saving}>Discard</Button>
            <Button size="sm" onClick={submit} disabled={saving || !amountsOk || anyDateError}>
              {saving && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />} Save changes
            </Button>
          </div>
        </div>
      )}
      {!editable && (
        <p className="text-xs text-muted-foreground">This link is {data.status.toLowerCase()} — its plan can no longer be changed.</p>
      )}
    </div>
  )
}

/* ─────────────────────────────── History ─────────────────────────────── */

function HistoryTab({ data }: { data: Detail }) {
  const guest = payerName(data)
  const acts = data.activity ?? []
  type Ev = { at: string; icon: React.ElementType; tone: string; event: string; detail?: string; by: string }
  const evs: Ev[] = []
  for (const a of acts) {
    if (a.action === 'CREATE') evs.push({ at: a.createdAt, icon: PlusCircle, tone: 'text-primary', event: 'Created', by: a.userName })
    else if (a.action === 'UPDATE') evs.push({ at: a.createdAt, icon: Pencil, tone: 'text-info', event: 'Plan edited', detail: a.detail?.replace(/^Edited Flywire link [^:]+:\s*/, '') ?? undefined, by: a.userName })
    else if (a.action === 'CANCEL') evs.push({ at: a.createdAt, icon: Ban, tone: 'text-destructive', event: 'Cancelled', by: a.userName })
  }
  if (!acts.some(a => a.action === 'CREATE')) evs.push({ at: data.createdAt, icon: PlusCircle, tone: 'text-primary', event: 'Created', by: data.createdByName ?? 'Finance' })
  if (data.cancelledAt && !acts.some(a => a.action === 'CANCEL')) evs.push({ at: data.cancelledAt, icon: Ban, tone: 'text-destructive', event: 'Cancelled', by: '—' })
  if (data.viewedAt) evs.push({ at: data.viewedAt, icon: Eye, tone: 'text-muted-foreground', event: 'Seen', detail: 'Guest opened the payment page', by: guest })
  for (const i of data.installments.filter(x => x.paidAt)) {
    evs.push({ at: i.paidAt!, icon: CheckCircle2, tone: 'text-success', event: 'Payment received', detail: `${kindLabel(i.kind, i.seq)} · ${money(i.amountPaidCents || i.amountCents, data.currency)}${i.payment ? ` · ${i.payment.invoiceNumber}` : ''}`, by: guest })
  }
  for (const e of data.events ?? []) {
    if (['payment_request.viewed', 'payment_request.fully_paid', 'payment_request.installment_paid'].includes(e.type)) continue
    const failed = e.type.includes('failed')
    evs.push({ at: e.receivedAt, icon: failed ? AlertTriangle : e.type.includes('expired') ? Hourglass : CheckCircle2, tone: failed ? 'text-destructive' : 'text-muted-foreground', event: EVENT_LABEL[e.type] ?? e.type, by: 'Flywire' })
  }
  evs.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())

  return (
    <div className="space-y-5">
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Receiving account">
          {data.currency} — {data.recipientId ?? 'Flywire'} {data.environment === 'production' ? '' : <span className="text-muted-foreground">(sandbox)</span>}
        </Field>
        <Field label="Total requested amount"><span className="font-semibold tabular-nums">{money(data.amountCents, data.currency)}</span></Field>
        <Field label="Total received"><span className="tabular-nums">{money(data.amountPaidCents, data.currency)}</span></Field>
      </div>

      <div className="overflow-x-auto border-t pt-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              <th className="pb-2 font-medium">Date</th>
              <th className="pb-2 font-medium">Event</th>
              <th className="pb-2 font-medium">User</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {evs.map((e, k) => {
              const Icon = e.icon
              return (
                <tr key={k}>
                  <td className="whitespace-nowrap py-2.5 pr-4 align-top tabular-nums">{formatDate(e.at, 'datetimeShort')}</td>
                  <td className="py-2.5 pr-4 align-top">
                    <div className="flex items-center gap-2"><Icon className={`h-4 w-4 shrink-0 ${e.tone}`} /><span className="font-medium">{e.event}</span></div>
                    {e.detail && <div className="ml-6 text-xs text-muted-foreground">{e.detail}</div>}
                  </td>
                  <td className="py-2.5 align-top">{e.by}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">Payments and &ldquo;seen&rdquo; come from Flywire (callbacks or Check payment); created / edited / cancelled are done from the ERP.</p>
    </div>
  )
}
