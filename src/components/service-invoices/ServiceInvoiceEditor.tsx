'use client'

// Create / edit an Additional Services invoice. Sales draft it and "Request Invoice"; once
// requested, Finance can fix the figures here. No bank here: Finance picks the bank account /
// payment link next to the invoice preview when generating (ServiceInvoiceDetail). Opened from
// the Service Invoices page, a booking's detail, or a Cruise Director request (prefilled).
import { useEffect, useMemo, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { Loader2, Plus, Search, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { NativeSelect } from '@/components/ui/native-select'
import { formatDateRange, formatMoney } from '@/lib/format'
import { SERVICE_CURRENCIES, computeTotals } from '@/lib/service-invoice-shared'
import { roleMatches } from '@/lib/role-utils'

export type EditorItem = {
  name: string
  description: string
  guestLabel: string
  quantity: string
  unit: string
  unitPrice: string
}

type BookingOption = {
  id: string
  bookingCode: string
  tripType: string
  startDate: string
  endDate: string
  guestCount: number
  salesperson: string | null
  agentId: string | null
  customer: { name: string }
  agent: { name: string } | null
  yacht: { name: string } | null
  openTrip: { yacht: { name: string } | null } | null
  guests: { isLead: boolean; customer: { name: string } | null }[]
}

const EMPTY_ITEM: EditorItem = { name: '', description: '', guestLabel: '', quantity: '1', unit: '', unitPrice: '' }
const SERVICE_SUGGESTIONS = ['Onboard Massage', 'Alcohol Package', 'Wine Package', 'Diving Course', 'Fun Dive', 'Nitrox', 'Photo & Video Package', 'Surf Guide', 'Airport Transfer', 'Hotel Night']
const UNIT_SUGGESTIONS = ['Day', 'Session', 'Person', 'Bottle', 'Package', 'Dive', 'Trip', 'Night']

const toDateInput = (d: string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : '')
const yachtOf = (b: BookingOption) => b.openTrip?.yacht?.name ?? b.yacht?.name ?? '—'

export function ServiceInvoiceEditor({
  open, onOpenChange, invoiceId, bookingId: fixedBookingId, prefillItems, requestIds, onSaved,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  /** Edit this draft; omit to create a new one. */
  invoiceId?: string | null
  /** Lock the invoice to this booking (opened from a booking or a request). */
  bookingId?: string | null
  /** Items to start a new invoice with (from Cruise Director requests). */
  prefillItems?: EditorItem[]
  /** Requests this new invoice fulfils — marked "Invoiced" on save. */
  requestIds?: string[]
  onSaved?: (id: string) => void
}) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<null | 'save' | 'submit'>(null)
  const { data: session } = useSession()
  const isFinance = roleMatches((session?.user as { role?: string })?.role ?? '', ['FINANCE', 'ADMIN'])
  // Status of the invoice being edited — 'requested' means Finance is finishing it.
  const [invStatus, setInvStatus] = useState<string | null>(null)
  const [booking, setBooking] = useState<BookingOption | null>(null)
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<BookingOption[]>([])
  const [searching, setSearching] = useState(false)

  const [billToType, setBillToType] = useState<'AGENT' | 'CUSTOMER'>('CUSTOMER')
  const [currency, setCurrency] = useState('IDR')
  const [dueDate, setDueDate] = useState('')
  const [paxCount, setPaxCount] = useState('')
  const [vatPercent, setVatPercent] = useState('0')
  const [notes, setNotes] = useState('')
  const [items, setItems] = useState<EditorItem[]>(() => prefillItems?.length ? prefillItems.map(i => ({ ...i })) : [{ ...EMPTY_ITEM }])

  const loadBooking = async (id: string, applyDefaults: boolean) => {
    const b: BookingOption | null = await fetch(`/api/service-invoices/booking-options?id=${id}`).then(r => r.ok ? r.json() : null)
    if (!b) { toast.error('Booking not found'); return }
    setBooking(b)
    if (applyDefaults) {
      setBillToType(b.agentId ? 'AGENT' : 'CUSTOMER')
      setPaxCount(String(b.guestCount || ''))
      // Default due date: the day before departure, or today when the trip has started.
      const dayBefore = new Date(new Date(b.startDate).getTime() - 86400000)
      setDueDate(toDateInput((dayBefore.getTime() > Date.now() ? dayBefore : new Date()).toISOString()))
    }
  }

  // Mounted fresh each time the dialog opens (parents render it only while open), so the
  // form starts from its initial state and this only loads data.
  useEffect(() => {
    const run = async () => {
      if (invoiceId) {
        const inv = await fetch(`/api/service-invoices/${invoiceId}`).then(r => r.ok ? r.json() : null)
        if (!inv) { toast.error('Invoice not found'); onOpenChange(false); return }
        await loadBooking(inv.bookingId, false)
        setBillToType(inv.billToType === 'AGENT' ? 'AGENT' : 'CUSTOMER')
        setCurrency(inv.currency)
        setDueDate(toDateInput(inv.dueDate))
        setPaxCount(inv.paxCount ? String(inv.paxCount) : '')
        setVatPercent(String(inv.vatPercent ?? 0))
        setNotes(inv.notes ?? '')
        setInvStatus(inv.status)
        setItems(inv.items.map((i: { name: string; description: string | null; guestLabel: string | null; quantity: number; unit: string | null; unitPrice: number }) => ({
          name: i.name, description: i.description ?? '', guestLabel: i.guestLabel ?? '',
          quantity: String(i.quantity), unit: i.unit ?? '', unitPrice: String(i.unitPrice),
        })))
      } else if (fixedBookingId) {
        await loadBooking(fixedBookingId, true)
      }
    }
    run().catch(() => toast.error('Failed to load')).finally(() => setLoading(false))
    // Runs once per mount (the dialog is mounted fresh each time it opens).
  }, [])

  // Booking search (only when the booking isn't fixed).
  useEffect(() => {
    if (booking || fixedBookingId || invoiceId) return
    const t = setTimeout(() => {
      setSearching(true)
      fetch(`/api/service-invoices/booking-options?q=${encodeURIComponent(search)}`)
        .then(r => r.ok ? r.json() : [])
        .then(setResults)
        .catch(() => setResults([]))
        .finally(() => setSearching(false))
    }, 250)
    return () => clearTimeout(t)
  }, [search, booking, fixedBookingId, invoiceId])

  const guestNames = useMemo(() => {
    const names = (booking?.guests ?? []).map(g => g.customer?.name).filter((n): n is string => !!n)
    return ['All guests', ...new Set(names)]
  }, [booking])

  const parsedItems = items.map(i => ({ quantity: parseFloat(i.quantity) || 0, unitPrice: parseFloat(i.unitPrice) || 0 }))
  const totals = computeTotals(parsedItems, parseFloat(vatPercent) || 0)
  const money = (n: number) => formatMoney(n, { currency })

  const setItem = (idx: number, patch: Partial<EditorItem>) => setItems(prev => prev.map((it, i) => i === idx ? { ...it, ...patch } : it))

  const financeMode = invStatus === 'requested' && isFinance

  const save = async (mode: 'save' | 'submit') => {
    if (!booking) { toast.error('Choose a booking first'); return }
    const clean = items.filter(i => i.name.trim() || i.unitPrice.trim())
    if (!clean.length) { toast.error('Add at least one item'); return }
    for (const [n, i] of clean.entries()) {
      if (!i.name.trim()) { toast.error(`Item ${n + 1}: service name is required`); return }
      if (!(parseFloat(i.quantity) > 0)) { toast.error(`Item ${n + 1}: quantity must be more than 0`); return }
      if (!(parseFloat(i.unitPrice) >= 0)) { toast.error(`Item ${n + 1}: price is required`); return }
    }
    const payload = {
      bookingId: booking.id,
      billToType,
      currency,
      dueDate: dueDate || null,
      paxCount: paxCount ? parseInt(paxCount, 10) : null,
      vatPercent: parseFloat(vatPercent) || 0,
      notes,
      items: clean.map(i => ({
        name: i.name, description: i.description, guestLabel: i.guestLabel,
        quantity: parseFloat(i.quantity), unit: i.unit, unitPrice: parseFloat(i.unitPrice),
      })),
      ...(requestIds?.length && !invoiceId ? { requestIds } : {}),
      // New invoice + "Save & Request Invoice" → created straight as requested.
      ...(!invoiceId && mode === 'submit' ? { request: true } : {}),
    }
    setSaving(mode)
    try {
      let id = invoiceId ?? null
      const res = invoiceId
        ? await fetch(`/api/service-invoices/${invoiceId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'update', ...payload }) })
        : await fetch('/api/service-invoices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to save')
      id = id ?? data.id
      if (mode === 'submit' && invoiceId && id) {
        const r2 = await fetch(`/api/service-invoices/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'request' }) })
        const d2 = await r2.json().catch(() => ({}))
        if (!r2.ok) throw new Error(d2.error || 'Saved as draft, but failed to request the invoice')
      }
      toast.success(
        mode === 'submit' ? 'Invoice requested — Finance will generate it'
        : financeMode ? 'Changes saved' : invoiceId ? 'Draft updated' : 'Draft saved',
      )
      onOpenChange(false)
      if (id) onSaved?.(id)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(null)
    }
  }

  const bookingLocked = !!fixedBookingId || !!invoiceId

  return (
    <Dialog open={open} onOpenChange={v => !saving && onOpenChange(v)}>
      <DialogContent className="sm:max-w-4xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{invoiceId ? 'Edit Service Invoice' : 'New Service Invoice'}</DialogTitle>
          <DialogDescription>
            {financeMode
              ? 'Fix the services and prices, then save. The bank account / payment link is chosen when you generate the invoice.'
              : 'Additional services billed separately from the charter invoice. After you request it, Finance chooses the bank account / payment link and generates the invoice.'}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-16 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : (
          <div className="space-y-5">
            {/* Booking */}
            <section className="space-y-2">
              <Label className="text-xs uppercase tracking-wide text-muted-foreground">Trip</Label>
              {booking ? (
                <div className="flex items-start justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="font-mono text-sm font-semibold">{booking.bookingCode}</p>
                    <p className="text-sm">{booking.customer.name}{booking.agent ? <span className="text-muted-foreground"> · via {booking.agent.name}</span> : null}</p>
                    <p className="text-xs text-muted-foreground">{yachtOf(booking)} · {formatDateRange(booking.startDate, booking.endDate, { utc: true })} · Sales: {booking.salesperson ?? '—'}</p>
                  </div>
                  {!bookingLocked && <Button variant="ghost" size="sm" onClick={() => setBooking(null)}>Change</Button>}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input autoFocus className="pl-8" placeholder="Search booking code, guest or agent…" value={search} onChange={e => setSearch(e.target.value)} />
                  </div>
                  <div className="max-h-56 overflow-y-auto rounded-lg border divide-y">
                    {searching && <div className="px-3 py-3 text-xs text-muted-foreground">Searching…</div>}
                    {!searching && results.length === 0 && <div className="px-3 py-3 text-xs text-muted-foreground">No bookings found</div>}
                    {!searching && results.map(b => (
                      <button key={b.id} type="button" className="w-full text-left px-3 py-2 hover:bg-muted/60" onClick={() => loadBooking(b.id, true)}>
                        <span className="font-mono text-xs font-semibold">{b.bookingCode}</span>
                        <span className="text-sm"> · {b.customer.name}</span>
                        {b.agent && <span className="text-xs text-muted-foreground"> · via {b.agent.name}</span>}
                        <span className="block text-xs text-muted-foreground">{yachtOf(b)} · {formatDateRange(b.startDate, b.endDate, { utc: true })}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {booking && (
              <>
                {/* Invoice settings — the bank account / payment link is Finance's call (at Generate) */}
                <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Bill To</Label>
                    <NativeSelect value={billToType} onChange={e => setBillToType(e.target.value as 'AGENT' | 'CUSTOMER')}>
                      {booking.agent && <option value="AGENT">Agent — {booking.agent.name}</option>}
                      <option value="CUSTOMER">Guest — {booking.customer.name}</option>
                    </NativeSelect>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Currency</Label>
                    <NativeSelect value={currency} onChange={e => setCurrency(e.target.value)}>
                      {SERVICE_CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                    </NativeSelect>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Payment Due</Label>
                    <Input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Pax (shown on invoice)</Label>
                    <Input type="number" min={1} value={paxCount} onChange={e => setPaxCount(e.target.value)} />
                  </div>
                </section>

                {/* Items */}
                <section className="space-y-2">
                  <Label className="text-xs uppercase tracking-wide text-muted-foreground">Services</Label>
                  <datalist id="srv-names">{SERVICE_SUGGESTIONS.map(s => <option key={s} value={s} />)}</datalist>
                  <datalist id="srv-units">{UNIT_SUGGESTIONS.map(s => <option key={s} value={s} />)}</datalist>
                  <datalist id="srv-guests">{guestNames.map(s => <option key={s} value={s} />)}</datalist>
                  <div className="space-y-2">
                    {items.map((it, idx) => {
                      const amount = (parseFloat(it.quantity) || 0) * (parseFloat(it.unitPrice) || 0)
                      return (
                        <div key={idx} className="rounded-lg border p-3 space-y-2">
                          <div className="grid gap-2 sm:grid-cols-12">
                            <div className="sm:col-span-5 space-y-1">
                              <Label className="text-[11px] text-muted-foreground">Service</Label>
                              <Input list="srv-names" placeholder="e.g. Onboard Massage" value={it.name} onChange={e => setItem(idx, { name: e.target.value })} />
                            </div>
                            <div className="sm:col-span-4 space-y-1">
                              <Label className="text-[11px] text-muted-foreground">For guest</Label>
                              <Input list="srv-guests" placeholder="All guests / guest name" value={it.guestLabel} onChange={e => setItem(idx, { guestLabel: e.target.value })} />
                            </div>
                            <div className="sm:col-span-3 flex items-end justify-end gap-2">
                              <div className="text-right">
                                <p className="text-[11px] text-muted-foreground">Amount</p>
                                <p className="text-sm font-semibold tabular-nums">{money(amount)}</p>
                              </div>
                              <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" disabled={items.length === 1}
                                onClick={() => setItems(prev => prev.filter((_, i) => i !== idx))} aria-label="Remove item">
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                          <div className="grid gap-2 sm:grid-cols-12">
                            <div className="sm:col-span-5 space-y-1">
                              <Label className="text-[11px] text-muted-foreground">Description (optional)</Label>
                              <Input placeholder="Shown under the service name" value={it.description} onChange={e => setItem(idx, { description: e.target.value })} />
                            </div>
                            <div className="sm:col-span-2 space-y-1">
                              <Label className="text-[11px] text-muted-foreground">Qty</Label>
                              <Input type="number" min={0} step="any" value={it.quantity} onChange={e => setItem(idx, { quantity: e.target.value })} />
                            </div>
                            <div className="sm:col-span-2 space-y-1">
                              <Label className="text-[11px] text-muted-foreground">Unit</Label>
                              <Input list="srv-units" placeholder="Day" value={it.unit} onChange={e => setItem(idx, { unit: e.target.value })} />
                            </div>
                            <div className="sm:col-span-3 space-y-1">
                              <Label className="text-[11px] text-muted-foreground">Unit price ({currency})</Label>
                              <Input type="number" min={0} step="any" value={it.unitPrice} onChange={e => setItem(idx, { unitPrice: e.target.value })} />
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => setItems(prev => [...prev, { ...EMPTY_ITEM }])}>
                    <Plus className="h-3.5 w-3.5" /> Add service
                  </Button>
                </section>

                {/* Totals + notes */}
                <section className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Note on invoice (optional)</Label>
                    <Textarea rows={3} placeholder="Printed under the services" value={notes} onChange={e => setNotes(e.target.value)} />
                  </div>
                  <div className="rounded-lg border bg-muted/30 p-3 space-y-2 text-sm">
                    <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span className="tabular-nums">{money(totals.subtotal)}</span></div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">VAT %</span>
                      <Input type="number" min={0} step="any" className="h-8 w-24 text-right" value={vatPercent} onChange={e => setVatPercent(e.target.value)} />
                    </div>
                    {totals.vat > 0 && <div className="flex justify-between"><span className="text-muted-foreground">VAT</span><span className="tabular-nums">{money(totals.vat)}</span></div>}
                    <div className="flex justify-between border-t pt-2 font-semibold"><span>Total</span><span className="tabular-nums">{money(totals.total)}</span></div>
                  </div>
                </section>
              </>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={!!saving}>Cancel</Button>
          {financeMode ? (
            <Button onClick={() => save('save')} disabled={!booking || !!saving || loading}>
              {saving === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save Changes
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => save('save')} disabled={!booking || !!saving || loading}>
                {saving === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save Draft
              </Button>
              <Button onClick={() => save('submit')} disabled={!booking || !!saving || loading}>
                {saving === 'submit' && <Loader2 className="h-4 w-4 animate-spin" />} Save &amp; Request Invoice
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
