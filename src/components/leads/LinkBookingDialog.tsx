'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Search } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'

interface BookingOption {
  id: string; bookingCode: string; status: string; tripType: string; startDate: string; guestCount: number; totalPrice: number
  customer: { name: string }; agent: { name: string } | null; _count: { deals: number }
}

// Sales Pipeline deal → "Link booking": suggestions booked by the same agent / guest around the
// deal's date (GET /api/deals/[id]/booking), or search by booking code / guest name.
export default function LinkBookingDialog({ dealId, dealName, open, onClose, onLinked }: {
  dealId: string | null
  dealName?: string
  open: boolean
  onClose: () => void
  onLinked: () => void
}) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<BookingOption[] | null>(null)
  const [linking, setLinking] = useState<string | null>(null)

  useEffect(() => { if (open) setQ('') }, [open])

  useEffect(() => {
    if (!open || !dealId) return
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      setRows(null)
      fetch(`/api/deals/${dealId}/booking${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`, { signal: ctrl.signal })
        .then(r => r.ok ? r.json() : { bookings: [] })
        .then(d => setRows(d.bookings ?? []))
        .catch(() => {})
    }, q ? 300 : 0)
    return () => { clearTimeout(t); ctrl.abort() }
  }, [open, dealId, q])

  async function link(b: BookingOption) {
    if (!dealId) return
    setLinking(b.id)
    try {
      const res = await fetch(`/api/deals/${dealId}/booking`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookingId: b.id }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to link booking'); return }
      toast.success(`Linked to ${b.bookingCode}`)
      onLinked()
    } finally {
      setLinking(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Link booking</DialogTitle>
          <DialogDescription>
            {dealName ? <span className="font-medium text-foreground">{dealName}</span> : 'This deal'} — pick its booking. The booking then moves the deal (invoice → Send Invoice 1, deposit → Won).
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search booking code or guest name" className="pl-8" />
        </div>
        {!q.trim() && <p className="text-xs text-muted-foreground">Suggested: booked by the same agent or guest (email / WhatsApp) around this deal&apos;s trip date.</p>}
        <div className="max-h-80 overflow-y-auto -mx-1">
          {rows === null ? (
            <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{q.trim() ? 'No booking found.' : 'No matching booking — search by code or guest name.'}</p>
          ) : (
            <ul className="space-y-1">
              {rows.map(b => (
                <li key={b.id}>
                  <button type="button" disabled={!!linking} onClick={() => link(b)}
                    className={cn('w-full text-left rounded-md border px-3 py-2 transition-colors enabled:hover:bg-muted/60 disabled:opacity-60')}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs">{b.bookingCode}</span>
                      {linking === b.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : (
                        <span className="text-[11px] text-muted-foreground">{b.status.replace(/_/g, ' ')}</span>
                      )}
                    </div>
                    <p className="text-sm font-medium truncate">{b.customer.name}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {b.tripType === 'OPEN_TRIP' ? 'Open Trip' : 'Private Charter'} · {formatDate(b.startDate)} · {b.guestCount} pax
                      {b.agent && <> · Agent {b.agent.name}</>}
                      {b._count.deals > 0 && <span className="text-warning"> · already has a deal</span>}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
