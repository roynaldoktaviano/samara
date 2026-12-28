'use client'

import { bookingVatAmount } from '@/lib/booking-vat'
import { useState, useEffect, useMemo } from 'react'
import { useSession } from 'next-auth/react'
import { roleMatches } from '@/lib/role-utils'
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from '@/components/ui/command'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Separator } from '@/components/ui/separator'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Calendar } from '@/components/ui/calendar'
import { cn } from '@/lib/utils'
import {
  User, Users, Ship, Map, Plus, Trash2, BookOpen,
  ChevronLeft, ChevronRight, Check, Search, X, Loader2, Tag, AlertCircle, CalendarIcon, Crown, ChevronsUpDown, Gift,
} from 'lucide-react'
import { BudgetStructureEditor, budgetRowsPayload, budgetRowsValid, newBudgetRow, type BudgetRow } from '@/components/bookings/BudgetStructureEditor'
import type { BudgetCurrency } from '@/lib/collaboration-budget'
import { CollaborationContractsInput } from '@/components/bookings/CollaborationContracts'
import type { DateRange } from 'react-day-picker'
import { NATIONALITIES } from '@/lib/nationalities'
import { getAgentCommissionPct } from '@/lib/agent-commission'
import { formatDate, formatMoney, formatNumber } from '@/lib/format'
import { StatusBadge } from '@/components/ui/status-badge'
import { toast } from 'sonner'
import BookingDealPicker from '@/components/bookings/BookingDealPicker'

/* ─── Types ─────────────────────────────────────────────────────────────── */
type Source  = 'AGENT' | 'DIRECT'
type TripType = 'PRIVATE_CHARTER' | 'OPEN_TRIP'
type Phase   = 'source' | 'agentInfo' | 'tripType' | 'steps'

interface YachtOpt   { id: string; name: string; model?: string; capacity: number; dailyRate: number; status: string; canDiving?: boolean; canSurfing?: boolean; extraBedTiers?: { nights: number; price: number }[]; destinationPrices?: { destinationId: string; price: number; relocationFee: number | null }[] }
interface DestinationOpt { id: string; name: string; region?: string | null }
interface AgentOpt        { id: string; name: string; commissionOpenTrip: number; commissionPrivateCharter: number; commissionB2B: number }
interface AgentContactOpt { id: string; name: string; email?: string | null; whatsapp?: string | null }
interface CustomerOpt{ id: string; name: string; phone?: string; email?: string; isChild?: boolean; dateOfBirth?: string | null }
interface LeadOpt { id: string; name: string; phone?: string; email?: string }
interface CabinOpt   { id: string; name: string; capacity: number; price: number; extraBeds: number; deck?: string; bedType?: string; pricingTiers?: { nights: number; price: number; destinationId?: string | null }[] }
interface OpenTripOpt{
  id: string; title: string; description?: string
  yachtId: string; startDate: string; endDate: string
  destination: string; destinationId?: string | null; pricePerCabin: number
  maxCapacity: number; spotsAvailable: number; status: string
  yacht: { name: string }
  _count?: { bookings: number }
}

interface SelectedGuest {
  customerId: string
  // Set only when this guest was picked from the CRM Leads list rather than an
  // existing Guest — the server resolves/converts it into a real customerId on
  // booking creation. Unrelated to `isLead` below (which means "primary/trip-lead
  // guest of this booking", a totally different concept — do not conflate the two).
  leadId?: string
  name: string
  phone?: string
  cabinId: string
  isLead: boolean
  isChild?: boolean
  isInfant?: boolean
  isPlaceholder?: boolean
}
interface ServiceEntry { tempId: string; name: string; price: string; qty: string }

interface Props {
  open: boolean
  onOpenChange: (v: boolean) => void
  onSuccess: () => void
  preselectedDate?: string
  preselectedOpenTripId?: string
  preselectedYachtId?: string
  completeBookingId?: string  // if set, wizard is in "complete on-hold booking" mode
  complimentary?: boolean     // free booking from Internal Event — skips source + pricing/payment
  collaboration?: boolean     // Collaboration Book (Marketing) — complimentary flow + internal budget structure, creator is PIC
}

function getAgeYears(dob: string | Date | null | undefined): number | null {
  if (!dob) return null
  const d = typeof dob === 'string' ? new Date(dob) : dob
  if (isNaN(d.getTime())) return null
  return new Date(Date.now() - d.getTime()).getUTCFullYear() - 1970
}

/* ─── Step nav config ────────────────────────────────────────────────────── */
const STEPS = [
  { num: 1, label: 'Trip Info' },
  { num: 2, label: 'Guests & Cabins' },
  { num: 3, label: 'Pricing' },
]
// Complimentary bookings have no pricing — step 3 only asks for the reason.
const COMP_STEPS = [
  { num: 1, label: 'Trip Info' },
  { num: 2, label: 'Guests & Cabins' },
  { num: 3, label: 'Confirm' },
]

/* ─── Helpers ────────────────────────────────────────────────────────────── */
const ACCENT = 'var(--primary)'
/** Input-like styling for raw combobox / date-picker trigger buttons (matches <Input>). */
const TRIGGER_CLS = 'w-full h-9 flex items-center rounded-md border border-input bg-transparent dark:bg-input/30 px-3 text-sm text-left shadow-xs outline-none transition-[color,box-shadow] hover:bg-accent/30 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50'

/* ─── Currency ───────────────────────────────────────────────────────────── */
type CurrencyCode = 'USD' | 'EUR' | 'IDR'

const CURRENCIES: Record<CurrencyCode, { symbol: string; label: string; rateToUSD: number; step: number; decimals: number }> = {
  USD: { symbol: '$',  label: 'USD — US Dollar',           rateToUSD: 1,        step: 100,    decimals: 2 },
  EUR: { symbol: '€',  label: 'EUR — Euro',                rateToUSD: 1.09,     step: 100,    decimals: 2 },
  IDR: { symbol: 'Rp', label: 'IDR — Indonesian Rupiah',   rateToUSD: 0.000063, step: 100000, decimals: 0 },
}

const TODAY = new Date().toISOString().split('T')[0]

export function BookingWizard({ open, onOpenChange, onSuccess, preselectedDate, preselectedOpenTripId, preselectedYachtId, completeBookingId, complimentary: complimentaryProp = false, collaboration = false }: Props) {
  // A collaboration book runs the whole complimentary flow ($0, no source/pricing/payment);
  // only the confirm step and the payload differ.
  const complimentary = complimentaryProp || collaboration
  const { data: session } = useSession()
  const sharingCabin = !!(session?.user as { tenantFeatures?: Record<string, boolean> })?.tenantFeatures?.sharingCabin
  const isAdmin = roleMatches((session?.user as { role?: string })?.role, ['ADMIN', 'SUPER_ADMIN'])

  const steps = complimentary ? COMP_STEPS : STEPS

  /* phase state */
  const [phase,   setPhase]   = useState<Phase>('source')
  const [source,  setSource]  = useState<Source | null>(null)
  const [tripType,setTrip]    = useState<TripType | null>(null)
  const [step,    setStep]    = useState(1)

  /* agent state */
  const [agentId,        setAgentId]        = useState('')
  const [agentContactId, setAgentContactId] = useState('')
  const [useB2BCommission, setUseB2BCommission] = useState(false)
  const [agentContacts,  setAgentContacts]  = useState<AgentContactOpt[]>([])
  const [agentOpen,      setAgentOpen]      = useState(false)
  const [contactOpen,    setContactOpen]    = useState(false)
  const [addingContact,  setAddingContact]  = useState(false)
  const [newCName,       setNewCName]       = useState('')
  const [newCPhone,      setNewCPhone]      = useState('')
  const [newCEmail,      setNewCEmail]      = useState('')
  const [savingContact,  setSavingContact]  = useState(false)

  /* step-1 PC */
  const [yachtId,    setYachtId]    = useState('')
  const [startDate,  setStart]      = useState(preselectedDate ?? '')
  const [endDate,    setEnd]        = useState('')
  const [destination,setDest]       = useState('')
  const [destinationId, setDestId]  = useState('')
  const [notes,      setNotes]      = useState('')

  /* step-1 OT */
  const [openTripId, setOTId]   = useState('')

  /* on-hold mode */
  const [isOnHold,           setIsOnHold]           = useState(false)
  const [holdGuestName,      setHoldGuestName]      = useState('')
  const [holdGuestPhone,     setHoldGuestPhone]     = useState('')
  const [holdSearch,         setHoldSearch]         = useState('')
  const [holdCustomerId,     setHoldCustomerId]     = useState<string | null>(null)
  const [holdIsNew,          setHoldIsNew]          = useState(false)
  const [holdCabinId,        setHoldCabinId]        = useState<string | null>(null)
  const [holdUntil,          setHoldUntil]          = useState('')

  /* step-2 */
  const [guests,    setGuests]  = useState<SelectedGuest[]>([])
  // Sales Pipeline deal for this booking ('' = auto match on the server, 'none', or a deal id)
  const [dealPick,  setDealPick] = useState('')
  const [custSearch,setCSearch]       = useState('')
  const [custFocused,setCustFocused]  = useState(false)
  const [crewReq,    setCrewReq]    = useState(false)
  const [hasDiving,        setHasDiving]        = useState(false)
  const [hasSurfing,       setHasSurfing]       = useState(false)
  const [hasPhotoPackage,  setHasPhotoPackage]  = useState(false)

  /* step-3 */
  const [currency,       setCurrency]   = useState<CurrencyCode>('USD')
  const [basePrice,      setBase]       = useState('')
  const [discPct,        setDisc]       = useState('0')
  const [discMode,       setDiscMode]   = useState<'percent' | 'amount'>('percent')
  const [discFixed,      setDiscFixed]  = useState('')
  const [vatMode,        setVatMode]    = useState<'percent' | 'amount'>('percent')
  const [vatPct,         setVatPct]     = useState('0')
  const [vatFixed,       setVatFixed]   = useState('')
  const [services,       setSvc]        = useState<ServiceEntry[]>([])
  const [deposit,        setDeposit]    = useState('')
  const [depositDueDate, setDepDue]     = useState('')
  const [finalDueDate,   setFinalDue]   = useState('')

  /* exchange rate (manual, non-USD only) */
  const [manualRate,   setManualRate]   = useState<number>(1)
  const [baseFocused,  setBaseFocused]  = useState(false)
  // Private Charter only: per-booking $/night override ('' = use the yacht's rate).
  // Never written back to the yacht — it only feeds this booking's Base Price.
  const [nightRateOverride, setNightRateOverride] = useState('')
  const [nightRateFocused,  setNightRateFocused]  = useState(false)
  const [svcFocused,   setSvcFocused]   = useState<string | null>(null)

  /* voucher */
  const [voucherApplied, setVoucherApplied] = useState<{ id: string; code: string; name: string; type: string; value: number } | null>(null)
  const [voucherError,   setVoucherError]   = useState('')

  /* complimentary */
  const [compReason, setCompReason] = useState('')
  const [picId,      setPicId]      = useState('')
  const [salesUsers, setSalesUsers] = useState<{ id: string; name: string }[]>([])
  /* collaboration book */
  const [budgetCurrency, setBudgetCurrency] = useState<BudgetCurrency>('IDR')
  const [budgetRows,     setBudgetRows]     = useState<BudgetRow[]>(() => [newBudgetRow()])
  const [contractFiles,  setContractFiles]  = useState<string[]>([])
  const [contractUploading, setContractUploading] = useState(false)

  /* remote data */
  const [yachts,    setYachts]    = useState<YachtOpt[]>([])
  const [agents,    setAgents]    = useState<AgentOpt[]>([])
  const [customers, setCustomers] = useState<CustomerOpt[]>([])
  const [leads,     setLeads]     = useState<LeadOpt[]>([])
  const [cabins,    setCabins]    = useState<CabinOpt[]>([])
  const [openTrips, setOpenTrips] = useState<OpenTripOpt[]>([])
  const [destinations, setDestinations] = useState<DestinationOpt[]>([])
  const [openTripsLoading, setOpenTripsLoading] = useState(false)
  const [tripSearch,   setTripSearch]   = useState('')
  const [tripPage,     setTripPage]     = useState(1)
  const [tripSort,     setTripSort]     = useState<'nearest'|'furthest'|'longest'|'shortest'>('nearest')
  const [tripDateFrom, setTripDateFrom] = useState('')
  const [tripDateTo,   setTripDateTo]   = useState('')
  const [activeVouchers, setActiveVouchers] = useState<Array<{ id: string; code: string; name: string; type: string; value: number; minBooking: number | null; maxUses: number | null; usedCount: number }>>([])
  const [bookedCustomerIds,     setBookedCustomerIds]     = useState<string[]>([])
  const [existingCabinOccupancy,setExistingCabinOccupancy]= useState<Record<string,number>>({})
  const [cabinSalesperson,      setCabinSalesperson]      = useState<Record<string,string>>({})
  // original cabin occupancy from the on-hold booking being completed — excluded from "blocked by other" check
  const [originalHoldCabins,    setOriginalHoldCabins]    = useState<Record<string,number>>({})
  const [submitting,       setSubmitting]        = useState(false)
  const [completeLoading,  setCompleteLoading]   = useState(false)

  /* extra beds per cabin (cabinId → requested count) */
  const [cabinExtraBeds, setCabinExtraBeds] = useState<Record<string, number>>({})

  /* yacht date conflict — null = no conflict, isOpenTrip = true means it's overrideable */
  const [yachtConflict, setYachtConflict] = useState<{ name: string; start: string; end: string; isOpenTrip?: boolean } | null>(null)

  /* open trip conflict (private charter override) */
  type OpenTripConflict = { id: string; title: string; startDate: string; endDate: string }
  const [openTripConflicts, setOpenTripConflicts] = useState<OpenTripConflict[]>([])
  const [showOpenTripConflictDialog, setShowOpenTripConflictDialog] = useState(false)

  /* blocked date ranges for the selected yacht (for calendar display) */
  const [blockedRanges,       setBlockedRanges]       = useState<{ from: Date; to: Date }[]>([])
  const [openTripFreeRanges,  setOpenTripFreeRanges]  = useState<{ from: Date; to: Date }[]>([])
  const [startPickerOpen, setStartPickerOpen] = useState(false)
  const [endPickerOpen,   setEndPickerOpen]   = useState(false)

  /* DnD state */
  const [dragGuest,  setDragGuest]  = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [dropError,  setDropError]  = useState<string | null>(null)

  /* quick guest creation */
  const [showQuickAdd,        setShowQuickAdd]        = useState(false)
  const [quickFirstName,      setQuickFirstName]      = useState('')
  const [quickLastName,       setQuickLastName]       = useState('')
  const [quickDob,            setQuickDob]            = useState('')
  const [quickPhone,          setQuickPhone]          = useState('')
  const [quickEmail,          setQuickEmail]          = useState('')
  const [quickPhoneSameAsLead, setQuickPhoneSameAsLead] = useState(false)
  const [quickEmailSameAsLead, setQuickEmailSameAsLead] = useState(false)
  const [quickSetAsLead,       setQuickSetAsLead]       = useState(false)
  const [quickIsChild,         setQuickIsChild]         = useState(false)
  const [quickNationality,     setQuickNationality]     = useState('')
  const [quickNatOpen,         setQuickNatOpen]         = useState(false)
  const [quickNatQuery,        setQuickNatQuery]        = useState('')
  const [quickSaving,         setQuickSaving]         = useState(false)

  /* complimentary: always Direct (no agent/commission), go straight to trip type */
  useEffect(() => {
    if (!open || !complimentary) return
    setSource('DIRECT')
    setPhase('tripType')
    // Collaboration book: the creator is the PIC, no Sales user to pick.
    if (collaboration) return
    // PIC must be a Sales user (combined roles like SALES_MARKETING count too).
    fetch('/api/users').then(r => r.ok ? r.json() : []).then((users: { id: string; name: string | null; email: string; role: string }[]) => {
      setSalesUsers(users
        .filter(u => roleMatches(u.role, ['SALES']))
        .map(u => ({ id: u.id, name: u.name || u.email }))
        .sort((a, b) => a.name.localeCompare(b.name)))
    }).catch(() => setSalesUsers([]))
  }, [open, complimentary, collaboration])

  /* pre-select open trip from calendar — still ask source first */
  useEffect(() => {
    if (!open || !preselectedOpenTripId) return
    setTrip('OPEN_TRIP')
    setOTId(preselectedOpenTripId)
  }, [open, preselectedOpenTripId])

  /* pre-select yacht when opened from calendar with a specific yacht */
  useEffect(() => {
    if (!open || !preselectedYachtId) return
    setYachtId(preselectedYachtId)
    setTrip('PRIVATE_CHARTER')
  }, [open, preselectedYachtId])

  /* complete on-hold booking: pre-fill trip info and jump to step 2.
     Fetches booking, cabins, and occupancy all inline so the loading screen
     stays up until every piece of data is ready. */
  useEffect(() => {
    if (!open || !completeBookingId) return
    setCompleteLoading(true)
    ;(async () => {
      try {
        const b = await fetch(`/api/bookings/${completeBookingId}`).then(r => r.json())
        const bTripType: TripType = b.tripType ?? 'PRIVATE_CHARTER'
        setSource(b.source ?? 'DIRECT')
        setTrip(bTripType)
        setYachtId(b.yacht?.id ?? b.yachtId ?? '')
        setOTId(b.openTripId ?? '')
        setStart(b.startDate?.split('T')[0] ?? '')
        setEnd(b.endDate?.split('T')[0] ?? '')
        setDest(b.destination ?? '')
        setDestId(b.destinationId ?? '')
        setNotes(b.notes ?? '')
        setAgentId(b.agentId ?? '')
        setAgentContactId(b.agentContactId ?? '')
        setUseB2BCommission(b.useB2BCommission ?? false)
        setIsOnHold(false)
        setPhase('steps')

        if (b.guests?.length) {
          setGuests(b.guests.map((g: any) => {
            const customerId = g.customer?.id ?? g.customerId
            return {
              // Defensive: a hold booking shouldn't carry placeholder pax, but never load one
              // with a `null` customerId into wizard state — it must stay a synthetic string.
              customerId: customerId ?? `placeholder:${g.id}`,
              name:       g.customer?.name ?? '',
              phone:      g.customer?.phone ?? '',
              cabinId:    g.cabin?.id ?? g.cabinId ?? '',
              isLead:     customerId ? (g.isLead ?? true) : false,
              isPlaceholder: !customerId,
            }
          }))
          const holdCabOcc: Record<string, number> = {}
          b.guests.forEach((g: any) => {
            const cid = g.cabin?.id ?? g.cabinId
            if (cid) holdCabOcc[cid] = (holdCabOcc[cid] ?? 0) + 1
          })
          setOriginalHoldCabins(holdCabOcc)
        } else {
          setGuests([])
          setOriginalHoldCabins({})
        }
        setStep(2)

        // Fetch cabins + occupancy inline so the loading screen doesn't drop early
        if (bTripType === 'OPEN_TRIP' && b.openTripId) {
          const otData = await fetch(`/api/open-trips/${b.openTripId}`).then(r => r.json()).catch(() => null)
          if (otData) {
            const ids: string[] = []
            const occ: Record<string, number> = {}
            const sales: Record<string, string> = {}
            if (Array.isArray(otData.bookings)) {
              otData.bookings.forEach((bk: any) => {
                if (bk.customerId) ids.push(bk.customerId)
                bk.guests?.forEach((g: any) => {
                  if (g.customerId) ids.push(g.customerId)
                  const cabId = g.cabin?.id ?? g.cabinId
                  if (cabId) occ[cabId] = (occ[cabId] ?? 0) + 1
                })
              })
            }
            if (Array.isArray(otData.cabins)) {
              otData.cabins.forEach((c: any) => {
                if (c.occupied > 0) occ[c.id] = c.occupied
                if (c.salesperson) sales[c.id] = c.salesperson
                c.guests?.forEach((g: any) => { if (g.id) ids.push(g.id) })
              })
            }
            setBookedCustomerIds([...new Set(ids)])
            setExistingCabinOccupancy(occ)
            setCabinSalesperson(sales)

            const cabinYachtId = otData.yachtId ?? b.yacht?.id ?? b.yachtId ?? ''
            if (cabinYachtId) {
              const cabinsData = await fetch(`/api/cabins?yachtId=${cabinYachtId}`).then(r => r.json()).catch(() => [])
              setCabins(Array.isArray(cabinsData) ? cabinsData : [])
            }
          }
        } else if (bTripType === 'PRIVATE_CHARTER') {
          const cabinYachtId = b.yacht?.id ?? b.yachtId ?? ''
          if (cabinYachtId) {
            const cabinsData = await fetch(`/api/cabins?yachtId=${cabinYachtId}`).then(r => r.json()).catch(() => [])
            setCabins(Array.isArray(cabinsData) ? cabinsData : [])
          }
        }
      } catch {}
      setCompleteLoading(false)
    })()
  }, [open, completeBookingId])

  /* fetch on open */
  useEffect(() => {
    if (!open) return
    setOpenTripsLoading(true)
    Promise.allSettled([
      fetch('/api/yachts').then(r => r.json()),
      fetch('/api/agents').then(r => r.json()),
      fetch('/api/customers').then(r => r.json()),
      fetch(isAdmin ? '/api/open-trips?includePast=1' : '/api/open-trips').then(r => r.json()),
      fetch('/api/vouchers').then(r => r.json()),
      fetch('/api/destinations').then(r => r.json()),
      fetch('/api/leads').then(r => r.json()),
    ]).then(([y, a, c, ot, v, d, l]) => {
      if (y.status  === 'fulfilled') setYachts(Array.isArray(y.value)  ? y.value  : [])
      if (a.status  === 'fulfilled') setAgents(Array.isArray(a.value)  ? a.value  : [])
      if (c.status  === 'fulfilled') setCustomers(Array.isArray(c.value)? c.value : [])
      if (ot.status === 'fulfilled') setOpenTrips(Array.isArray(ot.value)? ot.value: [])
      if (v.status  === 'fulfilled') setActiveVouchers(Array.isArray(v.value) ? v.value.filter((x: any) => x.isActive) : [])
      if (d.status  === 'fulfilled') setDestinations(Array.isArray(d.value) ? d.value : [])
      if (l.status  === 'fulfilled') setLeads(Array.isArray(l.value)  ? l.value  : [])
      setOpenTripsLoading(false)
    })
  }, [open, isAdmin])

  /* fetch agent contacts when agentId changes */
  useEffect(() => {
    if (!agentId) { setAgentContacts([]); setAgentContactId(''); return }
    fetch(`/api/agents/${agentId}/contacts`)
      .then(r => r.json())
      .then(d => setAgentContacts(Array.isArray(d) ? d : []))
      .catch(() => setAgentContacts([]))
  }, [agentId])

  const handleAddContact = async () => {
    if (!newCName.trim() || !agentId) return
    setSavingContact(true)
    try {
      const res = await fetch(`/api/agents/${agentId}/contacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newCName.trim(), whatsapp: newCPhone.trim() || null, email: newCEmail.trim() || null }),
      })
      if (!res.ok) return
      const c = await res.json()
      setAgentContacts(prev => [...prev, c])
      setAgentContactId(c.id)
      setAddingContact(false)
      setNewCName(''); setNewCPhone(''); setNewCEmail('')
    } finally {
      setSavingContact(false)
    }
  }

  /* fetch cabins when yacht changes — skipped when completing an on-hold booking (handled inline) */
  useEffect(() => {
    if (completeBookingId) return
    const id = tripType === 'PRIVATE_CHARTER' ? yachtId
             : openTrips.find(t => t.id === openTripId)?.yachtId ?? ''
    if (!id) { setCabins([]); return }
    fetch(`/api/cabins?yachtId=${id}`).then(r => r.json()).then(d => {
      setCabins(Array.isArray(d) ? d : [])
    })
  }, [yachtId, openTripId, tripType, openTrips, completeBookingId])

  /* fetch already-booked customers for selected open trip — skipped when completing an on-hold booking (handled inline) */
  useEffect(() => {
    if (completeBookingId) return
    if (!openTripId) { setBookedCustomerIds([]); setExistingCabinOccupancy({}); setCabinSalesperson({}); return }
    fetch(`/api/open-trips/${openTripId}`)
      .then(r => r.json())
      .then((data: any) => {
        const ids: string[] = []
        const occ: Record<string, number> = {}
        const sales: Record<string, string> = {}
        if (Array.isArray(data?.bookings)) {
          data.bookings.forEach((b: any) => {
            if (b.customerId) ids.push(b.customerId)
            b.guests?.forEach((g: any) => {
              if (g.customerId) ids.push(g.customerId)
              const cabId = g.cabin?.id ?? g.cabinId
              if (cabId) occ[cabId] = (occ[cabId] ?? 0) + 1
            })
          })
        }
        // Use pre-computed cabin occupancy (source of truth — no SALES filter)
        if (Array.isArray(data?.cabins)) {
          data.cabins.forEach((c: any) => {
            if (c.occupied > 0) occ[c.id] = c.occupied
            if (c.salesperson) sales[c.id] = c.salesperson
            c.guests?.forEach((g: any) => { if (g.id) ids.push(g.id) })
          })
        }
        setBookedCustomerIds([...new Set(ids)])
        setExistingCabinOccupancy(occ)
        setCabinSalesperson(sales)
      })
      .catch(() => {})
  }, [openTripId, completeBookingId])

  /* yacht date conflict check — Private Charter only */
  const [conflictChecking, setConflictChecking] = useState(false)
  useEffect(() => {
    if (tripType !== 'PRIVATE_CHARTER' || !yachtId || !startDate || !endDate) {
      setYachtConflict(null)
      setConflictChecking(false)
      return
    }
    const s = new Date(startDate).getTime()
    const e = new Date(endDate).getTime()
    const overlaps = (a: string, b: string) => new Date(a).getTime() < e && new Date(b).getTime() > s

    setConflictChecking(true)
    // Check existing bookings for this yacht, and internal events (docking/crossing/
    // overhaul/company-wide) on it — both are hard blocks, unlike an open trip below.
    Promise.all([
      fetch(`/api/bookings?yachtId=${yachtId}`).then(r => r.json()).catch(() => null),
      fetch('/api/internal-events').then(r => r.json()).catch(() => null),
    ])
      .then(([bookingsData, eventsData]) => {
        const bookingConflict = Array.isArray(bookingsData)
          ? bookingsData.find((b: any) =>
              b.status !== 'cancelled' &&
              b.tripType !== 'OPEN_TRIP' &&
              overlaps(b.startDate, b.endDate)
            )
          : null
        if (bookingConflict) {
          setYachtConflict({ name: bookingConflict.bookingCode, start: bookingConflict.startDate, end: bookingConflict.endDate, isOpenTrip: false })
          return
        }
        const eventConflict = Array.isArray(eventsData)
          ? eventsData.find((ev: any) => (!ev.yachtId || ev.yachtId === yachtId) && overlaps(ev.startDate, ev.endDate))
          : null
        if (eventConflict) {
          const typeLabel = { DOCKING: 'Docking', CROSSING: 'Crossing', OVERHAUL: 'Overhaul', COMPANY_NEED: 'Company Need' }[eventConflict.type as string] ?? eventConflict.type
          setYachtConflict({ name: `${typeLabel}: ${eventConflict.title}`, start: eventConflict.startDate, end: eventConflict.endDate, isOpenTrip: false })
          return
        }
        // Check open trips — soft warning only (overrideable)
        const otConflict = openTrips.find(t =>
          t.yachtId === yachtId &&
          t.status !== 'cancelled' &&
          overlaps(t.startDate, t.endDate)
        )
        setYachtConflict(otConflict
          ? { name: otConflict.title, start: otConflict.startDate, end: otConflict.endDate, isOpenTrip: true }
          : null
        )
      })
      .catch(() => setYachtConflict(null))
      .finally(() => setConflictChecking(false))
  }, [tripType, yachtId, startDate, endDate, openTrips])

  /* load blocked date ranges for the selected yacht (calendar display) */
  useEffect(() => {
    if (!yachtId || tripType !== 'PRIVATE_CHARTER') {
      setBlockedRanges([]); setOpenTripFreeRanges([]); return
    }
    const yachtOpenTrips = openTrips.filter(t => t.yachtId === yachtId && t.status !== 'cancelled')
    // open trips with ≥1 booking → red (blocked); 0 bookings → blue (available but scheduled)
    const otBooked = yachtOpenTrips
      .filter(t => (t._count?.bookings ?? 0) > 0)
      .map(t => ({ from: new Date(t.startDate), to: new Date(t.endDate) }))
    const otFree = yachtOpenTrips
      .filter(t => (t._count?.bookings ?? 0) === 0)
      .map(t => ({ from: new Date(t.startDate), to: new Date(t.endDate) }))
    setOpenTripFreeRanges(otFree)
    Promise.all([
      fetch(`/api/bookings?yachtId=${yachtId}`).then(r => r.json()).catch(() => null),
      fetch('/api/internal-events').then(r => r.json()).catch(() => null),
    ]).then(([bookingsData, eventsData]) => {
      const bkRanges = Array.isArray(bookingsData)
        ? bookingsData.filter((b: any) => b.status !== 'cancelled').map((b: any) => ({ from: new Date(b.startDate), to: new Date(b.endDate) }))
        : []
      const evRanges = Array.isArray(eventsData)
        ? eventsData.filter((ev: any) => !ev.yachtId || ev.yachtId === yachtId).map((ev: any) => ({ from: new Date(ev.startDate), to: new Date(ev.endDate) }))
        : []
      setBlockedRanges([...otBooked, ...bkRanges, ...evRanges])
    })
  }, [yachtId, tripType, openTrips])

  /* auto base price — computed in USD then converted to selected currency */
  useEffect(() => {
    let usdPrice = 0
    const ot = openTrips.find(t => t.id === openTripId)
    if (tripType === 'OPEN_TRIP' && ot) {
      const nights = Math.max(1, Math.round(
        (new Date(ot.endDate).getTime() - new Date(ot.startDate).getTime()) / 86400000
      ))
      const assignedCabinIds = [...new Set(guests.filter(g => g.cabinId).map(g => g.cabinId))]
      const cabinTotal = assignedCabinIds.reduce((sum, id) => {
        const c = cabins.find(x => x.id === id)
        if (!c) return sum
        // Destination-specific rate card entry wins if this cabin has one for the open
        // trip's destination + this many nights; otherwise fall back to the plain
        // (no-destination) tier, then to a flat price × nights.
        const tier = c.pricingTiers?.find(t => t.nights === nights && t.destinationId === ot.destinationId)
          ?? c.pricingTiers?.find(t => t.nights === nights && !t.destinationId)
        return sum + (tier ? tier.price : c.price * nights)
      }, 0)
      usdPrice = cabinTotal > 0
        ? cabinTotal
        : assignedCabinIds.length * (ot.pricePerCabin ?? 0)
      // add extra bed cost
      const yacht = yachts.find(x => x.id === ot.yachtId)
      const extraTier = yacht?.extraBedTiers?.find(t => t.nights === nights)
      if (extraTier) {
        const totalExtraBeds = Object.values(cabinExtraBeds).reduce((s, n) => s + n, 0)
        usdPrice += totalExtraBeds * extraTier.price
      }
    } else if (tripType === 'PRIVATE_CHARTER') {
      const y = yachts.find(x => x.id === yachtId)
      if (y && startDate && endDate) {
        const days = Math.max(1, Math.ceil(
          (new Date(endDate).getTime() - new Date(startDate).getTime()) / 86400000
        ))
        const destPrice = y.destinationPrices?.find(p => p.destinationId === destinationId)
        const override = parseFloat(nightRateOverride)
        usdPrice = (override > 0 ? override : (destPrice?.price ?? y.dailyRate)) * days
        if (destPrice?.relocationFee) usdPrice += destPrice.relocationFee
        // add extra bed cost for private charter
        const nights = Math.max(1, days - 1)
        const extraTier = y.extraBedTiers?.find(t => t.nights === nights)
          ?? (y.extraBedTiers && y.extraBedTiers.length > 0
            ? y.extraBedTiers.reduce((a, b) => Math.abs(b.nights - nights) < Math.abs(a.nights - nights) ? b : a)
            : undefined)
        if (extraTier) {
          const totalExtraBeds = Object.values(cabinExtraBeds).reduce((s, n) => s + n, 0)
          usdPrice += totalExtraBeds * extraTier.price
        }
      }
    }
    if (usdPrice > 0) {
      setBase(usdPrice.toFixed(2))
    }
  }, [tripType, openTripId, yachtId, startDate, endDate, guests, cabins, yachts, openTrips, cabinExtraBeds, destinationId, nightRateOverride])

  /* sync start date whenever wizard opens */
  useEffect(() => {
    if (!open) return
    setStart(preselectedDate ?? '')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  /* reset on close */
  useEffect(() => {
    if (open) return
    setPhase('source'); setSource(null); setTrip(null); setStep(1)
    setAgentId('')
    setYachtId(''); setStart(''); setEnd(''); setDest(''); setDestId(''); setNotes('')
    setOTId(''); setGuests([]); setDealPick(''); setCSearch(''); setCustFocused(false); setCrewReq(false); setHasDiving(false); setHasSurfing(false); setHasPhotoPackage(false)
    setCurrency('USD'); setBase(''); setDisc('0'); setDiscMode('percent'); setDiscFixed('')
    setVatMode('percent'); setVatPct('0'); setVatFixed('')
    setSvc([]); setDeposit(''); setDepDue(''); setFinalDue('')
    setManualRate(1); setBaseFocused(false); setSvcFocused(null); setNightRateOverride('')
    setVoucherApplied(null); setVoucherError('')
    setCompReason(''); setPicId('')
    setBudgetCurrency('IDR'); setBudgetRows([newBudgetRow()]); setContractFiles([]); setContractUploading(false)
    setBookedCustomerIds([]); setExistingCabinOccupancy({})
    setOriginalHoldCabins({})
    setCabinExtraBeds({})
    setDragGuest(null); setDropTarget(null); setDropError(null)
    setShowQuickAdd(false); setQuickFirstName(''); setQuickLastName(''); setQuickPhone(''); setQuickEmail('')
    setBlockedRanges([]); setOpenTripFreeRanges([]); setStartPickerOpen(false); setEndPickerOpen(false)
  }, [open])

  /* voucher remove */
  const removeVoucher = () => {
    setVoucherApplied(null)
    setVoucherError('')
    setDisc('0')
  }

  /* computed */
  // Persist how the discount was entered so Edit Booking / the invoice can show it as a %.
  const discountTypeFields = voucherApplied
    ? (voucherApplied.type === 'PERCENTAGE'
        ? { discountType: 'PERCENT', discountValue: voucherApplied.value }
        : { discountType: 'FIXED', discountValue: 0 })
    : discMode === 'percent'
      ? { discountType: 'PERCENT', discountValue: parseFloat(discPct) || 0 }
      : { discountType: 'FIXED', discountValue: 0 }
  const discountAmt = useMemo(() => {
    const b = parseFloat(basePrice) || 0
    if (voucherApplied) {
      return voucherApplied.type === 'PERCENTAGE' ? b * voucherApplied.value / 100 : voucherApplied.value
    }
    if (discMode === 'amount') return parseFloat(discFixed) || 0
    return b * (parseFloat(discPct) || 0) / 100
  }, [basePrice, discPct, discFixed, discMode, voucherApplied])

  // VAT is either a flat $ amount or a % of (base after discount + additional services) —
  // new bookings are saved with vatOnServices = true (src/lib/booking-vat.ts).
  const vatAmt = useMemo(() => {
    const b = parseFloat(basePrice) || 0
    const s = services.reduce((sum, x) => sum + (parseFloat(x.price) || 0) * (parseInt(x.qty) || 1), 0)
    return vatMode === 'amount'
      ? bookingVatAmount(0, 'FIXED', parseFloat(vatFixed) || 0)
      : bookingVatAmount(Math.max(0, b - discountAmt) + s, 'PERCENT', parseFloat(vatPct) || 0)
  }, [basePrice, discountAmt, services, vatMode, vatPct, vatFixed])

  const total = useMemo(() => {
    const b = parseFloat(basePrice) || 0
    const s = services.reduce((sum, x) => sum + (parseFloat(x.price) || 0) * (parseInt(x.qty) || 1), 0)
    return Math.max(0, b - discountAmt) + s + vatAmt
  }, [basePrice, discountAmt, services, vatAmt])

  const selectedYacht   = yachts.find(y => y.id === yachtId)
  const selectedOT      = openTrips.find(t => t.id === openTripId)

  /* actual nights on board for open trip (endDate - startDate) */
  const tripNights = useMemo(() => {
    if (!selectedOT) return 0
    return Math.max(1, Math.round(
      (new Date(selectedOT.endDate).getTime() - new Date(selectedOT.startDate).getTime()) / 86400000
    ))
  }, [selectedOT])
  const filteredCusts = customers.filter(c =>
    !guests.some(g => g.customerId === c.id) &&
    !bookedCustomerIds.includes(c.id) &&
    (c.name.toLowerCase().includes(custSearch.toLowerCase()) ||
     (c.phone ?? '').includes(custSearch))
  )
  // Leads can be picked as a guest too — selecting one doesn't create a Guest yet,
  // the server converts it into one only once the booking is actually saved. Only
  // offered when creating a fresh booking — the "complete on-hold booking" PATCH
  // flow (completeBookingId set) doesn't resolve Lead references, so hide the
  // option there rather than risk sending it a reference it can't handle.
  const filteredLeads = completeBookingId ? [] : leads.filter(l =>
    !guests.some(g => g.leadId === l.id) &&
    (l.name.toLowerCase().includes(custSearch.toLowerCase()) ||
     (l.phone ?? '').includes(custSearch))
  )

  /* cabin occupancy map: cabinId → guest count (infants don't count) */
  const cabinOccupancy = guests.reduce<Record<string, number>>((acc, g) => {
    if (g.cabinId && !g.isInfant) acc[g.cabinId] = (acc[g.cabinId] ?? 0) + 1
    return acc
  }, {})

  /* guest helpers */
  const addGuest = (c: CustomerOpt) => {
    const age = getAgeYears(c.dateOfBirth)
    const isInfant = age !== null && age < 4
    setGuests(prev => [
      ...prev,
      { customerId: c.id, name: c.name, phone: c.phone, cabinId: '', isLead: prev.length === 0, isChild: c.isChild, isInfant },
    ])
    setCSearch('')
  }
  // customerId gets a synthetic `lead:<id>` placeholder so this entry keeps working
  // with every existing customerId-keyed helper below (removeGuest, updateGuest,
  // cabin assignment, dedup) unchanged — the server resolves the real customerId
  // (converting the Lead into a Guest) only once the booking is actually created.
  const addLeadGuest = (l: LeadOpt) => {
    setGuests(prev => [
      ...prev,
      { customerId: `lead:${l.id}`, leadId: l.id, name: l.name, phone: l.phone, cabinId: '', isLead: prev.length === 0 },
    ])
    setCSearch('')
  }
  const removeGuest = (id: string) =>
    setGuests(prev => {
      const removing = prev.find(g => g.customerId === id)
      let next = prev.filter(g => g.customerId !== id)
      // if an adult is removed from a cabin, evict any children left alone in that cabin
      if (removing && !removing.isChild && removing.cabinId) {
        const stillHasAdult = next.some(g => g.cabinId === removing.cabinId && !g.isChild)
        if (!stillHasAdult)
          next = next.map(g => g.cabinId === removing.cabinId && g.isChild ? { ...g, cabinId: '' } : g)
      }
      if (next.length > 0 && !next.some(g => g.isLead)) next[0].isLead = true
      return next
    })
  const updateGuest = (id: string, patch: Partial<SelectedGuest>) =>
    setGuests(prev => prev.map(g => g.customerId === id ? { ...g, ...patch } : g))

  const setLead = (id: string) =>
    setGuests(prev => prev.map(g => ({ ...g, isLead: g.customerId === id })))

  const createAndAddGuest = async () => {
    const firstName = quickFirstName.trim()
    const lastName  = quickLastName.trim()
    if (!firstName) return
    const leadCustomer = customers.find(c => c.id === guests.find(g => g.isLead)?.customerId)
    const resolvedPhone = quickPhoneSameAsLead ? (leadCustomer?.phone ?? '') : quickPhone.trim()
    const resolvedEmail = quickEmailSameAsLead ? (leadCustomer?.email ?? '') : quickEmail.trim()
    const ageYears = getAgeYears(quickDob)
    const isChild  = quickDob ? (ageYears !== null && ageYears < 12) : quickIsChild
    const isInfant = quickDob ? (ageYears !== null && ageYears < 4)  : false
    setQuickSaving(true)
    try {
      const res = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ firstName, lastName, phone: resolvedPhone || null, email: resolvedEmail || null, dateOfBirth: quickDob || null, isChild, nationality: quickNationality || null }),
      })
      if (res.ok) {
        const created: CustomerOpt = await res.json()
        setCustomers(prev => [created, ...prev])
        addGuest(created)
        if (quickSetAsLead) setLead(created.id)
        setShowQuickAdd(false)
        setQuickFirstName(''); setQuickLastName(''); setQuickDob('')
        setQuickPhone(''); setQuickEmail(''); setQuickIsChild(false)
        setQuickNationality(''); setQuickNatQuery('')
        setQuickPhoneSameAsLead(false); setQuickEmailSameAsLead(false); setQuickSetAsLead(false)
      }
    } finally { setQuickSaving(false) }
  }

  // Placeholder pax: cabin reserved, no real guest yet — never creates a Customer record.
  // Reuses the same synthetic-id trick as CRM leads (`lead:<id>` above) so every existing
  // customerId-keyed helper (removeGuest, updateGuest, cabin drag/drop, pill rendering) keeps
  // working unchanged. The server turns `placeholder:` ids into a bare BookingGuest row with
  // customerId: null (see POST /api/bookings) — sales fills in the real guest later from the
  // booking detail page.
  const newPlaceholderGuest = (cabinId: string): SelectedGuest => ({
    customerId: `placeholder:${crypto.randomUUID()}`, name: '', cabinId, isLead: false, isPlaceholder: true,
  })

  const addPlaceholderGuest = () => {
    if (!guests.some(g => g.isLead)) return
    setGuests(prev => [...prev, newPlaceholderGuest('')])
  }

  // Books a cabin directly from its card, without the manual "add placeholder → drag onto cabin"
  // dance: the lead guest fills the cabin first if they aren't placed anywhere yet, then any
  // remaining pax become placeholders pre-assigned to this cabin.
  const addPaxToCabin = (cabinId: string, count: number) => {
    const leadGuest = guests.find(g => g.isLead)
    if (!leadGuest || count <= 0) return
    setGuests(prev => {
      let remaining = count
      let next = prev
      if (!leadGuest.cabinId) {
        next = next.map(g => g.customerId === leadGuest.customerId ? { ...g, cabinId } : g)
        remaining -= 1
      }
      const additions = Array.from({ length: Math.max(0, remaining) }, () => newPlaceholderGuest(cabinId))
      return [...next, ...additions]
    })
  }

  /* service helpers */
  const addSvc    = () => setSvc(s => [...s, { tempId: Date.now().toString(), name: '', price: '', qty: '1' }])
  const removeSvc = (id: string) => setSvc(s => s.filter(x => x.tempId !== id))
  const updateSvc = (id: string, p: Partial<ServiceEntry>) =>
    setSvc(s => s.map(x => x.tempId === id ? { ...x, ...p } : x))

  /* validation */
  const canNext = () => {
    if (phase === 'agentInfo') return !!agentId
    if (step === 1) {
      if (tripType === 'PRIVATE_CHARTER') return !!(yachtId && startDate && endDate) && !conflictChecking && (!yachtConflict || !!yachtConflict.isOpenTrip)
      return !!openTripId
    }
    if (step === 2) {
      if (isOnHold) return holdGuestName.trim().length > 0 && !!holdUntil && (tripType !== 'OPEN_TRIP' || !!holdCabinId)
      if (guests.length === 0) return false
      if (tripType === 'OPEN_TRIP') return guests.every(g => !!g.cabinId)
      return true // PC: cabin optional
    }
    if (step === 3 && collaboration) return compReason.trim().length > 0 && budgetRowsValid(budgetRows) && !contractUploading
    if (step === 3 && complimentary) return !!picId && compReason.trim().length > 0
    if (step === 3) return !!(parseFloat(basePrice) > 0) && !!depositDueDate && !!finalDueDate
    return true
  }

  /* on-hold submit — creates/finds customer by name+phone, saves booking with status=on_hold */
  const handleOnHoldSubmit = async () => {
    setSubmitting(true)
    try {
      const ot = openTrips.find(t => t.id === openTripId)
      const payload = {
        tripType,
        source,
        agentId: source === 'AGENT' ? agentId : undefined,
        useB2BCommission: source === 'AGENT' ? useB2BCommission : undefined,
        yachtId: tripType === 'PRIVATE_CHARTER' ? yachtId : ot?.yachtId,
        openTripId: tripType === 'OPEN_TRIP' ? openTripId : undefined,
        startDate: tripType === 'OPEN_TRIP' ? ot?.startDate : startDate,
        endDate:   tripType === 'OPEN_TRIP' ? ot?.endDate   : endDate,
        destination: tripType === 'OPEN_TRIP' ? ot?.destination : destination,
        destinationId: tripType === 'OPEN_TRIP' ? ot?.destinationId : destinationId,
        totalPrice: 0,
        depositPaid: 0,
        isOnHold: true,
        holdCustomerId: holdCustomerId ?? undefined,
        holdCabinId:    holdCabinId ?? undefined,
        holdGuest: { name: holdGuestName.trim(), phone: holdGuestPhone.trim() },
        holdUntil: holdUntil || undefined,
        depositDueDate: depositDueDate || undefined,
        finalDueDate:   finalDueDate   || undefined,
      }

      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        toast.error(d.error || 'Failed to save on-hold booking')
        return
      }

      window.dispatchEvent(new CustomEvent('booking-created'))
      onSuccess?.()
      onOpenChange(false)
    } catch (err) {
      console.error(err)
      toast.error('Failed to save on-hold booking')
    } finally {
      setSubmitting(false)
    }
  }

  /* submit */
  const handleSubmit = async (confirmCloseOpenTrips = false) => {
    setSubmitting(true)
    try {
      const resolvedAgentId      = source === 'AGENT' ? agentId        : undefined
      const resolvedContactId    = source === 'AGENT' && agentContactId && agentContactId !== 'none' ? agentContactId : undefined
      let ot = openTrips.find(t => t.id === openTripId)
      // Fallback: fetch open trip directly if not in local state (e.g. race condition on load)
      if (!ot && openTripId && tripType === 'OPEN_TRIP') {
        ot = await fetch(`/api/open-trips/${openTripId}`).then(r => r.ok ? r.json() : null).catch(() => null)
      }

      const extraNote = (() => {
        const lines = Object.entries(cabinExtraBeds)
          .filter(([, n]) => n > 0)
          .map(([cid, n]) => `Extra bed ×${n} (${cabins.find(c => c.id === cid)?.name ?? cid})`)
        return lines.length ? `[Extra Beds] ${lines.join(', ')}` : ''
      })()
      const resolvedNotes = [notes, extraNote].filter(Boolean).join('\n') || undefined

      // Turns a wizard-local guest into the wire shape the server expects. Placeholders
      // (synthetic `placeholder:` customerId, never a real Customer) send isPlaceholder
      // instead of a customerId — see POST /api/bookings and PATCH /api/bookings/[id].
      const guestPayload = (g: SelectedGuest) => g.isPlaceholder
        ? { isPlaceholder: true, cabinId: g.cabinId || undefined, isLead: false }
        : g.leadId
        ? { leadId: g.leadId, cabinId: g.cabinId || undefined, isLead: g.isLead }
        : { customerId: g.customerId, cabinId: g.cabinId || undefined, isLead: g.isLead }

      // ── Complete on-hold booking via PATCH ──
      if (completeBookingId) {
        const payload = {
          completeBooking: true,
          totalPrice:    total,
          depositPaid:   parseFloat(deposit) || 0,
          discount:      discountAmt,
          ...discountTypeFields,
          vatType:       vatMode === 'amount' ? 'FIXED' : 'PERCENT',
          vatValue:      vatMode === 'amount' ? (parseFloat(vatFixed) || 0) : (parseFloat(vatPct) || 0),
          currency,
          exchangeRate:  currency !== 'USD' ? manualRate : undefined,
          depositDueDate: depositDueDate || undefined,
          finalDueDate:   finalDueDate   || undefined,
          crewRequired:  crewReq,
          hasDiving:       tripType === 'PRIVATE_CHARTER' ? hasDiving : false,
          hasSurfing:      tripType === 'PRIVATE_CHARTER' ? hasSurfing : false,
          hasPhotoPackage: hasPhotoPackage,
notes:         resolvedNotes,
          guests: guests.map(guestPayload),
          services: services.filter(s => s.name.trim()).map(s => ({ name: s.name, price: s.price, qty: parseInt(s.qty) || 1 })),
          dealId: dealPick || undefined,
        }
        const res = await fetch(`/api/bookings/${completeBookingId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        if (!res.ok) {
          const err = await res.json().catch(() => ({}))
          toast.error(err.error || 'Failed to complete booking')
          return
        }
        window.dispatchEvent(new CustomEvent('booking-created'))
        onSuccess?.()
        onOpenChange(false)
        return
      }

      const payload = {
        tripType,
        source,
        agentId:        resolvedAgentId,
        agentContactId: resolvedContactId,
        useB2BCommission: source === 'AGENT' ? useB2BCommission : undefined,
        yachtId: tripType === 'PRIVATE_CHARTER' ? yachtId : ot?.yachtId,
        openTripId: tripType === 'OPEN_TRIP' ? openTripId : undefined,
        startDate: tripType === 'OPEN_TRIP' ? ot?.startDate : startDate,
        endDate:   tripType === 'OPEN_TRIP' ? ot?.endDate   : endDate,
        destination: tripType === 'OPEN_TRIP' ? ot?.destination : destination,
        destinationId: tripType === 'OPEN_TRIP' ? ot?.destinationId : destinationId,
        totalPrice:    total,
        depositPaid:   parseFloat(deposit) || 0,
        discount:      discountAmt,
        ...discountTypeFields,
        vatType:       vatMode === 'amount' ? 'FIXED' : 'PERCENT',
        vatValue:      vatMode === 'amount' ? (parseFloat(vatFixed) || 0) : (parseFloat(vatPct) || 0),
        voucherCode:   voucherApplied?.code ?? undefined,
        currency,
        exchangeRate:  currency !== 'USD' ? manualRate : undefined,
        depositDueDate: depositDueDate || undefined,
        finalDueDate:   finalDueDate   || undefined,
        crewRequired:  crewReq,
        hasDiving:       tripType === 'PRIVATE_CHARTER' ? hasDiving : false,
        hasSurfing:      tripType === 'PRIVATE_CHARTER' ? hasSurfing : false,
        hasPhotoPackage: hasPhotoPackage,
        notes:           resolvedNotes,
        guests: guests.map(guestPayload),
        services: services.filter(s => s.name.trim()).map(s => ({ name: s.name, price: s.price, qty: parseInt(s.qty) || 1 })),
        confirmCloseOpenTrips,
        ...(!complimentary && dealPick && { dealId: dealPick }),
        ...(complimentary && !collaboration && { isComplimentary: true, complimentaryReason: compReason.trim(), picId }),
        ...(collaboration && {
          isComplimentary: true, isCollaboration: true, complimentaryReason: compReason.trim(),
          budgetCurrency, budgetItems: budgetRowsPayload(budgetRows), collaborationContracts: contractFiles,
        }),
      }

      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        if (res.status === 409 && err.conflict && err.openTrips?.length) {
          setOpenTripConflicts(err.openTrips)
          setShowOpenTripConflictDialog(true)
          return
        }
        console.error('Booking failed:', err)
        toast.error(err.error ?? 'Failed to save booking. Please try again.')
        return
      }

      window.dispatchEvent(new CustomEvent('booking-created'))
      onSuccess()
      onOpenChange(false)
    } catch (err) {
      console.error(err)
    } finally {
      setSubmitting(false)
    }
  }

  /* ── Step indicator ── */
  const stepIndicator = () => (
    <div className="flex items-center justify-center gap-0 mb-4">
      {steps.map((s, i) => (
        <div key={s.num} className="flex items-center">
          <div className="flex items-center gap-1.5">
            <div
              className={cn('w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0')}
              style={step >= s.num
                ? { backgroundColor: ACCENT, color: 'var(--primary-foreground)' }
                : { backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }}
            >
              {step > s.num ? <Check className="w-2.5 h-2.5" /> : s.num}
            </div>
            <span
              className={cn('text-[11px] whitespace-nowrap font-medium', step !== s.num && 'hidden sm:inline')}
              style={{ color: step === s.num ? ACCENT : 'var(--muted-foreground)' }}
            >
              {s.label}
            </span>
          </div>
          {i < steps.length - 1 && (
            <div className="h-px w-4 mx-1 sm:w-8 sm:mx-2 transition-colors"
              style={{ backgroundColor: step > s.num ? ACCENT : 'var(--border)' }} />
          )}
        </div>
      ))}
    </div>
  )

  /* ════════════════════════════════════════════
     PHASE: SOURCE
  ════════════════════════════════════════════ */
  const phaseSource = () => (
    <div className="py-4 space-y-8">
      {/* Header */}
      <div className="text-center space-y-1">
        <div className="inline-flex items-center justify-center w-10 h-10 rounded-full mb-2" style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 9%, transparent)' }}>
          <BookOpen className="w-5 h-5" style={{ color: ACCENT }} />
        </div>
        <h3 className="text-lg font-semibold tracking-tight">New Booking</h3>
        <p className="text-sm text-muted-foreground">How is this booking coming in?</p>
      </div>

      {/* Cards */}
      <div className="grid grid-cols-2 gap-3">
        {([
          {
            val: 'DIRECT' as Source,
            icon: User,
            label: 'Direct',
            desc: 'Customer books directly with us',
          },
          {
            val: 'AGENT' as Source,
            icon: Users,
            label: 'Via Agent',
            desc: 'Booking through a travel agent',
          },
        ] as const).map(({ val, icon: Icon, label, desc }) => (
          <button
            key={val}
            type="button"
            onClick={() => {
              setSource(val)
              if (preselectedOpenTripId) {
                setPhase(val === 'AGENT' ? 'agentInfo' : 'steps')
                if (val !== 'AGENT') setStep(1)
              } else {
                setPhase(val === 'AGENT' ? 'agentInfo' : 'tripType')
              }
            }}
            className="flex flex-col items-center justify-center gap-3 p-6 rounded-xl border bg-card text-center cursor-pointer transition-all hover:shadow-sm"
            onMouseEnter={e => { e.currentTarget.style.borderColor = ACCENT; e.currentTarget.style.boxShadow = `0 0 0 1px ${ACCENT}` }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = ''; e.currentTarget.style.boxShadow = '' }}
          >
            <div className="w-12 h-12 rounded-xl flex items-center justify-center" style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 9%, transparent)' }}>
              <Icon className="w-6 h-6" style={{ color: ACCENT }} />
            </div>
            <div>
              <div className="font-semibold text-sm">{label}</div>
              <div className="text-xs text-muted-foreground mt-1 leading-snug">{desc}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  )

  /* ════════════════════════════════════════════
     PHASE: AGENT INFO
  ════════════════════════════════════════════ */
  const selectedAgent   = agents.find(a => a.id === agentId)
  const selectedContact = agentContacts.find(c => c.id === agentContactId)

  const phaseAgentInfo = () => (
    <div className="space-y-5 py-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => { setPhase('source'); setSource(null) }}
        className="-ml-2.5 gap-1 text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="w-4 h-4" /> Back
      </Button>

      <div className="text-center">
        <div className="flex justify-center mb-3">
          <Badge style={{ backgroundColor: ACCENT, color: 'var(--primary-foreground)' }} className="px-3 py-1">Via Agent</Badge>
        </div>
        <h3 className="text-xl font-semibold">Agent Information</h3>
        <p className="text-sm text-muted-foreground mt-1">Select a travel agent for this booking</p>
      </div>

      {/* Agent Company combobox */}
      <div className="space-y-1.5">
        <Label id="bw-agent-label" htmlFor="bw-agent">Agent Company <span className="text-destructive">*</span></Label>
        <Popover open={agentOpen} onOpenChange={setAgentOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              id="bw-agent"
              aria-labelledby="bw-agent-label bw-agent"
              aria-haspopup="listbox"
              aria-expanded={agentOpen}
              className={cn(TRIGGER_CLS, 'justify-between')}
            >
              {selectedAgent ? (
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-medium truncate">{selectedAgent.name}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full shrink-0 font-medium"
                    style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 9%, transparent)', color: ACCENT }}>
                    {getAgentCommissionPct(selectedAgent, tripType, useB2BCommission)}%
                  </span>
                </div>
              ) : (
                <span className="text-muted-foreground">Select agent company…</span>
              )}
              <ChevronsUpDown className="w-4 h-4 text-muted-foreground shrink-0 ml-2" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="p-0" align="start" style={{ width: 'var(--radix-popover-trigger-width)' }}>
            <Command>
              <CommandInput placeholder="Search agent…" />
              <CommandList>
                <CommandEmpty>
                  <p className="text-muted-foreground text-sm">No agents found.</p>
                </CommandEmpty>
                <CommandGroup>
                  {agents.map(a => (
                    <CommandItem
                      key={a.id}
                      value={a.name}
                      onSelect={() => { setAgentId(a.id); setAgentContactId(''); setUseB2BCommission(false); setAgentOpen(false) }}
                      className="flex items-center gap-2 cursor-pointer"
                    >
                      <Check className={cn('w-4 h-4 shrink-0', agentId === a.id ? 'opacity-100' : 'opacity-0')}
                        style={{ color: ACCENT }} />
                      <span className="flex-1 truncate">{a.name}</span>
                      <span className="text-xs px-1.5 py-0.5 rounded-full font-medium shrink-0"
                        style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 9%, transparent)', color: ACCENT }}>
                        {tripType === 'OPEN_TRIP' ? a.commissionOpenTrip : a.commissionPrivateCharter}%
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {agents.length === 0 && (
          <p className="text-xs text-warning bg-warning/10 border border-warning/30 rounded-lg px-3 py-2 mt-1">
            No agents registered yet. Please add an agent first via the <strong>Agents</strong> menu.
          </p>
        )}
      </div>

      {/* Commission type — shown only when this agent has a B2B rate configured */}
      {selectedAgent && selectedAgent.commissionB2B > 0 && (
        <div className="space-y-1.5">
          <Label id="bw-commission-type-label">Commission Type</Label>
          <div role="group" aria-labelledby="bw-commission-type-label" className="grid grid-cols-2 gap-2">
            <button
              type="button"
              aria-pressed={!useB2BCommission}
              onClick={() => setUseB2BCommission(false)}
              className="flex flex-col items-start px-3 py-2 rounded-md border text-sm transition-colors"
              style={!useB2BCommission
                ? { borderColor: ACCENT, backgroundColor: 'color-mix(in srgb, var(--primary) 9%, transparent)' }
                : { borderColor: 'var(--border)' }}
            >
              <span className="font-medium">{tripType === 'OPEN_TRIP' ? 'Open Trip' : 'Private Charter'} Rate</span>
              <span className="text-xs text-muted-foreground">
                {tripType === 'OPEN_TRIP' ? selectedAgent.commissionOpenTrip : selectedAgent.commissionPrivateCharter}%
              </span>
            </button>
            <button
              type="button"
              aria-pressed={useB2BCommission}
              onClick={() => setUseB2BCommission(true)}
              className="flex flex-col items-start px-3 py-2 rounded-md border text-sm transition-colors"
              style={useB2BCommission
                ? { borderColor: ACCENT, backgroundColor: 'color-mix(in srgb, var(--primary) 9%, transparent)' }
                : { borderColor: 'var(--border)' }}
            >
              <span className="font-medium">B2B Rate</span>
              <span className="text-xs text-muted-foreground">{selectedAgent.commissionB2B}%</span>
            </button>
          </div>
        </div>
      )}

      {/* Contact Person combobox — shown after agent selected */}
      {agentId && (
        <div className="space-y-1.5">
          <Label id="bw-agent-contact-label" htmlFor="bw-agent-contact">
            Contact Person
            <span className="ml-1.5 text-muted-foreground font-normal text-xs">(optional)</span>
          </Label>
          <Popover open={contactOpen} onOpenChange={v => { setContactOpen(v); if (!v) setAddingContact(false) }}>
            <PopoverTrigger asChild>
              <button
                type="button"
                id="bw-agent-contact"
                aria-labelledby="bw-agent-contact-label bw-agent-contact"
                aria-haspopup="listbox"
                aria-expanded={contactOpen}
                className={cn(TRIGGER_CLS, 'justify-between')}
              >
                {selectedContact ? (
                  <div className="flex items-center gap-2 min-w-0">
                    <User className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                    <span className="font-medium truncate">{selectedContact.name}</span>
                    {(selectedContact.whatsapp || selectedContact.email) && (
                      <span className="text-xs text-muted-foreground truncate">
                        · {selectedContact.whatsapp || selectedContact.email}
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="text-muted-foreground">Select contact person…</span>
                )}
                <ChevronsUpDown className="w-4 h-4 text-muted-foreground shrink-0 ml-2" />
              </button>
            </PopoverTrigger>
            <PopoverContent className="p-0" align="start" style={{ width: 'var(--radix-popover-trigger-width)' }}>
              {addingContact ? (
                <div className="p-3 space-y-3">
                  <p className="text-sm font-medium flex items-center gap-1.5">
                    <Plus className="w-3.5 h-3.5" style={{ color: ACCENT }} /> Add Contact Person
                  </p>
                  <Input
                    aria-label="Contact name"
                    placeholder="Name *"
                    value={newCName}
                    onChange={e => setNewCName(e.target.value)}
                    className="h-8 text-sm"
                  />
                  <Input
                    aria-label="Contact WhatsApp"
                    placeholder="WhatsApp"
                    value={newCPhone}
                    onChange={e => setNewCPhone(e.target.value)}
                    className="h-8 text-sm"
                  />
                  <Input
                    aria-label="Contact email"
                    placeholder="Email"
                    value={newCEmail}
                    onChange={e => setNewCEmail(e.target.value)}
                    className="h-8 text-sm"
                  />
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      className="flex-1 text-xs"
                      onClick={handleAddContact}
                      loading={savingContact}
                      disabled={!newCName.trim()}
                    >
                      Save
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="text-xs"
                      onClick={() => { setAddingContact(false); setNewCName(''); setNewCPhone(''); setNewCEmail('') }}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <Command>
                  <CommandInput placeholder="Search contact…" />
                  <CommandList>
                    {agentContacts.length > 0 ? (
                      <CommandGroup>
                        <CommandItem
                          value="__none__"
                          onSelect={() => { setAgentContactId(''); setContactOpen(false) }}
                          className="text-muted-foreground cursor-pointer"
                        >
                          <Check className={cn('w-4 h-4 shrink-0 mr-2', !agentContactId ? 'opacity-100' : 'opacity-0')}
                            style={{ color: ACCENT }} />
                          — None —
                        </CommandItem>
                        {agentContacts.map(c => (
                          <CommandItem
                            key={c.id}
                            value={c.name}
                            onSelect={() => { setAgentContactId(c.id); setContactOpen(false) }}
                            className="cursor-pointer"
                          >
                            <Check className={cn('w-4 h-4 shrink-0 mr-2', agentContactId === c.id ? 'opacity-100' : 'opacity-0')}
                              style={{ color: ACCENT }} />
                            <div className="flex-1 min-w-0">
                              <p className="truncate">{c.name}</p>
                              {(c.whatsapp || c.email) && (
                                <p className="text-xs text-muted-foreground truncate">{c.whatsapp || c.email}</p>
                              )}
                            </div>
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    ) : (
                      <CommandEmpty>No contacts yet.</CommandEmpty>
                    )}
                  </CommandList>
                  <div className="border-t p-1">
                    <button
                      type="button"
                      className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-sm hover:bg-accent transition-colors"
                      style={{ color: ACCENT }}
                      onClick={() => setAddingContact(true)}
                    >
                      <Plus className="w-4 h-4" /> Add new contact
                    </button>
                  </div>
                </Command>
              )}
            </PopoverContent>
          </Popover>
        </div>
      )}
    </div>
  )

  /* ════════════════════════════════════════════
     PHASE: TRIP TYPE
  ════════════════════════════════════════════ */
  const phaseTripType = () => (
    <div className="py-4 space-y-8">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => complimentary ? onOpenChange(false) : setPhase(source === 'AGENT' ? 'agentInfo' : 'source')}
        className="-ml-2.5 gap-1 text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="w-4 h-4" /> Back
      </Button>

      <div className="text-center space-y-1">
        <div className="inline-flex items-center justify-center w-10 h-10 rounded-full mb-2" style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 9%, transparent)' }}>
          <Ship className="w-5 h-5" style={{ color: ACCENT }} />
        </div>
        <h3 className="text-lg font-semibold tracking-tight">Trip Type</h3>
        <p className="text-sm text-muted-foreground">Choose the type of booking</p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {([
          {
            val: 'PRIVATE_CHARTER' as TripType,
            icon: Ship,
            label: 'Private Charter',
            desc: 'Exclusive use of the yacht with custom dates & guests.',
          },
          {
            val: 'OPEN_TRIP' as TripType,
            icon: Map,
            label: 'Open Trip',
            desc: 'Join a pre-scheduled trip with fixed dates & yacht.',
          },
        ] as const).map(({ val, icon: Icon, label, desc }) => (
          <button
            key={val}
            type="button"
            onClick={() => { setTrip(val); setPhase('steps'); setStep(1) }}
            className="flex flex-col items-center justify-center gap-3 p-6 rounded-xl border bg-card text-center cursor-pointer transition-all hover:shadow-sm"
            onMouseEnter={e => { e.currentTarget.style.borderColor = ACCENT; e.currentTarget.style.boxShadow = `0 0 0 1px ${ACCENT}` }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = ''; e.currentTarget.style.boxShadow = '' }}
          >
            <div className="w-12 h-12 rounded-xl flex items-center justify-center" style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 9%, transparent)' }}>
              <Icon className="w-6 h-6" style={{ color: ACCENT }} />
            </div>
            <div>
              <div className="font-semibold text-sm">{label}</div>
              <div className="text-xs text-muted-foreground mt-1 leading-snug">{desc}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  )

  /* ════════════════════════════════════════════
     STEP 1 — PRIVATE CHARTER
  ════════════════════════════════════════════ */
  const step1PC = () => (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label id="bw-yacht-label">Yacht <span className="text-destructive">*</span></Label>
        <div role="group" aria-labelledby="bw-yacht-label" className="flex flex-wrap gap-2">
          {yachts.filter(y => y.status === 'available').map(y => (
            <button
              key={y.id}
              type="button"
              aria-pressed={yachtId === y.id}
              onClick={() => setYachtId(y.id)}
              className={`flex-1 min-w-[9rem] flex flex-col items-start gap-0.5 rounded-lg border p-3 text-left transition-all ${
                yachtId === y.id
                  ? 'border-primary bg-primary/8 ring-1 ring-ring'
                  : 'border-border hover:border-primary/50 hover:bg-muted/40'
              }`}
            >
              <span className="font-semibold text-sm">{y.name}</span>
              {y.model && <span className="text-xs text-muted-foreground">{y.model}</span>}
              <div className="flex gap-3 mt-0.5">
                <span className="text-xs text-muted-foreground">Cap. {y.capacity}</span>
                <span className="text-xs font-medium" style={{ color: 'var(--primary)' }}>{formatMoney(y.dailyRate, { currency: 'USD', decimals: 0 })}/night</span>
              </div>
            </button>
          ))}
        </div>
      </div>

      {(() => {
        const todayMidnight = new Date(); todayMidnight.setHours(0,0,0,0)
        const toDateStr = (d: Date) =>
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        const displayDate = (s: string) =>
          s ? formatDate(s + 'T00:00:00') : null
        const disabledStart = [{ before: todayMidnight }, ...blockedRanges]
        const endMin = startDate ? (() => { const d = new Date(startDate + 'T00:00:00'); d.setDate(d.getDate() + 1); return d })() : todayMidnight
        const disabledEnd = [{ before: endMin }, ...blockedRanges]

        const DateBtn = ({ id, value, placeholder, open, onOpenChange }: { id: string; value: string; placeholder: string; open: boolean; onOpenChange: (v: boolean) => void }) => (
          <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger asChild>
              <button
                type="button"
                id={id}
                aria-labelledby={`${id}-label ${id}`}
                className={cn(
                  TRIGGER_CLS, 'gap-2',
                  !value && 'text-muted-foreground'
                )}
              >
                <CalendarIcon className="h-4 w-4 shrink-0 opacity-40" />
                <span className="flex-1">{displayDate(value) ?? placeholder}</span>
                {value && (
                  <X className="h-3 w-3 opacity-40 hover:opacity-80" onClick={e => { e.stopPropagation(); onOpenChange(false); if (placeholder.includes('Start')) { setStart(''); setEnd('') } else setEnd('') }} />
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              {(blockedRanges.length > 0 || openTripFreeRanges.length > 0) && (
                <div className="px-3 pt-2.5 pb-0.5 flex flex-col gap-1">
                  {blockedRanges.length > 0 && (
                    <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                      <span className="inline-block w-2 h-2 rounded-sm bg-destructive/25 border border-destructive/30" />
                      Slot occupied by booking / open trip
                    </p>
                  )}
                  {openTripFreeRanges.length > 0 && (
                    <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                      <span className="inline-block w-2 h-2 rounded-sm bg-info/25 border border-info/30" />
                      Open trip scheduled (available)
                    </p>
                  )}
                </div>
              )}
              {placeholder.includes('Start') ? (
                <Calendar
                  mode="single"
                  selected={startDate ? new Date(startDate + 'T00:00:00') : undefined}
                  onSelect={d => { if (!d) return; setStart(toDateStr(d)); if (endDate && toDateStr(d) >= endDate) setEnd(''); setStartPickerOpen(false) }}
                  disabled={disabledStart}
                  defaultMonth={startDate ? new Date(startDate + 'T00:00:00') : todayMidnight}
                  modifiers={{ booked: blockedRanges, openFree: openTripFreeRanges }}
                  modifiersClassNames={{ booked: 'bg-destructive/15 text-destructive line-through', openFree: 'bg-info/15 text-info' }}
                  className="p-3"
                />
              ) : (
                <Calendar
                  mode="single"
                  selected={endDate ? new Date(endDate + 'T00:00:00') : undefined}
                  onSelect={d => { if (!d) return; setEnd(toDateStr(d)); setEndPickerOpen(false) }}
                  disabled={disabledEnd}
                  defaultMonth={endDate ? new Date(endDate + 'T00:00:00') : (startDate ? new Date(startDate + 'T00:00:00') : todayMidnight)}
                  modifiers={{ booked: blockedRanges, openFree: openTripFreeRanges }}
                  modifiersClassNames={{ booked: 'bg-destructive/15 text-destructive line-through', openFree: 'bg-info/15 text-info' }}
                  className="p-3"
                />
              )}
            </PopoverContent>
          </Popover>
        )

        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label id="bw-start-date-label" htmlFor="bw-start-date">Start Date <span className="text-destructive">*</span></Label>
              <DateBtn id="bw-start-date" value={startDate} placeholder="Start date" open={startPickerOpen} onOpenChange={setStartPickerOpen} />
            </div>
            <div className="space-y-1.5">
              <Label id="bw-end-date-label" htmlFor="bw-end-date">End Date <span className="text-destructive">*</span></Label>
              <DateBtn id="bw-end-date" value={endDate} placeholder="End date" open={endPickerOpen} onOpenChange={setEndPickerOpen} />
            </div>
          </div>
        )
      })()}

      {conflictChecking && yachtId && startDate && endDate && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground px-1">
          <Loader2 className="h-3 w-3 animate-spin" /> Checking availability…
        </div>
      )}

      {yachtConflict && (
        <div className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm ${yachtConflict.isOpenTrip ? 'border-warning/30 bg-warning/10 text-warning' : 'border-destructive/30 bg-destructive/10 text-destructive'}`}>
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">
              {yachtConflict.isOpenTrip ? 'Open trip scheduled on these dates' : 'Yacht unavailable on these dates'}
            </p>
            <p className={`text-xs mt-0.5 ${yachtConflict.isOpenTrip ? 'text-warning' : 'text-destructive'}`}>
              There is already a schedule for <span className="font-medium">{yachtConflict.name}</span> on{' '}
              {formatDate(yachtConflict.start)}
              {' – '}
              {formatDate(yachtConflict.end)}
              {yachtConflict.isOpenTrip && ' — the open trip will be closed automatically when the booking is confirmed.'}
            </p>
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="bw-destination">Destination</Label>
        <Select
          value={destinationId}
          onValueChange={v => {
            setDestId(v)
            setDest(destinations.find(d => d.id === v)?.name ?? '')
          }}
        >
          <SelectTrigger id="bw-destination"><SelectValue placeholder="Select destination…" /></SelectTrigger>
          <SelectContent>
            {destinations.map(d => (
              <SelectItem key={d.id} value={d.id}>{d.name}{d.region ? ` — ${d.region}` : ''}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="bw-notes">Notes</Label>
        <Input id="bw-notes" placeholder="Special requests, remarks…" value={notes} onChange={e => setNotes(e.target.value)} />
      </div>

    </div>
  )

  /* ════════════════════════════════════════════
     STEP 1 — OPEN TRIP
  ════════════════════════════════════════════ */
  const step1OT = () => {
    const PAGE_SIZE = 6
    const resetFilters = () => { setTripSearch(''); setTripDateFrom(''); setTripDateTo(''); setTripSort('nearest'); setTripPage(1) }
    const hasActiveFilter = tripSearch || tripDateFrom || tripDateTo || tripSort !== 'nearest'

    // 1. hide closed/cancelled
    let result = openTrips.filter(t => t.status !== 'closed' && t.status !== 'cancelled')

    // 2. text search
    const q = tripSearch.trim().toLowerCase()
    if (q) result = result.filter(t =>
      t.title.toLowerCase().includes(q) ||
      t.destination.toLowerCase().includes(q) ||
      t.yacht.name.toLowerCase().includes(q)
    )

    // 3. date range filter
    if (tripDateFrom) result = result.filter(t => t.startDate.slice(0, 10) >= tripDateFrom)
    if (tripDateTo)   result = result.filter(t => t.startDate.slice(0, 10) <= tripDateTo)

    // 4. sort
    result = [...result].sort((a, b) => {
      const nights = (t: OpenTripOpt) =>
        Math.round((new Date(t.endDate).getTime() - new Date(t.startDate).getTime()) / 86400000)
      if (tripSort === 'nearest')  return a.startDate.localeCompare(b.startDate)
      if (tripSort === 'furthest') return b.startDate.localeCompare(a.startDate)
      if (tripSort === 'longest')  return nights(b) - nights(a)
      if (tripSort === 'shortest') return nights(a) - nights(b)
      return 0
    })

    const totalPages = Math.max(1, Math.ceil(result.length / PAGE_SIZE))
    const safePage   = Math.min(tripPage, totalPages)
    const paged      = result.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

    const isPastTrip = (t: OpenTripOpt) => t.startDate.slice(0, 10) < TODAY

    const statusBadge = (t: OpenTripOpt) => (
      <span className="inline-flex items-center gap-1">
        {t.status === 'full'
          ? <StatusBadge tone="destructive" size="sm">Full</StatusBadge>
          : <StatusBadge tone="success" size="sm">Open</StatusBadge>}
        {isAdmin && isPastTrip(t) && (
          <StatusBadge tone="warning" size="sm">Past</StatusBadge>
        )}
      </span>
    )

    const SORT_LABELS: Record<string, string> = {
      nearest: 'Nearest', furthest: 'Furthest', longest: 'Longest', shortest: 'Shortest',
    }

    return (
      <div className="space-y-2.5">
        {/* Search bar */}
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
          <Input
            className="pl-8 pr-8"
            aria-label="Search open trips"
            placeholder="Search by trip name, destination, or yacht…"
            value={tripSearch}
            onChange={e => { setTripSearch(e.target.value); setTripPage(1) }}
          />
          {tripSearch && (
            <button type="button" aria-label="Clear search" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              onClick={() => { setTripSearch(''); setTripPage(1) }}>
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Filter row */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* From date */}
          <div className="relative flex items-center">
            <CalendarIcon className="absolute left-2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
            <Input
              type="date"
              aria-label="Trips from date"
              value={tripDateFrom}
              onChange={e => { setTripDateFrom(e.target.value); setTripPage(1) }}
              className="h-8 w-auto pl-7 pr-2 text-xs md:text-xs"
              style={{ colorScheme: 'light' }}
              placeholder="From"
            />
          </div>
          <span className="text-xs text-muted-foreground">—</span>
          {/* To date */}
          <div className="relative flex items-center">
            <CalendarIcon className="absolute left-2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
            <Input
              type="date"
              aria-label="Trips to date"
              value={tripDateTo}
              onChange={e => { setTripDateTo(e.target.value); setTripPage(1) }}
              min={tripDateFrom || undefined}
              className="h-8 w-auto pl-7 pr-2 text-xs md:text-xs"
              style={{ colorScheme: 'light' }}
            />
          </div>

          {/* Sort */}
          <Select value={tripSort} onValueChange={v => { setTripSort(v as typeof tripSort); setTripPage(1) }}>
            <SelectTrigger aria-label="Sort trips" className="h-8 text-xs w-36 gap-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="nearest">🗓 Nearest date</SelectItem>
              <SelectItem value="furthest">🗓 Furthest date</SelectItem>
              <SelectItem value="longest">⬆ Longest trip</SelectItem>
              <SelectItem value="shortest">⬇ Shortest trip</SelectItem>
            </SelectContent>
          </Select>

          {/* Clear all */}
          {hasActiveFilter && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={resetFilters}
              className="gap-1 px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <X className="w-3 h-3" /> Reset
            </Button>
          )}

          <span className="ml-auto text-xs text-muted-foreground whitespace-nowrap shrink-0">
            {result.length} trip{result.length !== 1 ? 's' : ''}
            {hasActiveFilter && tripSort !== 'nearest' && (
              <span className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium"
                style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 9%, transparent)', color: ACCENT }}>
                {SORT_LABELS[tripSort]}
              </span>
            )}
          </span>
        </div>

        {/* Loading */}
        {openTripsLoading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {[...Array(6)].map((_, i) => (
              <div key={i} className="rounded-xl border p-4 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Skeleton className="h-4 w-32" /><Skeleton className="h-4 w-12 rounded-full" />
                </div>
                <Skeleton className="h-3 w-20" /><Skeleton className="h-3 w-28" /><Skeleton className="h-3 w-24" />
              </div>
            ))}
          </div>
        ) : result.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center text-muted-foreground gap-2">
            <Search className="w-8 h-8 opacity-30" />
            <p className="text-sm">{hasActiveFilter ? 'No trips match your filters.' : 'No open trips available.'}</p>
            {hasActiveFilter && (
              <Button type="button" variant="link" size="sm" onClick={resetFilters} className="h-auto p-0 text-xs underline">Clear filters</Button>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {paged.map(t => {
                const selected = openTripId === t.id
                const isFull   = t.status === 'full'
                const nights   = Math.round((new Date(t.endDate).getTime() - new Date(t.startDate).getTime()) / 86400000)
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => !isFull && setOTId(t.id)}
                    disabled={isFull}
                    className={cn(
                      'w-full text-left rounded-xl border transition-all duration-150',
                      isFull ? 'border-border bg-muted/20 opacity-50 cursor-not-allowed'
                        : selected ? 'shadow-sm'
                        : 'border-border bg-card hover:border-foreground/20 hover:shadow-sm'
                    )}
                    style={!isFull && selected ? { borderColor: ACCENT, backgroundColor: 'color-mix(in srgb, var(--primary) 2%, transparent)' } : {}}
                  >
                    <div className="flex items-start justify-between px-3.5 pt-3 pb-1.5 gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        {selected && !isFull && (
                          <div className="w-4 h-4 rounded-full flex items-center justify-center shrink-0 mt-0.5" style={{ backgroundColor: ACCENT }}>
                            <Check className="w-2.5 h-2.5 text-primary-foreground" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <span className="font-semibold text-sm leading-tight line-clamp-2">{t.title}</span>
                          <div className="mt-1">{statusBadge(t)}</div>
                        </div>
                      </div>
                      {isFull ? (
                        <StatusBadge tone="destructive" size="sm" className="px-2 font-semibold">Sold Out</StatusBadge>
                      ) : (
                        <span className="text-[10px] font-medium bg-muted text-muted-foreground rounded-full px-2 py-0.5 shrink-0 whitespace-nowrap">
                          {t.spotsAvailable}/{t.maxCapacity} cabin(s)
                        </span>
                      )}
                    </div>
                    <div className="px-3.5 pb-3 text-xs text-muted-foreground space-y-0.5 border-t border-border/50 pt-1.5 mt-0.5">
                      <div className="flex items-center gap-1.5">
                        <Ship className="w-3 h-3 shrink-0 opacity-50" />
                        <span className="truncate">{t.yacht.name}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <CalendarIcon className="w-3 h-3 shrink-0 opacity-50" />
                        <span>{formatDate(t.startDate)} → {formatDate(t.endDate)}</span>
                        <span className="text-[10px] bg-muted rounded px-1 py-px shrink-0">{nights + 1}D</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Map className="w-3 h-3 shrink-0 opacity-50" />
                        <span className="truncate">{t.destination}</span>
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-1">
                <span className="text-xs text-muted-foreground">
                  {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, result.length)} of {result.length}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setTripPage(p => Math.max(1, p - 1))}
                    disabled={safePage === 1}
                    className="h-7 gap-1 px-2.5 text-xs"
                  >
                    <ChevronLeft className="w-3 h-3" /> Prev
                  </Button>
                  <span className="px-2 text-xs text-muted-foreground">{safePage} / {totalPages}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setTripPage(p => Math.min(totalPages, p + 1))}
                    disabled={safePage === totalPages}
                    className="h-7 gap-1 px-2.5 text-xs"
                  >
                    Next <ChevronRight className="w-3 h-3" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    )
  }

  /* ════════════════════════════════════════════
     STEP 2 — GUESTS & CABINS (drag-and-drop)
  ════════════════════════════════════════════ */
  const step2 = () => {
    const unassigned = guests.filter(g => !g.cabinId)
    const hasLead = guests.some(g => g.isLead)

    const dndStart = (e: React.DragEvent, customerId: string) => {
      e.dataTransfer.setData('guestId', customerId)
      setDragGuest(customerId); setDropError(null)
    }
    const dndEnd = () => { setDragGuest(null); setDropTarget(null) }

    const dndDrop = (e: React.DragEvent, targetId: string | 'unassigned') => {
      e.preventDefault()
      const gId = e.dataTransfer.getData('guestId') || dragGuest
      if (!gId) return
      setDragGuest(null); setDropTarget(null)
      if (targetId === 'unassigned') { updateGuest(gId, { cabinId: '' }); return }
      const cabin   = cabins.find(c => c.id === targetId)
      const already = guests.find(g => g.customerId === gId)?.cabinId === targetId
      const extOccDrop = existingCabinOccupancy[targetId] ?? 0
      const myOccDrop  = cabinOccupancy[targetId] ?? 0
      const adjustedExtOccDrop = completeBookingId
        ? Math.max(0, extOccDrop - (originalHoldCabins[targetId] ?? 0))
        : extOccDrop
      if (!already && adjustedExtOccDrop > 0 && !sharingCabin) {
        setDropError(`${cabin?.name} is already reserved by ${cabinSalesperson[targetId] || 'another booking'}`)
        return
      }
      const droppingGuest = guests.find(g => g.customerId === gId)
      const effectiveCapDrop = (cabin?.capacity ?? 0) + (cabin ? (cabinExtraBeds[cabin.id] ?? 0) : 0)
      // Infants don't count toward capacity — skip the full check for them
      if (!already && !droppingGuest?.isInfant && (myOccDrop + adjustedExtOccDrop) >= effectiveCapDrop) {
        setDropError(`${cabin?.name} is full (capacity ${effectiveCapDrop})`)
        return
      }
      // Infant/Child cannot be in a cabin without at least one adult
      if (droppingGuest?.isChild && !already) {
        const hasAdultInCabin = guests.some(g => g.cabinId === targetId && !g.isChild)
        if (!hasAdultInCabin) {
          setDropError(droppingGuest.isInfant
            ? `Infants must be accompanied by an adult in the same cabin`
            : `Children must be accompanied by an adult in the same cabin`)
          return
        }
      }
      updateGuest(gId, { cabinId: targetId })
    }

    // called as a function, not a component — avoids React unmount on parent re-render
    const pill = (g: SelectedGuest, inCabin?: boolean) => (
      <div
        key={g.customerId}
        draggable
        onDragStart={e => dndStart(e, g.customerId)}
        onDragEnd={dndEnd}
        className={cn(
          'flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-grab active:cursor-grabbing select-none',
          dragGuest === g.customerId ? 'opacity-40' : 'opacity-100',
          g.isLead ? 'border-primary bg-primary/10 text-foreground' : 'bg-muted/60 border-border',
        )}
      >
        {g.isLead && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: ACCENT }} />}
        {g.isInfant && <span className="text-[9px] font-bold text-destructive shrink-0 bg-destructive/10 px-1 rounded">Infant</span>}
        {g.isChild && !g.isInfant && <span className="text-[9px] font-bold text-info shrink-0 bg-info/10 px-1 rounded">Child</span>}
        {g.isPlaceholder && <span className="text-[9px] font-bold text-warning shrink-0 bg-warning/10 px-1 rounded">TBD</span>}
        <span className="truncate max-w-24">{g.isPlaceholder ? 'Pending guest' : g.name}</span>
        <button type="button" onClick={e => { e.stopPropagation(); removeGuest(g.customerId) }}
          aria-label={`Remove ${g.isPlaceholder ? 'pending guest' : g.name}`}
          className="ml-0.5 text-muted-foreground hover:text-destructive shrink-0">
          <X className="w-2.5 h-2.5" />
        </button>
      </div>
    )

    return (
      <div className="space-y-4">
        {/* On Hold checkbox — hidden in complete-booking mode */}
        {completeBookingId || complimentary ? null : <label className={cn(
          'flex items-center gap-3 rounded-lg border px-3 py-2.5 cursor-pointer select-none transition-colors',
          isOnHold ? 'border-warning/30 bg-warning/10' : 'border-border hover:bg-muted/30',
        )}>
          <input
            type="checkbox"
            checked={isOnHold}
            onChange={e => {
              setIsOnHold(e.target.checked)
              if (!e.target.checked) {
                setHoldCustomerId(null); setHoldGuestName(''); setHoldGuestPhone(''); setHoldSearch(''); setHoldIsNew(false); setHoldCabinId(null); setHoldUntil('')
              }
            }}
            className="h-4 w-4 rounded border-border accent-warning cursor-pointer"
          />
          <div>
            <span className="text-sm font-medium text-foreground">On Hold</span>
            <span className="text-[11px] text-muted-foreground ml-2">Save without pricing, continue later</span>
          </div>
        </label>}

        {/* On Hold simplified form */}
        {isOnHold && (
          <div className="rounded-xl border border-warning/30 bg-warning/5 overflow-hidden">
            {/* selected customer pill */}
            {holdCustomerId && !holdIsNew && (
              <div className="flex items-center justify-between px-4 py-3 bg-card border-b border-warning/30">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="h-8 w-8 rounded-full bg-warning/15 flex items-center justify-center shrink-0">
                    <span className="text-xs font-semibold text-warning">{holdGuestName.charAt(0).toUpperCase()}</span>
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{holdGuestName}</p>
                    {holdGuestPhone && <p className="text-xs text-muted-foreground">{holdGuestPhone}</p>}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => { setHoldCustomerId(null); setHoldGuestName(''); setHoldGuestPhone(''); setHoldSearch('') }}
                  aria-label="Clear selected guest"
                  className="ml-3 size-7 rounded-full flex items-center justify-center text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors shrink-0 text-xs"
                >✕</button>
              </div>
            )}

            {/* search input */}
            {!holdCustomerId && !holdIsNew && (
              <div className="px-4 pt-3 pb-2">
                <div className="relative">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    className="pl-8 bg-card border-warning/30 focus-visible:ring-warning/50"
                    aria-label="Search guest to hold"
                    placeholder="Search by name or phone number…"
                    value={holdSearch}
                    onChange={e => setHoldSearch(e.target.value)}
                    autoFocus
                  />
                </div>
              </div>
            )}

            {/* inline results list */}
            {!holdCustomerId && !holdIsNew && (() => {
              const q = holdSearch.toLowerCase()
              const matches = customers.filter(c =>
                c.name.toLowerCase().includes(q) ||
                (c.phone ?? '').includes(holdSearch)
              )
              return (
                <div className="border-t border-warning/30 flex flex-col">
                  <div className="overflow-y-auto max-h-52 divide-y divide-warning/20">
                    {matches.map(c => (
                      <button key={c.id}
                        type="button"
                        onMouseDown={e => {
                          e.preventDefault()
                          setHoldCustomerId(c.id)
                          setHoldGuestName(c.name)
                          setHoldGuestPhone(c.phone ?? '')
                          setHoldSearch('')
                        }}
                        className="w-full text-left px-4 py-2.5 text-sm hover:bg-warning/10 transition-colors flex items-center justify-between gap-2 group">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="h-7 w-7 rounded-full bg-muted flex items-center justify-center shrink-0 text-[11px] font-semibold text-muted-foreground group-hover:bg-warning/15 group-hover:text-warning transition-colors">
                            {c.name.charAt(0).toUpperCase()}
                          </div>
                          <span className="truncate font-medium">{c.name}</span>
                        </div>
                        {c.phone && <span className="text-muted-foreground text-xs shrink-0">{c.phone}</span>}
                      </button>
                    ))}
                    {matches.length === 0 && holdSearch && (
                      <div className="px-4 py-2.5 text-sm text-muted-foreground">Guest not found</div>
                    )}
                  </div>
                  <button
                    type="button"
                    onMouseDown={e => { e.preventDefault(); setHoldIsNew(true); setHoldGuestName(holdSearch); setHoldSearch('') }}
                    className="w-full text-left px-4 py-2.5 text-sm font-medium text-primary hover:bg-warning/10 transition-colors flex items-center gap-2 border-t border-warning/30 shrink-0">
                    <span className="h-5 w-5 rounded-full border-2 border-primary flex items-center justify-center text-[11px] leading-none shrink-0">+</span>
                    Add new guest
                  </button>
                </div>
              )
            })()}

            {/* new guest mini-form */}
            {holdIsNew && (() => {
              const q = holdGuestPhone.trim().toLowerCase()
              const dupMatch = q
                ? customers.find(c =>
                    (c.phone && c.phone.replace(/\s/g, '') === holdGuestPhone.replace(/\s/g, '')) ||
                    (c.email && c.email.toLowerCase() === q)
                  )
                : null
              return (
                <div className="p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-warning uppercase tracking-wide">New Guest</p>
                    <Button type="button" variant="ghost" size="sm"
                      onClick={() => { setHoldIsNew(false); setHoldGuestName(''); setHoldGuestPhone('') }}
                      className="h-7 -mr-2 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground">
                      ← Search guest
                    </Button>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bw-hold-name" className="text-xs text-muted-foreground">Name <span className="text-destructive">*</span></Label>
                    <Input
                      id="bw-hold-name"
                      className="bg-card border-warning/30 focus-visible:ring-warning/50"
                      placeholder="Full name…"
                      value={holdGuestName}
                      onChange={e => setHoldGuestName(e.target.value)}
                      autoFocus
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bw-hold-phone" className="text-xs text-muted-foreground">Phone / Email</Label>
                    <Input
                      id="bw-hold-phone"
                      className={cn('bg-card border-warning/30 focus-visible:ring-warning/50', dupMatch && 'border-warning')}
                      placeholder="0812345678 or email@..."
                      value={holdGuestPhone}
                      onChange={e => setHoldGuestPhone(e.target.value)}
                    />
                    {dupMatch && (
                      <div className="flex items-center justify-between rounded-md bg-warning/10 border border-warning/30 px-3 py-2 gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-warning">Already registered as <span className="font-bold">{dupMatch.name}</span></p>
                          <p className="text-[11px] text-warning mt-0.5">Select this guest or use a different name</p>
                        </div>
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          onMouseDown={e => {
                            e.preventDefault()
                            setHoldCustomerId(dupMatch.id)
                            setHoldGuestName(dupMatch.name)
                            setHoldGuestPhone(dupMatch.phone ?? '')
                            setHoldIsNew(false)
                          }}
                          className="h-auto p-0 text-xs font-semibold text-warning hover:text-warning/80 shrink-0 underline underline-offset-2">
                          Select
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )
            })()}
          </div>
        )}

        {/* Hold deadline + due dates */}
        {isOnHold && (
          <div className="rounded-xl border border-warning/30 bg-warning/5 px-4 py-3 space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="bw-hold-until" className="text-xs font-semibold text-warning uppercase tracking-wide flex items-center gap-1.5">
                Hold Until <span className="text-destructive">*</span>
              </Label>
              <Input
                id="bw-hold-until"
                type="datetime-local"
                className="bg-card border-warning/30 focus-visible:ring-warning/50"
                min={new Date().toISOString().slice(0, 16)}
                value={holdUntil}
                onChange={e => setHoldUntil(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">Booking will be automatically cancelled if this deadline is passed.</p>
            </div>
          </div>
        )}

        {/* Cabin picker for Open Trip on-hold */}
        {isOnHold && tripType === 'OPEN_TRIP' && cabins.length > 0 && (
          <div className="rounded-xl border border-warning/30 bg-warning/5 overflow-hidden">
            <div className="px-4 py-2.5 border-b border-warning/30 flex items-center justify-between">
              <p className="text-xs font-semibold text-warning uppercase tracking-wide">Select Cabin</p>
              {holdCabinId && (
                <span className="text-[11px] text-success font-medium">
                  ✓ {cabins.find(c => c.id === holdCabinId)?.name}
                </span>
              )}
            </div>
            <div className={cn('p-3 grid gap-2', cabins.length <= 3 ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3')}>
              {cabins.map(c => {
                const extOcc  = existingCabinOccupancy[c.id] ?? 0
                const isOccupied = extOcc > 0
                const isSelected = holdCabinId === c.id
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={isOccupied}
                    onClick={() => setHoldCabinId(isSelected ? null : c.id)}
                    className={cn(
                      'rounded-xl border-2 p-3 text-left transition-all',
                      isOccupied
                        ? 'border-destructive/30 bg-destructive/5 opacity-60 cursor-not-allowed'
                        : isSelected
                          ? 'border-success bg-success/10 shadow-sm'
                          : 'border-border hover:border-success hover:bg-success/5 cursor-pointer',
                    )}
                  >
                    <p className="text-xs font-semibold truncate">{c.name}</p>
                    {c.deck && <p className="text-[10px] text-muted-foreground">{c.deck}</p>}
                    <p className={cn(
                      'text-[10px] font-semibold mt-1',
                      isOccupied ? 'text-destructive' : isSelected ? 'text-success' : 'text-muted-foreground',
                    )}>
                      {isOccupied ? 'Occupied' : isSelected ? '● On Hold' : 'Available'}
                    </p>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Normal guest search + cabin grid — hidden when on hold */}
        {!isOnHold && (<>
        <div className="space-y-1.5">
          <Label htmlFor="bw-guest-search">Add Guests <span className="text-destructive">*</span></Label>
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              id="bw-guest-search"
              className="pl-8"
              placeholder="Search customer by name or phone…"
              value={custSearch}
              onChange={e => setCSearch(e.target.value)}
              onFocus={() => setCustFocused(true)}
              onBlur={() => setCustFocused(false)}
            />
          </div>
          {(custSearch || custFocused) && (
            <div className="border rounded-lg bg-popover shadow-md z-10 relative flex flex-col">
              {filteredCusts.length === 0 && filteredLeads.length === 0 ? (
                <div className="px-3 py-2 text-sm text-muted-foreground">
                  {custSearch && customers.some(c => c.name.toLowerCase().includes(custSearch.toLowerCase()) && bookedCustomerIds.includes(c.id))
                    ? '⚠ Already booked on this trip'
                    : custSearch ? 'No guest or lead found' : 'All guests already added'}
                </div>
              ) : (
                <div className="overflow-y-auto max-h-48">
                  {filteredCusts.slice(0, 10).map(c => {
                    const cAge = getAgeYears(c.dateOfBirth)
                    const cIsInfant = cAge !== null && cAge < 4
                    const cIsChild  = !cIsInfant && (c.isChild === true || (cAge !== null && cAge < 12))
                    return (
                      <button key={c.id}
                        type="button"
                        onMouseDown={e => { e.preventDefault(); addGuest(c); setCustFocused(false) }}
                        className="w-full text-left px-3 py-2 text-sm hover:bg-accent transition-colors flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate">{c.name}</span>
                          {cIsInfant && <span className="text-[9px] font-bold text-destructive bg-destructive/10 border border-destructive/30 px-1 rounded shrink-0">Infant</span>}
                          {cIsChild  && <span className="text-[9px] font-bold text-info bg-info/10 border border-info/30 px-1 rounded shrink-0">Child</span>}
                        </span>
                        {c.phone && <span className="text-muted-foreground text-xs shrink-0">{c.phone}</span>}
                      </button>
                    )
                  })}
                  {filteredLeads.slice(0, 10).map(l => (
                    <button key={`lead-${l.id}`}
                      type="button"
                      onMouseDown={e => { e.preventDefault(); addLeadGuest(l); setCustFocused(false) }}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-accent transition-colors flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate">{l.name}</span>
                        <span className="text-[9px] font-bold text-warning bg-warning/10 border border-warning/30 px-1 rounded shrink-0">Lead</span>
                      </span>
                      {l.phone && <span className="text-muted-foreground text-xs shrink-0">{l.phone}</span>}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onMouseDown={e => { e.preventDefault(); setShowQuickAdd(true); setQuickFirstName(custSearch); setCSearch(''); setCustFocused(false) }}
                className="w-full text-left px-3 py-2.5 text-sm font-medium text-primary hover:bg-accent transition-colors flex items-center gap-2 border-t shrink-0">
                <Plus className="h-3.5 w-3.5" /> {custSearch ? `Add "${custSearch}" as new guest` : 'Add new guest'}
              </button>
            </div>
          )}

          {/* Add placeholder guest button */}
          {!showQuickAdd && (() => {
            const hasLead = guests.some(g => g.isLead)
            return (
              <div className="mt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!hasLead}
                  onMouseDown={e => { e.preventDefault(); addPlaceholderGuest() }}
                  className="h-7 gap-1.5 px-1 has-[>svg]:px-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  <Plus className="h-3 w-3" />
                  Add guest (name unknown)
                </Button>
                {!hasLead && (
                  <p className="text-[11px] text-muted-foreground px-1">Add a lead guest first</p>
                )}
              </div>
            )
          })()}

          {/* Inline quick-add form */}
          {showQuickAdd && (() => {
            const leadGuest     = guests.find(g => g.isLead)
            const leadCustomer  = customers.find(c => c.id === leadGuest?.customerId)
            const hasLead       = !!leadCustomer
            const ageYears       = getAgeYears(quickDob)
            const isInfantPreview = ageYears !== null && ageYears < 4
            const isChildPreview  = ageYears !== null && ageYears >= 4 && ageYears < 12
            return (
            <div className="border rounded-lg bg-muted/30 p-3 space-y-2">
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">New Guest</p>
                <Button type="button" variant="ghost" size="icon" aria-label="Close new guest form" className="size-7 -my-1.5 -mr-1.5 text-muted-foreground"
                  onClick={() => { setShowQuickAdd(false); setQuickIsChild(false); setQuickNationality(''); setQuickNatQuery('') }}><X className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <Label htmlFor="bw-quick-first-name" className="text-xs">First Name *</Label>
                  <Input id="bw-quick-first-name" className="h-8 mt-1" value={quickFirstName} onChange={e => setQuickFirstName(e.target.value)} placeholder="First name" />
                </div>
                <div>
                  <Label htmlFor="bw-quick-last-name" className="text-xs">Last Name</Label>
                  <Input id="bw-quick-last-name" className="h-8 mt-1" value={quickLastName} onChange={e => setQuickLastName(e.target.value)} placeholder="Last name" />
                </div>
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="bw-quick-dob" className="text-xs">Date of Birth <span className="text-muted-foreground font-normal">(optional)</span></Label>
                    {!quickDob && (
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" className="h-3 w-3 accent-primary"
                          checked={quickIsChild}
                          onChange={e => setQuickIsChild(e.target.checked)} />
                        <span className="text-[10px] text-muted-foreground">Is Child</span>
                      </label>
                    )}
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    <Input id="bw-quick-dob" type="date" className="h-8 flex-1" value={quickDob}
                      onChange={e => { setQuickDob(e.target.value); if (e.target.value) setQuickIsChild(false) }}
                      max={new Date().toISOString().split('T')[0]} />
                    {isInfantPreview && (
                      <span className="text-[10px] font-semibold bg-destructive/15 text-destructive px-2 py-0.5 rounded-full whitespace-nowrap">
                        Infant · {ageYears} yr
                      </span>
                    )}
                    {isChildPreview && (
                      <span className="text-[10px] font-semibold bg-info/15 text-info px-2 py-0.5 rounded-full whitespace-nowrap">
                        Child · {ageYears} yr
                      </span>
                    )}
                    {ageYears !== null && !isChildPreview && !isInfantPreview && (
                      <span className="text-[10px] text-muted-foreground whitespace-nowrap">{ageYears} yr</span>
                    )}
                    {!quickDob && quickIsChild && (
                      <span className="text-[10px] font-semibold bg-info/15 text-info px-2 py-0.5 rounded-full whitespace-nowrap">
                        Child
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <Label htmlFor="bw-quick-phone" className="text-xs">Phone</Label>
                  {hasLead && (
                    <label className="flex items-center gap-1 mt-0.5 mb-1 cursor-pointer">
                      <input type="checkbox" className="h-3 w-3 accent-primary" checked={quickPhoneSameAsLead}
                        onChange={e => { setQuickPhoneSameAsLead(e.target.checked); if (e.target.checked) setQuickPhone('') }} />
                      <span className="text-[10px] text-muted-foreground">Same as {leadCustomer?.name ?? 'lead'}</span>
                    </label>
                  )}
                  <Input id="bw-quick-phone" className="h-8" value={quickPhoneSameAsLead ? (leadCustomer?.phone ?? '') : quickPhone}
                    onChange={e => { if (!quickPhoneSameAsLead) setQuickPhone(e.target.value) }}
                    disabled={quickPhoneSameAsLead} placeholder="+62 812…" />
                </div>
                <div>
                  <Label htmlFor="bw-quick-email" className="text-xs">Email</Label>
                  {hasLead && (
                    <label className="flex items-center gap-1 mt-0.5 mb-1 cursor-pointer">
                      <input type="checkbox" className="h-3 w-3 accent-primary" checked={quickEmailSameAsLead}
                        onChange={e => { setQuickEmailSameAsLead(e.target.checked); if (e.target.checked) setQuickEmail('') }} />
                      <span className="text-[10px] text-muted-foreground">Same as {leadCustomer?.name ?? 'lead'}</span>
                    </label>
                  )}
                  <Input id="bw-quick-email" className="h-8" value={quickEmailSameAsLead ? (leadCustomer?.email ?? '') : quickEmail}
                    onChange={e => { if (!quickEmailSameAsLead) setQuickEmail(e.target.value) }}
                    disabled={quickEmailSameAsLead} placeholder="email@..." />
                </div>
                <div className="sm:col-span-2">
                  <Label id="bw-quick-nationality-label" htmlFor="bw-quick-nationality" className="text-xs">Nationality</Label>
                  <Popover open={quickNatOpen} onOpenChange={v => { setQuickNatOpen(v); if (!v) setQuickNatQuery('') }}>
                    <PopoverTrigger asChild>
                      <Button type="button" id="bw-quick-nationality" aria-labelledby="bw-quick-nationality-label bw-quick-nationality"
                        aria-haspopup="listbox" aria-expanded={quickNatOpen}
                        variant="outline" className="h-8 w-full justify-between font-normal px-3 mt-1">
                        <span className={quickNationality ? '' : 'text-muted-foreground'}>
                          {quickNationality || 'Select nationality'}
                        </span>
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
                            value={quickNatQuery}
                            onChange={e => setQuickNatQuery(e.target.value)}
                          />
                        </div>
                        <div
                          className="overflow-y-scroll p-1 overscroll-contain"
                          style={{ maxHeight: 200 }}
                          onWheel={e => e.stopPropagation()}
                        >
                          {(quickNatQuery.trim()
                            ? NATIONALITIES.filter(n => n.toLowerCase().includes(quickNatQuery.toLowerCase()))
                            : NATIONALITIES
                          ).map(n => (
                            <button key={n} type="button"
                              onClick={() => { setQuickNationality(n === quickNationality ? '' : n); setQuickNatOpen(false); setQuickNatQuery('') }}
                              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent text-left"
                            >
                              <Check className={`h-3.5 w-3.5 shrink-0 ${quickNationality === n ? 'opacity-100' : 'opacity-0'}`} />
                              {n}
                            </button>
                          ))}
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>
              </div>
              <div className="flex items-center justify-between pt-1">
                {hasLead && ageYears !== null && !isChildPreview ? (
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" className="h-3 w-3 accent-primary" checked={quickSetAsLead}
                      onChange={e => setQuickSetAsLead(e.target.checked)} />
                    <span className="text-[10px] text-muted-foreground">Set as group lead</span>
                  </label>
                ) : <span />}
                <div className="flex gap-2">
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => setShowQuickAdd(false)}>Cancel</Button>
                <Button type="button" size="sm" className="h-7 gap-1 text-xs" loading={quickSaving} disabled={!quickFirstName.trim()} onClick={createAndAddGuest}>
                  {!quickSaving && <Plus className="h-3 w-3" />}
                  Add Guest
                </Button>
                </div>
              </div>
            </div>
            )
          })()}
        </div>

        {/* Lead Guest selector — booking level */}
        {guests.length > 0 && (
          <div className="flex items-center gap-3 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2">
            <Crown className="h-4 w-4 text-primary shrink-0" />
            <Label htmlFor="bw-lead-guest" className="text-sm shrink-0">Lead Guest</Label>
            <Select
              value={guests.find(g => g.isLead)?.customerId ?? ''}
              onValueChange={id => setLead(id)}
            >
              <SelectTrigger id="bw-lead-guest" className="h-8 text-sm flex-1 border-primary/30 bg-background">
                <SelectValue placeholder="Select lead guest…" />
              </SelectTrigger>
              <SelectContent>
                {guests.filter(g => !g.isChild && !g.isPlaceholder).map(g => (
                  <SelectItem key={g.customerId} value={g.customerId}>{g.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {dropError && (
          <p className="text-xs text-destructive bg-destructive/8 rounded-lg px-3 py-2 border border-destructive/20">{dropError}</p>
        )}

        <div className="flex flex-col sm:flex-row gap-3" style={{ minHeight: 200 }}>
          {/* Unassigned pool */}
          <div
            onDragOver={e => { e.preventDefault(); setDropTarget('unassigned') }}
            onDragLeave={() => setDropTarget(null)}
            onDrop={e => dndDrop(e, 'unassigned')}
            className={cn(
              'w-full sm:w-44 shrink-0 rounded-xl border-2 border-dashed p-3 flex flex-col gap-1.5 transition-colors',
              dropTarget === 'unassigned' ? 'border-primary bg-primary/5' : 'border-muted-foreground/25',
            )}
          >
            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide mb-0.5">
              Guests ({guests.length})
            </p>
            <p className="text-[10px] text-muted-foreground">
              {tripType === 'OPEN_TRIP' ? 'Cabin required ↓' : 'Drag to cabin (optional) →'}
            </p>
            <div className="flex flex-col gap-1 mt-1">
              {unassigned.map(g => pill(g))}
            </div>
            {guests.length > 0 && unassigned.length === 0 && (
              <p className="text-[10px] text-muted-foreground italic mt-1">All assigned ✓</p>
            )}
            <button
              type="button"
              disabled={!hasLead}
              onClick={() => addPlaceholderGuest()}
              title="Add a pax without assigning a cabin"
              className="mt-1.5 text-[10px] font-medium text-muted-foreground hover:text-foreground flex items-center gap-1 px-1.5 py-0.5 rounded border border-dashed border-border hover:border-muted-foreground/40 transition-colors disabled:opacity-50 self-start"
            >
              <Plus className="w-2.5 h-2.5" /> Add Pax
            </button>
          </div>

          {/* Cabin grid */}
          <div className="flex-1 min-w-0">
            {cabins.length === 0 ? (
              <div className="h-full border-2 border-dashed rounded-xl flex items-center justify-center text-sm text-muted-foreground">
                No cabins for this yacht
              </div>
            ) : (
              (() => {
                const activeYachtId = tripType === 'OPEN_TRIP'
                  ? openTrips.find(t => t.id === openTripId)?.yachtId
                  : yachtId
                const activeYacht = yachts.find(y => y.id === activeYachtId)
                const extraBedTierPrice = (() => {
                  if (!activeYacht?.extraBedTiers?.length) return 0
                  if (tripType === 'OPEN_TRIP') {
                    const t = activeYacht.extraBedTiers.find(t => t.nights === tripNights)
                    return t?.price ?? 0
                  }
                  if (startDate && endDate) {
                    const nights = Math.max(1, Math.ceil((new Date(endDate).getTime() - new Date(startDate).getTime()) / 86400000) - 1)
                    const t = activeYacht.extraBedTiers.find(t => t.nights === nights)
                      ?? activeYacht.extraBedTiers.reduce((a, b) => Math.abs(b.nights - nights) < Math.abs(a.nights - nights) ? b : a)
                    return t?.price ?? 0
                  }
                  return 0
                })()
                return (
              <div className={cn('grid gap-2', cabins.length <= 3 ? 'grid-cols-2 sm:grid-cols-3' : cabins.length <= 6 ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4')}>
                {cabins.map(c => {
                  const myOcc      = cabinOccupancy[c.id] ?? 0
                  const extOcc     = existingCabinOccupancy[c.id] ?? 0
                  // In complete-booking mode, subtract the on-hold booking's own cabin slots
                  // so they don't appear as "blocked by another booking"
                  const adjustedExtOcc = completeBookingId
                    ? Math.max(0, extOcc - (originalHoldCabins[c.id] ?? 0))
                    : extOcc
                  const totalOcc   = myOcc + adjustedExtOcc
                  const effectiveCap = c.capacity + (cabinExtraBeds[c.id] ?? 0)

                  // For open trips: external booking blocks the whole cabin unless sharing cabin is enabled
                  const isBlockedByOther = tripType === 'OPEN_TRIP' && adjustedExtOcc > 0 && (!sharingCabin || totalOcc >= effectiveCap)
                  const isFull = isBlockedByOther || totalOcc >= effectiveCap
                  const isOver      = dropTarget === c.id
                  const cabinGuests = guests.filter(g => g.cabinId === c.id)
                  const infantsInCabin = cabinGuests.filter(g => g.isInfant).length
                  const available   = Math.max(0, effectiveCap - totalOcc)
                  // dragging guest — determine if it's an infant so we can allow drop on full cabins
                  const draggingIsInfant = !!dragGuest && !!guests.find(g => g.customerId === dragGuest)?.isInfant

                  return (
                    <div
                      key={c.id}
                      onDragOver={e => {
                        const isAlready = guests.find(g => g.customerId === dragGuest)?.cabinId === c.id
                        if (!isBlockedByOther && (!isFull || draggingIsInfant || isAlready)) {
                          e.preventDefault(); setDropTarget(c.id)
                        }
                      }}
                      onDragLeave={e => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropTarget(null)
                      }}
                      onDrop={e => dndDrop(e, c.id)}
                      className={cn(
                        'rounded-xl border-2 p-3 transition-all min-h-28',
                        isBlockedByOther
                          ? 'border-destructive/30 bg-destructive/5 opacity-75 cursor-not-allowed'
                          : isOver && (draggingIsInfant || !isFull)
                          ? 'border-primary bg-primary/8 shadow-md scale-[1.01]'
                          : isFull
                          ? 'border-warning/30 bg-warning/5'
                          : 'border-border hover:border-muted-foreground/40',
                      )}
                    >
                      <div className="flex items-start justify-between mb-1">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold truncate">{c.name}</p>
                          {c.deck && <p className="text-[10px] text-muted-foreground">{c.deck}</p>}
                          {c.bedType && <p className="text-[10px] text-muted-foreground">{c.bedType}</p>}
                        </div>
                        <div className="flex items-center gap-1 shrink-0 ml-1">
                          {isFull && !isBlockedByOther && infantsInCabin > 0 && (
                            <span className="text-[10px] font-bold rounded-full px-1.5 py-0.5 text-destructive bg-destructive/10 border border-destructive/30">
                              +{infantsInCabin} 👶
                            </span>
                          )}
                          <span className={cn(
                            'text-[10px] font-bold rounded-full px-1.5 py-0.5',
                            isBlockedByOther ? 'text-destructive bg-destructive/15'
                            : isFull         ? 'text-warning bg-warning/15'
                            :                  'text-muted-foreground bg-muted',
                          )}>
                            {isBlockedByOther ? 'Full' : isFull ? 'Full' : sharingCabin && adjustedExtOcc > 0 ? `${available} left (shared)` : `${available} left`}
                          </span>
                        </div>
                      </div>
                      {(() => {
                        if (tripType === 'OPEN_TRIP' && tripNights > 0) {
                          const tier = c.pricingTiers?.find(t => t.nights === tripNights && t.destinationId === selectedOT?.destinationId)
                            ?? c.pricingTiers?.find(t => t.nights === tripNights && !t.destinationId)
                          const display = tier ? tier.price : (c.price > 0 ? c.price * tripNights : 0)
                          if (!display) return null
                          return (
                            <p className="text-[10px] font-semibold" style={{ color: ACCENT }}>
                              {formatMoney(display, { currency: 'USD', decimals: 0 })} ({tripNights + 1}D{tier ? '' : ' est.'})
                            </p>
                          )
                        }
                        return c.price > 0
                          ? <p className="text-[10px] font-semibold" style={{ color: ACCENT }}>{formatMoney(c.price, { currency: 'USD', decimals: 0 })}/night</p>
                          : null
                      })()}
                      {/* occupancy bar */}
                      <div className="w-full h-1 rounded-full bg-muted my-1.5 overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: isBlockedByOther ? '100%' : `${Math.min(100, (totalOcc / effectiveCap) * 100)}%`,
                            backgroundColor: isBlockedByOther ? 'var(--destructive)' : isFull ? 'var(--warning)' : ACCENT,
                          }}
                        />
                      </div>
                      <div className="flex flex-wrap gap-1 mt-1 items-center">
                        {isBlockedByOther && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-destructive/15 text-destructive font-medium">
                            Reserved by {cabinSalesperson[c.id] || 'another booking'}
                          </span>
                        )}
                        {!isBlockedByOther && cabinGuests.map(g => pill(g, true))}
                        {!isFull && !isBlockedByOther && cabinGuests.length === 0 && (
                          hasLead ? (
                            <button
                              type="button"
                              onClick={e => { e.stopPropagation(); addPaxToCabin(c.id, 1) }}
                              className="text-[10px] font-medium text-muted-foreground hover:text-foreground flex items-center gap-1 px-1.5 py-0.5 rounded border border-dashed border-border hover:border-muted-foreground/40 transition-colors disabled:opacity-50"
                            >
                              <Plus className="w-2.5 h-2.5" /> Book cabin
                            </button>
                          ) : (
                            <span className="text-[10px] text-muted-foreground/60 italic">drop here</span>
                          )
                        )}
                        {!isFull && !isBlockedByOther && cabinGuests.length > 0 && hasLead && (
                          <button
                            type="button"
                            onClick={e => { e.stopPropagation(); addPaxToCabin(c.id, 1) }}
                            title="Add another pax to this cabin"
                            className="text-[10px] font-medium text-muted-foreground hover:text-foreground flex items-center gap-1 px-1.5 py-0.5 rounded border border-dashed border-border hover:border-muted-foreground/40 transition-colors disabled:opacity-50"
                          >
                            <Plus className="w-2.5 h-2.5" /> Pax
                          </button>
                        )}
                        {isFull && !isBlockedByOther && cabinGuests.length === 0 && (
                          <span className="text-[10px] text-muted-foreground/60 italic">infant only</span>
                        )}
                      </div>
                      {!isBlockedByOther && myOcc > effectiveCap && (
                        <p className="text-[10px] text-destructive font-medium mt-1">
                          ⚠ Over capacity — {myOcc - effectiveCap} guest(s) need to be moved
                        </p>
                      )}
                      {/* Extra beds stepper — only when cabin has guests and extraBeds available */}
                      {!isBlockedByOther && cabinGuests.length > 0 && c.extraBeds > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-1 mt-2 pt-2 border-t border-dashed border-border">
                          <div>
                            <span className="text-[10px] text-muted-foreground font-medium">Extra bed</span>
                            {extraBedTierPrice > 0 && (
                              <span className="text-[10px] ml-1" style={{ color: ACCENT }}>(+{formatMoney(extraBedTierPrice, { currency: 'USD', decimals: 0 })}/bed)</span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation()
                                const newVal = Math.max(0, (cabinExtraBeds[c.id] ?? 0) - 1)
                                setCabinExtraBeds(prev => ({ ...prev, [c.id]: newVal }))
                                // evict last non-lead guest if cabin is now over capacity
                                const newCap = c.capacity + newVal
                                setGuests(prev => {
                                  const inCabin = prev.filter(g => g.cabinId === c.id)
                                  if (inCabin.length <= newCap) return prev
                                  // remove last non-lead guest from cabin
                                  let evicted = false
                                  return [...prev].reverse().map(g => {
                                    if (!evicted && g.cabinId === c.id && !g.isLead) { evicted = true; return { ...g, cabinId: '' } }
                                    return g
                                  }).reverse()
                                })
                              }}
                              aria-label={`Remove extra bed from ${c.name}`}
                              className="size-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:bg-muted text-xs font-bold leading-none"
                            >−</button>
                            <span className="text-[11px] font-semibold w-4 text-center">{cabinExtraBeds[c.id] ?? 0}</span>
                            <button
                              type="button"
                              onClick={e => { e.stopPropagation(); setCabinExtraBeds(prev => ({ ...prev, [c.id]: Math.min(c.extraBeds, (prev[c.id] ?? 0) + 1) })) }}
                              aria-label={`Add extra bed to ${c.name}`}
                              className="size-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:bg-muted text-xs font-bold leading-none"
                            >+</button>
                            <span className="text-[10px] text-muted-foreground">/ {c.extraBeds}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
                )
              })()
            )}
          </div>
        </div>

        </>)}

        {tripType === 'PRIVATE_CHARTER' && yachts.find(y => y.id === yachtId)?.canDiving && (
          <>
            <Separator />
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="bw-diving">Diving</Label>
                <p className="text-xs text-muted-foreground">Guests will be participating in diving activities</p>
              </div>
              <Switch id="bw-diving" checked={hasDiving} onCheckedChange={setHasDiving} />
            </div>
          </>
        )}
        {tripType === 'PRIVATE_CHARTER' && yachts.find(y => y.id === yachtId)?.canSurfing && (
          <>
            <Separator />
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="bw-surfing">Surfing</Label>
                <p className="text-xs text-muted-foreground">Guests will be participating in surfing activities</p>
              </div>
              <Switch id="bw-surfing" checked={hasSurfing} onCheckedChange={setHasSurfing} />
            </div>
          </>
        )}
        <>
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <Label htmlFor="bw-photo-package">Photo &amp; Video Package</Label>
              <p className="text-xs text-muted-foreground">Trip photography &amp; videography included</p>
            </div>
            <Switch id="bw-photo-package" checked={hasPhotoPackage} onCheckedChange={setHasPhotoPackage} />
          </div>
        </>
      </div>
    )
  }

  /* ════════════════════════════════════════════
     STEP 3 — CONFIRM (complimentary: no pricing/payment)
  ════════════════════════════════════════════ */
  const stepComplimentary = () => {
    const isOT     = tripType === 'OPEN_TRIP'
    const vessel   = isOT ? selectedOT?.yacht.name : selectedYacht?.name
    const from     = isOT ? selectedOT?.startDate : startDate
    const to       = isOT ? selectedOT?.endDate   : endDate
    const dest     = isOT ? selectedOT?.destination : destination
    const named    = guests.filter(g => !g.isPlaceholder)
    const leadName = guests.find(g => g.isLead)?.name
    const cabinNames = [...new Set(guests.map(g => g.cabinId).filter(Boolean))]
      .map(id => cabins.find(c => c.id === id)?.name ?? '—')
    const rows: [string, string | undefined][] = [
      ['Trip',        isOT ? selectedOT?.title : 'Private Charter'],
      ['Vessel',      vessel],
      ['Dates',       from && to ? `${formatDate(from)} – ${formatDate(to)}` : undefined],
      ['Destination', dest || undefined],
      ['Lead guest',  leadName],
      ['Pax',         `${guests.length}${guests.length > named.length ? ` (${guests.length - named.length} TBA)` : ''}`],
      ['Cabins',      cabinNames.length ? cabinNames.join(', ') : undefined],
    ]
    return (
      <div className="space-y-4 max-w-xl mx-auto">
        {!collaboration && (
          <div className="flex items-start gap-3 rounded-lg border border-success/30 bg-success/10 px-3 py-2.5">
            <Gift className="w-4 h-4 text-success mt-0.5 shrink-0" />
            <div className="text-sm">
              <p className="font-medium text-foreground">Complimentary booking — no payment</p>
              <p className="text-xs text-muted-foreground">Saved as Confirmed with a total of {formatMoney(0, { currency: 'USD' })}. No invoice, deposit or due dates.</p>
            </div>
          </div>
        )}

        <div className="rounded-lg border divide-y text-sm">
          {rows.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 px-3 py-2">
              <span className="text-muted-foreground">{k}</span>
              <span className="font-medium text-right">{v}</span>
            </div>
          ))}
        </div>

        {!collaboration && <div className="space-y-1.5">
          <Label htmlFor="bw-comp-pic" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">PIC (Sales) <span className="text-destructive">*</span></Label>
          <Select value={picId} onValueChange={setPicId}>
            <SelectTrigger id="bw-comp-pic" className="h-9 w-full text-sm"><SelectValue placeholder="Select sales PIC" /></SelectTrigger>
            <SelectContent>
              {salesUsers.length === 0
                ? <div className="px-2 py-1.5 text-xs text-muted-foreground">No sales users found</div>
                : salesUsers.map(u => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-[11px] text-muted-foreground">The booking is owned by this sales person; you stay recorded as the creator.</p>
        </div>}

        <div className="space-y-1.5">
          <Label htmlFor="bw-comp-reason" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">{collaboration ? 'Purpose' : 'Reason'} <span className="text-destructive">*</span></Label>
          <Textarea
            id="bw-comp-reason"
            rows={3}
            placeholder={collaboration ? 'e.g. Influencer collaboration with @name, content shoot for brand X' : "e.g. Owner's family trip, influencer collaboration, agent fam trip"}
            value={compReason}
            onChange={e => setCompReason(e.target.value)}
          />
        </div>

        {collaboration && (
          <BudgetStructureEditor
            currency={budgetCurrency}
            onCurrencyChange={setBudgetCurrency}
            rows={budgetRows}
            onRowsChange={setBudgetRows}
          />
        )}

        {collaboration && (
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Collaboration Contract</Label>
            <CollaborationContractsInput value={contractFiles} onChange={setContractFiles} onUploadingChange={setContractUploading} />
          </div>
        )}
      </div>
    )
  }

  /* ════════════════════════════════════════════
     STEP 3 — PRICING
  ════════════════════════════════════════════ */
  const step3 = () => {
    const b       = parseFloat(basePrice) || 0
    const da      = discountAmt
    const svc     = services.reduce((sum, x) => sum + (parseFloat(x.price) || 0) * (parseInt(x.qty) || 1), 0)

    // Extra bed cost (for breakdown display)
    const totalExtraBeds = Object.values(cabinExtraBeds).reduce((s, n) => s + n, 0)
    const extraBedCost = (() => {
      if (totalExtraBeds === 0) return 0
      const activeYachtId = tripType === 'OPEN_TRIP' ? openTrips.find(t => t.id === openTripId)?.yachtId : yachtId
      const ay = yachts.find(y => y.id === activeYachtId)
      if (!ay?.extraBedTiers?.length) return 0
      let nights = 0
      if (tripType === 'OPEN_TRIP') {
        const ot = openTrips.find(t => t.id === openTripId)
        nights = ot ? Math.max(1, Math.round((new Date(ot.endDate).getTime() - new Date(ot.startDate).getTime()) / 86400000)) : 0
      } else if (startDate && endDate) {
        nights = Math.max(1, Math.ceil((new Date(endDate).getTime() - new Date(startDate).getTime()) / 86400000) - 1)
      }
      const tier = ay.extraBedTiers.find(t => t.nights === nights)
        ?? ay.extraBedTiers.reduce((a, b) => Math.abs(b.nights - nights) < Math.abs(a.nights - nights) ? b : a)
      return totalExtraBeds * (tier?.price ?? 0)
    })()
    const va      = vatAmt
    const tot     = Math.max(0, b - da) + svc + va

    // Agent commission deduction — applied on base price only, not additional services/VAT
    const selectedAgent = source === 'AGENT' ? agents.find(a => a.id === agentId) : undefined
    const commPct  = getAgentCommissionPct(selectedAgent, tripType, useB2BCommission)
    const commAmt  = commPct > 0 ? Math.max(0, b - da) * commPct / 100 : 0
    const netTot   = tot - commAmt

    const toLocal = (usd: number) => usd * manualRate

    const localHint = (usd: number) =>
      currency === 'USD' ? null : (
        <p className="text-xs text-muted-foreground mt-1">
          ≈ {formatMoney(toLocal(usd), { currency })} {currency}
        </p>
      )

    return (
      <div className="space-y-4">

        {/* Currency selector — full width */}
        <div className="rounded-xl border px-4 py-3 space-y-2" style={{ borderColor: 'color-mix(in srgb, var(--primary) 25%, transparent)', backgroundColor: 'color-mix(in srgb, var(--primary) 2%, transparent)' }}>
          <div className="flex flex-wrap items-center gap-3">
            <div className="shrink-0 mr-1">
              <span className="text-sm font-medium text-muted-foreground">Invoice Currency</span>
              <p className="text-[10px] text-muted-foreground">All prices entered in USD</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(CURRENCIES) as CurrencyCode[]).map(c => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={currency === c}
                  onClick={() => {
                    const newRateFromUSD = c === 'USD' ? 1 : parseFloat((1 / CURRENCIES[c].rateToUSD).toFixed(c === 'IDR' ? 0 : 4))
                    setManualRate(newRateFromUSD)
                    setCurrency(c)
                  }}
                  className={cn(
                    'px-3 py-1 rounded-full text-xs font-semibold border transition-colors',
                    currency === c ? 'text-primary-foreground' : 'border-border text-muted-foreground hover:bg-muted'
                  )}
                  style={currency === c ? { backgroundColor: ACCENT, borderColor: ACCENT } : {}}
                >
                  {CURRENCIES[c].symbol} {c}
                </button>
              ))}
            </div>
          </div>
          {currency !== 'USD' && (
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">1 USD =</span>
              <Input
                type="number"
                aria-label={`Exchange rate: ${currency} per 1 USD`}
                min="0.000001"
                step={currency === 'IDR' ? 100 : 0.0001}
                value={manualRate}
                onChange={e => {
                  const r = parseFloat(e.target.value)
                  if (r > 0) setManualRate(r)
                }}
                className="h-7 w-28 px-2 py-0.5 text-xs md:text-xs text-center font-mono"
                style={{ borderColor: 'color-mix(in srgb, var(--primary) 38%, transparent)' }}
              />
              <span className="text-xs text-muted-foreground font-medium">{currency}</span>
            </div>
          )}
        </div>

        {/* 2-column body — stacks on small screens */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">

          {/* ── LEFT: Price inputs ── */}
          <div className="space-y-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Pricing</p>

            {/* Base Price */}
            <div className="space-y-1.5">
              <Label htmlFor="bw-base-price">Base Price <span className="text-destructive">*</span> <span className="text-muted-foreground font-normal">(USD)</span></Label>
              <div className="relative">
                <span className="absolute left-3 top-2.5 text-sm text-muted-foreground select-none">$</span>
                <Input
                  id="bw-base-price"
                  type="text"
                  inputMode="decimal"
                  className="pl-7"
                  value={
                    baseFocused || !basePrice
                      ? basePrice
                      : (parseFloat(basePrice) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })
                  }
                  onFocus={() => setBaseFocused(true)}
                  onBlur={() => setBaseFocused(false)}
                  onChange={e => setBase(e.target.value.replace(/,/g, '').replace(/[^0-9.]/g, ''))}
                />
              </div>
              {localHint(b)}
              {tripType === 'OPEN_TRIP' ? (
                <p className="text-xs text-muted-foreground">
                  {`Cabin price × ${tripNights + 1} day${tripNights + 1 !== 1 ? 's' : ''} per assigned cabin`}
                </p>
              ) : selectedYacht ? (() => {
                const defaultRate = selectedYacht.destinationPrices?.find(p => p.destinationId === destinationId)?.price ?? selectedYacht.dailyRate
                const overridden  = parseFloat(nightRateOverride) > 0
                const pcNights    = startDate && endDate
                  ? Math.max(1, Math.ceil((new Date(endDate).getTime() - new Date(startDate).getTime()) / 86400000))
                  : 0
                return (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <div className="relative">
                      <span className="absolute left-2 top-1/2 -translate-y-1/2 select-none">$</span>
                      <Input
                        aria-label="Price per night (this booking only)"
                        type="text"
                        inputMode="decimal"
                        className="h-7 w-28 pl-5 pr-2 py-0.5 text-xs md:text-xs font-mono"
                        placeholder={defaultRate.toLocaleString('en-US')}
                        value={nightRateFocused || !nightRateOverride
                          ? nightRateOverride
                          : (parseFloat(nightRateOverride) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}
                        onFocus={() => setNightRateFocused(true)}
                        onBlur={() => setNightRateFocused(false)}
                        onChange={e => setNightRateOverride(e.target.value.replace(/,/g, '').replace(/[^0-9.]/g, ''))}
                      />
                    </div>
                    <span>/night × {pcNights > 0 ? `${pcNights} night${pcNights !== 1 ? 's' : ''}` : 'trip duration'}</span>
                    {overridden ? (
                      <button
                        type="button"
                        className="underline underline-offset-2 hover:text-foreground"
                        onClick={() => setNightRateOverride('')}
                      >
                        Reset to {formatMoney(defaultRate, { currency: 'USD', decimals: 0 })}
                      </button>
                    ) : (
                      <span className="italic">(edit for this booking only)</span>
                    )}
                  </div>
                )
              })() : null}
            </div>

            {/* Voucher */}
            <div className="space-y-1.5">
              <Label htmlFor="bw-voucher">Voucher / Discount</Label>
              <Select
                value={voucherApplied?.id ?? '__none'}
                onValueChange={val => {
                  setVoucherError('')
                  if (val === '__none') { removeVoucher(); return }
                  const v = activeVouchers.find(x => x.id === val)
                  if (!v) return
                  const basePriceUSD = parseFloat(basePrice) || 0
                  if (v.minBooking != null && basePriceUSD < v.minBooking) {
                    setVoucherError(`Minimum booking ${formatMoney(v.minBooking, { currency: 'USD', decimals: 0 })} — current base is ${formatMoney(basePriceUSD, { currency: 'USD', decimals: 0 })}`)
                    return
                  }
                  if (v.maxUses != null && v.usedCount >= v.maxUses) {
                    setVoucherError('Voucher usage limit has been reached')
                    return
                  }
                  setVoucherApplied({ id: v.id, code: v.code, name: v.name, type: v.type, value: v.value })
                  if (v.type === 'PERCENTAGE') setDisc(String(v.value))
                  else setDisc('0')
                }}
              >
                <SelectTrigger id="bw-voucher">
                  <SelectValue placeholder="No voucher" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">No voucher</SelectItem>
                  {activeVouchers.map(v => (
                    <SelectItem
                      key={v.id}
                      value={v.id}
                      disabled={v.maxUses != null && v.usedCount >= v.maxUses}
                    >
                      <span className="font-mono font-semibold">{v.code}</span>
                      <span className="text-muted-foreground ml-2">
                        — {v.name} ({v.type === 'PERCENTAGE' ? `${v.value}%` : `$${v.value}`} off)
                        {v.maxUses != null ? ` · ${v.usedCount}/${v.maxUses} used` : ''}
                      </span>
                    </SelectItem>
                  ))}
                  {activeVouchers.length === 0 && (
                    <SelectItem value="__empty" disabled>No active vouchers</SelectItem>
                  )}
                </SelectContent>
              </Select>
              {voucherApplied && (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-success/10 border border-success/30">
                  <Tag className="h-3 w-3 text-success shrink-0" />
                  <span className="text-xs text-success font-medium">
                    {voucherApplied.type === 'PERCENTAGE' ? `${voucherApplied.value}% off` : `$${voucherApplied.value} off`} applied — {voucherApplied.name}
                  </span>
                </div>
              )}
              {voucherError && <p className="text-xs text-destructive">{voucherError}</p>}
            </div>

            {/* Discount */}
            {!voucherApplied && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="bw-discount">Discount</Label>
                <div role="group" aria-label="Discount type" className="flex rounded-lg border overflow-hidden text-xs">
                  {(['percent', 'amount'] as const).map(m => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={discMode === m}
                      aria-label={m === 'percent' ? 'Discount as percentage' : 'Discount as amount'}
                      onClick={() => { setDiscMode(m); setDisc('0'); setDiscFixed('') }}
                      className="px-3 py-1 font-medium transition-colors"
                      style={discMode === m ? { backgroundColor: 'var(--brand)', color: 'var(--brand-foreground)' } : { color: 'var(--muted-foreground)' }}
                    >
                      {m === 'percent' ? '%' : '$'}
                    </button>
                  ))}
                </div>
              </div>
              {discMode === 'percent' ? (
                <div className="relative">
                  <Input
                    id="bw-discount"
                    type="number" min="0" max="100" step="1"
                    placeholder="0"
                    value={discPct}
                    onChange={e => setDisc(e.target.value)}
                    className="pr-7"
                  />
                  <span className="absolute right-3 top-2.5 text-sm text-muted-foreground">%</span>
                </div>
              ) : (
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-sm text-muted-foreground">$</span>
                  <Input
                    id="bw-discount"
                    type="text" inputMode="decimal"
                    placeholder="0.00"
                    value={discFixed}
                    onChange={e => setDiscFixed(e.target.value.replace(/[^0-9.]/g, ''))}
                    className="pl-7"
                  />
                </div>
              )}
              {discountAmt > 0 && (
                <p className="text-xs text-success">
                  Saves {formatMoney(discountAmt, { currency: 'USD' })}
                  {discMode === 'percent' && (parseFloat(discPct) || 0) > 0 && ` (${discPct}% of base)`}
                </p>
              )}
            </div>
            )}

            {/* VAT */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="bw-vat">VAT</Label>
                <div role="group" aria-label="VAT type" className="flex rounded-lg border overflow-hidden text-xs">
                  {(['percent', 'amount'] as const).map(m => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={vatMode === m}
                      aria-label={m === 'percent' ? 'VAT as percentage' : 'VAT as amount'}
                      onClick={() => { setVatMode(m); setVatPct('0'); setVatFixed('') }}
                      className="px-3 py-1 font-medium transition-colors"
                      style={vatMode === m ? { backgroundColor: 'var(--brand)', color: 'var(--brand-foreground)' } : { color: 'var(--muted-foreground)' }}
                    >
                      {m === 'percent' ? '%' : '$'}
                    </button>
                  ))}
                </div>
              </div>
              {vatMode === 'percent' ? (
                <div className="relative">
                  <Input
                    id="bw-vat"
                    type="number" min="0" max="100" step="1"
                    placeholder="0"
                    value={vatPct}
                    onChange={e => setVatPct(e.target.value)}
                    className="pr-7"
                  />
                  <span className="absolute right-3 top-2.5 text-sm text-muted-foreground">%</span>
                </div>
              ) : (
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-sm text-muted-foreground">$</span>
                  <Input
                    id="bw-vat"
                    type="text" inputMode="decimal"
                    placeholder="0.00"
                    value={vatFixed}
                    onChange={e => setVatFixed(e.target.value.replace(/[^0-9.]/g, ''))}
                    className="pl-7"
                  />
                </div>
              )}
              {vatAmt > 0 && (
                <p className="text-xs text-muted-foreground">
                  Adds {formatMoney(vatAmt, { currency: 'USD' })}
                  {vatMode === 'percent' && (parseFloat(vatPct) || 0) > 0 && ` (${vatPct}% of subtotal)`}
                </p>
              )}
            </div>

            {/* Additional Services */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Additional Services</Label>
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={addSvc}>
                  <Plus className="w-3 h-3 mr-1" /> Add
                </Button>
              </div>
              {services.length === 0 && (
                <p className="text-xs text-muted-foreground italic">No additional services</p>
              )}
              {services.map(sv => (
                <div key={sv.tempId} className="flex flex-wrap sm:flex-nowrap gap-2 items-center">
                  <Input aria-label="Service name" className="sm:flex-1" placeholder="Service name" value={sv.name}
                    onChange={e => updateSvc(sv.tempId, { name: e.target.value })} />
                  {/* Qty */}
                  <div className="relative w-16 shrink-0">
                    <span className="absolute left-2 top-2.5 text-xs text-muted-foreground select-none">×</span>
                    <Input
                      aria-label="Quantity"
                      type="number" min="1" step="1"
                      placeholder="1"
                      className="pl-5 text-center"
                      value={sv.qty}
                      onChange={e => updateSvc(sv.tempId, { qty: e.target.value.replace(/[^0-9]/g, '') || '1' })}
                    />
                  </div>
                  {/* Unit price */}
                  <div className="relative w-28 shrink-0">
                    <span className="absolute left-2.5 top-2.5 text-sm text-muted-foreground select-none">$</span>
                    <Input
                      aria-label="Unit price (USD)"
                      type="text"
                      inputMode="decimal"
                      placeholder="0"
                      className="pl-6"
                      value={
                        svcFocused === sv.tempId || !sv.price
                          ? sv.price
                          : (parseFloat(sv.price) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })
                      }
                      onFocus={() => setSvcFocused(sv.tempId)}
                      onBlur={() => setSvcFocused(null)}
                      onChange={e => updateSvc(sv.tempId, { price: e.target.value.replace(/,/g, '').replace(/[^0-9.]/g, '') })}
                    />
                  </div>
                  {/* Subtotal hint */}
                  {sv.price && parseInt(sv.qty) > 1 && (
                    <span className="text-xs text-muted-foreground shrink-0 w-16 text-right">
                      = {formatMoney((parseFloat(sv.price) || 0) * (parseInt(sv.qty) || 1), { currency: 'USD' })}
                    </span>
                  )}
                  <Button type="button" variant="ghost" size="icon" aria-label="Remove service" className="shrink-0 ml-auto" onClick={() => removeSvc(sv.tempId)}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          {/* ── RIGHT: Breakdown + Payment + Summary ── */}
          <div className="space-y-4">

            {/* Price Breakdown */}
            <div className="rounded-xl border p-4 space-y-2 text-sm" style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 3%, transparent)', borderColor: 'color-mix(in srgb, var(--primary) 19%, transparent)' }}>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-3">Price Breakdown</p>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Base Price</span>
                <span className="font-medium">{formatMoney(b - extraBedCost, { currency: 'USD' })}</span>
              </div>
              {extraBedCost > 0 && (
                <div className="flex justify-between text-xs pl-2 text-muted-foreground">
                  <span>↳ Extra Bed ×{totalExtraBeds}</span>
                  <span>{formatMoney(extraBedCost, { currency: 'USD' })}</span>
                </div>
              )}
              {da > 0 && (
                <div className="flex justify-between text-success">
                  <span>
                    {voucherApplied
                      ? `Voucher ${voucherApplied.code} (${voucherApplied.type === 'PERCENTAGE' ? `${voucherApplied.value}%` : `$${voucherApplied.value}`})`
                      : discMode === 'percent'
                        ? `Discount (${discPct}%)`
                        : 'Discount'}
                  </span>
                  <span>−{formatMoney(da, { currency: 'USD' })}</span>
                </div>
              )}
              {services.filter(x => x.name.trim()).map(sv => {
                const unitPrice = parseFloat(sv.price) || 0
                const qty = parseInt(sv.qty) || 1
                return (
                  <div key={sv.tempId} className="flex justify-between">
                    <span className="text-muted-foreground truncate max-w-[140px]">
                      {sv.name}{qty > 1 ? ` ×${qty}` : ''}
                    </span>
                    <span>{formatMoney(unitPrice * qty, { currency: 'USD' })}</span>
                  </div>
                )
              })}
              {va > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    VAT{vatMode === 'percent' ? ` (${vatPct}%)` : ''}
                  </span>
                  <span>{formatMoney(va, { currency: 'USD' })}</span>
                </div>
              )}
              {commPct > 0 && (
                <div className="flex justify-between" style={{ color: 'var(--muted-foreground)', fontStyle: 'italic' }}>
                  <span className="text-xs">Agent Commission ({commPct}%)</span>
                  <span className="text-xs">({formatMoney(commAmt, { currency: 'USD' })})</span>
                </div>
              )}
              <Separator className="my-1" />
              <div className="flex justify-between items-end">
                <span className="font-semibold">Total</span>
                <div className="text-right">
                  <div className="text-lg font-bold" style={{ color: ACCENT }}>{formatMoney(netTot, { currency: 'USD' })}</div>
                  {currency !== 'USD' && (
                    <div className="text-xs text-muted-foreground">
                      ≈ {formatMoney(toLocal(netTot), { currency })} {currency}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Payment */}
            {(() => {
              const tripMaxDate = (tripType === 'PRIVATE_CHARTER'
                ? startDate
                : (openTrips.find(t => t.id === openTripId)?.startDate ?? '')
              ).split('T')[0]
              const today = new Date().toISOString().split('T')[0]
              const clampDep = (val: string) => {
                if (!val) return val
                if (val < today) return today
                if (tripMaxDate && val > tripMaxDate) return tripMaxDate
                return val
              }
              const clampFinal = (val: string, depVal: string) => {
                if (!val) return val
                const minF = depVal || today
                if (val < minF) return minF
                if (tripMaxDate && val > tripMaxDate) return tripMaxDate
                return val
              }
              return (
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Payment</p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="bw-deposit-due" className="text-xs">Deposit Due Date <span className="text-destructive">*</span></Label>
                  <Input id="bw-deposit-due" type="date" value={depositDueDate}
                    min={today}
                    max={tripMaxDate || undefined}
                    onChange={e => {
                      const val = clampDep(e.target.value)
                      setDepDue(val)
                      if (finalDueDate) setFinalDue(clampFinal(finalDueDate, val))
                    }} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="bw-final-due" className="text-xs">Final Balance Due <span className="text-destructive">*</span></Label>
                  <Input id="bw-final-due" type="date" value={finalDueDate}
                    min={depositDueDate || today}
                    max={tripMaxDate || undefined}
                    onChange={e => setFinalDue(clampFinal(e.target.value, depositDueDate))} />
                </div>
              </div>

              <p className="text-xs text-warning bg-warning/10 border border-warning/30 rounded-lg px-3 py-2 leading-relaxed">
                ⚠ Booking is auto-cancelled if deposit is unpaid by the due date — unless an invoice has already been generated; then Sales is reminded daily and decides whether to cancel.
              </p>
            </div>
              )
            })()}

            {/* Sales Pipeline deal — only when no guest comes from a Lead (that lead's deal is linked
                on its own); booked under another name than the enquirer (agent's guest / repeat guest) */}
            {!guests.some(g => g.leadId) && (
              <BookingDealPicker
                agentId={source === 'AGENT' && agentId ? agentId : null}
                customerIds={guests.filter(g => !g.isPlaceholder && !g.leadId && g.customerId && !g.customerId.includes(':')).map(g => g.customerId)}
                tripType={tripType ?? ''}
                startDate={(tripType === 'OPEN_TRIP' ? selectedOT?.startDate : startDate) || null}
                guestCount={guests.length}
                value={dealPick}
                onChange={setDealPick}
              />
            )}

            {/* Booking Summary */}
            <div className="rounded-xl border p-3 text-xs space-y-1.5 bg-muted/30">
              <p className="font-semibold text-sm mb-2">Booking Summary</p>
              <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-muted-foreground">
                <span>Source</span>     <span className="text-foreground font-medium">{source === 'AGENT' ? 'Via Agent' : 'Direct'}</span>
                {source === 'AGENT' && agentId && (() => {
                  const ag = agents.find(a => a.id === agentId)
                  const cp = agentContacts.find(c => c.id === agentContactId)
                  return ag ? (
                    <>
                      <span>Agent</span>
                      <span className="text-foreground font-medium">{ag.name}</span>
                      {cp && (<><span>Contact</span><span className="text-foreground font-medium">{cp.name}</span></>)}
                    </>
                  ) : null
                })()}
                <span>Type</span>       <span className="text-foreground font-medium">{tripType === 'PRIVATE_CHARTER' ? 'Private Charter' : 'Open Trip'}</span>
                {tripType === 'OPEN_TRIP' && selectedOT && (
                  <><span>Trip</span><span className="text-foreground font-medium truncate">{selectedOT.title}</span></>
                )}
                {tripType === 'PRIVATE_CHARTER' && selectedYacht && (
                  <><span>Yacht</span><span className="text-foreground font-medium">{selectedYacht.name}</span></>
                )}
                {tripType === 'PRIVATE_CHARTER' && startDate && endDate && (
                  <><span>Dates</span><span className="text-foreground font-medium">{formatDate(startDate)} → {formatDate(endDate)}</span></>
                )}
                {destination && (
                  <><span>Destination</span><span className="text-foreground font-medium">{destination}</span></>
                )}
                <span>Guests</span>     <span className="text-foreground font-medium">{guests.length} person(s)</span>
                <span>Currency</span>
                <span className="text-foreground font-medium">
                  {currency}
                  {currency !== 'USD' && (
                    <span className="text-muted-foreground font-normal ml-1">
                      (1 USD = {formatNumber(manualRate, { decimals: currency === 'IDR' ? 0 : 4 })} {currency})
                    </span>
                  )}
                </span>
              </div>
            </div>

          </div>
        </div>
      </div>
    )
  }

  /* ─── Dialog title ── */
  const dialogTitle =
    completeBookingId     ? steps[step - 1].label :
    phase === 'source'    ? 'New Booking' :
    phase === 'agentInfo' ? 'Agent Information' :
    phase === 'tripType'  ? (collaboration ? 'Collaboration Book' : complimentary ? 'Complimentary Booking' : 'Select Trip Type') :
    steps[step - 1].label

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex flex-col overflow-hidden gap-0 p-0" style={{ width: 'min(96vw, 64rem)', maxHeight: 'calc(100dvh - 4rem)' }}
        aria-describedby={undefined} onInteractOutside={e => e.preventDefault()}>
        <DialogHeader className="shrink-0 px-6 pt-3 pb-3 border-b">
          {phase === 'steps' && (
            <div className="flex items-center gap-2 mb-1">
              {completeBookingId && (
                <Badge className="text-xs bg-warning/15 text-warning border-warning/30 border">Complete Booking</Badge>
              )}
              {collaboration
                ? <Badge className="text-xs bg-purple-100 text-purple-700 border-purple-200 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30 border">Collaboration</Badge>
                : complimentary
                ? <Badge className="text-xs bg-success/15 text-success border-success/30 border"><Gift className="w-3 h-3 mr-1" />Complimentary</Badge>
                : <Badge variant="outline" className="text-xs">{source === 'AGENT' ? 'Via Agent' : 'Direct'}</Badge>}
              <Badge variant="outline" className="text-xs">
                {tripType === 'PRIVATE_CHARTER' ? 'Private Charter' : 'Open Trip'}
              </Badge>
            </div>
          )}
          <DialogTitle>{dialogTitle}</DialogTitle>
        </DialogHeader>

        <ScrollArea className="flex-1 min-h-0 overflow-x-hidden">
          <div className="px-6 py-3 min-w-0 overflow-x-hidden">
            {completeLoading ? (
              <div className="space-y-4 py-2">
                {/* step indicator */}
                <div className="flex items-center justify-center gap-2 mb-4">
                  <Skeleton className="h-5 w-5 rounded-full" />
                  <Skeleton className="h-3 w-14" />
                  <Skeleton className="h-px w-8" />
                  <Skeleton className="h-5 w-5 rounded-full" />
                  <Skeleton className="h-3 w-20" />
                  <Skeleton className="h-px w-8" />
                  <Skeleton className="h-5 w-5 rounded-full" />
                  <Skeleton className="h-3 w-12" />
                </div>
                {/* guest search bar */}
                <Skeleton className="h-9 w-full rounded-md" />
                {/* lead guest row */}
                <Skeleton className="h-10 w-full rounded-lg" />
                {/* cabin grid */}
                <div className="flex flex-col sm:flex-row gap-3" style={{ minHeight: 200 }}>
                  <div className="w-full sm:w-44 shrink-0 space-y-2">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-4 w-28" />
                  </div>
                  <div className="flex-1 grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {[...Array(6)].map((_, i) => (
                      <div key={i} className="rounded-xl border-2 border-border p-3 space-y-2">
                        <Skeleton className="h-3 w-20" />
                        <Skeleton className="h-2.5 w-14" />
                        <Skeleton className="h-2.5 w-16" />
                        <Skeleton className="h-1 w-full rounded-full mt-1" />
                        <Skeleton className="h-6 w-full rounded-md mt-1" />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (<>
            {phase === 'source'    && phaseSource()}
            {phase === 'agentInfo' && phaseAgentInfo()}
            {phase === 'tripType'  && phaseTripType()}
            {phase === 'steps' && (
              <div>
                {stepIndicator()}
                {step === 1 && tripType === 'PRIVATE_CHARTER' && step1PC()}
                {step === 1 && tripType === 'OPEN_TRIP'       && step1OT()}
                {step === 2 && step2()}
                {step === 3 && (complimentary ? stepComplimentary() : step3())}
              </div>
            )}
            </>)}
          </div>
        </ScrollArea>

        {/* footer nav — only in agentInfo + steps phases */}
        {!completeLoading && (phase === 'agentInfo' || phase === 'steps') && (
          <div className="flex items-center justify-between px-6 py-2.5 border-t shrink-0 bg-muted/20">
            {/* In complete-booking mode, hide back on step 2; on step 3 allow going back */}
            {(!completeBookingId || step > 2) ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (completeBookingId) { setStep(step - 1); return }
                  if (phase === 'agentInfo') { setPhase('source'); setSource(null) }
                  else if (step > 1) setStep(step - 1)
                  else if (preselectedOpenTripId) setPhase(source === 'AGENT' ? 'agentInfo' : 'source')
                  else { setPhase('tripType'); setTrip(null) }
                }}
              >
                <ChevronLeft className="w-4 h-4 mr-1" />
                {phase === 'agentInfo' || step === 1 ? 'Back' : 'Previous'}
              </Button>
            ) : <div />}

            {phase === 'agentInfo' ? (
              <Button
                type="button"
                disabled={!canNext()}
                onClick={() => { setPhase(preselectedOpenTripId ? 'steps' : 'tripType'); if (preselectedOpenTripId) setStep(1) }}
              >
                Continue <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            ) : step === 2 && isOnHold ? (
              <Button
                type="button"
                loading={submitting}
                disabled={!canNext()}
                onClick={handleOnHoldSubmit}
                style={{ backgroundColor: 'var(--warning)', color: 'var(--warning-foreground)' }}
                className="hover:opacity-90"
              >
                {submitting ? 'Saving…' : 'Save as On Hold'}
              </Button>
            ) : step < 3 ? (
              <Button
                type="button"
                disabled={!canNext()}
                onClick={() => setStep(step + 1)}
              >
                Next <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            ) : (
              <Button
                type="button"
                loading={submitting}
                disabled={!canNext()}
                onClick={() => handleSubmit()}
              >
                {submitting ? 'Saving…' : completeBookingId ? 'Confirm & Complete' : collaboration ? 'Confirm Collaboration' : complimentary ? 'Confirm Complimentary' : 'Confirm Booking'}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>

    {/* Open Trip conflict confirmation dialog */}
    <Dialog open={showOpenTripConflictDialog} onOpenChange={setShowOpenTripConflictDialog}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-warning">
            <AlertCircle className="w-5 h-5" />
            Open Trip Conflict
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            The selected vessel has <span className="font-semibold text-foreground">{openTripConflicts.length} open trip(s)</span> whose dates overlap with this Private Charter:
          </p>
          <div className="rounded-lg border divide-y">
            {openTripConflicts.map(ot => (
              <div key={ot.id} className="px-3 py-2">
                <p className="font-medium">{ot.title}</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {formatDate(ot.startDate)}
                  {' – '}
                  {formatDate(ot.endDate)}
                </p>
              </div>
            ))}
          </div>
          <p className="text-muted-foreground">
            The open trips above will be automatically closed with the note <span className="font-medium text-foreground">"Redirected to Private Charter"</span>. Proceed?
          </p>
        </div>
        <DialogFooter className="mt-2">
          <Button type="button" variant="outline" onClick={() => setShowOpenTripConflictDialog(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => {
              setShowOpenTripConflictDialog(false)
              handleSubmit(true)
            }}
          >
            Yes, Close & Create Booking
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  )
}
