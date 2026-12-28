'use client'

// Operations › Invoices — Sales' side of Finance's Payments page: charter (booking) invoices
// and Additional Services invoices in one list, with tabs All / Booking / Additional Services,
// plus the Cruise Directors' requests from the yacht. Charter invoices open the booking (Request
// Invoice / Submit Proof live there); Additional Services invoices open their own pop-up.
// Sales see their own bookings' charter invoices (the /api/payments rule).
import { useCallback, useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import { Download, FileText, Inbox, Loader2, Plus, Receipt, Search, X } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatDate, formatMoney } from '@/lib/format'
import { canActAsServiceSales, type ServiceInvoiceStatusValue } from '@/lib/service-invoice-shared'
import { ServiceInvoiceList } from './ServiceInvoicesPage'
import { ServiceInvoiceEditor } from './ServiceInvoiceEditor'
import { ServiceInvoiceDetail } from './ServiceInvoiceDetail'

type PaymentRow = {
  id: string
  invoiceNumber: string
  bookingId: string
  paymentType: string
  amount: number
  status: string
  hasDocument?: boolean
  createdAt: string
  booking: {
    bookingCode: string
    tripType: string
    destination: string | null
    customer: { name: string }
    agent: { name: string } | null
    yacht: { name: string } | null
    openTrip: { title: string } | null
  }
}

type ServiceRow = {
  id: string
  invoiceNumber: string
  bookingId: string
  status: ServiceInvoiceStatusValue
  billToType: string
  currency: string
  total: number
  rejectReason: string | null
  createdAt: string
  items: { name: string }[]
  booking: {
    bookingCode: string
    tripType: string
    customer: { name: string }
    agent: { name: string } | null
    yacht: { name: string } | null
    openTrip: { title: string; yacht: { name: string } | null } | null
  }
}

type Source = 'all' | 'booking' | 'service' | 'requests'

/** One status vocabulary for both kinds (same as Finance's Payments page). */
const STATUS: Record<string, { label: string; tone: StatusTone }> = {
  draft:                { label: 'Draft',           tone: 'neutral' },
  requested:            { label: 'Needs Invoice',   tone: 'info' },
  invoice_ready:        { label: 'Invoice Ready',   tone: 'primary' },
  pending_confirmation: { label: 'Proof Submitted', tone: 'warning' },
  rejected:             { label: 'Proof Rejected',  tone: 'destructive' },
  confirmed:            { label: 'Paid',            tone: 'success' },
  cancelled:            { label: 'Cancelled',       tone: 'neutral' },
  refunded:             { label: 'Refunded',        tone: 'info' },
}
const STATUS_ORDER = ['draft', 'requested', 'invoice_ready', 'pending_confirmation', 'rejected', 'confirmed', 'cancelled', 'refunded']

type Row = {
  kind: 'booking' | 'service'
  id: string
  bookingId: string
  invoiceNumber: string
  status: string
  /** Badge text when it says more than the status (e.g. returned by Finance). */
  note: string | null
  bookingCode: string
  billTo: string
  billToSub: string
  what: string
  trip: string
  amount: string
  createdAt: string
  downloadUrl: string | null
  search: string
}

const PAYMENT_TYPE_LABEL: Record<string, string> = { DP: 'Down payment', PELUNASAN: 'Full payment' }

function serviceStatus(s: ServiceRow): string {
  if (s.status === 'issued') return s.rejectReason ? 'rejected' : 'invoice_ready'
  if (s.status === 'paid') return 'confirmed'
  return s.status
}

export default function SalesInvoicesPage({ onOpenBooking }: { onOpenBooking?: (bookingId: string) => void }) {
  const { data: session } = useSession()
  const isSales = canActAsServiceSales(session?.user as { role?: string; accountRole?: string } | undefined)

  const [source, setSource] = useState<Source>('all')
  const [payments, setPayments] = useState<PaymentRow[]>([])
  const [services, setServices] = useState<ServiceRow[]>([])
  const [pendingRequests, setPendingRequests] = useState(0)
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState('all')
  const [q, setQ] = useState('')
  const [detailId, setDetailId] = useState<string | null>(null)
  const [newOpen, setNewOpen] = useState(false)

  const fetchAll = useCallback(async (): Promise<[PaymentRow[], ServiceRow[], number]> => {
    const json = (url: string) => fetch(url).then(r => (r.ok ? r.json() : [])).catch(() => [])
    const [p, s, r] = await Promise.all([json('/api/payments'), json('/api/service-invoices'), json('/api/service-requests')])
    return [
      Array.isArray(p) ? p : [],
      Array.isArray(s) ? s : [],
      Array.isArray(r) ? r.filter((x: { status: string }) => x.status === 'pending').length : 0,
    ]
  }, [])
  const apply = ([p, s, r]: [PaymentRow[], ServiceRow[], number]) => { setPayments(p); setServices(s); setPendingRequests(r); setLoading(false) }
  const load = () => { fetchAll().then(apply) }

  useEffect(() => {
    let alive = true
    fetchAll().then(d => { if (alive) apply(d) })
    return () => { alive = false }
  }, [fetchAll])

  const bookingRows: Row[] = payments.map(p => {
    const trip = p.booking.tripType === 'OPEN_TRIP' ? (p.booking.openTrip?.title ?? p.booking.destination ?? '—') : (p.booking.yacht?.name ?? '—')
    return {
      kind: 'booking', id: p.id, bookingId: p.bookingId, invoiceNumber: p.invoiceNumber, status: p.status, note: null,
      bookingCode: p.booking.bookingCode,
      billTo: p.booking.customer.name, billToSub: p.booking.agent ? `via ${p.booking.agent.name}` : 'Guest',
      what: `Charter · ${PAYMENT_TYPE_LABEL[p.paymentType] ?? p.paymentType}`,
      trip, amount: formatMoney(p.amount, { currency: 'USD' }), createdAt: p.createdAt,
      downloadUrl: p.hasDocument !== false && ['invoice_ready', 'pending_confirmation', 'confirmed', 'rejected'].includes(p.status) ? `/print/invoice/${p.id}` : null,
      search: [p.invoiceNumber, p.booking.bookingCode, p.booking.customer.name, p.booking.agent?.name].join(' ').toLowerCase(),
    }
  })
  const serviceRows: Row[] = services.map(s => {
    const agentBill = s.billToType === 'AGENT' && !!s.booking.agent
    return {
      kind: 'service', id: s.id, bookingId: s.bookingId, invoiceNumber: s.invoiceNumber, status: serviceStatus(s),
      note: s.status === 'draft' && s.rejectReason ? 'Returned by Finance' : null,
      bookingCode: s.booking.bookingCode,
      billTo: agentBill ? s.booking.agent!.name : s.booking.customer.name,
      billToSub: agentBill ? `Agent · ${s.booking.customer.name}` : 'Guest',
      what: s.items.map(i => i.name).join(', ') || 'Additional services',
      trip: s.booking.tripType === 'OPEN_TRIP' ? (s.booking.openTrip?.title ?? s.booking.openTrip?.yacht?.name ?? '—') : (s.booking.yacht?.name ?? '—'),
      amount: formatMoney(s.total, { currency: s.currency }), createdAt: s.createdAt,
      downloadUrl: ['issued', 'pending_confirmation', 'paid'].includes(s.status) ? `/print/service-invoice/${s.id}` : null,
      search: [s.invoiceNumber, s.booking.bookingCode, s.booking.customer.name, s.booking.agent?.name, ...s.items.map(i => i.name)].join(' ').toLowerCase(),
    }
  })
  const scoped = source === 'booking' ? bookingRows
    : source === 'service' ? serviceRows
    : [...bookingRows, ...serviceRows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const needle = q.trim().toLowerCase()
  const shown = scoped.filter(r => (status === 'all' || r.status === status) && (!needle || r.search.includes(needle)))
  const statusesHere = STATUS_ORDER.filter(st => scoped.some(r => r.status === st))
  // Waiting on Sales: drafts to request, invoices to send / proofs to (re)submit.
  const todo = (rows: Row[]) => rows.filter(r => ['draft', 'invoice_ready', 'rejected'].includes(r.status)).length

  const tabs: { id: Source; label: string; count: number; badge: number }[] = [
    { id: 'all', label: 'All', count: bookingRows.length + serviceRows.length, badge: 0 },
    { id: 'booking', label: 'Booking', count: bookingRows.length, badge: 0 },
    { id: 'service', label: 'Additional Services', count: serviceRows.length, badge: todo(serviceRows) },
    { id: 'requests', label: 'Yacht Requests', count: 0, badge: pendingRequests },
  ]

  const open = (r: Row) => {
    if (r.kind === 'service') setDetailId(r.id)
    else onOpenBooking?.(r.bookingId)
  }

  const badge = (r: Row) => {
    const st = STATUS[r.status] ?? { label: r.status, tone: 'neutral' as StatusTone }
    return <StatusBadge size="sm" tone={r.note ? 'destructive' : st.tone}>{r.note ?? st.label}</StatusBadge>
  }
  const typeTag = (r: Row) => r.kind === 'service'
    ? <span className="inline-flex items-center gap-1 text-[10px] font-medium text-primary-strong"><Receipt className="h-3 w-3" /> Additional Services</span>
    : <span className="inline-flex items-center gap-1 text-[10px] font-medium text-muted-foreground"><FileText className="h-3 w-3" /> Booking</span>
  const downloadBtn = (r: Row) => r.downloadUrl && (
    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs gap-1" onClick={e => { e.stopPropagation(); window.open(r.downloadUrl!, '_blank') }}>
      <Download className="h-3.5 w-3.5" /> PDF
    </Button>
  )

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden max-md:overflow-visible max-md:border-0 max-md:shadow-none max-md:bg-transparent max-md:py-0 max-md:gap-3">
        <CardHeader className="pb-3 space-y-3 max-md:px-0 max-md:pb-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2"><Receipt className="h-5 w-5 text-primary" /> Invoices</CardTitle>
              <CardDescription>
                Charter invoices and Additional Services invoices (massage, alcohol, diving…) in one place. You request, Finance generates and confirms payment.
              </CardDescription>
            </div>
            {isSales && (
              <Button size="sm" className="gap-1.5 max-sm:w-full" onClick={() => setNewOpen(true)}>
                <Plus className="h-4 w-4" /> New Service Invoice
              </Button>
            )}
          </div>

          <div role="tablist" aria-label="Invoice type" className="flex gap-0.5 rounded-lg border p-0.5 bg-muted/40 w-fit max-w-full overflow-x-auto max-sm:w-full">
            {tabs.map(t => (
              <button
                key={t.id}
                role="tab"
                aria-selected={source === t.id}
                onClick={() => { setSource(t.id); setStatus('all') }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1.5 ${source === t.id ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {t.id === 'service' && <Receipt className="h-3.5 w-3.5" />}
                {t.id === 'requests' && <Inbox className="h-3.5 w-3.5" />}
                {t.label}
                {t.id !== 'requests' && <span className="opacity-60 tabular-nums">{t.count}</span>}
                {t.badge > 0 && <span className="rounded-full bg-primary px-1.5 text-[10px] leading-4 font-semibold text-primary-foreground tabular-nums">{t.badge}</span>}
              </button>
            ))}
          </div>

          {source !== 'requests' && (
            <div className="flex flex-col gap-2">
              <div className="relative w-full">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <Input
                  aria-label="Search invoices"
                  placeholder="Search invoice, booking, guest, agent, service…"
                  value={q}
                  onChange={e => setQ(e.target.value)}
                  className="pl-8 w-full h-8 text-sm max-md:h-10 max-md:rounded-full max-md:bg-muted/60 max-md:border-0"
                />
                {q && (
                  <button onClick={() => setQ('')} className="absolute right-2 top-1/2 -translate-y-1/2" aria-label="Clear search">
                    <X className="h-3.5 w-3.5 text-muted-foreground" />
                  </button>
                )}
              </div>
              <div className="flex gap-1 flex-wrap">
                {['all', ...statusesHere].map(st => (
                  <button
                    key={st}
                    onClick={() => setStatus(st)}
                    className={[
                      'px-3 py-1 rounded-full text-xs font-medium transition-colors border',
                      status === st ? 'bg-brand text-brand-foreground border-brand' : 'text-muted-foreground border-border hover:bg-muted',
                    ].join(' ')}
                  >
                    {st === 'all' ? 'All' : STATUS[st]?.label ?? st}{' '}
                    <span className="opacity-70">({st === 'all' ? scoped.length : scoped.filter(r => r.status === st).length})</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </CardHeader>

        <CardContent className="p-0 max-md:px-0">
          {source === 'requests' ? (
            <div className="p-4 max-md:p-0">
              <ServiceInvoiceList only="requests" onChanged={load} />
            </div>
          ) : loading ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>
          ) : shown.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">No invoices found</p>
          ) : (
            <>
              {/* Phones: one card per invoice */}
              <div className="md:hidden space-y-2.5">
                {shown.map(r => (
                  <div key={`${r.kind}-${r.id}`} role="button" tabIndex={0} onClick={() => open(r)} onKeyDown={e => { if (e.key === 'Enter') open(r) }}
                    className="rounded-2xl border bg-card px-4 py-3.5 shadow-xs active:bg-muted/40 transition-colors cursor-pointer">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[15px] font-semibold truncate">{r.billTo}</p>
                        <p className="text-xs text-muted-foreground truncate mt-0.5">{r.what}</p>
                      </div>
                      <p className="shrink-0 text-base font-bold tabular-nums">{r.amount}</p>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      {badge(r)}
                      <span className="text-[11px] text-muted-foreground truncate">{r.trip} · {formatDate(r.createdAt)}</span>
                    </div>
                    <div className="mt-2.5 pt-2 border-t flex items-center gap-2 text-[11px] text-muted-foreground">
                      {typeTag(r)}
                      <span className="font-mono text-foreground/80 truncate">{r.invoiceNumber}</span>
                      <span className="ml-auto">{downloadBtn(r)}</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="max-md:hidden border-t overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="text-xs">
                      <TableHead>Invoice</TableHead>
                      <TableHead>Booking</TableHead>
                      <TableHead>Bill To</TableHead>
                      <TableHead>For</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead className="hidden lg:table-cell">Vessel / Trip</TableHead>
                      <TableHead className="hidden lg:table-cell">Date</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right"><span className="sr-only">Download</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map(r => (
                      <TableRow key={`${r.kind}-${r.id}`} className="cursor-pointer hover:bg-muted/50 text-sm" onClick={() => open(r)}>
                        <TableCell>
                          <p className="font-mono text-xs font-medium">{r.invoiceNumber}</p>
                          {typeTag(r)}
                        </TableCell>
                        <TableCell><span className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded">{r.bookingCode}</span></TableCell>
                        <TableCell>
                          <p className="font-medium leading-tight">{r.billTo}</p>
                          <p className="text-[11px] text-muted-foreground">{r.billToSub}</p>
                        </TableCell>
                        <TableCell className="max-w-56"><p className="truncate text-xs text-muted-foreground" title={r.what}>{r.what}</p></TableCell>
                        <TableCell className="text-right font-semibold whitespace-nowrap tabular-nums">{r.amount}</TableCell>
                        <TableCell className="hidden lg:table-cell text-xs">{r.trip}</TableCell>
                        <TableCell className="hidden lg:table-cell text-xs text-muted-foreground whitespace-nowrap">{formatDate(r.createdAt)}</TableCell>
                        <TableCell>{badge(r)}</TableCell>
                        <TableCell className="text-right">{downloadBtn(r)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {newOpen && (
        <ServiceInvoiceEditor
          open
          onOpenChange={setNewOpen}
          onSaved={id => { load(); setDetailId(id) }}
        />
      )}
      {detailId && (
        <ServiceInvoiceDetail
          key={detailId}
          invoiceId={detailId}
          open
          onOpenChange={v => !v && setDetailId(null)}
          onChanged={load}
          onOpenInvoice={id => setDetailId(id)}
        />
      )}
    </div>
  )
}
