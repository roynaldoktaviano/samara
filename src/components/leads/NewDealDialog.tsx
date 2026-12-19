'use client'

import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import { BriefcaseBusiness } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { DestinationSelect, TRIP_TYPE_OPTIONS } from '@/components/leads/LeadEditSheet'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { useTenantBrands } from '@/hooks/useTenantBrands'

const NONE = '__none__'
const EMPTY = { tripType: '', productInterest: '', destinationId: '', travelStartDate: '', travelEndDate: '', guestCount: '', guestName: '' }

/**
 * "New deal" made by hand — from the Contact page, the Sales Pipeline (board button and deal page) and
 * the chat lead panel. Always a NEW deal: one person can hold several deals at once, open or closed
 * (Roy, 19 Dec 2026). The trip is typed fresh, sent as `trip` to POST /api/leads/[id]/deal — or to
 * POST /api/customers/[id]/deal for a guest with no lead; the deal name is made from it. Render it
 * only while open.
 *  - from a chat: `chat` gives the channel + conversation, which decide the brand;
 *  - from the pipeline: the rep picks the brand (defaults to the closed deal's).
 * Guest name: when the contact (an agent) enquires for someone else, the deal is that guest's —
 * named after them, its own card next to the agent's other guests (Deal.guestName). `anotherGuest`
 * = "Deal for another guest" while the contact still has an open deal: the guest name is required.
 */
export default function NewDealDialog({ open, leadId, customerId, contactName, anotherGuest = false, chat, defaultBrand, onClose, onCreated }: {
  open: boolean
  /** The contact's lead — the deal joins the lead's pipeline. */
  leadId?: string | null
  /** A guest with no lead (used only when there's no leadId). */
  customerId?: string | null
  /** The person chatting (lead) — the agent, when the trip is for their client. */
  contactName: string
  anotherGuest?: boolean
  chat?: { channel: 'whatsapp' | 'instagram' | 'email'; conversationId: string }
  defaultBrand?: WhatsappBrand
  onClose: () => void
  /** `created` false = this guest already had an open deal of that brand (its id is returned). */
  onCreated: (dealId: string, created: boolean) => void
}) {
  const brands = useTenantBrands()
  // Mounted fresh for each use (callers render it only while open), so the form always starts empty.
  const [form, setForm] = useState(EMPTY)
  const [brand, setBrand] = useState<WhatsappBrand>(() => (defaultBrand && brands.includes(defaultBrand) ? defaultBrand : brands[0] ?? 'SAMARA'))
  const [yachtNames, setYachtNames] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  // Someone else's trip (agent's client) → the deal is an agent booking unless unticked
  const [agentBooking, setAgentBooking] = useState(true)
  const guest = form.guestName.trim()

  useEffect(() => {
    fetch('/api/yachts').then(r => (r.ok ? r.json() : [])).then((y: { name: string }[]) => setYachtNames(y.map(x => x.name))).catch(() => {})
  }, [])

  const datesBad = !!form.travelStartDate && !!form.travelEndDate && form.travelEndDate < form.travelStartDate

  const ready = !!(leadId || customerId) && !!form.tripType && !datesBad && (!anotherGuest || !!guest)

  async function create() {
    if (!ready) return
    setBusy(true)
    try {
      const url = leadId ? `/api/leads/${leadId}/deal` : `/api/customers/${customerId}/deal`
      const res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(chat ?? { brand }), trip: { ...form, guestName: guest, agentBooking: !!guest && agentBooking } }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body?.error ?? 'Could not create the deal'); return }
      toast[body.created ? 'success' : 'info'](body.created ? 'New deal created' : `${guest || contactName} already has an open deal — opened that one`)
      onCreated(body.dealId, !!body.created)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v && !busy) onClose() }}>
      <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{anotherGuest ? `Deal for another guest — via ${contactName}` : `New deal — ${contactName}`}</DialogTitle>
          <DialogDescription>
            {anotherGuest
              ? `${contactName} is asking for someone else (e.g. an agent's client). This trip gets its own deal, named after the guest; the other deals stay as they are.`
              : <>A new trip for {contactName}. Their other deals stay as they are; fill in this trip&apos;s details — its name is made from them.</>}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {!chat && brands.length > 1 && (
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="nd-brand" className="text-xs">Brand</Label>
              <Select value={brand} onValueChange={v => setBrand(v as WhatsappBrand)}>
                <SelectTrigger id="nd-brand" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {brands.map(b => <SelectItem key={b} value={b}>{WHATSAPP_BRAND_LABELS[b]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="col-span-2 space-y-1.5">
            <Label htmlFor="nd-guest-name" className="text-xs">Guest name {anotherGuest && <span className="text-destructive">*</span>}</Label>
            <Input id="nd-guest-name" value={form.guestName} onChange={e => setForm({ ...form, guestName: e.target.value })} maxLength={200}
              placeholder={anotherGuest ? 'Who is this trip for?' : `Leave empty if the trip is for ${contactName}`} />
            {!!guest && (
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox checked={agentBooking} onCheckedChange={v => setAgentBooking(v === true)} /> Booked via agent (booking type Agent)
              </label>
            )}
          </div>
          <div className="col-span-2 space-y-1.5">
            <Label htmlFor="nd-trip-type" className="text-xs">Trip type <span className="text-destructive">*</span></Label>
            <Select value={form.tripType || undefined} onValueChange={v => setForm({ ...form, tripType: v })}>
              <SelectTrigger id="nd-trip-type" className="w-full"><SelectValue placeholder="Private Charter / Open Trip" /></SelectTrigger>
              <SelectContent>
                {TRIP_TYPE_OPTIONS.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-2 space-y-1.5">
            <Label htmlFor="nd-yacht" className="text-xs">Yacht</Label>
            <Select value={form.productInterest || undefined} onValueChange={v => setForm({ ...form, productInterest: v === NONE ? '' : v })}>
              <SelectTrigger id="nd-yacht" className="w-full"><SelectValue placeholder="Select yacht" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>—</SelectItem>
                {yachtNames.map(n => <SelectItem key={n} value={n}>{n}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {leadId && (
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="nd-destination" className="text-xs">Destination</Label>
              <DestinationSelect id="nd-destination" value={form.destinationId} onChange={v => setForm({ ...form, destinationId: v })} />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="nd-start" className="text-xs">Travel start</Label>
            <Input id="nd-start" type="date" value={form.travelStartDate}
              onChange={e => {
                const start = e.target.value
                setForm({ ...form, travelStartDate: start, travelEndDate: start && form.travelEndDate && form.travelEndDate < start ? '' : form.travelEndDate })
              }} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="nd-end" className="text-xs">Travel end</Label>
            <Input id="nd-end" type="date" min={form.travelStartDate || undefined} value={form.travelEndDate}
              onChange={e => setForm({ ...form, travelEndDate: e.target.value })} />
          </div>
          {datesBad && <p className="col-span-2 -mt-1 text-[11px] text-destructive">Travel end date cannot be before the start date</p>}
          <div className="space-y-1.5">
            <Label htmlFor="nd-pax" className="text-xs">Guests</Label>
            <Input id="nd-pax" type="number" min={1} value={form.guestCount} onChange={e => setForm({ ...form, guestCount: e.target.value })} placeholder="e.g. 4" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="brand" onClick={create} loading={busy} disabled={!ready}>
            {!busy && <BriefcaseBusiness className="h-4 w-4" />} Create deal
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
