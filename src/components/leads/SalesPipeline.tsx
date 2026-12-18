'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { CalendarDays, Loader2, MessageCircle, Search, Pencil, Clock, Inbox, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Globe, UserPen, UserPlus, Instagram, BellRing, Zap, Facebook, Lock, FileText, Link2, Plus, History, Mail, Phone, MessagesSquare, SlidersHorizontal, CheckCircle2, ExternalLink } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { formatDate } from '@/lib/format'
import { roleMatches } from '@/lib/role-utils'
import {
  LEAD_STAGES, LEAD_STAGE_COLOR, LEAD_STAGE_LABEL, LEAD_LOST_REASON_LABEL, CONVERSATION_STAGES, FOLLOW_UP_DUE_DAYS,
  isFollowUpDue, DEAL_PAYMENT_STATUS_LABEL, type LeadStage, type LeadLostReason, type DealPaymentStatus,
} from '@/lib/lead-pipeline'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { knownDealYacht } from '@/lib/deal-product-interest'
import { useTenantBrands, useKeepBrandInTenant } from '@/hooks/useTenantBrands'
import { WHATSAPP_CHAT_CATEGORY_LABEL, type WhatsappChatCategory } from '@/lib/whatsapp-chat-category'
import LeadEditSheet from '@/components/leads/LeadEditSheet'
import LeadDetailDialog from '@/components/leads/LeadDetailDialog'
import LostReasonDialog from '@/components/leads/LostReasonDialog'
import DealRequirementsDialog, { missingFrom, type DealRequirementValues, type PendingRequirements } from '@/components/leads/DealRequirementsDialog'
import DealBookingHistory from '@/components/leads/DealBookingHistory'
import LinkBookingDialog from '@/components/leads/LinkBookingDialog'
import NewDealDialog from '@/components/leads/NewDealDialog'
import FreshsalesHistory from '@/components/freshsales/FreshsalesHistory'
import EmailFollowUpDialog from '@/components/email-inbox/EmailFollowUpDialog'
import { NewChatForm, type NewChatPayload } from '@/components/chat/UnifiedInbox'
import LeadConversations, { type OpenConversation } from '@/components/leads/LeadConversations'
import LogFollowUpDialog from '@/components/leads/LogFollowUpDialog'
import { leadDealName, type DealTripType } from '@/lib/deal-name'
import { DealTaskButton, DealTasksSection, TaskSourceSwitch, useTaskSource, type OpenTaskStub } from '@/components/leads/DealTasks'

const TRIP_TYPE_LABEL: Record<DealTripType, string> = { PRIVATE_CHARTER: 'Private Charter', OPEN_TRIP: 'Open Trip' }

const WA_GREEN = '#25D366'
const IG_PINK = '#E1306C'
const FB_BLUE = '#0866FF'
// Same columns, same order as the Freshsales Deals board.
const COLUMNS: readonly LeadStage[] = LEAD_STAGES
const TRIAGE_OPTIONS: Exclude<WhatsappChatCategory, 'UNSORTED'>[] = ['SALES', 'GUEST', 'VENDOR', 'SPAM']
const TRIAGE_SHORT: Record<Exclude<WhatsappChatCategory, 'UNSORTED'>, string> = { SALES: 'Sales', GUEST: 'Guest', VENDOR: 'Vendor', SPAM: 'Spam' }
const STAGNANT_HOURS = 24
const UNOWNED = '__unowned__'

type Channel = 'all' | 'website' | 'whatsapp' | 'instagram' | 'manual'
const CHANNEL_LABEL: Record<Channel, string> = { all: 'All channels', whatsapp: 'WhatsApp', website: 'Website form', instagram: 'Instagram / Messenger', manual: 'Manual' }
// Deal source (API `source`): every deal, or only the ones born in the ERP (no Freshsales imports)
type DealSource = 'all' | 'erp'
const DEAL_SOURCE_LABEL: Record<DealSource, string> = { erp: 'ERP Only', all: 'Freshsales Included' }
// Board period (API `period`): deals made in the last 30 / 90 / 180 days, or all. Won / Lost go by
// when they were won / lost.
type BoardPeriod = '30' | '90' | '180' | 'all'
const BOARD_PERIODS: BoardPeriod[] = ['30', '90', '180', 'all']
const boardPeriodLabel = (p: BoardPeriod) => p === 'all' ? 'All time' : `Last ${p} days`
// Won / Lost period (API `closed`): the board period, one year, or everything back to 2020
type ClosedPeriod = 'recent' | 'all' | string
const closedPeriodLabel = (p: ClosedPeriod, board: BoardPeriod) => p === 'recent' ? boardPeriodLabel(board) : p === 'all' ? 'All time' : p

interface PipelineChat {
  id: string; brand: WhatsappBrand; lastMessageAt: string; lastMessagePreview: string | null; unreadCount: number
  lastInboundAt: string | null; lastOutboundAt: string | null
}
interface DealNote { id: string; kind: string; body: string; createdAt: string; createdBy: { name: string | null } | null }
// One card = one DEAL (src/lib/deal-maker.ts); `id` is the deal id, `leadId` / `customerId` the person.
interface PipelineLead {
  id: string; leadId: string | null; customerId: string | null; orderId: string | null; freshsalesDealId: string | null
  // Freshsales deal name of a history deal with no person (Freshsales deal without contact)
  fsDealName: string | null
  // Name sales typed over the automatic one (POST /api/deals/[id]/name); null = automatic
  customName: string | null
  brand: WhatsappBrand; channel: string | null; notes: DealNote[]
  // Open tasks (Add task) — the card's task icon
  openTasks: OpenTaskStub[]
  paymentStatus: DealPaymentStatus | null
  stageChanges: { id: string; fromStage: LeadStage | null; toStage: LeadStage; changedAt: string; source: string }[]
  name: string; phone: string | null; email: string | null; stage: LeadStage; stageUpdatedAt: string | null
  // Agent deal: the guest it's for (names the deal) and the agent it came through
  guestName: string | null; bookingType: string | null; agentName: string | null
  leadQuality: 'HOT' | 'WARM' | 'COLD' | null; guestCount: number | null; travelStartDate: string | null
  travelEndDate: string | null; travelSeason: string | null; productInterest: string | null
  budgetMin: number | null; budgetMax: number | null; budgetCurrency: string | null
  lastInboundAt: string | null; lastOutboundAt: string | null
  lostReason: LeadLostReason | null; createdAt: string
  source: string | null
  tripType: DealTripType | null; tripAmount: number | null; tripAmountCurrency: string | null
  booking: {
    id: string; bookingCode: string; status: string; totalPrice: number; depositPaid: number; startDate: string; endDate: string
    guestCount: number; source: string; tripType: DealTripType; currency: string; destination: string | null
    yacht: { name: string } | null; destinationRef: { name: string } | null; openTrip: { destination: string | null } | null
    customer: { id: string; name: string }
  } | null
  instagramConversations: { id: string; platform: 'INSTAGRAM' | 'MESSENGER'; brand: WhatsappBrand | null; lastMessageAt: string; lastMessagePreview: string | null }[]
  ownerAssignedAt: string | null
  assignmentLogs: { id: string; reason: 'AUTO_DISTRIBUTION' | 'CLAIM' | 'MANUAL' | 'STAGNANT'; createdAt: string; fromUser: { name: string | null; email: string } | null; toUser: { name: string | null; email: string } | null }[]
  owner: { id: string; name: string | null; email: string } | null
  destination: { name: string } | null
  _count: { inquiries: number; instagramConversations: number }
  whatsappConversations: PipelineChat[]
}
interface Column { stage: LeadStage; items: PipelineLead[]; total: number }
/** The person's other deals (GET /api/leads/[id] `deals`) — shown in the deal panel. */
interface PersonDeal { id: string; name: string; brand: WhatsappBrand; stage: LeadStage; stageUpdatedAt: string | null; createdAt: string }
interface UnsortedChat {
  id: string; phone: string; contactName: string | null; brand: WhatsappBrand; lastMessageAt: string
  lastMessagePreview: string | null; unreadCount: number
  assignedTo: { id: string; name: string | null; email: string } | null
}
interface SalesUser { id: string; name: string | null; email: string }

const ASSIGN_REASON_LABEL = { AUTO_DISTRIBUTION: 'Auto distribution', CLAIM: 'Self-claimed', MANUAL: 'Set by admin', STAGNANT: 'Reassigned (24h without follow-up)' }

const QUALITY_COLOR = { HOT: 'bg-destructive/15 text-destructive', WARM: 'bg-warning/15 text-warning', COLD: 'bg-info/15 text-info' }

const SECTION_LABEL = 'text-xs font-medium uppercase tracking-wide text-muted-foreground'

const nameInitials = (name?: string | null) =>
  (name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?'

function relTime(iso: string) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

// Hours the customer has been waiting on a reply — across this lead's WhatsApp chats and the
// lead's own last in/out timestamps (all channels). null = nobody waiting.
function waitingHours(lead: PipelineLead): number | null {
  const chats = lead.whatsappConversations
  let max: number | null = null
  if (lead.lastInboundAt && (!lead.lastOutboundAt || new Date(lead.lastOutboundAt) < new Date(lead.lastInboundAt))) {
    max = (Date.now() - new Date(lead.lastInboundAt).getTime()) / 3600000
  }
  for (const c of chats) {
    if (!c.lastInboundAt) continue
    if (c.lastOutboundAt && new Date(c.lastOutboundAt) >= new Date(c.lastInboundAt)) continue
    const h = (Date.now() - new Date(c.lastInboundAt).getTime()) / 3600000
    if (max === null || h > max) max = h
  }
  return max
}

function ChannelIcons({ lead }: { lead: PipelineLead }) {
  const web = lead._count.inquiries > 0
  const wa = lead.whatsappConversations.length > 0
  const ig = lead.instagramConversations.some(c => c.platform === 'INSTAGRAM')
  const fb = lead.instagramConversations.some(c => c.platform === 'MESSENGER')
  return (
    <span className="flex items-center gap-1 shrink-0 text-muted-foreground">
      {web && <Globe className="h-3 w-3" aria-label="Website form" />}
      {wa && <MessageCircle className="h-3 w-3" style={{ color: WA_GREEN }} aria-label="WhatsApp" />}
      {ig && <Instagram className="h-3 w-3" style={{ color: IG_PINK }} aria-label="Instagram" />}
      {fb && <Facebook className="h-3 w-3" style={{ color: FB_BLUE }} aria-label="Messenger" />}
      {!web && !wa && !ig && !fb && <UserPen className="h-3 w-3" aria-label="Manual" />}
    </span>
  )
}

// Card value, like the $ on a Freshsales deal: the booking total once booked, else the trip
// amount sales quoted on the lead, else its budget (marked as an estimate).
function dealValue(l: PipelineLead): { amount: number; currency: string; estimate: boolean } | null {
  if (l.booking) return { amount: l.booking.totalPrice, currency: l.booking.currency || 'USD', estimate: false }
  if (l.tripAmount) return { amount: l.tripAmount, currency: l.tripAmountCurrency || 'USD', estimate: false }
  const v = l.budgetMax ?? l.budgetMin
  return v ? { amount: v, currency: l.budgetCurrency || 'USD', estimate: true } : null
}

function money(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount)
  } catch {
    return `${currency} ${Math.round(amount).toLocaleString('en-US')}`
  }
}

const SHORT_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: '2-digit' })
const STAMP = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })

// "2 PAX · 5 Nov 27" — what the deal name (yacht / 3D2N / destination) doesn't already say.
function tripSummary(l: PipelineLead): string {
  const start = l.booking?.startDate ?? l.travelStartDate
  const pax = l.booking?.guestCount ?? l.guestCount
  return [
    pax ? `${pax} PAX` : null,
    start ? SHORT_DATE.format(new Date(start)) : l.travelSeason,
  ].filter(Boolean).join(' · ')
}

/**
 * "Sales Pipeline" — one Kanban for every Lead regardless of channel (website form,
 * WhatsApp, manual), plus a triage strip for WhatsApp chats not yet categorised (a chat
 * only becomes a Lead once marked Sales — see src/lib/whatsapp-lead.ts). Stage moves go
 * through PATCH /api/leads/[id]/stage, so the Leads module's transition rules and
 * Qualified field requirements apply here too.
 */
export default function SalesPipeline({ onOpenChat, onOpenMetaChat, onOpenEmail, onOpenBooking, onOpenGuest, onOpenLead, deepLinkId, onDeepLinkHandled }: {
  onOpenChat: (conversationId: string) => void
  /** A deal to open on arrival (My Works "Open deal") — fetched by id when it isn't on the board. */
  deepLinkId?: string | null
  onDeepLinkHandled?: () => void
  onOpenMetaChat?: (conversationId: string) => void
  onOpenEmail?: (conversationId: string) => void
  onOpenBooking?: (bookingId: string) => void
  onOpenGuest?: (guestId: string) => void
  /** The lead's full Contact profile (Leads page) */
  onOpenLead?: (leadId: string) => void
}) {
  const { data: session } = useSession()
  const role = (session?.user as { role?: string })?.role ?? ''
  const isAdmin = roleMatches(role, ['ADMIN'])
  const myId = session?.user?.id
  // Follow-ups go out through the Chat module's WA / Email APIs, which only ADMIN / SALES can use (same rule as Leads).
  const canFollowUp = roleMatches(role, ['ADMIN', 'SALES'])
  const [waFollowUp, setWaFollowUp] = useState<PipelineLead | null>(null)
  const [emailFollowUp, setEmailFollowUp] = useState<PipelineLead | null>(null)
  const [convoLeadId, setConvoLeadId] = useState<string | null>(null)
  // "Log follow-up" — chased outside the ERP (own WA, a call), so the deal stops showing Follow-up due
  const [logFollowUpFor, setLogFollowUpFor] = useState<PipelineLead | null>(null)
  // Phones: filters fold away behind one button so the board starts higher up
  const [filtersOpen, setFiltersOpen] = useState(false)

  const [columns, setColumns] = useState<Column[]>([])
  const [unsorted, setUnsorted] = useState<UnsortedChat[]>([])
  const [period, setPeriod] = useState<BoardPeriod>('30')
  const [closedPeriod, setClosedPeriod] = useState<ClosedPeriod>('recent')
  const [closedYears, setClosedYears] = useState<number[]>([])
  // Cards per column ("Load more" raises one column by a page) — only for the filters it was set
  // under; any other filter starts every column back at one page
  const [limitState, setLimitState] = useState<{ key: string; map: Partial<Record<LeadStage, number>> }>({ key: '', map: {} })
  const [paging, setPaging] = useState({ size: 200, max: 2000 })
  const [loadingMore, setLoadingMore] = useState<LeadStage | null>(null)
  // Filters the board on screen was loaded for — a different filter shows the spinner until its
  // data is in; "Load more" and the 20 s refresh refetch in place
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  // Board opens on everything — all channels, all pipelines (brands), all sales
  const [channel, setChannel] = useState<Channel>('all')
  const [brand, setBrand] = useState<WhatsappBrand | 'all'>('all')
  const [dealSource, setDealSource] = useState<DealSource>('all')
  const brands = useTenantBrands()
  useKeepBrandInTenant(brands, brand, setBrand)
  const [owner, setOwner] = useState('all')
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [salesUsers, setSalesUsers] = useState<SalesUser[]>([])
  const [triageOpen, setTriageOpen] = useState(true)
  const [triaging, setTriaging] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // Deal name being edited in the panel header (null = not editing)
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const [nameSaving, setNameSaving] = useState(false)
  const [editLeadId, setEditLeadId] = useState<string | null>(null)
  const [editDealId, setEditDealId] = useState<string | null>(null)
  // Lead details popup (profile, needs, messages) — opened from the deal panel, board stays put
  const [infoLead, setInfoLead] = useState<{ leadId: string; dealId: string } | null>(null)
  // "Link booking" — a deal whose booking was made under another name (agent's guest, repeat guest)
  const [linkDeal, setLinkDeal] = useState<PipelineLead | null>(null)
  const [lostTarget, setLostTarget] = useState<PipelineLead | null>(null)
  const [busy, setBusy] = useState(false)
  // A stage move waiting on missing deal fields — asked for in one popup, then resent with them.
  const [req, setReq] = useState<PendingRequirements<PipelineLead> | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropStage, setDropStage] = useState<LeadStage | null>(null)
  const [mobileStage, setMobileStage] = useState<LeadStage>(COLUMNS[0])
  // Deal tasks: All / ERP only / Freshsales only (card icons + the panel's Tasks section)
  const [taskSource, setTaskSource] = useTaskSource()
  // A deal opened by id (My Works) that the current filters keep off the board
  const [extraCard, setExtraCard] = useState<PipelineLead | null>(null)
  const swipeStart = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350)
    return () => clearTimeout(t)
  }, [searchInput])

  const filterKey = [channel, brand, owner, search, period, closedPeriod, dealSource].join('|')
  // Filters moved off their defaults — the count on the phones' Filters button
  const activeFilters = [dealSource !== 'all', period !== '30', channel !== 'all', brand !== 'all', isAdmin && owner !== 'all', taskSource !== 'all'].filter(Boolean).length
  const load = useCallback(async () => {
    const params = new URLSearchParams()
    if (channel !== 'all') params.set('channel', channel)
    if (brand !== 'all') params.set('brand', brand)
    if (isAdmin && owner !== 'all') params.set('ownerId', owner)
    if (search) params.set('q', search)
    params.set('period', period)
    if (closedPeriod !== 'recent') params.set('closed', closedPeriod)
    if (dealSource === 'erp') params.set('source', 'erp')
    const limits = limitState.key === filterKey ? limitState.map : {}
    for (const [stage, n] of Object.entries(limits)) params.set(`limit.${stage}`, String(n))
    const res = await fetch(`/api/sales-pipeline?${params}`)
    if (res.ok) {
      const data = await res.json()
      setColumns(data.columns)
      setUnsorted(data.unsorted)
      setClosedYears(data.closedYears ?? [])
      if (data.pageSize) setPaging({ size: data.pageSize, max: data.maxPerColumn })
    }
    setLoadedKey(filterKey)
    setLoadingMore(null)
  }, [channel, brand, owner, search, isAdmin, period, closedPeriod, dealSource, filterKey, limitState])

  const loadMore = (stage: LeadStage, shown: number) => {
    setLoadingMore(stage)
    setLimitState(s => ({ key: filterKey, map: { ...(s.key === filterKey ? s.map : {}), [stage]: Math.min(paging.max, shown + paging.size) } }))
  }

  useEffect(() => { load() }, [load])
  useEffect(() => {
    const t = setInterval(load, 20000)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => {
    if (!isAdmin) return
    fetch('/api/users')
      .then(r => r.ok ? r.json() : [])
      .then((users: (SalesUser & { role: string })[]) => setSalesUsers(users.filter(u => u.role === 'SALES')))
      .catch(() => {})
  }, [isAdmin])

  const byStage = useMemo(() => Object.fromEntries(columns.map(c => [c.stage, c])) as Record<LeadStage, Column | undefined>, [columns])
  const allLeads = useMemo(() => columns.flatMap(c => c.items), [columns])
  const selected = selectedId ? allLeads.find(l => l.id === selectedId) ?? (extraCard?.id === selectedId ? extraCard : null) : null

  const deepLinkDone = useRef(onDeepLinkHandled)
  useEffect(() => { deepLinkDone.current = onDeepLinkHandled })
  useEffect(() => {
    if (!deepLinkId) return
    let alive = true
    fetch(`/api/sales-pipeline?dealId=${encodeURIComponent(deepLinkId)}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!alive) return
        if (d?.card) { setExtraCard(d.card); setSelectedId(d.card.id) }
        else toast.error('This deal is not available to you on Deals')
        deepLinkDone.current?.()
      })
      .catch(() => {})
    return () => { alive = false }
  }, [deepLinkId])

  // The Guest this lead became (via its booking, else same email) — feeds the booking history —
  // and the person's other deals (a closed deal points to the open one / "New deal").
  const [detailGuestId, setDetailGuestId] = useState<string | null>(null)
  const [personDeals, setPersonDeals] = useState<PersonDeal[] | null>(null)
  const [newDealFor, setNewDealFor] = useState<PipelineLead | null>(null)
  const [personDealsTick, setPersonDealsTick] = useState(0)
  const selectedBookingGuest = selected?.booking?.customer.id ?? selected?.customerId ?? null
  // Rename a deal (typed name wins over the automatic one); empty / null → back to automatic.
  const saveDealName = async (deal: PipelineLead, name: string | null) => {
    setNameSaving(true)
    try {
      const res = await fetch(`/api/deals/${deal.id}/name`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to rename deal'); return }
      toast.success(data?.customName ? 'Deal renamed' : 'Deal name set back to automatic')
      setNameDraft(null)
      await load()
    } finally {
      setNameSaving(false)
    }
  }

  // Another deal opened → drop a half-typed name
  useEffect(() => { setNameDraft(null) }, [selectedId])
  const selectedLeadId = selected?.leadId ?? null
  useEffect(() => {
    setDetailGuestId(selectedBookingGuest)
    setPersonDeals(null)
    if (!selectedLeadId) return
    let alive = true
    fetch(`/api/leads/${selectedLeadId}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!alive) return
        if (!selectedBookingGuest) setDetailGuestId(d?.guestId ?? null)
        setPersonDeals(Array.isArray(d?.deals) ? d.deals : [])
      })
      .catch(() => {})
    return () => { alive = false }
  }, [selectedLeadId, selectedBookingGuest, personDealsTick])

  async function changeStage(lead: PipelineLead, stage: LeadStage, extra?: { lostReason: string; lostNote: string } | DealRequirementValues) {
    if (stage === lead.stage) return
    if (stage === 'CLOSED_LOST' && !extra) { setLostTarget(lead); return }
    // Won is always confirmed with its payment status + amount (Won deals become read-only)
    if (stage === 'CLOSED_WON' && !extra) {
      setReq({ target: lead, stage, missing: [...(!lead.tripType ? ['tripType' as const] : []), ...(!knownDealYacht(lead) ? ['productInterest' as const] : []), 'paymentStatus', 'amount'], given: {} })
      return
    }
    setBusy(true)
    try {
      const res = await fetch(`/api/deals/${lead.id}/stage`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage, ...extra }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        // Missing trip type / channel / booking type / payment → ask for them right here
        const missing = missingFrom(data)
        if (res.status === 400 && missing.length && stage !== 'CLOSED_LOST') {
          setReq({ target: lead, stage, missing, given: (extra ?? {}) as DealRequirementValues })
          return
        }
        toast.error(data?.error ?? 'Failed to change stage')
        return
      }
      toast.success(`${lead.name} → ${LEAD_STAGE_LABEL[stage]}`)
      setLostTarget(null)
      setReq(null)
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function setTripTypeOf(lead: PipelineLead, tripType: DealTripType) {
    setBusy(true)
    try {
      const res = await fetch(`/api/deals/${lead.id}/trip-type`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tripType }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to set trip type'); return }
      toast.success(`Trip type: ${TRIP_TYPE_LABEL[tripType]}`)
      await load()
    } finally {
      setBusy(false)
    }
  }

  // ADMIN: assign/release. SALES: claim an unowned lead for themselves.
  async function setOwnerOf(lead: PipelineLead, ownerId: string | null) {
    setBusy(true)
    try {
      const res = await fetch(`/api/deals/${lead.id}/owner`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ownerId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to change owner'); return }
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function triage(chat: UnsortedChat, category: WhatsappChatCategory) {
    setTriaging(chat.id)
    try {
      const res = await fetch(`/api/whatsapp/conversations/${chat.id}/category`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to categorize chat'); return }
      toast.success(`${chat.contactName || chat.phone} → ${WHATSAPP_CHAT_CATEGORY_LABEL[category]}`)
      await load()
    } finally {
      setTriaging(null)
    }
  }

  // WhatsApp: a deal that already has a chat opens it in the inbox (free text inside 24h, template
  // after); no chat yet → the template follow-up, same as Leads.
  const canWhatsapp = (l: PipelineLead) => l.whatsappConversations.length > 0 || (canFollowUp && !!l.phone)
  const canEmail = (l: PipelineLead) => canFollowUp && !!l.email
  const openWhatsapp = (l: PipelineLead) => {
    const chat = l.whatsappConversations[0]
    if (chat) onOpenChat(chat.id)
    else setWaFollowUp(l)
  }
  // Same as Leads: once sent, go to the thread in the inbox.
  async function sendWhatsappFollowUp(payload: NewChatPayload) {
    const res = await fetch('/api/whatsapp/conversations', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: data?.error ?? 'Failed to start conversation' }
    setWaFollowUp(null)
    if (data.providerError) toast.error(`Saved, but WhatsApp rejected it: ${data.providerError}`)
    else toast.success('WhatsApp follow-up sent')
    onOpenChat(data.conversationId)
    return { ok: true }
  }
  const openConversation: OpenConversation = t => {
    if (t.type === 'whatsapp') onOpenChat(t.id)
    else if (t.type === 'meta') onOpenMetaChat?.(t.id)
    else onOpenEmail?.(t.id)
  }

  function onDrop(stage: LeadStage) {
    const lead = allLeads.find(l => l.id === dragId)
    setDragId(null)
    setDropStage(null)
    if (lead) changeStage(lead, stage)
  }
  const isClosed = (s: LeadStage) => s === 'CLOSED_WON' || s === 'CLOSED_LOST'
  const autoTitle = (l: PipelineLead) => l.fsDealName ?? leadDealName({ ...l, customName: null })
  const cardTitle = (l: PipelineLead) => l.customName?.trim() || autoTitle(l)
  // Who the enquiry came through, when the deal is named after someone else (an agent's guest)
  const viaAgent = (l: PipelineLead) => (l.guestName && l.guestName.trim().toLowerCase() !== l.name.trim().toLowerCase() ? l.agentName ?? l.name : null)

  // Won / Lost period picker — in both closed column headers (and the phone stage view)
  const periodPicker = (className?: string) => (
    <Select value={closedPeriod} onValueChange={setClosedPeriod}>
      <SelectTrigger size="sm" aria-label="Won / Lost period"
        className={cn('data-[size=sm]:h-5 gap-0.5 border-0 bg-transparent dark:bg-transparent px-1.5 py-0 text-[11px] text-muted-foreground shadow-none hover:bg-muted hover:text-foreground dark:hover:bg-muted focus-visible:ring-1 [&_svg]:size-3', className)}>
        <SelectValue>{closedPeriodLabel(closedPeriod, period)}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value="recent">{boardPeriodLabel(period)}</SelectItem>
        {closedYears.map(y => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}
        <SelectItem value="all">All time</SelectItem>
      </SelectContent>
    </Select>
  )
  // Column footer: "Load more" while the column holds more than it shows
  const loadMoreButton = (stage: LeadStage, shown: number, total: number) => shown < total && shown < paging.max ? (
    <Button type="button" variant="ghost" size="sm" className="w-full h-8 text-xs text-muted-foreground"
      disabled={loadingMore === stage} onClick={() => loadMore(stage, shown)}>
      {loadingMore === stage ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : `Load more (${(total - shown).toLocaleString('en-US')} left)`}
    </Button>
  ) : null

  // One deal card — shared by the desktop board columns and the phone single-stage list.
  const renderCard = (l: PipelineLead, stage: LeadStage) => {
                    const chat = l.whatsappConversations[0]
                    const inConversation = CONVERSATION_STAGES.includes(stage)
                    // "No reply Xh" (and the red card it triggers) is for admins/owners only — sales don't see it.
                    const waiting = inConversation && isAdmin ? waitingHours(l) : null
                    const followUpDue = isFollowUpDue(l)
                    const overdue = followUpDue || (waiting !== null && waiting >= STAGNANT_HOURS)
                    const unread = l.whatsappConversations.reduce((n, c) => n + c.unreadCount, 0)
                    const value = dealValue(l)
                    const summary = tripSummary(l)
                    // Won / Lost are read-only — only an admin can drag them out (parity B4)
                    const locked = isClosed(l.stage) && !isAdmin
                    return (
                      <div key={l.id} draggable={!locked} onDragStart={() => { if (!locked) setDragId(l.id) }} onDragEnd={() => { setDragId(null); setDropStage(null) }}
                        onClick={() => setSelectedId(l.id)}
                        className={cn('rounded-lg border bg-card p-2.5 max-md:p-3.5 max-md:rounded-xl max-md:shadow-xs cursor-pointer hover:shadow-sm transition-shadow space-y-1.5',
                          overdue && 'border-destructive/40 bg-destructive/5',
                          dragId === l.id && 'opacity-50')}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className={cn('text-sm font-medium leading-tight line-clamp-3 break-words', overdue ? 'text-destructive' : 'text-primary')} title={cardTitle(l)}>{cardTitle(l)}</p>
                            {viaAgent(l) && <p className="mt-0.5 text-[11px] text-muted-foreground truncate" title={`Enquiry from ${viaAgent(l)}`}>via {viaAgent(l)}</p>}
                          </div>
                          <span className="flex items-center gap-1.5 shrink-0">
                            {unread > 0 && <span className="rounded-full px-1.5 text-[10px] font-semibold text-white" style={{ backgroundColor: WA_GREEN }}>{unread}</span>}
                            <ChannelIcons lead={l} />
                          </span>
                        </div>
                        {(value || summary) && (
                          <div className="space-y-0.5">
                            {value && (
                              <p className="text-sm font-semibold tabular-nums">
                                {money(value.amount, value.currency)}
                                {value.estimate && <span className="ml-1 text-[10px] font-normal text-muted-foreground">budget</span>}
                              </p>
                            )}
                            {summary && <p className="text-[11px] text-muted-foreground truncate">{summary}</p>}
                          </div>
                        )}
                        {l.booking && (
                          <p className="text-[11px] text-muted-foreground truncate">
                            {l.booking.bookingCode} · {l.booking.status.replace(/_/g, ' ')}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-1">
                          {Array.from(new Set(l.whatsappConversations.map(c => c.brand))).map(b => (
                            <span key={b} className="text-[10px] rounded bg-success/10 text-success px-1.5 py-0.5">{WHATSAPP_BRAND_LABELS[b]}</span>
                          ))}
                          {l.leadQuality && <span className={`text-[10px] rounded px-1.5 py-0.5 ${QUALITY_COLOR[l.leadQuality]}`}>{l.leadQuality}</span>}
                          {!l.owner && <span className="text-[10px] rounded bg-warning/10 text-warning px-1.5 py-0.5">No owner</span>}
                          {!l.tripType && !isClosed(stage) && <span className="text-[10px] rounded bg-warning/10 text-warning px-1.5 py-0.5" title="Set Private Charter / Open Trip — needed before In Active Communication">Trip type?</span>}
                          {!isClosed(stage) && !knownDealYacht(l) && <span className="text-[10px] rounded bg-warning/10 text-warning px-1.5 py-0.5" title="Set the yacht — needed for moves from In Active Communication on">Yacht?</span>}
                          {stage === 'CLOSED_WON' && l.paymentStatus && <span className="text-[10px] rounded bg-success/10 text-success px-1.5 py-0.5">{DEAL_PAYMENT_STATUS_LABEL[l.paymentStatus]}</span>}
                          {stage === 'CLOSED_LOST' && l.lostReason && <span className="text-[10px] rounded bg-muted px-1.5 py-0.5">{LEAD_LOST_REASON_LABEL[l.lostReason]}</span>}
                          {followUpDue && (
                            <span className="text-[10px] rounded bg-destructive/10 text-destructive px-1.5 py-0.5 flex items-center gap-0.5" title={`No reply ${FOLLOW_UP_DUE_DAYS}+ days after your last message`}>
                              <BellRing className="h-2.5 w-2.5" /> Follow-up due
                            </span>
                          )}
                        </div>
                        {inConversation && chat?.lastMessagePreview && <p className="text-xs text-muted-foreground line-clamp-2">{chat.lastMessagePreview}</p>}
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                          <span className="truncate">{isAdmin && l.owner ? (l.owner.name ?? l.owner.email) : isClosed(stage) ? (l.owner?.name ?? '') : (chat ? `Chat ${relTime(chat.lastMessageAt)}` : `Received ${relTime(l.createdAt)}`)}</span>
                          {isClosed(stage) && l.stageUpdatedAt && (
                            <span className="shrink-0 tabular-nums" title={`${stage === 'CLOSED_WON' ? 'Won' : 'Lost'} on`}>{formatDate(l.stageUpdatedAt)}</span>
                          )}
                          <span className="flex items-center gap-1.5 shrink-0">
                          {waiting !== null && (
                            <span className={cn('flex items-center gap-0.5 font-medium shrink-0', waiting >= STAGNANT_HOURS ? 'text-destructive' : 'text-warning')}
                              title="Guest's last message has no reply yet">
                              <Clock className="h-3 w-3" /> No reply {waiting < 1 ? `${Math.max(1, Math.round(waiting * 60))} min` : `${Math.floor(waiting)}h`}
                            </span>
                          )}
                          {!isClosed(stage) && canEmail(l) && (
                            <button type="button" aria-label={`Email ${l.name}`} title="Follow up by Email"
                              onClick={e => { e.stopPropagation(); setEmailFollowUp(l) }}
                              className="inline-flex items-center justify-center size-6 max-md:size-8 rounded-full border text-muted-foreground hover:text-info hover:border-info/50 hover:bg-info/10 transition-colors">
                              <Mail className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {!isClosed(stage) && canWhatsapp(l) && (
                            <button type="button" aria-label={`WhatsApp ${l.name}`} title={chat ? 'Open WhatsApp chat' : 'Follow up by WhatsApp'}
                              onClick={e => { e.stopPropagation(); openWhatsapp(l) }}
                              className="inline-flex items-center justify-center size-6 max-md:size-8 rounded-full border text-muted-foreground hover:text-success hover:border-success/50 hover:bg-success/10 transition-colors">
                              <MessageCircle className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <DealTaskButton dealId={l.id} dealName={cardTitle(l)} dealOwnerId={l.owner?.id ?? null} openTasks={l.openTasks ?? []} source={taskSource} onChanged={load} />
                          </span>
                        </div>
                      </div>
                    )
  }

  // Phones: one stage at a time (the 10-column board doesn't fit), switched with the
  // dropdown, the arrows or a horizontal swipe.
  const stageIdx = Math.max(0, COLUMNS.indexOf(mobileStage))
  const stepStage = (d: number) => setMobileStage(COLUMNS[Math.min(COLUMNS.length - 1, Math.max(0, stageIdx + d))])

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="min-w-0">
          <h2 className="text-2xl font-bold tracking-tight">Deals</h2>
          <p className="max-sm:hidden text-sm text-muted-foreground max-w-4xl">One card per deal from website, WhatsApp, Instagram, email and manual entry. Cards move on their own as you chat, book and invoice — drag to move by hand. Won and Lost deals are read-only.</p>
        </div>
        {/* Toolbar — one wrapping row on desktop; phones get search + a Filters button that folds the rest */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-0 sm:flex-none sm:w-64">
            <Search className="absolute left-3 sm:left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 sm:h-3.5 sm:w-3.5 text-muted-foreground pointer-events-none" />
            <Input value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="Search name / email / number" aria-label="Search leads"
              className="pl-9 sm:pl-8 max-sm:h-10 max-sm:rounded-full max-sm:bg-muted/60 max-sm:border-0" />
          </div>
          <Button type="button" variant="outline" size="icon" aria-expanded={filtersOpen} aria-label="Filters"
            className={cn('sm:hidden relative size-10 shrink-0 rounded-full', filtersOpen && 'border-primary/50 bg-primary/5 text-primary-strong')}
            onClick={() => setFiltersOpen(o => !o)}>
            <SlidersHorizontal className="h-4 w-4" />
            {activeFilters > 0 && (
              <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-primary text-primary-foreground text-[10px] font-semibold leading-4 tabular-nums">{activeFilters}</span>
            )}
          </Button>
          <div className={cn('w-full grid grid-cols-2 gap-2 sm:contents', !filtersOpen && 'max-sm:hidden')}>
            <div role="radiogroup" aria-label="Deal source" className="col-span-2 sm:col-span-1 grid grid-cols-2 sm:inline-flex h-9 rounded-md border bg-card p-0.5">
              {(['erp', 'all'] as DealSource[]).map(s => (
                <button key={s} type="button" role="radio" aria-checked={dealSource === s} onClick={() => setDealSource(s)}
                  className={cn('px-3 rounded text-sm font-medium whitespace-nowrap transition-colors',
                    dealSource === s ? 'bg-primary/10 text-primary-strong' : 'text-muted-foreground hover:text-foreground')}>
                  {DEAL_SOURCE_LABEL[s]}
                </button>
              ))}
            </div>
            <Select value={period} onValueChange={v => setPeriod(v as BoardPeriod)}>
              <SelectTrigger aria-label="Period" className="w-full sm:w-40">
                <CalendarDays className="h-4 w-4 text-muted-foreground" />
                <SelectValue>{boardPeriodLabel(period)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {BOARD_PERIODS.map(p => <SelectItem key={p} value={p}>{boardPeriodLabel(p)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={channel} onValueChange={v => setChannel(v as Channel)}>
              <SelectTrigger aria-label="Filter by channel" className="w-full sm:w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(CHANNEL_LABEL) as Channel[]).map(c => <SelectItem key={c} value={c}>{CHANNEL_LABEL[c]}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={brand} onValueChange={v => setBrand(v as WhatsappBrand | 'all')}>
              <SelectTrigger aria-label="Filter by brand" className={cn('w-full sm:w-40', !isAdmin && 'max-sm:col-span-2')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All pipelines</SelectItem>
                {brands.map(b => <SelectItem key={b} value={b}>{WHATSAPP_BRAND_LABELS[b]} pipeline</SelectItem>)}
              </SelectContent>
            </Select>
            {isAdmin && (
              <Select value={owner} onValueChange={setOwner}>
                <SelectTrigger aria-label="Filter by owner" className="w-full sm:w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All sales</SelectItem>
                  <SelectItem value="unassigned">No owner</SelectItem>
                  {salesUsers.map(u => <SelectItem key={u.id} value={u.id}>{u.name ?? u.email}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            <div className="col-span-2 flex items-center justify-between sm:justify-start gap-2 h-9 sm:ml-auto" title="Which tasks the card task icons count">
              <span className="text-xs text-muted-foreground">Card tasks</span>
              <TaskSourceSwitch value={taskSource} onChange={setTaskSource} />
            </div>
          </div>
        </div>
      </div>

      {/* Triage strip — WhatsApp chats nobody has categorised yet. Nothing to sort → one quiet line. */}
      {(channel === 'all' || channel === 'whatsapp') && (
        unsorted.length === 0 ? (
          <div className="rounded-xl border bg-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="flex items-center gap-2 text-sm font-medium">
              <Inbox className="h-4 w-4 text-muted-foreground" /> Uncategorized WhatsApp chats
              <Badge variant="secondary" className="tabular-nums">0</Badge>
            </span>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CheckCircle2 className="h-3.5 w-3.5 text-success" /> All chats categorized
            </span>
          </div>
        ) : (
        <div className="rounded-xl border bg-card">
          <button type="button" aria-expanded={triageOpen} onClick={() => setTriageOpen(o => !o)} className="w-full flex items-center justify-between px-4 py-3">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <Inbox className="h-4 w-4" /> Uncategorized WhatsApp chats
              <Badge variant="secondary" className="bg-warning/15 text-warning tabular-nums">{unsorted.length}</Badge>
            </span>
            {triageOpen ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
          </button>
          {triageOpen && (
            <div className="border-t divide-y max-h-72 overflow-y-auto">
              {unsorted.map(c => (
                <div key={c.id} className="px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div className="min-w-0 flex-1 max-sm:basis-full">
                    <p className="text-sm font-medium truncate">
                      {c.contactName || `+${c.phone}`}
                      <span className="ml-2 text-[11px] font-normal text-muted-foreground">{WHATSAPP_BRAND_LABELS[c.brand]} · {relTime(c.lastMessageAt)}</span>
                      {isAdmin && <span className="ml-2 text-[11px] font-normal text-muted-foreground">· {c.assignedTo ? (c.assignedTo.name ?? c.assignedTo.email) : 'unassigned'}</span>}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">{c.lastMessagePreview || '—'}</p>
                  </div>
                  {/* Phones: own full-width row — chat icon + 4 equal buttons */}
                  <div className="flex items-center gap-1.5 shrink-0 max-sm:w-full max-sm:grid max-sm:grid-cols-[auto_repeat(4,minmax(0,1fr))]">
                    <Button size="icon" variant="ghost" className="size-7 max-sm:size-8" onClick={() => onOpenChat(c.id)} title="Open chat" aria-label="Open chat">
                      <MessageCircle className="h-3.5 w-3.5" />
                    </Button>
                    {TRIAGE_OPTIONS.map(cat => (
                      <Button key={cat} size="sm" variant={cat === 'SALES' ? 'success' : 'outline'} className="h-7 px-2.5 text-xs max-sm:h-8 max-sm:px-1"
                        disabled={triaging === c.id} onClick={() => triage(c, cat)}>
                        {TRIAGE_SHORT[cat]}
                      </Button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        )
      )}

      {/* Board */}
      {loadedKey !== filterKey ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : (
        <>
        <div className="md:hidden space-y-3">
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="icon" className="size-10 shrink-0 rounded-full" disabled={stageIdx === 0} onClick={() => stepStage(-1)} aria-label="Previous stage">
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Select value={mobileStage} onValueChange={v => setMobileStage(v as LeadStage)}>
              <SelectTrigger aria-label="Stage" className="flex-1 min-w-0 h-10 rounded-xl">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COLUMNS.map(st => {
                  const col = byStage[st]
                  return (
                    <SelectItem key={st} value={st}>
                      {LEAD_STAGE_LABEL[st]}
                      <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">{col?.total ?? col?.items.length ?? 0}</span>
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
            <Button type="button" variant="outline" size="icon" className="size-10 shrink-0 rounded-full" disabled={stageIdx === COLUMNS.length - 1} onClick={() => stepStage(1)} aria-label="Next stage">
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          {(() => {
            const col = byStage[mobileStage]
            const items = col?.items ?? []
            const usdTotal = items.reduce((sum, l) => { const v = dealValue(l); return v && v.currency === 'USD' ? sum + v.amount : sum }, 0)
            return (
              <>
                <div className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1 min-w-0">
                    {col && col.total > items.length ? `${items.length} of ${col.total.toLocaleString('en-US')}` : items.length} deal{items.length === 1 ? '' : 's'}
                    {isClosed(mobileStage) && <>{' · '}{periodPicker('-ml-1 data-[size=sm]:h-7 text-xs')}</>}
                  </span>
                  {usdTotal > 0 && <span className="font-medium text-foreground tabular-nums">{money(usdTotal, 'USD')}</span>}
                </div>
                <div className="space-y-2 min-h-40"
                  onTouchStart={e => { swipeStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY } }}
                  onTouchEnd={e => {
                    const t = swipeStart.current; swipeStart.current = null
                    if (!t) return
                    const dx = e.changedTouches[0].clientX - t.x, dy = e.changedTouches[0].clientY - t.y
                    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) stepStage(dx < 0 ? 1 : -1)
                  }}>
                  {items.map(l => renderCard(l, mobileStage))}
                  {items.length === 0 && <p className="rounded-xl border border-dashed py-10 text-center text-sm text-muted-foreground">{isClosed(mobileStage) ? `No ${LEAD_STAGE_LABEL[mobileStage]} deals in this period` : 'No deals in this stage'}</p>}
                  {loadMoreButton(mobileStage, items.length, col?.total ?? 0)}
                </div>
              </>
            )
          })()}
        </div>

        <div className="max-md:hidden flex gap-3 overflow-x-auto pb-2">
          {COLUMNS.map(stage => {
            const col = byStage[stage]
            const items = col?.items ?? []
            const usdTotal = items.reduce((sum, l) => { const v = dealValue(l); return v && v.currency === 'USD' ? sum + v.amount : sum }, 0)
            return (
              <div key={stage}
                onDragOver={e => { if (dragId) { e.preventDefault(); setDropStage(stage) } }}
                onDragLeave={() => setDropStage(s => s === stage ? null : s)}
                onDrop={() => onDrop(stage)}
                className={cn('w-64 shrink-0 rounded-xl border bg-muted/30 flex flex-col max-h-[calc(100vh-18rem)]',
                  dropStage === stage && 'ring-2 ring-primary/50 bg-primary/5')}>
                <div className="px-3 py-2.5 border-b space-y-0.5">
                  <div className="flex items-center justify-between">
                    <Badge className={`${LEAD_STAGE_COLOR[stage]} border-transparent`}>{LEAD_STAGE_LABEL[stage]}</Badge>
                    <span className="text-xs text-muted-foreground tabular-nums" title={col && col.total > items.length ? `${items.length} shown of ${col.total}` : undefined}>
                      {(col?.total ?? items.length).toLocaleString('en-US')}
                    </span>
                  </div>
                  {/* Same height in every column, so the boards line up */}
                  <div className="flex items-center justify-between gap-1 h-5">
                    <span className="text-[10px] text-muted-foreground truncate">
                      {usdTotal > 0 ? money(usdTotal, 'USD') : '\u00a0'}
                    </span>
                    {isClosed(stage) && periodPicker('-mr-1.5')}
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto p-2 space-y-2">
                  {items.map(l => renderCard(l, stage))}
                  {items.length === 0 && <p className="text-xs text-muted-foreground text-center py-4">{isClosed(stage) ? 'None in this period' : '—'}</p>}
                  {loadMoreButton(stage, items.length, col?.total ?? 0)}
                </div>
              </div>
            )
          })}
        </div>
        </>
      )}

      {/* Deal detail — a popup (full screen on phones): who + quick WhatsApp / Email up top, pipeline
          controls on the left, conversation / history on the right */}
      <Dialog open={!!selected} onOpenChange={v => { if (!v) setSelectedId(null) }}>
        <DialogContent
          className="p-0 gap-0 flex flex-col overflow-hidden sm:max-w-5xl max-h-[calc(100dvh-4rem)] md:h-[min(56rem,calc(100dvh-4rem))]
            max-sm:max-w-none max-sm:w-screen max-sm:h-[100dvh] max-sm:max-h-none max-sm:rounded-none max-sm:border-0 max-sm:overflow-y-auto max-sm:overscroll-contain">
          {selected && (() => {
            const value = dealValue(selected)
            const hasChannel = selected._count.inquiries > 0 || selected.whatsappConversations.length > 0 || selected.instagramConversations.length > 0
            const closed = isClosed(selected.stage)
            const showWa = canWhatsapp(selected)
            const showEmail = canEmail(selected)
            const waLabel = selected.whatsappConversations.length > 0 ? 'Open WhatsApp chat' : 'Follow up by WhatsApp'
            const valueBlock = (
              <>
                <p className="text-xl font-semibold tabular-nums leading-tight">{value ? money(value.amount, value.currency) : '—'}</p>
                <p className="text-[11px] text-muted-foreground">
                  {!value ? 'No value yet' : value.estimate ? 'Budget estimate' : selected.booking ? 'Booking total' : 'Quoted amount'}
                </p>
              </>
            )
            const waButton = (className?: string) => showWa ? (
              <Button variant="outline" size="sm" title={waLabel} onClick={() => openWhatsapp(selected)}
                className={cn('text-success border-success/30 hover:bg-success/10 hover:text-success', className)}>
                <MessageCircle className="h-4 w-4" /> WhatsApp
              </Button>
            ) : null
            const emailButton = (className?: string) => showEmail ? (
              <Button variant="outline" size="sm" title="Follow up by Email" onClick={() => setEmailFollowUp(selected)}
                className={cn('text-info border-info/30 hover:bg-info/10 hover:text-info', className)}>
                <Mail className="h-4 w-4" /> Email
              </Button>
            ) : null
            return (
              <>
                {/* ── Header ─────────────────────────────────────────────── */}
                <DialogHeader className="shrink-0 border-b px-5 pt-5 pb-4 pr-12 gap-3 text-left">
                  <div className="flex items-start gap-3">
                    <div className="max-sm:hidden size-11 shrink-0 rounded-full bg-primary/10 text-primary-strong flex items-center justify-center text-sm font-semibold" aria-hidden>
                      {nameInitials(selected.guestName || selected.name)}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      {nameDraft === null ? (
                        <div className="flex items-start gap-1">
                          <DialogTitle className="text-lg font-semibold leading-snug text-primary-strong break-words">{cardTitle(selected)}</DialogTitle>
                          {(!closed || isAdmin) && (
                            <button type="button" onClick={() => setNameDraft(cardTitle(selected))}
                              className="mt-0.5 shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                              title="Rename deal" aria-label="Rename deal">
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ) : (
                        <form className="space-y-1.5" onSubmit={e => { e.preventDefault(); void saveDealName(selected, nameDraft.trim() && nameDraft.trim() !== autoTitle(selected) ? nameDraft : null) }}>
                          <DialogTitle className="sr-only">{cardTitle(selected)}</DialogTitle>
                          <Input autoFocus value={nameDraft} maxLength={300} disabled={nameSaving} aria-label="Deal name"
                            onChange={e => setNameDraft(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setNameDraft(null) } }}
                            className="h-9 text-sm font-medium" />
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button type="submit" size="sm" className="h-7 px-2.5 text-xs" disabled={nameSaving}>
                              {nameSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
                            </Button>
                            <Button type="button" size="sm" variant="ghost" className="h-7 px-2.5 text-xs" disabled={nameSaving} onClick={() => setNameDraft(null)}>Cancel</Button>
                            {selected.customName && (
                              <Button type="button" size="sm" variant="ghost" className="ml-auto h-7 px-2.5 text-xs" disabled={nameSaving}
                                onClick={() => void saveDealName(selected, null)} title={autoTitle(selected)}>
                                Use automatic name
                              </Button>
                            )}
                          </div>
                          {selected.customName && <p className="text-[11px] text-muted-foreground break-words">Automatic: {autoTitle(selected)}</p>}
                        </form>
                      )}
                      <DialogDescription asChild>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                          <Badge className={`${LEAD_STAGE_COLOR[selected.stage]} border-transparent`}>{LEAD_STAGE_LABEL[selected.stage]}</Badge>
                          <span>{WHATSAPP_BRAND_LABELS[selected.brand]}</span>
                          {selected.orderId && (
                            <span className="font-mono" title={selected.freshsalesDealId ? 'Freshsales deal ID (Order ID in Google / Meta uploads)' : 'Order ID in Google / Meta uploads'}>
                              · {selected.orderId}
                            </span>
                          )}
                          <span>· Received {relTime(selected.createdAt)}</span>
                        </div>
                      </DialogDescription>
                    </div>
                    <div className="max-sm:hidden shrink-0 text-right">{valueBlock}</div>
                  </div>

                  {/* Who to contact */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
                    <span className="min-w-0 break-words">
                      {viaAgent(selected) && <span className="text-muted-foreground">Guest <span className="font-medium text-foreground">{selected.guestName}</span> · via </span>}
                      <span className="font-medium">{selected.name}</span>
                      {viaAgent(selected) && selected.agentName && selected.agentName !== selected.name && <span className="text-muted-foreground"> ({selected.agentName})</span>}
                    </span>
                    {selected.phone && (
                      <a href={`tel:${selected.phone.replace(/[^\d+]/g, '')}`} className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground tabular-nums">
                        <Phone className="h-3.5 w-3.5 shrink-0" /> {selected.phone}
                      </a>
                    )}
                    {selected.email && (
                      <span className="flex items-center gap-1.5 min-w-0 text-muted-foreground">
                        <Mail className="h-3.5 w-3.5 shrink-0" /> <span className="truncate select-all">{selected.email}</span>
                      </span>
                    )}
                  </div>
                  <div className="sm:hidden">{valueBlock}</div>

                  {/* Actions — WhatsApp / Email live in the bottom bar on phones */}
                  <div className="flex flex-wrap items-center gap-2">
                    {waButton('max-sm:hidden')}
                    {emailButton('max-sm:hidden')}
                    {selected.leadId && (
                      <Button variant="outline" size="icon" className="size-8 shrink-0" title="Conversations" aria-label="View conversations"
                        onClick={() => setConvoLeadId(selected.leadId)}>
                        <MessagesSquare className="h-4 w-4" />
                      </Button>
                    )}
                    {selected.booking && (
                      <Button variant="outline" size="sm" className="font-mono text-xs" disabled={!onOpenBooking} onClick={() => onOpenBooking?.(selected.booking!.id)} title="Open booking">
                        {selected.booking.bookingCode} · {selected.booking.status.replace(/_/g, ' ')} <ExternalLink className="h-3 w-3" />
                      </Button>
                    )}
                    <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                      {selected.leadId && !closed && (
                        <Button size="sm" variant="ghost" className="text-xs" onClick={() => setNewDealFor(selected)}
                          title="An agent asking for another client? Give that guest a deal of their own.">
                          <Plus className="h-3.5 w-3.5" /> Another guest
                        </Button>
                      )}
                      {!selected.booking && !closed && (
                        <Button size="sm" variant="ghost" className="text-xs" onClick={() => setLinkDeal(selected)}
                          title="Booked under another name (agent's guest, repeat guest)? Link the booking so it moves this deal.">
                          <Link2 className="h-3.5 w-3.5" /> Link booking
                        </Button>
                      )}
                    </div>
                  </div>
                </DialogHeader>

                {/* ── Body: two columns from tablet-landscape up, one scroll on phones ─────────── */}
                <div className="flex-1 min-h-0 overflow-y-auto max-sm:flex-none max-sm:overflow-visible md:overflow-hidden md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]">
                  {/* Left — pipeline controls */}
                  <div className="divide-y md:overflow-y-auto">
                    {/* Closed deal = history: say so up top and point to the guest's live deal, or start a new one */}
                    {closed && (() => {
                      const openOther = personDeals?.find(d => d.id !== selected.id && !isClosed(d.stage)) ?? null
                      const onBoard = openOther && allLeads.some(l => l.id === openOther.id)
                      return (
                        <section className={cn('px-5 py-3.5 space-y-2', selected.stage === 'CLOSED_WON' ? 'bg-success/5' : 'bg-muted/50')}>
                          <p className="text-xs flex items-start gap-1.5">
                            <Lock className="h-3.5 w-3.5 mt-px shrink-0 text-muted-foreground" />
                            <span>
                              <span className="font-medium">{selected.stage === 'CLOSED_WON' ? 'Won' : 'Lost'}{selected.stageUpdatedAt ? ` on ${formatDate(selected.stageUpdatedAt)}` : ''}</span>
                              {' '}— this deal is closed and kept as history{isAdmin ? ' (as admin you can still reopen it below)' : ''}.
                            </span>
                          </p>
                          {openOther ? (
                            <Button size="sm" variant="outline" className="h-8 w-full justify-start text-xs" disabled={!onBoard}
                              title={onBoard ? undefined : 'Not on the board with the current filters'}
                              onClick={() => setSelectedId(openOther.id)}>
                              <ChevronRight className="h-3.5 w-3.5" /> Open deal: <span className="truncate">{openOther.name}</span>
                            </Button>
                          ) : selected.leadId ? (
                            <Button size="sm" variant="brand" className="h-8 w-full text-xs" disabled={personDeals === null} onClick={() => setNewDealFor(selected)}>
                              <Plus className="h-3.5 w-3.5" /> New deal for {selected.name}
                            </Button>
                          ) : selected.customerId && onOpenGuest ? (
                            <Button size="sm" variant="outline" className="h-8 w-full text-xs" onClick={() => onOpenGuest(selected.customerId!)}>
                              Open guest
                            </Button>
                          ) : null}
                        </section>
                      )
                    })()}

                    {/* Stage + owner */}
                    <section className="px-5 py-4 space-y-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5 min-w-0">
                          <p className={SECTION_LABEL}>Stage</p>
                          <Select value={selected.stage} onValueChange={v => changeStage(selected, v as LeadStage)} disabled={busy || (closed && !isAdmin)}>
                            <SelectTrigger aria-label="Move to stage" className="w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {LEAD_STAGES.map(s => <SelectItem key={s} value={s}>{LEAD_STAGE_LABEL[s]}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5 min-w-0">
                          <p className={SECTION_LABEL}>Owner</p>
                          {isAdmin ? (
                            <Select value={selected.owner?.id ?? UNOWNED} onValueChange={v => setOwnerOf(selected, v === UNOWNED ? null : v)} disabled={busy}>
                              <SelectTrigger aria-label="Owner" className="w-full"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value={UNOWNED}>No owner</SelectItem>
                                {selected.owner && !salesUsers.some(u => u.id === selected.owner?.id) && (
                                  <SelectItem value={selected.owner.id}>{selected.owner.name ?? selected.owner.email}</SelectItem>
                                )}
                                {salesUsers.map(u => <SelectItem key={u.id} value={u.id}>{u.name ?? u.email}</SelectItem>)}
                              </SelectContent>
                            </Select>
                          ) : selected.owner ? (
                            <p className="h-9 flex items-center text-sm font-medium">{selected.owner.id === myId ? 'You' : (selected.owner.name ?? selected.owner.email)}</p>
                          ) : closed ? (
                            <p className="h-9 flex items-center text-sm text-muted-foreground">No owner</p>
                          ) : (
                            <Button variant="outline" className="w-full" disabled={busy} onClick={() => myId && setOwnerOf(selected, myId)}>
                              <UserPlus className="h-3.5 w-3.5" /> Claim this deal
                            </Button>
                          )}
                        </div>
                      </div>
                      {isFollowUpDue(selected) ? (
                        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
                          <p className="flex-1 min-w-48 text-xs text-destructive flex items-start gap-1.5">
                            <BellRing className="h-3.5 w-3.5 mt-px shrink-0" />
                            <span>No reply for {FOLLOW_UP_DUE_DAYS}+ days since your last message — time to follow up. Already did it outside the ERP? Log it.</span>
                          </p>
                          {canFollowUp && selected.leadId && (
                            <Button size="sm" variant="outline" className="h-8 shrink-0 bg-card" onClick={() => setLogFollowUpFor(selected)}>
                              <CheckCircle2 className="h-3.5 w-3.5" /> Log follow-up
                            </Button>
                          )}
                        </div>
                      ) : canFollowUp && selected.leadId && CONVERSATION_STAGES.includes(selected.stage) && (
                        <Button size="sm" variant="ghost" className="h-7 -ml-2 px-2 text-xs text-muted-foreground" onClick={() => setLogFollowUpFor(selected)}
                          title="Followed up outside the ERP (own WhatsApp, a call)? Log it — and move the deal if you like.">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Log follow-up done outside the ERP
                        </Button>
                      )}
                      {selected.owner && selected.ownerAssignedAt && !closed && (
                        <p className="text-[11px] text-muted-foreground">
                          Owner assigned {relTime(selected.ownerAssignedAt)}{selected.leadId ? ' · this person’s chats and open deals follow the owner.' : ''}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {!closed && <details className="text-[11px] text-muted-foreground">
                          <summary className="cursor-pointer select-none flex items-center gap-1 w-fit"><Zap className="h-3 w-3" /> How stages move on their own</summary>
                          <p className="mt-1.5 pl-4">First reply from the ERP → Initial Message Sent; customer answers → In Active Communication (once the trip type is set); you write again (any channel) {'≥'}24h after your last message with no answer → 1st, then 2nd Follow-Up, even if they never answered; booking created → Booking Confirmation; invoice generated → Invoice; deposit (DP) confirmed → Won. Moving by hand into In Active Communication or later needs the trip type, and Won needs the payment status.</p>
                        </details>}
                        {selected.assignmentLogs.length > 0 && (
                          <details className="text-[11px] text-muted-foreground">
                            <summary className="cursor-pointer select-none w-fit">Owner history ({selected.assignmentLogs.length})</summary>
                            <ul className="mt-1.5 space-y-0.5 pl-3">
                              {selected.assignmentLogs.map(log => (
                                <li key={log.id}>
                                  {formatDate(log.createdAt)} · {log.fromUser ? (log.fromUser.name ?? log.fromUser.email) : '—'} → {log.toUser ? (log.toUser.name ?? log.toUser.email) : 'No owner'}
                                  <span className="ml-1 italic">({ASSIGN_REASON_LABEL[log.reason]})</span>
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </div>
                    </section>

                    {/* Trip details */}
                    <section className="px-5 py-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className={SECTION_LABEL}>Trip details</p>
                        {selected.leadId && (
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => { setEditLeadId(selected.leadId); setEditDealId(selected.id) }}>
                            <Pencil className="h-3.5 w-3.5" /> Edit
                          </Button>
                        )}
                        {!selected.leadId && selected.customerId && onOpenGuest && (
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onOpenGuest(selected.customerId!)}>
                            Open guest
                          </Button>
                        )}
                      </div>
                      <div className="space-y-1">
                        <p className="text-[11px] text-muted-foreground">Trip type</p>
                        {closed && !isAdmin ? (
                          <p className={cn('text-sm font-medium', !selected.tripType && 'text-muted-foreground font-normal')}>
                            {selected.tripType ? TRIP_TYPE_LABEL[selected.tripType] : '—'}
                          </p>
                        ) : (
                          <Select value={selected.tripType ?? undefined} onValueChange={v => setTripTypeOf(selected, v as DealTripType)} disabled={busy}>
                            <SelectTrigger aria-label="Trip type" className={cn('w-full', !selected.tripType && 'border-warning text-warning')}>
                              <SelectValue placeholder="Set trip type — Private Charter / Open Trip" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="PRIVATE_CHARTER">Private Charter</SelectItem>
                              <SelectItem value="OPEN_TRIP">Open Trip</SelectItem>
                            </SelectContent>
                          </Select>
                        )}
                        {!selected.tripType && !closed && (
                          <p className="text-[11px] text-muted-foreground">Needed before In Active Communication.</p>
                        )}
                      </div>
                      <dl className="grid grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-3 text-sm">
                        {([
                          ['Destination', selected.booking?.destinationRef?.name ?? selected.destination?.name],
                          ['Guests', selected.booking?.guestCount ?? selected.guestCount],
                          ['Trip dates', selected.booking ? formatDate(selected.booking.startDate) : selected.travelStartDate ? formatDate(selected.travelStartDate) : selected.travelSeason],
                          ['Quality', selected.leadQuality],
                          ['Customer last wrote', selected.lastInboundAt ? relTime(selected.lastInboundAt) : null],
                          ['We last wrote', selected.lastOutboundAt ? relTime(selected.lastOutboundAt) : null],
                          ['Received', formatDate(selected.createdAt)],
                        ] as [string, string | number | null | undefined][]).map(([k, v]) => (
                          <div key={k} className="min-w-0">
                            <dt className="text-[11px] text-muted-foreground">{k}</dt>
                            <dd className={cn('font-medium truncate', v == null && 'text-muted-foreground font-normal')}>{v ?? '—'}</dd>
                          </div>
                        ))}
                      </dl>
                    </section>

                    {/* Tasks (Freshsales-style) — each one also sits in its owner's My Works */}
                    <DealTasksSection key={selected.id} dealId={selected.id} dealName={cardTitle(selected)} dealOwnerId={selected.owner?.id ?? null} onChanged={load} />
                  </div>

                  {/* Right — what was said and what came before */}
                  <div className="divide-y border-t md:border-t-0 md:border-l bg-muted/20 md:overflow-y-auto">
                    {/* Channels */}
                    <section className="px-5 py-4 space-y-2">
                      <p className={SECTION_LABEL}>Channels</p>
                      {selected._count.inquiries > 0 && (
                        <button type="button" disabled={!selected.leadId}
                          onClick={() => selected.leadId && setInfoLead({ leadId: selected.leadId, dealId: selected.id })}
                          className="w-full text-left rounded-lg border bg-card p-2.5 text-xs flex items-center gap-1.5 enabled:hover:bg-muted/40 transition-colors">
                          <Globe className="h-3.5 w-3.5 text-muted-foreground" />
                          {selected._count.inquiries} website form{selected._count.inquiries === 1 ? '' : 's'} <span className="text-muted-foreground">— {selected.leadId ? 'view messages' : 'details in the Leads menu'}</span>
                        </button>
                      )}
                      {selected.whatsappConversations.map(c => (
                        <button key={c.id} type="button" onClick={() => onOpenChat(c.id)}
                          className="w-full text-left rounded-lg border bg-card p-2.5 hover:bg-muted/40 transition-colors">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium flex items-center gap-1"><MessageCircle className="h-3.5 w-3.5" style={{ color: WA_GREEN }} /> WhatsApp {WHATSAPP_BRAND_LABELS[c.brand]}</span>
                            <span className="flex items-center gap-1.5 text-muted-foreground">
                              {c.unreadCount > 0 && <span className="rounded-full px-1.5 text-[10px] font-semibold text-white" style={{ backgroundColor: WA_GREEN }}>{c.unreadCount}</span>}
                              {relTime(c.lastMessageAt)}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground line-clamp-2 mt-1">{c.lastMessagePreview || '—'}</p>
                        </button>
                      ))}
                      {selected.instagramConversations.map(c => {
                        const Icon = c.platform === 'MESSENGER' ? Facebook : Instagram
                        return (
                          <button key={c.id} type="button" disabled={!onOpenMetaChat} onClick={() => onOpenMetaChat?.(c.id)}
                            className="w-full text-left rounded-lg border bg-card p-2.5 enabled:hover:bg-muted/40 transition-colors">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-medium flex items-center gap-1">
                                <Icon className="h-3.5 w-3.5" style={{ color: c.platform === 'MESSENGER' ? FB_BLUE : IG_PINK }} />
                                {c.platform === 'MESSENGER' ? 'Messenger' : 'Instagram'}{c.brand ? ` ${WHATSAPP_BRAND_LABELS[c.brand]}` : ''}
                              </span>
                              <span className="text-muted-foreground">{relTime(c.lastMessageAt)}</span>
                            </div>
                            <p className="text-xs text-muted-foreground line-clamp-2 mt-1">{c.lastMessagePreview || '—'}</p>
                          </button>
                        )
                      })}
                      {!hasChannel && <p className="text-xs text-muted-foreground">Manual entry — no form or chat yet.</p>}
                    </section>

                    {/* Deal timeline — enquiries that joined this deal, reopen notes (src/lib/deal-maker.ts).
                        Clicking it opens the lead's details (messages, needs) in a popup. */}
                    {(selected.notes.length > 0 || selected.leadId) && (() => {
                      const openInfo = selected.leadId ? () => setInfoLead({ leadId: selected.leadId!, dealId: selected.id }) : null
                      return (
                        <section className="px-5 py-4 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <p className={SECTION_LABEL}>Deal timeline</p>
                            {openInfo && (
                              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={openInfo}>
                                <FileText className="h-3.5 w-3.5" /> Lead details
                              </Button>
                            )}
                          </div>
                          {selected.notes.length > 0 ? (
                            <ul className="space-y-1">
                              {selected.notes.map(n => (
                                <li key={n.id}>
                                  <button type="button" disabled={!openInfo} onClick={openInfo ?? undefined}
                                    title={openInfo ? 'View lead details' : undefined}
                                    className="w-full text-left text-xs rounded-md -mx-1.5 px-1.5 py-1 enabled:hover:bg-muted/60 transition-colors">
                                    <span className="text-muted-foreground">{formatDate(n.createdAt)}{n.createdBy?.name ? ` · ${n.createdBy.name}` : ''} — </span>
                                    <span className="break-words">{n.body}</span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-xs text-muted-foreground">No timeline entries yet.</p>
                          )}
                        </section>
                      )
                    })()}

                    {/* The same person's other deals — jump between the live one and the closed history */}
                    {personDeals && personDeals.some(d => d.id !== selected.id) && (
                      <section className="px-5 py-4 space-y-2">
                        <p className={cn(SECTION_LABEL, 'flex items-center gap-1.5')}><History className="h-3 w-3" /> Other deals of this contact</p>
                        <ul className="space-y-1">
                          {personDeals.filter(d => d.id !== selected.id).map(d => {
                            const onBoard = allLeads.some(l => l.id === d.id)
                            return (
                              <li key={d.id}>
                                <button type="button" disabled={!onBoard} onClick={() => setSelectedId(d.id)}
                                  title={onBoard ? 'Open this deal' : 'Not on the board with the current filters / period'}
                                  className="w-full text-left rounded-md border bg-card px-2.5 py-2 text-xs flex items-start gap-2 enabled:hover:bg-muted/40 disabled:opacity-70 transition-colors">
                                  <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium', LEAD_STAGE_COLOR[d.stage])}>{LEAD_STAGE_LABEL[d.stage]}</span>
                                  <span className="min-w-0 flex-1">
                                    <span className="block font-medium break-words leading-snug">{d.name}</span>
                                    <span className="block text-[11px] text-muted-foreground">
                                      {WHATSAPP_BRAND_LABELS[d.brand]} · {isClosed(d.stage) && d.stageUpdatedAt ? `closed ${formatDate(d.stageUpdatedAt)}` : `opened ${formatDate(d.createdAt)}`}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      </section>
                    )}

                    {/* Booking history (from the guest this lead became) */}
                    <section className="px-5 py-4">
                      <DealBookingHistory guestId={detailGuestId} currentBookingId={selected.booking?.id} onOpenBooking={onOpenBooking} onOpenGuest={onOpenGuest} />
                    </section>

                    {/* Stage history (parity C2) — when the deal entered each stage; uploads use the first time */}
                    {selected.stageChanges.length > 0 && (
                      <section className="px-5 py-4">
                        <details className="text-xs">
                          <summary className={cn(SECTION_LABEL, 'cursor-pointer select-none w-fit')}>Stage history ({selected.stageChanges.length})</summary>
                          <ul className="mt-2 space-y-1 tabular-nums">
                            {selected.stageChanges.map(c => (
                              <li key={c.id} className="flex flex-wrap gap-x-1.5">
                                <span className="text-muted-foreground">{STAMP.format(new Date(c.changedAt))}</span>
                                <span>{c.fromStage ? `${LEAD_STAGE_LABEL[c.fromStage]} → ` : ''}<span className="font-medium">{LEAD_STAGE_LABEL[c.toStage]}</span></span>
                                <span className="text-muted-foreground">· {c.source === 'MANUAL' ? 'by hand' : c.source === 'FRESHSALES' ? 'Freshsales' : 'automatic'}</span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      </section>
                    )}

                    {/* Freshsales deals + history (the source of truth for this pipeline) */}
                    {selected.leadId && (
                      <section className="px-5 py-4 pb-6">
                        <FreshsalesHistory leadId={selected.leadId} />
                      </section>
                    )}
                  </div>
                </div>

                {/* Phones: WhatsApp / Email always within thumb reach */}
                {(showWa || showEmail) && (
                  <div className="sm:hidden sticky bottom-0 z-10 mt-auto shrink-0 border-t bg-card px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] grid grid-flow-col auto-cols-fr gap-2">
                    {waButton('h-11 text-sm')}
                    {emailButton('h-11 text-sm')}
                  </div>
                )}
              </>
            )
          })()}
        </DialogContent>
      </Dialog>

      {/* ── Follow up by WhatsApp (template — same form as Leads) ── */}
      <Dialog open={!!waFollowUp} onOpenChange={open => { if (!open) setWaFollowUp(null) }}>
        <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Follow up by WhatsApp</DialogTitle>
            <DialogDescription>First message must be an approved template — replies continue in Chat.</DialogDescription>
          </DialogHeader>
          {waFollowUp && (
            <NewChatForm key={waFollowUp.id} onSubmit={sendWhatsappFollowUp} initialPhone={waFollowUp.phone ?? ''} initialName={waFollowUp.guestName || waFollowUp.name} leadId={waFollowUp.leadId ?? undefined} />
          )}
        </DialogContent>
      </Dialog>

      {/* ── Follow up by Email ── */}
      <EmailFollowUpDialog
        recipient={emailFollowUp ? { key: emailFollowUp.id, name: emailFollowUp.name, email: emailFollowUp.email } : null}
        onClose={() => setEmailFollowUp(null)}
        onSent={id => { setEmailFollowUp(null); onOpenEmail?.(id) }}
      />

      {/* ── Every chat / email with this contact, read-only ── */}
      <Dialog open={!!convoLeadId} onOpenChange={open => { if (!open) setConvoLeadId(null) }}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Conversations{selected ? ` · ${selected.name}` : ''}</DialogTitle>
            <DialogDescription>Every chat and email between sales and this contact — open it in the inbox to reply.</DialogDescription>
          </DialogHeader>
          {convoLeadId && <LeadConversations leadId={convoLeadId} onOpen={openConversation} />}
        </DialogContent>
      </Dialog>

      <LeadDetailDialog leadId={infoLead?.leadId ?? null} dealId={infoLead?.dealId} onClose={() => setInfoLead(null)} onOpenProfile={onOpenLead}
        onOpenConversation={t => {
          // Replying happens in the inbox — leave the board for that conversation
          if (t.type === 'whatsapp') onOpenChat(t.id)
          else if (t.type === 'meta') onOpenMetaChat?.(t.id)
          else onOpenEmail?.(t.id)
        }} />
      {newDealFor?.leadId && (
        <NewDealDialog open leadId={newDealFor.leadId} contactName={newDealFor.name} anotherGuest={!isClosed(newDealFor.stage)} defaultBrand={newDealFor.brand}
          onClose={() => setNewDealFor(null)}
          onCreated={async dealId => { setNewDealFor(null); await load(); setPersonDealsTick(t => t + 1); setSelectedId(dealId) }} />
      )}
      <LeadEditSheet open={!!editLeadId} leadId={editLeadId} dealId={editDealId} onClose={() => { setEditLeadId(null); setEditDealId(null) }} onSaved={() => { setEditLeadId(null); setEditDealId(null); load() }} />
      <LinkBookingDialog
        open={!!linkDeal}
        dealId={linkDeal?.id ?? null}
        dealName={linkDeal ? cardTitle(linkDeal) : undefined}
        onClose={() => setLinkDeal(null)}
        onLinked={() => { setLinkDeal(null); load() }}
      />
      <DealRequirementsDialog
        open={!!req}
        dealName={req ? cardTitle(req.target) : undefined}
        stage={req?.stage ?? null}
        missing={req?.missing ?? []}
        amount={req?.target.tripAmount}
        currency={req?.target.tripAmountCurrency}
        brand={req?.target.brand}
        busy={busy}
        onCancel={() => setReq(null)}
        onConfirm={v => req && changeStage(req.target, req.stage, { ...req.given, ...v })}
      />
      <LogFollowUpDialog
        key={logFollowUpFor?.id ?? 'none'}
        dealId={logFollowUpFor?.id ?? null}
        dealName={logFollowUpFor ? cardTitle(logFollowUpFor) : undefined}
        stage={logFollowUpFor?.stage}
        onClose={() => setLogFollowUpFor(null)}
        onLogged={async moveTo => {
          const deal = logFollowUpFor
          setLogFollowUpFor(null)
          await load()
          // Picked a stage → the usual move (Lost reason / Won payment / missing fields popups)
          if (deal && moveTo) await changeStage(deal, moveTo)
        }}
      />
      <LostReasonDialog
        open={!!lostTarget}
        leadName={lostTarget?.name}
        busy={busy}
        onCancel={() => setLostTarget(null)}
        onConfirm={(lostReason, lostNote) => lostTarget && changeStage(lostTarget, 'CLOSED_LOST', { lostReason, lostNote })}
      />
    </div>
  )
}
