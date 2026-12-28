'use client'

// Operations › Service Invoices — every Additional Services invoice (SRV-…) plus the requests
// Cruise Directors send from the yacht. Also rendered for one booking (bookingId) inside the
// booking detail, via BookingServiceInvoicesDialog below.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { Inbox, Loader2, Plus, Receipt, Search, XCircle } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { StatusBadge } from '@/components/ui/status-badge'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { usePrompt } from '@/components/ui/confirm-dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatDate, formatDateRange, formatMoney } from '@/lib/format'
import { roleMatches } from '@/lib/role-utils'
import {
  SERVICE_INVOICE_STATUS, SERVICE_REQUEST_STATUS, canActAsServiceSales,
  type ServiceInvoiceStatusValue, type ServiceRequestStatusValue,
} from '@/lib/service-invoice-shared'
import { ServiceInvoiceEditor, type EditorItem } from './ServiceInvoiceEditor'
import { ServiceInvoiceDetail } from './ServiceInvoiceDetail'

type InvoiceRow = {
  id: string
  invoiceNumber: string
  bookingId: string
  status: ServiceInvoiceStatusValue
  billToType: string
  currency: string
  total: number
  dueDate: string | null
  createdByName: string | null
  createdAt: string
  items: { name: string; quantity: number; unit: string | null }[]
  booking: {
    bookingCode: string; startDate: string; endDate: string; salesperson: string | null
    customer: { name: string }
    agent: { name: string } | null
    yacht: { name: string } | null
    openTrip: { yacht: { name: string } | null } | null
  }
}

type RequestRow = {
  id: string
  bookingId: string
  status: ServiceRequestStatusValue
  serviceName: string
  quantity: number
  unit: string | null
  guestLabel: string | null
  notes: string | null
  requestedByName: string | null
  rejectReason: string | null
  handledByName: string | null
  createdAt: string
  serviceInvoice: { id: string; invoiceNumber: string; status: ServiceInvoiceStatusValue } | null
  booking: {
    bookingCode: string; startDate: string; endDate: string; salesperson: string | null
    customer: { name: string }
    agent: { name: string } | null
    yacht: { name: string } | null
    openTrip: { yacht: { name: string } | null } | null
  }
}

const yachtName = (b: { yacht: { name: string } | null; openTrip: { yacht: { name: string } | null } | null }) =>
  b.openTrip?.yacht?.name ?? b.yacht?.name ?? '—'

function useRole() {
  const { data: session } = useSession()
  const role = (session?.user as { role?: string })?.role ?? ''
  return {
    isSales: canActAsServiceSales(session?.user as { role?: string; accountRole?: string } | undefined),
    isFinance: roleMatches(role, ['FINANCE', 'ADMIN']),
  }
}

/** Invoices + requests for all bookings, or for one booking when bookingId is given. */
export function ServiceInvoiceList({ bookingId, compact = false }: { bookingId?: string; compact?: boolean }) {
  const { isSales } = useRole()
  const prompt = usePrompt()
  const [tab, setTab] = useState<'invoices' | 'requests'>('invoices')
  const [invoices, setInvoices] = useState<InvoiceRow[]>([])
  const [requests, setRequests] = useState<RequestRow[]>([])
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState<string>('all')
  const [q, setQ] = useState('')
  const [detailId, setDetailId] = useState<string | null>(null)
  const [editor, setEditor] = useState<{ open: boolean; bookingId?: string; items?: EditorItem[]; requestIds?: string[] }>({ open: false })

  // Fetch only (no state) — the effect and the reload after changes both apply the result.
  const fetchAll = useCallback(async (): Promise<[InvoiceRow[], RequestRow[]]> => {
    const qs = new URLSearchParams()
    if (bookingId) qs.set('bookingId', bookingId)
    return Promise.all([
      fetch(`/api/service-invoices?${qs}`).then(r => r.ok ? r.json() : []),
      fetch(`/api/service-requests?${qs}`).then(r => r.ok ? r.json() : []),
    ])
  }, [bookingId])

  const apply = ([inv, req]: [InvoiceRow[], RequestRow[]]) => { setInvoices(inv); setRequests(req); setLoading(false) }
  const fail = () => { toast.error('Failed to load service invoices'); setLoading(false) }
  const load = () => { fetchAll().then(apply, fail) }

  useEffect(() => {
    let alive = true
    fetchAll().then(d => { if (alive) apply(d) }, () => { if (alive) fail() })
    return () => { alive = false }
  }, [fetchAll])

  const pendingRequests = requests.filter(r => r.status === 'pending')
  // Waiting on Finance: invoices to generate + proofs to confirm.
  const toConfirm = invoices.filter(i => i.status === 'requested' || i.status === 'pending_confirmation').length

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return invoices.filter(i =>
      (status === 'all' || i.status === status) &&
      (!needle || [i.invoiceNumber, i.booking.bookingCode, i.booking.customer.name, i.booking.agent?.name, ...i.items.map(x => x.name)]
        .some(v => v?.toLowerCase().includes(needle))))
  }, [invoices, status, q])

  const fromRequests = (reqs: RequestRow[]) => setEditor({
    open: true,
    bookingId: reqs[0].bookingId,
    requestIds: reqs.map(r => r.id),
    items: reqs.map(r => ({
      name: r.serviceName, description: r.notes ?? '', guestLabel: r.guestLabel ?? '',
      quantity: String(r.quantity), unit: r.unit ?? '', unitPrice: '',
    })),
  })

  const rejectRequest = async (r: RequestRow) => {
    const reason = await prompt({ title: `Reject "${r.serviceName}"?`, label: 'Reason (sent to the Cruise Director)', confirmLabel: 'Reject' })
    if (reason === null) return
    const res = await fetch(`/api/service-requests/${r.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'reject', reason }) })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(d.error || 'Failed'); return }
    toast.success('Request rejected')
    load()
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg bg-muted p-1">
          <button className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${tab === 'invoices' ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`} onClick={() => setTab('invoices')}>
            Invoices{toConfirm > 0 && <span className="ml-1.5 rounded-full bg-warning/20 px-1.5 text-warning">{toConfirm}</span>}
          </button>
          <button className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${tab === 'requests' ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`} onClick={() => setTab('requests')}>
            Requests from Yacht{pendingRequests.length > 0 && <span className="ml-1.5 rounded-full bg-warning/20 px-1.5 text-warning">{pendingRequests.length}</span>}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {tab === 'invoices' && !compact && (
            <>
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="h-9 w-56 pl-8" placeholder="Search…" value={q} onChange={e => setQ(e.target.value)} />
              </div>
              <NativeSelect className="h-9 w-48" value={status} onChange={e => setStatus(e.target.value)}>
                <option value="all">All statuses</option>
                {(Object.keys(SERVICE_INVOICE_STATUS) as ServiceInvoiceStatusValue[]).map(s => <option key={s} value={s}>{SERVICE_INVOICE_STATUS[s].label}</option>)}
              </NativeSelect>
            </>
          )}
          {isSales && (
            <Button size="sm" className="gap-1.5" onClick={() => setEditor({ open: true, bookingId })}>
              <Plus className="h-4 w-4" /> New Service Invoice
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>
      ) : tab === 'invoices' ? (
        shown.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-12 text-sm text-muted-foreground">
            <Receipt className="h-8 w-8 opacity-30" /> No service invoices yet
          </div>
        ) : (
          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Invoice</TableHead>
                  {!bookingId && <TableHead>Trip</TableHead>}
                  <TableHead>Bill To</TableHead>
                  <TableHead>Services</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map(i => (
                  <TableRow key={i.id} className="cursor-pointer" onClick={() => setDetailId(i.id)}>
                    <TableCell>
                      <p className="font-mono text-xs font-semibold">{i.invoiceNumber}</p>
                      <p className="text-[11px] text-muted-foreground">{i.createdByName ?? '—'} · {formatDate(i.createdAt)}</p>
                    </TableCell>
                    {!bookingId && (
                      <TableCell>
                        <p className="font-mono text-xs">{i.booking.bookingCode}</p>
                        <p className="text-[11px] text-muted-foreground">{yachtName(i.booking)} · {formatDateRange(i.booking.startDate, i.booking.endDate, { utc: true })}</p>
                      </TableCell>
                    )}
                    <TableCell>
                      <p className="text-sm">{i.billToType === 'AGENT' && i.booking.agent ? i.booking.agent.name : i.booking.customer.name}</p>
                      <p className="text-[11px] text-muted-foreground">{i.billToType === 'AGENT' ? `Agent · ${i.booking.customer.name}` : 'Guest'}</p>
                    </TableCell>
                    <TableCell className="max-w-56">
                      <p className="truncate text-sm">{i.items.map(x => x.name).join(', ')}</p>
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-medium">{formatMoney(i.total, { currency: i.currency })}</TableCell>
                    <TableCell><StatusBadge size="sm" tone={SERVICE_INVOICE_STATUS[i.status].tone}>{SERVICE_INVOICE_STATUS[i.status].label}</StatusBadge></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )
      ) : requests.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-12 text-sm text-muted-foreground">
          <Inbox className="h-8 w-8 opacity-30" /> No requests from the yacht
        </div>
      ) : (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Requested</TableHead>
                {!bookingId && <TableHead>Trip</TableHead>}
                <TableHead>Service</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests.map(r => (
                <TableRow key={r.id}>
                  <TableCell>
                    <p className="text-sm">{r.requestedByName ?? '—'}</p>
                    <p className="text-[11px] text-muted-foreground">{formatDate(r.createdAt, 'datetime')}</p>
                  </TableCell>
                  {!bookingId && (
                    <TableCell>
                      <p className="font-mono text-xs">{r.booking.bookingCode} · {r.booking.customer.name}</p>
                      <p className="text-[11px] text-muted-foreground">{yachtName(r.booking)} · {formatDateRange(r.booking.startDate, r.booking.endDate, { utc: true })} · Sales {r.booking.salesperson ?? '—'}</p>
                    </TableCell>
                  )}
                  <TableCell>
                    <p className="text-sm font-medium">{r.serviceName} ×{r.quantity}{r.unit ? ` ${r.unit}` : ''}</p>
                    <p className="text-[11px] text-muted-foreground">{[r.guestLabel, r.notes].filter(Boolean).join(' · ') || '—'}</p>
                    {r.rejectReason && <p className="text-[11px] text-destructive">Rejected: {r.rejectReason}</p>}
                  </TableCell>
                  <TableCell>
                    <StatusBadge size="sm" tone={SERVICE_REQUEST_STATUS[r.status].tone}>{SERVICE_REQUEST_STATUS[r.status].label}</StatusBadge>
                    {r.serviceInvoice && (
                      <button className="block mt-1 font-mono text-[11px] text-primary underline-offset-2 hover:underline" onClick={() => setDetailId(r.serviceInvoice!.id)}>{r.serviceInvoice.invoiceNumber}</button>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {isSales && r.status === 'pending' && (
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => rejectRequest(r)}>
                          <XCircle className="h-4 w-4" />
                        </Button>
                        <Button size="sm" onClick={() => {
                          // Pending requests for the same trip go onto one invoice.
                          const same = pendingRequests.filter(x => x.bookingId === r.bookingId)
                          fromRequests(same)
                        }}>Create Invoice</Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {editor.open && (
        <ServiceInvoiceEditor
          open
          onOpenChange={v => setEditor(e => ({ ...e, open: v }))}
          bookingId={editor.bookingId}
          prefillItems={editor.items}
          requestIds={editor.requestIds}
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

export default function ServiceInvoicesPage() {
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Receipt className="h-5 w-5 text-primary" /> Service Invoices</CardTitle>
          <CardDescription>Additional services (massage, alcohol, diving course…) billed separately from the charter invoice. Sales request the invoice, Finance generates it and confirms payment.</CardDescription>
        </CardHeader>
        <CardContent>
          <ServiceInvoiceList />
        </CardContent>
      </Card>
    </div>
  )
}

/** Opened from the booking detail's "Additional Services" chip. */
export function BookingServiceInvoicesDialog({ booking, open, onOpenChange }: {
  booking: { id: string; bookingCode: string } | null
  open: boolean
  onOpenChange: (v: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Additional Services · <span className="font-mono">{booking?.bookingCode}</span></DialogTitle>
          <DialogDescription>Separate invoices for extras on this trip.</DialogDescription>
        </DialogHeader>
        {booking && open && <ServiceInvoiceList bookingId={booking.id} compact />}
      </DialogContent>
    </Dialog>
  )
}
