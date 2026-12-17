'use client'

import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Loader2 } from 'lucide-react'
import { DEAL_PAYMENT_STATUS_LABEL, LEAD_STAGE_LABEL, WON_PAYMENT_STATUSES, type DealPaymentStatus, type LeadStage } from '@/lib/lead-pipeline'
import { DEAL_BOOKING_TYPES, DEAL_BOOKING_TYPE_LABEL, DEAL_ENQUIRY_CHANNELS, DEAL_ENQUIRY_CHANNEL_LABEL } from '@/lib/deal-classify'
import { YACHT_S1, YACHT_S2, YACHT_S1_S2, knownDealYacht } from '@/lib/deal-product-interest'
import type { WhatsappBrand } from '@/lib/whatsapp-brands'
import type { DealRequirement } from '@/lib/deal-stage'

export type { DealRequirement }
export const WON_CURRENCY_OPTIONS = ['USD', 'IDR', 'EUR'] as const
const TRIP_TYPES = [{ value: 'PRIVATE_CHARTER', label: 'Private Charter' }, { value: 'OPEN_TRIP', label: 'Open Trip' }] as const

/** Values the popup collects — sent along with the stage move (PATCH …/stage). */
export interface DealRequirementValues {
  tripType?: string
  productInterest?: string
  enquiryChannel?: string
  bookingType?: string
  guestName?: string
  paymentStatus?: DealPaymentStatus
  amount?: number
  currency?: string
}

/** A stage move the server refused for missing fields: what to ask for, and what was already given. */
export interface PendingRequirements<T> {
  target: T
  stage: LeadStage
  missing: DealRequirement[]
  given: DealRequirementValues
}

/** Reads the `missing` list off a refused stage move (400 from the stage APIs). */
export function missingFrom(body: unknown): DealRequirement[] {
  const m = (body as { missing?: unknown } | null)?.missing
  return Array.isArray(m) ? m.filter((x): x is DealRequirement => typeof x === 'string') : []
}

// One popup for everything a stage move still needs (trip type, yacht, enquiry channel, booking type,
// Won payment status / amount) — only the missing fields are shown; filled in, the move is resent
// with them and saved together (src/lib/deal-stage.ts changeDealStage).
export default function DealRequirementsDialog({ open, dealName, stage, missing, amount, currency, brand, busy, onCancel, onConfirm }: {
  open: boolean
  dealName?: string
  stage: LeadStage | null
  missing: DealRequirement[]
  amount?: number | null
  currency?: string | null
  /** Deal's brand — skips the yacht question when the trip type picked here already answers it. */
  brand?: WhatsappBrand | null
  busy?: boolean
  onCancel: () => void
  onConfirm: (values: DealRequirementValues) => void
}) {
  const [tripType, setTripType] = useState('')
  const [yacht, setYacht] = useState('')
  const [yachtNames, setYachtNames] = useState<string[]>([])
  const [channel, setChannel] = useState('')
  const [bookingType, setBookingType] = useState('')
  const [guestName, setGuestName] = useState('')
  const [payment, setPayment] = useState<DealPaymentStatus | ''>('')
  const [amt, setAmt] = useState('')
  const [cur, setCur] = useState('USD')

  useEffect(() => {
    if (!open) return
    setTripType(''); setYacht(''); setChannel(''); setBookingType(''); setGuestName(''); setPayment('')
    setAmt(amount && amount > 0 ? String(amount) : '')
    setCur(currency && (WON_CURRENCY_OPTIONS as readonly string[]).includes(currency) ? currency : 'USD')
  }, [open, amount, currency])

  const need = (k: DealRequirement) => missing.includes(k)
  const needYacht = need('productInterest')
  useEffect(() => {
    if (!open || !needYacht) return
    fetch('/api/yachts').then(r => (r.ok ? r.json() : [])).then((y: { name: string }[]) => setYachtNames(y.map(x => x.name))).catch(() => {})
  }, [open, needYacht])
  // A Samara open trip is always Samara I: picking Open Trip here fills the yacht (still changeable)
  const impliedYacht = brand && tripType ? knownDealYacht({ brand, tripType: tripType as 'PRIVATE_CHARTER' | 'OPEN_TRIP' }) ?? '' : ''
  const yachtValue = yacht || impliedYacht
  const yachtOptions = yachtNames.includes(YACHT_S1) && yachtNames.includes(YACHT_S2) ? [...yachtNames, YACHT_S1_S2] : yachtNames
  // An agent deal is named after the guest: asked when the server says so, or when Agent is picked here
  const askGuest = need('guestName') || (need('bookingType') && bookingType === 'AGENT')
  const n = Number(amt)
  const amountOk = amt.trim() !== '' && Number.isFinite(n) && n > 0
  const ready = (!need('tripType') || !!tripType) && (!needYacht || !!yachtValue) && (!need('enquiryChannel') || !!channel) && (!need('bookingType') || !!bookingType)
    && (!askGuest || !!guestName.trim())
    && (!need('paymentStatus') || !!payment) && (!need('amount') || amountOk)
  const won = stage === 'CLOSED_WON'

  function submit() {
    if (!ready) return
    onConfirm({
      ...(need('tripType') && { tripType }),
      ...(needYacht && { productInterest: yachtValue }),
      ...(need('enquiryChannel') && { enquiryChannel: channel }),
      ...(need('bookingType') && { bookingType }),
      ...(askGuest && { guestName: guestName.trim() }),
      ...(need('paymentStatus') && payment && { paymentStatus: payment }),
      ...(need('amount') && { amount: n, currency: cur }),
    })
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onCancel() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{stage ? `Move to ${LEAD_STAGE_LABEL[stage]}` : 'Complete the deal'}</DialogTitle>
          <DialogDescription>
            {dealName ? <span className="font-medium text-foreground">{dealName}</span> : 'This deal'} still needs the details below.
            {won ? ' Won means the deposit has been received — Won deals become read-only.' : ''}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {need('tripType') && (
            <div className="space-y-1.5">
              <Label htmlFor="req-trip-type">Trip type *</Label>
              <Select value={tripType} onValueChange={setTripType}>
                <SelectTrigger id="req-trip-type" className="w-full"><SelectValue placeholder="Private Charter / Open Trip" /></SelectTrigger>
                <SelectContent>{TRIP_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {needYacht && (
            <div className="space-y-1.5">
              <Label htmlFor="req-yacht">Yacht *</Label>
              <Select value={yachtValue} onValueChange={setYacht}>
                <SelectTrigger id="req-yacht" className="w-full"><SelectValue placeholder="Which yacht is this for?" /></SelectTrigger>
                <SelectContent>{yachtOptions.map(y => <SelectItem key={y} value={y}>{y === YACHT_S1_S2 ? 'Samara I or II — not decided yet' : y}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {need('enquiryChannel') && (
            <div className="space-y-1.5">
              <Label htmlFor="req-channel">Enquiry channel *</Label>
              <Select value={channel} onValueChange={setChannel}>
                <SelectTrigger id="req-channel" className="w-full"><SelectValue placeholder="How did the guest reach out?" /></SelectTrigger>
                <SelectContent>{DEAL_ENQUIRY_CHANNELS.map(c => <SelectItem key={c} value={c}>{DEAL_ENQUIRY_CHANNEL_LABEL[c]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {need('bookingType') && (
            <div className="space-y-1.5">
              <Label htmlFor="req-booking-type">Booking type *</Label>
              <Select value={bookingType} onValueChange={setBookingType}>
                <SelectTrigger id="req-booking-type" className="w-full"><SelectValue placeholder="Direct / Agent / Repeat guest" /></SelectTrigger>
                <SelectContent>{DEAL_BOOKING_TYPES.map(t => <SelectItem key={t} value={t}>{DEAL_BOOKING_TYPE_LABEL[t]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {askGuest && (
            <div className="space-y-1.5">
              <Label htmlFor="req-guest-name">Guest name *</Label>
              <Input id="req-guest-name" value={guestName} maxLength={200} onChange={e => setGuestName(e.target.value)} placeholder="Who is this trip for?" />
              <p className="text-xs text-muted-foreground">An agent deal is named after the guest, not the agent.</p>
            </div>
          )}
          {need('paymentStatus') && (
            <div className="space-y-1.5">
              <Label htmlFor="req-payment">Payment status *</Label>
              <Select value={payment} onValueChange={v => setPayment(v as DealPaymentStatus)}>
                <SelectTrigger id="req-payment" className="w-full"><SelectValue placeholder="Select payment status" /></SelectTrigger>
                <SelectContent>{WON_PAYMENT_STATUSES.map(s => <SelectItem key={s} value={s}>{DEAL_PAYMENT_STATUS_LABEL[s]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {need('amount') && (
            <div className="space-y-1.5">
              <Label htmlFor="req-amount">Deal amount *</Label>
              <div className="flex items-center gap-2">
                <Input id="req-amount" type="number" min={0} inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} placeholder="e.g. 25000" className="min-w-0" />
                <Select value={cur} onValueChange={setCur}>
                  <SelectTrigger aria-label="Currency" className="w-24 shrink-0"><SelectValue /></SelectTrigger>
                  <SelectContent>{WON_CURRENCY_OPTIONS.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground">The agreed trip price in the currency the guest pays.</p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button disabled={!ready || busy} onClick={submit}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : stage ? `Save & move${won ? '' : ` to ${LEAD_STAGE_LABEL[stage]}`}` : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
