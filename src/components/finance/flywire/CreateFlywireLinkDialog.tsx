'use client'

// "Create Flywire payment link" — used from Finance › Flywire Links (pick an open invoice)
// and from Payments › Generate Invoice (invoice already known, amount prefilled).
// Steps: pick invoice → amounts (one payment, or a payment plan: deposit, optional middle
// payments, balance — all on one link) + payer →
// success screen with the link big and one-click WhatsApp / Email / Copy.

import { useEffect, useMemo, useState } from 'react'
import { DialogDescription, Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { StatusBadge } from '@/components/ui/status-badge'
import { toast } from 'sonner'
import {
  Loader2, Search, CheckCircle2, Copy, ExternalLink, MessageCircle, Mail, Link2, AlertTriangle, ChevronLeft, CalendarClock,
  Plus, Trash2, Divide, CalendarRange,
} from 'lucide-react'
import { formatDate, formatMoney } from '@/lib/format'

export type BookingAmounts = {
  publishedTotal: number
  agentName: string | null
  commissionPct: number
  commission: number
  clawback: number
  totalDue: number
  paid: number
  awaitingConfirmation: { id: string; amount: number }[]
  remaining: number
  depositDueDate: string | null
  finalDueDate: string | null
}

export type FlywireInvoiceOption = {
  id: string
  invoiceNumber: string
  paymentType: string
  amount: number
  status: string
  bookingId: string
  bookingCode: string
  guestName: string
  balance: number
  payer: { firstName: string; lastName: string; email: string; phone: string }
  activeLink: { id: string; reference: string; publicLink: string } | null
  amounts: BookingAmounts | null
}

export type CreatedFlywireLink = {
  id: string
  reference: string
  publicLink: string
  mode: string
  currency: string
  amountCents: number
  invoiceAmount: number
  payerFirstName: string | null
  payerEmail: string | null
  payerPhone: string | null
  installments: { seq: number; kind: string; amountCents: number; dueDate: string | null }[]
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Skip the invoice picker — e.g. opened from an invoice in Payments. */
  paymentId?: string | null
  /** Prefill the (deposit) amount — what Finance typed on the invoice. */
  defaultAmount?: number | null
  environment?: 'sandbox' | 'production'
  onCreated?: (link: CreatedFlywireLink) => void
}

const INVOICE_STATUS_LABEL: Record<string, string> = {
  requested: 'Needs Invoice', invoice_ready: 'Invoice Ready', pending_confirmation: 'Proof Submitted', rejected: 'Rejected',
}

const usd = (n: number) => formatMoney(n, { currency: 'USD' })
const MAX_PARTS = 12
/** Deposit · Payment 2 · … · Balance — same names as the server (src/lib/flywire.ts › installmentLabel). */
export const partLabel = (kind: string, seq: number) =>
  kind === 'DEPOSIT' ? 'Deposit' : kind === 'BALANCE' ? 'Balance' : kind === 'INSTALLMENT' ? `Payment ${seq}` : 'Payment'
const kindAt = (i: number, n: number) => (i === 0 ? 'DEPOSIT' : i === n - 1 ? 'BALANCE' : 'INSTALLMENT')
const daysBetween = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 864e5)
const r2 = (n: number) => Math.round(n * 100) / 100
const parseAmt = (v: string) => parseFloat(v.replace(/,/g, '')) || 0
const ymd = (d: Date) => d.toISOString().slice(0, 10)
function plusDays(n: number, from = new Date()) {
  const d = new Date(from); d.setDate(d.getDate() + n)
  return ymd(d)
}
/** A booking due date as YYYY-MM-DD, or the fallback when it's missing or not after `notBefore`. */
const dueOr = (d: string | null | undefined, fallback: string, notBefore: string) => {
  const v = d ? d.slice(0, 10) : null
  return v && v > notBefore ? v : fallback
}

export function waShareUrl(phone: string | null | undefined, text: string) {
  const digits = (phone ?? '').replace(/[^\d]/g, '')
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
}

type ShareLink = {
  publicLink: string
  payerFirstName?: string | null
  amountCents: number
  currency: string
  installments?: { kind: string; seq: number; amountCents: number; dueDate: string | null }[]
}

export function shareMessage(link: ShareLink, invoiceLabel?: string | null) {
  const fmt = (c: number) => formatMoney(c / 100, { currency: link.currency })
  const plan = (link.installments ?? []).filter(i => i.kind !== 'FULL')
  const intro = plan.length > 1
    ? `Please use this secure Flywire link for your payment of ${fmt(link.amountCents)}${invoiceLabel ? ` (${invoiceLabel})` : ''}:\n${plan.map(i => `• ${partLabel(i.kind, i.seq)}: ${fmt(i.amountCents)}${i.dueDate ? ` — due ${formatDate(i.dueDate, 'medium', { utc: true })}` : ''}`).join('\n')}`
    : `Please use this secure Flywire link to pay ${fmt(link.amountCents)}${invoiceLabel ? ` for ${invoiceLabel}` : ''}:`
  return `Dear ${link.payerFirstName || 'Guest'},\n\n${intro}\n${link.publicLink}\n\nYou can pay by card or bank transfer in your own currency. Thank you!`
}

export default function CreateFlywireLinkDialog(props: Props) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[92vh] overflow-y-auto">
        {/* Mounted only while open, so every opening starts from a clean form. */}
        {props.open && <FlywireLinkBody {...props} />}
      </DialogContent>
    </Dialog>
  )
}

function FlywireLinkBody({ onOpenChange, paymentId, defaultAmount, environment, onCreated }: Props) {
  const [step, setStep] = useState<'pick' | 'form' | 'done'>(paymentId ? 'form' : 'pick')
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<FlywireInvoiceOption[]>([])
  const [searching, setSearching] = useState(false)
  const [invoice, setInvoice] = useState<FlywireInvoiceOption | null>(null)
  const [loadingInvoice, setLoadingInvoice] = useState(!!paymentId)

  const [mode, setMode] = useState<'SINGLE' | 'INSTALLMENTS'>('SINGLE')
  const [amount, setAmount] = useState('')          // SINGLE
  // INSTALLMENTS — first = deposit (on the chosen invoice), last = balance, middle = Payment 2, 3, …
  const [parts, setParts] = useState<{ amount: string; due: string }[]>([
    { amount: '', due: plusDays(1) }, { amount: '', due: plusDays(30) },
  ])
  // The last payment follows "still to collect − the others" until Finance types its amount.
  const [lastTouched, setLastTouched] = useState(false)
  const [autoCharge, setAutoCharge] = useState(false)

  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [country, setCountry] = useState('')
  const [expiry, setExpiry] = useState(plusDays(14))
  const [sendEmail, setSendEmail] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<CreatedFlywireLink | null>(null)

  /** Load one invoice with its booking money picture, then prefill everything. */
  const fetchInvoice = (id: string, prefillAmount?: number | null) => {
    fetch(`/api/finance/flywire/lookup?paymentId=${encodeURIComponent(id)}`)
      .then(r => r.ok ? r.json() : [])
      .then((rows: FlywireInvoiceOption[]) => {
        const o = rows[0]
        if (!o) { setError('Invoice not found'); return }
        setInvoice(o)
        const a = o.amounts
        const remaining = a?.remaining ?? o.balance
        // What Sales asked for (or what Finance typed on the invoice), else what's left.
        const requested = prefillAmount && prefillAmount > 0 ? prefillAmount : o.amount > 0 ? o.amount : remaining
        const installmentsFit = o.paymentType !== 'PELUNASAN' && remaining - requested > 0.009
        setMode(installmentsFit ? 'INSTALLMENTS' : 'SINGLE')
        setAmount(requested > 0 ? requested.toFixed(2) : '')
        const depDue = dueOr(a?.depositDueDate, plusDays(1), ymd(new Date()))
        setParts([
          { amount: requested > 0 ? requested.toFixed(2) : '', due: depDue },
          { amount: Math.max(0, r2(remaining - requested)).toFixed(2), due: dueOr(a?.finalDueDate, plusDays(30, new Date(depDue)), depDue) },
        ])
        setLastTouched(false)
        setFirstName(o.payer.firstName); setLastName(o.payer.lastName)
        setEmail(o.payer.email); setPhone(o.payer.phone)
      })
      .catch(() => setError('Could not load the invoice'))
      .finally(() => setLoadingInvoice(false))
  }
  const pickInvoice = (id: string) => {
    setLoadingInvoice(true); setStep('form'); setError(null)
    fetchInvoice(id)
  }

  useEffect(() => {
    if (paymentId) fetchInvoice(paymentId, defaultAmount)
  }, [paymentId])

  // Debounced invoice search for the picker.
  useEffect(() => {
    if (step !== 'pick') return
    const t = setTimeout(() => {
      setSearching(true)
      fetch(`/api/finance/flywire/lookup?q=${encodeURIComponent(query)}`)
        .then(r => r.ok ? r.json() : [])
        .then(setOptions)
        .catch(() => setOptions([]))
        .finally(() => setSearching(false))
    }, 250)
    return () => clearTimeout(t)
  }, [query, step])

  const a = invoice?.amounts ?? null
  const remaining = a?.remaining ?? invoice?.balance ?? 0
  const partNums = parts.map(x => parseAmt(x.amount))
  const depositNum = partNums[0] ?? 0
  const amountNum = parseAmt(amount)
  const total = mode === 'SINGLE' ? amountNum : r2(partNums.reduce((s, n) => s + n, 0))
  const diff = r2(total - remaining)
  const canInstallments = !!invoice && invoice.paymentType !== 'PELUNASAN'

  /** Last payment = still to collect − all the others (unless Finance typed it). */
  const withAutoLast = (list: { amount: string; due: string }[], touched = lastTouched) => {
    if (touched || list.length < 2) return list
    const others = list.slice(0, -1).reduce((s, x) => s + parseAmt(x.amount), 0)
    return list.map((x, i) => i === list.length - 1 ? { ...x, amount: Math.max(0, r2(remaining - others)).toFixed(2) } : x)
  }
  const setPart = (i: number, patch: Partial<{ amount: string; due: string }>) => {
    const isLastAmount = i === parts.length - 1 && patch.amount !== undefined
    if (isLastAmount) setLastTouched(true)
    const next = parts.map((x, j) => j === i ? { ...x, ...patch } : x)
    setParts(isLastAmount ? next : withAutoLast(next))
  }
  const setDepositTo = (n: number) => setPart(0, { amount: r2(n).toFixed(2) })

  /** Everything after the deposit split equally (the last one absorbs the rounding cents). */
  const splitEvenly = (list = parts) => {
    const n = list.length - 1
    const rest = Math.max(0, r2(remaining - parseAmt(list[0].amount)))
    const each = Math.floor((rest / n) * 100) / 100
    setLastTouched(false)
    setParts(list.map((x, i) => i === 0 ? x : { ...x, amount: (i === list.length - 1 ? r2(rest - each * (n - 1)) : each).toFixed(2) }))
  }
  /** Due dates evenly spaced between the deposit's and the balance's. */
  const spreadDates = (list = parts) => {
    const first = list[0].due, last = list[list.length - 1].due
    const span = Math.max(daysBetween(first, last), list.length - 1)
    return list.map((x, i) => i === 0 ? x : { ...x, due: i === list.length - 1 ? plusDays(span, new Date(first)) : plusDays(Math.round(span * i / (list.length - 1)), new Date(first)) })
  }
  const addPart = () => {
    if (parts.length >= MAX_PARTS) return
    const next = [...parts.slice(0, -1), { amount: '0', due: parts[parts.length - 1].due }, parts[parts.length - 1]]
    splitEvenly(spreadDates(next))
  }
  const removePart = (i: number) => {
    const next = parts.filter((_, j) => j !== i)
    setParts(withAutoLast(next))
  }

  const phoneWarn = phone.trim() !== '' && !phone.trim().startsWith('+')
  const lastDue = mode === 'INSTALLMENTS' ? parts[parts.length - 1].due : null
  const expiryTooEarly = !!expiry && !!lastDue && expiry < lastDue
  const datesBad = mode === 'INSTALLMENTS' && parts.some((x, i) => !x.due || (i === 0 ? x.due <= ymd(new Date()) : x.due <= parts[i - 1].due))
  const amountsOk = mode === 'SINGLE' ? amountNum > 0 : partNums.every(n => n > 0)
  const canSubmit = !!invoice && amountsOk && !datesBad && !expiryTooEarly && firstName.trim() && lastName.trim()
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && !saving

  const submit = async () => {
    if (!invoice || !canSubmit) return
    setSaving(true); setError(null)
    try {
      const res = await fetch('/api/finance/flywire', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentId: invoice.id,
          mode,
          ...(mode === 'SINGLE'
            ? { amount: amountNum }
            : { installments: parts.map((x, i) => ({ amount: partNums[i], dueDate: x.due })), autoCharge }),
          payer: { firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim(), phone: phone.trim(), country: country.trim() },
          expirationDate: expiry || null,
          sendEmail,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Failed to create link')
      setCreated(json)
      setStep('done')
      onCreated?.(json)
      toast.success('Flywire payment link created')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const message = useMemo(() => created ? shareMessage(created, invoice?.invoiceNumber) : '', [created, invoice])

  const copy = async (text: string, label = 'Link copied') => {
    try { await navigator.clipboard.writeText(text); toast.success(label) } catch { toast.error('Could not copy') }
  }

  const chip = (label: string, onClick: () => void, active = false) => (
    <button key={label} type="button" onClick={onClick}
      className={`text-[11px] rounded-full border px-2 py-0.5 hover:bg-muted ${active ? 'bg-primary/10 border-primary/40 text-primary' : ''}`}>
      {label}
    </button>
  )

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Link2 className="h-5 w-5 text-primary" />
          {step === 'done' ? 'Payment link ready' : 'New Flywire payment link'}
          {environment === 'sandbox' && <StatusBadge tone="warning" size="sm">Sandbox</StatusBadge>}
        </DialogTitle>
        <DialogDescription>
          {step === 'pick' && 'Step 1 of 2 — pick the invoice the guest is paying.'}
          {step === 'form' && 'Step 2 of 2 — check the amounts and who pays.'}
          {step === 'done' && 'Send it to the guest. Each payment shows up here automatically.'}
        </DialogDescription>
      </DialogHeader>

      {/* ── Step 1: pick invoice ─────────────────────────────── */}
      {step === 'pick' && (
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input autoFocus className="pl-9" placeholder="Booking code, invoice no. or guest name…" value={query} onChange={e => setQuery(e.target.value)} />
          </div>
          <div className="max-h-80 overflow-y-auto rounded-md border divide-y">
            {searching && options.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Searching…</div>
            ) : options.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">No open invoices found.</div>
            ) : options.map(o => (
              <button
                key={o.id}
                type="button"
                onClick={() => pickInvoice(o.id)}
                disabled={!!o.activeLink}
                className="w-full text-left px-3 py-2.5 hover:bg-muted/50 disabled:opacity-60 disabled:hover:bg-transparent flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="font-medium text-sm truncate">{o.guestName}</div>
                  <div className="text-xs text-muted-foreground truncate">
                    {o.bookingCode} · {o.invoiceNumber} · {o.paymentType === 'PELUNASAN' ? 'Balance' : 'Deposit'}
                  </div>
                  {o.activeLink && <div className="text-[11px] text-warning mt-0.5">Already has an active link ({o.activeLink.reference})</div>}
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-semibold">{o.amount > 0 ? usd(o.amount) : '—'}</div>
                  <StatusBadge tone="neutral" size="sm">{INVOICE_STATUS_LABEL[o.status] ?? o.status}</StatusBadge>
                </div>
              </button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">Only invoices that are not paid yet are listed. Sales creates the invoice request from the booking.</p>
        </div>
      )}

      {/* ── Step 2: amounts + payer ───────────────────────────── */}
      {step === 'form' && (
        loadingInvoice || !invoice ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            {error ? <span className="text-destructive">{error}</span> : <><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading invoice…</>}
          </div>
        ) : (
          <div className="space-y-4">
            {/* Who + the real numbers of the booking */}
            <div className="rounded-lg border overflow-hidden">
              <div className="bg-muted/40 px-3 py-2 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium truncate">{invoice.guestName}</div>
                  <div className="text-xs text-muted-foreground">{invoice.bookingCode} · {invoice.invoiceNumber}</div>
                </div>
                {!paymentId && (
                  <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setInvoice(null); setStep('pick') }}>
                    <ChevronLeft className="h-3.5 w-3.5 mr-0.5" /> Change
                  </Button>
                )}
              </div>
              {a && (
                <dl className="px-3 py-2 text-xs space-y-1">
                  <Line label="Booking total" value={usd(a.publishedTotal)} />
                  {a.agentName && (a.commission > 0 || a.clawback > 0) && (
                    <>
                      {a.clawback > 0 && <Line label="Less clawback" value={`−${usd(a.clawback)}`} muted />}
                      {a.commission > 0 && <Line label={`Less ${a.agentName} commission (${a.commissionPct}%)`} value={`−${usd(a.commission)}`} muted />}
                      <Line label="Total due from agent" value={usd(a.totalDue)} />
                    </>
                  )}
                  <Line label="Already paid (confirmed)" value={a.paid > 0 ? `−${usd(a.paid)}` : usd(0)} muted />
                  <div className="border-t pt-1 mt-1">
                    <Line label="Still to collect" value={usd(a.remaining)} strong />
                  </div>
                  <Line label={`Sales requested (${invoice.paymentType === 'PELUNASAN' ? 'balance' : 'deposit'})`} value={invoice.amount > 0 ? usd(invoice.amount) : '—'} muted />
                  {a.awaitingConfirmation.filter(x => x.id !== invoice.id).length > 0 && (
                    <p className="text-[11px] text-warning pt-1">
                      Also waiting for confirmation: {a.awaitingConfirmation.filter(x => x.id !== invoice.id).map(x => usd(x.amount)).join(', ')} — not counted as paid yet.
                    </p>
                  )}
                </dl>
              )}
            </div>

            {/* Mode */}
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
              {(['SINGLE', 'INSTALLMENTS'] as const).map(m => (
                <button key={m} type="button" disabled={m === 'INSTALLMENTS' && !canInstallments}
                  onClick={() => setMode(m)}
                  className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors disabled:opacity-40 ${mode === m ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                  {m === 'SINGLE' ? 'One payment' : 'Payment plan (one link)'}
                </button>
              ))}
            </div>

            {mode === 'SINGLE' ? (
              <div className="space-y-1.5">
                <Label className="text-xs">Amount to collect</Label>
                <MoneyInput value={amount} onChange={setAmount} large />
                <div className="flex flex-wrap gap-1.5">
                  {invoice.amount > 0 && chip(`Sales request ${usd(invoice.amount)}`, () => setAmount(invoice.amount.toFixed(2)), Math.abs(amountNum - invoice.amount) < 0.01)}
                  {remaining > 0 && chip(`Everything left ${usd(remaining)}`, () => setAmount(remaining.toFixed(2)), Math.abs(amountNum - remaining) < 0.01)}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="rounded-lg border divide-y">
                  {parts.map((x, i) => {
                    const kind = kindAt(i, parts.length)
                    const isLast = i === parts.length - 1
                    return (
                      <div key={i} className="p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-semibold">{i + 1} · {partLabel(kind, i + 1)}</p>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-muted-foreground">
                              {i === 0 ? `goes on ${invoice.invoiceNumber}` : isLast ? 'balance invoice made when paid' : 'extra deposit invoice made when paid'}
                            </span>
                            {kind === 'INSTALLMENT' && (
                              <button type="button" onClick={() => removePart(i)} className="text-muted-foreground hover:text-destructive" title="Remove this payment">
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="grid grid-cols-[1fr_auto] gap-2">
                          <MoneyInput value={x.amount} onChange={v => setPart(i, { amount: v })} />
                          <Input type="date" className="w-40" value={x.due} min={i === 0 ? plusDays(1) : parts[i - 1].due} onChange={e => setPart(i, { due: e.target.value })} />
                        </div>
                        {i === 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {invoice.amount > 0 && chip(`Sales request ${usd(invoice.amount)}`, () => setDepositTo(invoice.amount), Math.abs(depositNum - invoice.amount) < 0.01)}
                            {[30, 50].map(pct => {
                              const base = a?.totalDue ?? remaining
                              const v = r2(base * pct / 100)
                              return v > 0 && v < remaining ? chip(`${pct}% · ${usd(v)}`, () => setDepositTo(v), Math.abs(depositNum - v) < 0.01) : null
                            })}
                          </div>
                        )}
                        {isLast && lastTouched && (
                          <div className="flex gap-1.5">
                            {chip('Make it the rest of the booking', () => { setLastTouched(false); setParts(withAutoLast(parts, false)) })}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" className="h-8" onClick={addPart} disabled={parts.length >= MAX_PARTS}>
                    <Plus className="h-3.5 w-3.5 mr-1" /> Add payment
                  </Button>
                  {parts.length > 2 && (
                    <>
                      <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => splitEvenly()}>
                        <Divide className="h-3.5 w-3.5 mr-1" /> Split evenly
                      </Button>
                      <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => setParts(spreadDates())}>
                        <CalendarRange className="h-3.5 w-3.5 mr-1" /> Spread dates
                      </Button>
                    </>
                  )}
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2.5">
                  <div>
                    <p className="text-sm font-medium flex items-center gap-1.5"><CalendarClock className="h-4 w-4" /> Save the guest&apos;s card</p>
                    <p className="text-[11px] text-muted-foreground">Guest saves their card when paying the deposit, so Flywire can collect the later payments on their due dates.</p>
                  </div>
                  <Switch checked={autoCharge} onCheckedChange={setAutoCharge} />
                </div>
                {datesBad && <p className="text-[11px] text-destructive">The deposit must be due tomorrow or later, and each payment after the one before it.</p>}
              </div>
            )}

            {/* Total vs what's left */}
            {total > 0 && (
              <div className={`rounded-md px-3 py-2 text-xs flex items-center justify-between ${Math.abs(diff) < 0.01 ? 'bg-success/10 text-success' : 'bg-muted/60 text-muted-foreground'}`}>
                <span>
                  {mode === 'INSTALLMENTS' ? `${parts.length} payments = ${usd(total)}` : `Link total ${usd(total)}`}
                </span>
                <span className="font-medium">
                  {Math.abs(diff) < 0.01 ? '✓ settles the booking'
                    : diff > 0 ? <span className="text-warning">{usd(diff)} more than still to collect</span>
                    : `${usd(-diff)} left after this`}
                </span>
              </div>
            )}

            {/* Payer */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">First name</Label>
                <Input value={firstName} onChange={e => setFirstName(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Last name</Label>
                <Input value={lastName} onChange={e => setLastName(e.target.value)} />
              </div>
              <div className="space-y-1.5 col-span-2">
                <Label className="text-xs">Email</Label>
                <Input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="guest@email.com" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Phone <span className="text-muted-foreground font-normal">(optional)</span></Label>
                <Input value={phone} onChange={e => setPhone(e.target.value)} placeholder="+61 412 345 678" />
                {phoneWarn && <p className="text-[11px] text-warning">Needs +country code, otherwise it&apos;s left out.</p>}
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Country <span className="text-muted-foreground font-normal">(optional)</span></Label>
                <Input value={country} maxLength={2} onChange={e => setCountry(e.target.value.toUpperCase())} placeholder="e.g. AU, US, DE" />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Link expires on</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input type="date" className="w-40" value={expiry} min={lastDue ?? plusDays(1)} onChange={e => setExpiry(e.target.value)} />
                {(mode === 'SINGLE' ? [7, 14, 30] : []).map(n => chip(`${n} days`, () => setExpiry(plusDays(n)), expiry === plusDays(n)))}
                {mode === 'INSTALLMENTS' && lastDue && chip('7 days after balance', () => setExpiry(plusDays(7, new Date(lastDue))), expiry === plusDays(7, new Date(lastDue)))}
                {chip('Never', () => setExpiry(''), !expiry)}
              </div>
              {expiryTooEarly && <p className="text-[11px] text-destructive">The link would expire before the balance is due.</p>}
            </div>

            <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
              <div>
                <p className="text-sm font-medium">Flywire emails the link to the guest</p>
                <p className="text-[11px] text-muted-foreground">Off = you send it yourself (WhatsApp / email) on the next screen.</p>
              </div>
              <Switch checked={sendEmail} onCheckedChange={setSendEmail} />
            </div>

            {invoice.amount > 0 && Math.abs((mode === 'SINGLE' ? amountNum : depositNum) - invoice.amount) > 0.009 && ['requested', 'invoice_ready', 'rejected'].includes(invoice.status) && (
              <p className="text-[11px] text-muted-foreground">
                The invoice amount changes from {usd(invoice.amount)} to {usd(mode === 'SINGLE' ? amountNum : depositNum)} so it matches what the link charges.
              </p>
            )}

            {error && (
              <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive flex gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-px" /> <span>{error}</span>
              </div>
            )}

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
              <Button onClick={submit} disabled={!canSubmit}>
                {saving ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Link2 className="h-4 w-4 mr-1.5" />}
                Create link{total > 0 ? ` · ${usd(total)}` : ''}
              </Button>
            </DialogFooter>
          </div>
        )
      )}

      {/* ── Done: share ───────────────────────────────────────── */}
      {step === 'done' && created && (
        <div className="space-y-4">
          <div className="rounded-xl border border-success/30 bg-success/10 p-4 text-center space-y-1">
            <CheckCircle2 className="h-8 w-8 text-success mx-auto" />
            <div className="text-2xl font-bold">{formatMoney(created.amountCents / 100, { currency: created.currency })}</div>
            <div className="text-xs text-muted-foreground">{invoice?.guestName} · {created.reference}</div>
            {created.mode === 'INSTALLMENTS' && (
              <div className="pt-2 text-xs space-y-0.5">
                {created.installments.map(i => (
                  <div key={i.seq}>
                    {partLabel(i.kind, i.seq)} {formatMoney(i.amountCents / 100, { currency: created.currency })}
                    {i.dueDate ? ` · due ${formatDate(i.dueDate, 'medium', { utc: true })}` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex gap-2">
            <Input readOnly value={created.publicLink} className="text-xs font-mono" onFocus={e => e.currentTarget.select()} />
            <Button variant="outline" size="icon" onClick={() => copy(created.publicLink)} title="Copy link"><Copy className="h-4 w-4" /></Button>
            <Button variant="outline" size="icon" asChild title="Open link">
              <a href={created.publicLink} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4" /></a>
            </Button>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <Button className="bg-success hover:bg-success/90 text-success-foreground" asChild>
              <a href={waShareUrl(created.payerPhone, message)} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4 mr-1.5" /> WhatsApp</a>
            </Button>
            <Button variant="outline" asChild>
              <a href={`mailto:${created.payerEmail ?? ''}?subject=${encodeURIComponent(`Payment link${invoice ? ` — ${invoice.invoiceNumber}` : ''}`)}&body=${encodeURIComponent(message)}`}>
                <Mail className="h-4 w-4 mr-1.5" /> Email
              </a>
            </Button>
            <Button variant="outline" onClick={() => copy(message, 'Message copied')}><Copy className="h-4 w-4 mr-1.5" /> Message</Button>
          </div>
          <p className="text-[11px] text-muted-foreground text-center">The link is saved on {invoice?.invoiceNumber ?? 'the invoice'} and printed on its PDF.</p>

          <DialogFooter>
            <Button className="w-full" variant="secondary" onClick={() => onOpenChange(false)}>Done</Button>
          </DialogFooter>
        </div>
      )}
    </>
  )
}

function Line({ label, value, muted, strong }: { label: string; value: string; muted?: boolean; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 ${muted ? 'text-muted-foreground' : ''} ${strong ? 'font-semibold text-sm' : ''}`}>
      <dt className="truncate">{label}</dt>
      <dd className="whitespace-nowrap">{value}</dd>
    </div>
  )
}

function MoneyInput({ value, onChange, large }: { value: string; onChange: (v: string) => void; large?: boolean }) {
  return (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
      <Input inputMode="decimal" className={`pl-7 font-semibold ${large ? 'text-lg h-11' : ''}`} value={value} onChange={e => onChange(e.target.value)} placeholder="0.00" />
    </div>
  )
}
