'use client'

// Cruise Director › Service Request — ask Sales to bill an extra (massage, alcohol, diving…)
// for a trip on the CD's own yacht. Sales turns it into an Additional Services invoice.
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ConciergeBell, Loader2, Send } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { NativeSelect } from '@/components/ui/native-select'
import { StatusBadge } from '@/components/ui/status-badge'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { formatDate, formatDateRange } from '@/lib/format'
import { SERVICE_REQUEST_STATUS, type ServiceRequestStatusValue } from '@/lib/service-invoice-shared'

type Trip = {
  id: string
  bookingCode: string
  tripType: string
  startDate: string
  endDate: string
  customer: { name: string }
  guests: { isLead: boolean; customer: { name: string } | null }[]
}

type MyRequest = {
  id: string
  status: ServiceRequestStatusValue
  serviceName: string
  quantity: number
  unit: string | null
  guestLabel: string | null
  notes: string | null
  rejectReason: string | null
  handledByName: string | null
  createdAt: string
  serviceInvoice: { invoiceNumber: string } | null
  booking: { bookingCode: string; startDate: string; endDate: string; customer: { name: string } }
}

const SERVICE_SUGGESTIONS = ['Onboard Massage', 'Alcohol Package', 'Wine Package', 'Diving Course', 'Fun Dive', 'Nitrox', 'Photo & Video Package', 'Surf Guide']
const UNIT_SUGGESTIONS = ['Day', 'Session', 'Person', 'Bottle', 'Package', 'Dive']

export default function MyServiceRequests() {
  const confirm = useConfirm()
  const [yacht, setYacht] = useState<{ id: string; name: string } | null>(null)
  const [trips, setTrips] = useState<Trip[]>([])
  const [requests, setRequests] = useState<MyRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const [bookingId, setBookingId] = useState('')
  const [serviceName, setServiceName] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [unit, setUnit] = useState('')
  const [guestLabel, setGuestLabel] = useState('')
  const [notes, setNotes] = useState('')

  type Loaded = [{ yacht: { id: string; name: string } | null; trips: Trip[] }, MyRequest[]]
  const fetchAll = (): Promise<Loaded> => Promise.all([
    fetch('/api/service-requests/trips').then(x => x.ok ? x.json() : { yacht: null, trips: [] }),
    fetch('/api/service-requests').then(x => x.ok ? x.json() : []),
  ])
  const apply = ([t, r]: Loaded) => {
    setYacht(t.yacht)
    setTrips(t.trips)
    setRequests(r)
    // Pre-select the trip running today, else the next one.
    const now = Date.now()
    const current = t.trips.find(x => new Date(x.startDate).getTime() <= now && new Date(x.endDate).getTime() + 86400000 >= now) ?? t.trips[0]
    setBookingId(prev => prev || current?.id || '')
    setLoading(false)
  }
  const fail = () => { toast.error('Failed to load'); setLoading(false) }
  const load = () => { fetchAll().then(apply, fail) }

  useEffect(() => {
    let alive = true
    fetchAll().then(d => { if (alive) apply(d) }, () => { if (alive) fail() })
    return () => { alive = false }
  }, [])

  const trip = trips.find(t => t.id === bookingId)
  const guestNames = useMemo(() => ['All guests', ...new Set((trip?.guests ?? []).map(g => g.customer?.name).filter((n): n is string => !!n))], [trip])

  const submit = async () => {
    if (!bookingId) { toast.error('Choose the trip'); return }
    if (!serviceName.trim()) { toast.error('Service is required'); return }
    if (!(parseFloat(quantity) > 0)) { toast.error('Quantity must be more than 0'); return }
    setSaving(true)
    try {
      const res = await fetch('/api/service-requests', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId, serviceName, quantity: parseFloat(quantity), unit, guestLabel, notes }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Failed to send')
      toast.success('Request sent to Sales')
      setServiceName(''); setQuantity('1'); setUnit(''); setGuestLabel(''); setNotes('')
      load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const cancel = async (r: MyRequest) => {
    if (!await confirm({ title: `Cancel request "${r.serviceName}"?`, confirmLabel: 'Cancel request', destructive: true })) return
    const res = await fetch(`/api/service-requests/${r.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(d.error || 'Failed'); return }
    toast.success('Request cancelled')
    load()
  }

  if (loading) return <div className="flex items-center justify-center py-16 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ConciergeBell className="h-5 w-5 text-primary" /> Service Request</CardTitle>
          <CardDescription>
            Guest wants an extra (massage, alcohol, diving…)? Send it to Sales — they bill the guest or agent with a separate invoice.
            {yacht && <> Yacht: <strong>{yacht.name}</strong>.</>}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!yacht ? (
            <p className="text-sm text-muted-foreground">Your account is not assigned to a yacht yet. Ask an admin to set it in Team.</p>
          ) : trips.length === 0 ? (
            <p className="text-sm text-muted-foreground">No current or upcoming trips on {yacht.name}.</p>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Trip</Label>
                <NativeSelect value={bookingId} onChange={e => setBookingId(e.target.value)}>
                  {trips.map(t => (
                    <option key={t.id} value={t.id}>
                      {formatDateRange(t.startDate, t.endDate, { utc: true })} · {t.customer.name} · {t.bookingCode}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <datalist id="cd-srv-names">{SERVICE_SUGGESTIONS.map(s => <option key={s} value={s} />)}</datalist>
              <datalist id="cd-srv-units">{UNIT_SUGGESTIONS.map(s => <option key={s} value={s} />)}</datalist>
              <datalist id="cd-srv-guests">{guestNames.map(s => <option key={s} value={s} />)}</datalist>
              <div className="grid gap-3 sm:grid-cols-12">
                <div className="space-y-1.5 sm:col-span-6">
                  <Label className="text-xs">Service</Label>
                  <Input list="cd-srv-names" placeholder="e.g. Onboard Massage" value={serviceName} onChange={e => setServiceName(e.target.value)} />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label className="text-xs">Qty</Label>
                  <Input type="number" min={0} step="any" value={quantity} onChange={e => setQuantity(e.target.value)} />
                </div>
                <div className="space-y-1.5 sm:col-span-4">
                  <Label className="text-xs">Unit</Label>
                  <Input list="cd-srv-units" placeholder="Day / Session / Bottle" value={unit} onChange={e => setUnit(e.target.value)} />
                </div>
                <div className="space-y-1.5 sm:col-span-6">
                  <Label className="text-xs">For guest</Label>
                  <Input list="cd-srv-guests" placeholder="All guests / guest name" value={guestLabel} onChange={e => setGuestLabel(e.target.value)} />
                </div>
                <div className="space-y-1.5 sm:col-span-6">
                  <Label className="text-xs">Notes for Sales (optional)</Label>
                  <Textarea rows={1} placeholder="e.g. 60 min, every afternoon" value={notes} onChange={e => setNotes(e.target.value)} />
                </div>
              </div>
              <div className="flex justify-end">
                <Button onClick={submit} disabled={saving} className="gap-1.5">
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send to Sales
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">My Requests</CardTitle>
        </CardHeader>
        <CardContent>
          {requests.length === 0 ? (
            <p className="text-sm text-muted-foreground">No requests yet.</p>
          ) : (
            <div className="divide-y rounded-lg border">
              {requests.map(r => (
                <div key={r.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{r.serviceName} ×{r.quantity}{r.unit ? ` ${r.unit}` : ''}{r.guestLabel ? <span className="font-normal text-muted-foreground"> · {r.guestLabel}</span> : null}</p>
                    <p className="text-xs text-muted-foreground">
                      {r.booking.bookingCode} · {r.booking.customer.name} · {formatDateRange(r.booking.startDate, r.booking.endDate, { utc: true })} · sent {formatDate(r.createdAt, 'datetimeShort')}
                    </p>
                    {r.notes && <p className="text-xs text-muted-foreground">{r.notes}</p>}
                    {r.rejectReason && <p className="text-xs text-destructive">Rejected by {r.handledByName ?? 'Sales'}: {r.rejectReason}</p>}
                    {r.serviceInvoice && <p className="text-xs text-success">Invoiced as {r.serviceInvoice.invoiceNumber}{r.handledByName ? ` by ${r.handledByName}` : ''}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge size="sm" tone={SERVICE_REQUEST_STATUS[r.status].tone}>{SERVICE_REQUEST_STATUS[r.status].label}</StatusBadge>
                    {r.status === 'pending' && <Button size="sm" variant="ghost" onClick={() => cancel(r)}>Cancel</Button>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
