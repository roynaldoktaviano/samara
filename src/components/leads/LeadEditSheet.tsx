'use client'

import { useState, useEffect } from 'react'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Loader2, User, Check, ChevronsUpDown, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { NATIONALITIES } from '@/lib/nationalities'
import { LEAD_ENTRY_SOURCES, LEAD_ENTRY_SOURCE_LABEL } from '@/lib/lead-entry-source'
import { toE164 } from '@/lib/contact-identity'
import { useSession } from 'next-auth/react'
import { roleMatches } from '@/lib/role-utils'
import { DEAL_BOOKING_TYPES, DEAL_BOOKING_TYPE_LABEL, DEAL_ENQUIRY_CHANNELS, DEAL_ENQUIRY_CHANNEL_LABEL } from '@/lib/deal-classify'

/* ── Types ── */
export interface LeadFormState {
  firstName: string; lastName: string; nationality: string
  email: string; phone: string; instagram: string; notes: string
  productInterest: string; destinationId: string
  travelStartDate: string; travelEndDate: string; travelSeason: string
  guestCount: string; leadQuality: string
  budgetMin: string; budgetMax: string; budgetCurrency: string
  tripType: string; tripAmount: string; tripAmountCurrency: string
  // '' = detected automatically; else a LEAD_ENTRY_SOURCES key picked by sales
  entrySourceManual: string
  // Ads opt-out recorded by sales: 'denied' or '' (consent itself only comes from the guest) — src/lib/ad-consent.ts
  adConsent: string
  // The deal these trip fields belong to (open / board-card deal): marketing classification
  hasDeal: boolean
  dealBookingType: string; dealEnquiryChannel: string
  dealEnquiryTripType: string // read-only — what the enquiry asked for
  // Whose trip the deal is when the contact (an agent) enquires for a client — names the deal
  dealGuestName: string
}

export const LEAD_FORM_EMPTY: LeadFormState = {
  firstName: '', lastName: '', nationality: '', email: '', phone: '', instagram: '', notes: '',
  productInterest: '', destinationId: '',
  travelStartDate: '', travelEndDate: '', travelSeason: '',
  guestCount: '', leadQuality: '',
  budgetMin: '', budgetMax: '', budgetCurrency: 'USD',
  tripType: '', tripAmount: '', tripAmountCurrency: 'USD',
  entrySourceManual: '',
  adConsent: '',
  hasDeal: false, dealBookingType: '', dealEnquiryChannel: '', dealEnquiryTripType: '', dealGuestName: '',
}

export function toLeadFormState(data: any): LeadFormState {
  const parts = (data.name ?? '').trim().split(/\s+/)
  return {
    firstName:   data.firstName   || parts[0]                 || '',
    lastName:    data.lastName    || parts.slice(1).join(' ') || '',
    nationality: data.nationality ?? '',
    email:       data.email       ?? '',
    phone:       data.phone       ?? '',
    instagram:   data.instagram   ?? '',
    notes:       data.notes       ?? '',
    productInterest: data.productInterest ?? '',
    destinationId:   data.destinationId   ?? '',
    travelStartDate: data.travelStartDate ? data.travelStartDate.slice(0, 10) : '',
    travelEndDate:   data.travelEndDate   ? data.travelEndDate.slice(0, 10)   : '',
    travelSeason:    data.travelSeason    ?? '',
    guestCount:      data.guestCount != null ? String(data.guestCount) : '',
    leadQuality:     data.leadQuality     ?? '',
    budgetMin:       data.budgetMin != null ? String(data.budgetMin) : '',
    budgetMax:       data.budgetMax != null ? String(data.budgetMax) : '',
    budgetCurrency:  data.budgetCurrency  ?? 'USD',
    tripType:        data.tripType        ?? '',
    tripAmount:      data.tripAmount != null ? String(data.tripAmount) : '',
    tripAmountCurrency: data.tripAmountCurrency ?? 'USD',
    entrySourceManual: data.entrySourceManual ?? '',
    adConsent: data.adConsent ?? '',
    hasDeal: data.dealBookingType !== undefined,
    dealBookingType: data.dealBookingType ?? '',
    dealEnquiryChannel: data.dealEnquiryChannel ?? '',
    dealEnquiryTripType: data.dealEnquiryTripType ?? '',
    dealGuestName: data.dealGuestName ?? '',
  }
}

const AUTO_CHANNEL = '__auto__'
const NO_CONSENT = '__none__'

function NationalitySelect({ id, value, onChange }: { id?: string; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const filtered = query.trim()
    ? NATIONALITIES.filter(n => n.toLowerCase().includes(query.toLowerCase()))
    : NATIONALITIES

  return (
    <Popover open={open} onOpenChange={v => { setOpen(v); if (!v) setQuery('') }}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          className="w-full justify-between font-normal px-3 border-input"
        >
          <span className={value ? '' : 'text-muted-foreground'}>{value || 'Select nationality'}</span>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50 ml-2" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <div className="flex flex-col">
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              aria-label="Search nationality"
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              placeholder="Search nationality…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
          <div
            className="overflow-y-scroll p-1 overscroll-contain"
            style={{ maxHeight: 208 }}
            onWheel={e => e.stopPropagation()}
          >
            {filtered.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">Not found.</p>
            ) : filtered.map(n => (
              <button
                key={n}
                type="button"
                onClick={() => { onChange(n === value ? '' : n); setOpen(false); setQuery('') }}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground text-left"
              >
                <Check className={`h-3.5 w-3.5 shrink-0 ${value === n ? 'opacity-100' : 'opacity-0'}`} />
                {n}
              </button>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

interface IdNameOption { id: string; name: string }

export function DestinationSelect({ id, value, onChange }: { id?: string; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<IdNameOption[]>([])

  useEffect(() => {
    fetch('/api/destinations').then(r => r.ok ? r.json() : []).then(setOptions).catch(() => {})
  }, [])

  const filtered = query.trim()
    ? options.filter(o => o.name.toLowerCase().includes(query.toLowerCase()))
    : options
  const selected = options.find(o => o.id === value)

  return (
    <Popover open={open} onOpenChange={v => { setOpen(v); if (!v) setQuery('') }}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          className="w-full justify-between font-normal px-3 border-input"
        >
          <span className={selected ? '' : 'text-muted-foreground'}>{selected?.name || 'Select destination'}</span>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50 ml-2" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <div className="flex flex-col">
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              aria-label="Search destination"
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              placeholder="Search destination…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
          <div
            className="overflow-y-scroll p-1 overscroll-contain"
            style={{ maxHeight: 208 }}
            onWheel={e => e.stopPropagation()}
          >
            {filtered.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">Not found.</p>
            ) : filtered.map(o => (
              <button
                key={o.id}
                type="button"
                onClick={() => { onChange(o.id === value ? '' : o.id); setOpen(false); setQuery('') }}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground text-left"
              >
                <Check className={`h-3.5 w-3.5 shrink-0 ${value === o.id ? 'opacity-100' : 'opacity-0'}`} />
                {o.name}
              </button>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/* ── Small helpers ── */
// Radix Select can't hold an empty-string value — this stands in for "none picked".
const NONE = '__none__'

function getInitials(name: string) {
  return name.split(' ').filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase()
}

function Field({ label, htmlFor, hint, children, col2 }: { label: string; htmlFor?: string; hint?: string; children: React.ReactNode; col2?: boolean }) {
  return (
    // col-span-full, not col-span-2: in the single-column (narrow) grid a span-2 item would
    // create a phantom second column and squeeze/overlap every other field.
    <div className={col2 ? 'col-span-full' : 'min-w-0'}>
      <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</Label>
      <div className="mt-1.5">{children}</div>
      {hint && <p className="text-[10px] text-muted-foreground/60 mt-1 leading-relaxed">{hint}</p>}
    </div>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 mb-4 mt-1">
      <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground whitespace-nowrap">{children}</span>
      <div className="h-px flex-1 bg-border" />
    </div>
  )
}

// `narrow`: single column — for the lead panel beside a chat thread (src/components/chat/ChatLeadSection.tsx).
export function ProfileFields({ form, setForm, narrow }: { form: LeadFormState; setForm: (f: LeadFormState) => void; narrow?: boolean }) {
  const set = (k: keyof LeadFormState) =>
    (e: React.ChangeEvent<HTMLInputElement>) =>
      setForm({ ...form, [k]: e.target.value })

  return (
    <div>
      <SectionTitle>Personal Information</SectionTitle>
      <div className={narrow ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-1 sm:grid-cols-2 gap-4'}>
        <Field label="First Name *" htmlFor="lead-first-name">
          <Input id="lead-first-name" value={form.firstName} onChange={set('firstName')} placeholder="First name" />
        </Field>
        <Field label="Last Name" htmlFor="lead-last-name">
          <Input id="lead-last-name" value={form.lastName} onChange={set('lastName')} placeholder="Last name" />
        </Field>
        <Field label="Country" htmlFor="lead-nationality" col2>
          <NationalitySelect id="lead-nationality" value={form.nationality} onChange={v => setForm({ ...form, nationality: v })} />
        </Field>
        <Field label="Email" htmlFor="lead-email">
          <Input id="lead-email" type="email" value={form.email} onChange={set('email')} placeholder="email@example.com" />
        </Field>
        <Field
          label="Phone" htmlFor="lead-phone"
          hint={form.phone.trim() && !toE164(form.phone) ? 'Add the country code (+62…, +61…) — without it this number can’t be matched to WhatsApp chats or form enquiries.' : undefined}
        >
          <Input id="lead-phone" type="tel" value={form.phone} onChange={set('phone')} placeholder="+62 812 3456 7890" />
        </Field>
        <Field label="Instagram" htmlFor="lead-instagram" col2>
          <Input id="lead-instagram" value={form.instagram} onChange={set('instagram')} placeholder="username (without @)" />
        </Field>
        <Field label="Lead Channel" htmlFor="lead-channel" col2 hint="How this person first reached us. Leave on Automatic unless it was a phone call, an agent/OTA, or the detection is wrong.">
          <Select value={form.entrySourceManual || AUTO_CHANNEL} onValueChange={v => setForm({ ...form, entrySourceManual: v === AUTO_CHANNEL ? '' : v })}>
            <SelectTrigger id="lead-channel"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={AUTO_CHANNEL}>Automatic (detected)</SelectItem>
              {LEAD_ENTRY_SOURCES.map(src => <SelectItem key={src} value={src}>{LEAD_ENTRY_SOURCE_LABEL[src]}</SelectItem>)}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Ads Opt-out" htmlFor="lead-ad-consent" col2 hint="If the guest asked not to have their details used for advertising, mark it here — they are then never sent to Google or Meta. Consent itself can only come from the guest on the website.">
          <Select value={form.adConsent || NO_CONSENT} onValueChange={v => setForm({ ...form, adConsent: v === NO_CONSENT ? '' : v })}>
            <SelectTrigger id="lead-ad-consent"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_CONSENT}>Nothing recorded</SelectItem>
              <SelectItem value="denied">Guest declined ads use</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="Notes" htmlFor="lead-notes" col2>
          <Textarea id="lead-notes" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Any additional context about this lead…" rows={3} />
        </Field>
      </div>
    </div>
  )
}

export const TRIP_TYPE_OPTIONS = [
  { value: 'PRIVATE_CHARTER', label: 'Private Charter' },
  { value: 'OPEN_TRIP', label: 'Open Trip' },
] as const
const TRIP_CURRENCIES = ['USD', 'IDR', 'EUR'] as const
// Trip price is asked for once the deal is at Send Booking Confirmation or later.
const TRIP_AMOUNT_STAGES = ['BOOKING_CONFIRMATION', 'INVOICE_SENT', 'CLOSED_WON']

// `stage`: the lead's pipeline stage — shows Trip Amount from Send Booking Confirmation on
// (always shown once it has a value, so it never silently disappears).
export function QualificationFields({ form, setForm, narrow, stage }: { form: LeadFormState; setForm: (f: LeadFormState) => void; narrow?: boolean; stage?: string | null }) {
  const set = (k: keyof LeadFormState) =>
    (e: React.ChangeEvent<HTMLInputElement>) =>
      setForm({ ...form, [k]: e.target.value })

  const [yachtNames, setYachtNames] = useState<string[]>([])
  useEffect(() => {
    fetch('/api/yachts').then(r => r.ok ? r.json() : []).then((yachts: { name: string }[]) => setYachtNames(yachts.map(y => y.name))).catch(() => {})
  }, [])

  return (
    <div>
      <SectionTitle>Trip Qualification</SectionTitle>
      <div className={narrow ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-1 sm:grid-cols-2 gap-4'}>
        <Field label="Yacht" htmlFor="lead-product-interest" col2={!narrow}>
          <Select value={form.productInterest || undefined} onValueChange={v => setForm({ ...form, productInterest: v === NONE ? '' : v })}>
            <SelectTrigger id="lead-product-interest" className="w-full"><SelectValue placeholder="Select yacht" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>—</SelectItem>
              {yachtNames.map(n => <SelectItem key={n} value={n}>{n}</SelectItem>)}
              {/* Older free-text value that isn't a yacht name — keep it selectable instead of blanking it. */}
              {form.productInterest && !yachtNames.includes(form.productInterest) && (
                <SelectItem value={form.productInterest}>{form.productInterest}</SelectItem>
              )}
            </SelectContent>
          </Select>
        </Field>
        <Field label={form.hasDeal ? 'Trip Type (booked)' : 'Trip Type'} htmlFor="lead-trip-type" col2={!narrow}
          hint={form.hasDeal && form.dealEnquiryTripType ? `Enquiry asked for: ${TRIP_TYPE_OPTIONS.find(t => t.value === form.dealEnquiryTripType)?.label ?? form.dealEnquiryTripType}` : undefined}>
          <Select value={form.tripType || undefined} onValueChange={v => setForm({ ...form, tripType: v === NONE ? '' : v })}>
            <SelectTrigger id="lead-trip-type" className="w-full"><SelectValue placeholder="Select trip type" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>—</SelectItem>
              {TRIP_TYPE_OPTIONS.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </Field>
        {(TRIP_AMOUNT_STAGES.includes(stage ?? '') || form.tripAmount) && (
          <Field label="Trip Amount" htmlFor="lead-trip-amount" col2 hint="Agreed price of the trip.">
            <div className="flex items-center gap-2">
              <Input id="lead-trip-amount" type="number" min={0} value={form.tripAmount} onChange={set('tripAmount')} placeholder="e.g. 25000" className="min-w-0" />
              <Select value={form.tripAmountCurrency || 'USD'} onValueChange={v => setForm({ ...form, tripAmountCurrency: v })}>
                <SelectTrigger aria-label="Trip amount currency" className="w-20 shrink-0"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TRIP_CURRENCIES.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </Field>
        )}
        <Field label="Destination" htmlFor="lead-destination" col2>
          <DestinationSelect id="lead-destination" value={form.destinationId} onChange={v => setForm({ ...form, destinationId: v })} />
        </Field>
        <Field label="Travel Start Date" htmlFor="lead-travel-start">
          <Input id="lead-travel-start" type="date" value={form.travelStartDate} onChange={e => {
            const start = e.target.value
            // An end date before the new start no longer makes sense — clear it so it gets re-picked
            setForm({ ...form, travelStartDate: start, travelEndDate: start && form.travelEndDate && form.travelEndDate < start ? '' : form.travelEndDate })
          }} />
        </Field>
        <Field label="Travel End Date" htmlFor="lead-travel-end">
          {/* min greys out every day before the start date in the picker (and opens it on the start month) */}
          <Input id="lead-travel-end" type="date" min={form.travelStartDate || undefined} value={form.travelEndDate} onChange={e => {
            const end = e.target.value
            if (end && form.travelStartDate && end < form.travelStartDate) { toast.error('Travel end date cannot be before the start date'); return }
            setForm({ ...form, travelEndDate: end })
          }} />
        </Field>
        <Field label="Number of Guests" htmlFor="lead-guest-count">
          <Input id="lead-guest-count" type="number" min={1} value={form.guestCount} onChange={set('guestCount')} placeholder="e.g. 6" />
        </Field>
        <Field label="Lead Quality" htmlFor="lead-quality">
          <Select value={form.leadQuality || undefined} onValueChange={v => setForm({ ...form, leadQuality: v })}>
            <SelectTrigger id="lead-quality" className="w-full"><SelectValue placeholder="Select quality" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="HOT">Hot</SelectItem>
              <SelectItem value="WARM">Warm</SelectItem>
              <SelectItem value="COLD">Cold</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="Budget Range (optional)" htmlFor="lead-budget-min" col2 hint="Only fill if the guest's budget was actually discussed — never required to progress the pipeline.">
          <div className="flex items-center gap-2">
            <Input id="lead-budget-min" type="number" min={0} value={form.budgetMin} onChange={set('budgetMin')} placeholder="Min" className="min-w-0" />
            <span className="text-muted-foreground text-xs">to</span>
            <Input type="number" min={0} value={form.budgetMax} onChange={set('budgetMax')} placeholder="Max" aria-label="Budget max" className="min-w-0" />
            <Select value={form.budgetCurrency || 'USD'} onValueChange={v => setForm({ ...form, budgetCurrency: v })}>
              <SelectTrigger aria-label="Budget currency" className="w-20 shrink-0"><SelectValue /></SelectTrigger>
              <SelectContent>
                {TRIP_CURRENCIES.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                {/* Older free-text currency — keep it selectable instead of blanking it. */}
                {form.budgetCurrency && !(TRIP_CURRENCIES as readonly string[]).includes(form.budgetCurrency) && (
                  <SelectItem value={form.budgetCurrency}>{form.budgetCurrency}</SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>
        </Field>
        {form.hasDeal && (
          <>
            <Field label="Enquiry Channel" htmlFor="deal-enquiry-channel" hint="How the guest reached out — required before In Active Communication.">
              <Select value={form.dealEnquiryChannel || undefined} onValueChange={v => setForm({ ...form, dealEnquiryChannel: v })}>
                <SelectTrigger id="deal-enquiry-channel" className="w-full"><SelectValue placeholder="Select channel" /></SelectTrigger>
                <SelectContent>
                  {DEAL_ENQUIRY_CHANNELS.map(c => <SelectItem key={c} value={c}>{DEAL_ENQUIRY_CHANNEL_LABEL[c]}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Booking Type" htmlFor="deal-booking-type" hint="Agent bookings stay out of ad ROAS.">
              <Select value={form.dealBookingType || undefined} onValueChange={v => setForm({ ...form, dealBookingType: v })}>
                <SelectTrigger id="deal-booking-type" className="w-full"><SelectValue placeholder="Select type" /></SelectTrigger>
                <SelectContent>
                  {DEAL_BOOKING_TYPES.map(t => <SelectItem key={t} value={t}>{DEAL_BOOKING_TYPE_LABEL[t]}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <Field label={form.dealBookingType === 'AGENT' ? 'Guest Name *' : 'Guest Name'} htmlFor="deal-guest-name"
              hint={form.dealBookingType === 'AGENT' ? "Required on an agent deal — the deal is named after the guest, not the agent." : 'Only when this trip is for someone other than the contact (e.g. an agent\u2019s client).'}>
              <Input id="deal-guest-name" value={form.dealGuestName} maxLength={200} onChange={set('dealGuestName')}
                placeholder="Who is this trip for?" aria-invalid={form.dealBookingType === 'AGENT' && !form.dealGuestName.trim()} />
            </Field>
          </>
        )}
      </div>
    </div>
  )
}

interface Props {
  open: boolean
  leadId?: string | null
  // A Sales Pipeline card: trip type / amount / dates / pax are saved on this deal (else the
  // lead's primary deal) — see PUT /api/leads/[id].
  dealId?: string | null
  onClose: () => void
  onSaved?: (lead: any) => void
}

export default function LeadEditSheet({ open, leadId, dealId, onClose, onSaved }: Props) {
  const isEdit = !!leadId

  const [form, setForm] = useState<LeadFormState>(LEAD_FORM_EMPTY)
  const [loading, setLoading]   = useState(false)
  const [saving, setSaving]     = useState(false)
  const [leadName, setLeadName] = useState('')
  const [stage, setStage] = useState<string | null>(null)
  // Board card only: the deal's test flag (admin) — left out of reports and Google / Meta uploads
  const [dealIsTest, setDealIsTest] = useState<{ was: boolean; now: boolean } | null>(null)
  const { data: session } = useSession()
  const isAdmin = roleMatches((session?.user as { role?: string })?.role ?? '', ['ADMIN'])

  useEffect(() => {
    if (!open) return
    setDealIsTest(null)
    if (!leadId) {
      setForm(LEAD_FORM_EMPTY)
      setLeadName('')
      setStage(null)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    fetch(`/api/leads/${leadId}${dealId ? `?deal=${encodeURIComponent(dealId)}` : ''}`, { signal: controller.signal })
      .then(r => r.json())
      .then(data => {
        setLeadName(data.name ?? '')
        setStage(data.stage ?? null)
        setForm(toLeadFormState(data))
        if (typeof data.dealIsTest === 'boolean') setDealIsTest({ was: data.dealIsTest, now: data.dealIsTest })
      })
      .catch(e => { if (e.name !== 'AbortError') console.error(e) })
      .finally(() => setLoading(false))
    return () => controller.abort()
  }, [open, leadId, dealId])

  const handleSave = async () => {
    if (!form.firstName.trim()) return
    setSaving(true)
    try {
      const res = isEdit
        ? await fetch(`/api/leads/${leadId}`, { method: 'PUT',  headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...form, ...(dealId ? { dealId } : {}), ...(dealIsTest && dealIsTest.now !== dealIsTest.was ? { dealIsTest: dealIsTest.now } : {}) }) })
        : await fetch('/api/leads',            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
      if (!res.ok) {
        const b = await res.json().catch(() => ({}))
        toast.error(b?.error ?? (isEdit ? 'Failed to save changes' : 'Failed to add lead'))
        return
      }
      const saved = await res.json()
      toast.success(isEdit ? 'Lead updated' : 'Lead added successfully')
      onSaved?.(saved)
      onClose()
    } catch {
      toast.error(isEdit ? 'Failed to save changes' : 'Failed to add lead')
    } finally {
      setSaving(false)
    }
  }

  const displayName = [form.firstName, form.lastName].filter(Boolean).join(' ') || leadName

  // Opened from a Sales Pipeline deal → it's the deal's trip being edited: trip fields first
  const fromDeal = isEdit && !!dealId
  const title = !isEdit ? 'New Lead' : fromDeal ? 'Edit deal' : 'Edit Lead'

  // A popup (full screen on phones), like the Sales Pipeline deal popup it is opened from
  return (
    <Dialog open={open} onOpenChange={v => { if (!v && !saving) onClose() }}>
      <DialogContent showCloseButton={false}
        className="p-0 gap-0 flex flex-col overflow-hidden sm:max-w-2xl max-h-[calc(100dvh-4rem)]
          max-sm:max-w-none max-sm:w-screen max-sm:h-[100dvh] max-sm:max-h-none max-sm:rounded-none max-sm:border-0">

        {/* Header */}
        <div className="bg-brand px-5 pt-5 pb-4 text-brand-foreground shrink-0">
          <div className="flex items-center gap-3.5">
            <div className="h-11 w-11 rounded-full bg-white/20 ring-2 ring-white/25 flex items-center justify-center font-bold text-sm shrink-0">
              {loading
                ? <Loader2 className="h-4 w-4 animate-spin opacity-70" />
                : displayName ? getInitials(displayName) : <User className="h-4.5 w-4.5 opacity-70" />}
            </div>
            <div className="min-w-0 flex-1">
              <DialogDescription className="text-[9px] uppercase tracking-widest text-white/50 font-semibold mb-0.5">
                {title}
              </DialogDescription>
              <DialogTitle className="font-semibold text-[15px] leading-snug truncate">
                {loading ? 'Loading…' : (displayName || 'Enter name below')}
              </DialogTitle>
            </div>
            <DialogClose className="shrink-0 -mr-1 rounded-md p-1.5 text-white/70 hover:text-white hover:bg-white/10 transition-colors" aria-label="Close">
              <X className="h-4 w-4" />
            </DialogClose>
          </div>
        </div>

        {/* Body */}
        {loading ? (
          <div className="flex-1 min-h-48 flex items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-5 space-y-6">
            {fromDeal ? (
              <>
                <QualificationFields form={form} setForm={setForm} stage={stage} />
                <ProfileFields form={form} setForm={setForm} />
              </>
            ) : (
              <>
                <ProfileFields form={form} setForm={setForm} />
                <QualificationFields form={form} setForm={setForm} stage={stage} />
              </>
            )}
            {isAdmin && dealIsTest && (
              <label className="flex items-start gap-2.5 rounded-lg border border-dashed p-3 cursor-pointer">
                <input type="checkbox" className="mt-0.5 accent-primary" checked={dealIsTest.now} onChange={e => setDealIsTest({ ...dealIsTest, now: e.target.checked })} />
                <span className="text-sm">
                  <span className="font-medium">Test deal</span>
                  <span className="block text-xs text-muted-foreground">Left out of every report and never uploaded to Google / Meta.</span>
                </span>
              </label>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="shrink-0 px-5 sm:px-6 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] border-t">
          <div className="flex items-center justify-end gap-2 max-sm:grid max-sm:grid-cols-2">
            <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button
              variant="brand"
              onClick={handleSave}
              loading={saving}
              disabled={loading || !form.firstName.trim()}
            >
              {isEdit ? 'Save Changes' : 'Add Lead'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
