'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { CalendarDays, Loader2, MessageCircle, Search, Pencil, Clock, Inbox, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Globe, UserPen, UserPlus, Instagram, BellRing, Zap, Facebook, Lock, FileText, Link2, Plus, History } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import { formatDate } from '@/lib/format'
import { roleMatches } from '@/lib/role-utils'
import {
  LEAD_STAGES, LEAD_STAGE_COLOR, LEAD_STAGE_LABEL, LEAD_LOST_REASON_LABEL, CONVERSATION_STAGES, FOLLOW_UP_DUE_DAYS,
  isFollowUpDue, DEAL_PAYMENT_STATUS_LABEL, type LeadStage, type LeadLostReason, type DealPaymentStatus,
} from '@/lib/lead-pipeline'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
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
export default function SalesPipeline({ onOpenChat, onOpenMetaChat, onOpenEmail, onOpenBooking, onOpenGuest, deepLinkId, onDeepLinkHandled }: {
  onOpenChat: (conversationId: string) => void
  /** A deal to open on arrival (My Works "Open deal") — fetched by id when it isn't on the board. */
  deepLinkId?: string | null
  onDeepLinkHandled?: () => void
  onOpenMetaChat?: (conversationId: string) => void
  onOpenEmail?: (conversationId: string) => void
  onOpenBooking?: (bookingId: string) => void
  onOpenGuest?: (guestId: string) => void
}) {
  const { data: session } = useSession()
  const role = (session?.user as { role?: string })?.role ?? ''
  const isAdmin = roleMatches(role, ['ADMIN'])
  const myId = session?.user?.id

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
        else toast.error('This deal is not available to you on the Sales Pipeline')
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
      setReq({ target: lead, stage, missing: [...(!lead.tripType ? ['tripType' as const] : []), 'paymentStatus', 'amount'], given: {} })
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
                          <span className="flex items-center gap-2 shrink-0">
                          {waiting !== null && (
                            <span className={cn('flex items-center gap-0.5 font-medium shrink-0', waiting >= STAGNANT_HOURS ? 'text-destructive' : 'text-warning')}
                              title="Guest's last message has no reply yet">
                              <Clock className="h-3 w-3" /> No reply {waiting < 1 ? `${Math.max(1, Math.round(waiting * 60))} min` : `${Math.floor(waiting)}h`}
                            </span>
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
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Sales Pipeline</h2>
          <p className="max-sm:hidden text-sm text-muted-foreground">One card per deal from website, WhatsApp, Instagram, email and manual entry. Cards move on their own as you chat, book and invoice — drag to move by hand. Won and Lost deals are read-only.</p>
        </div>
        {/* Phones: search full width, dropdowns in a 2-column grid */}
        <div className="w-full sm:w-auto grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <div className="relative col-span-2 sm:w-56">
            <Search className="absolute left-3 sm:left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 sm:h-3.5 sm:w-3.5 text-muted-foreground pointer-events-none" />
            <Input value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="Search name / email / number" aria-label="Search leads"
              className="pl-9 sm:pl-8 max-sm:h-10 max-sm:rounded-full max-sm:bg-muted/60 max-sm:border-0" />
          </div>
          <RadioGroup value={dealSource} onValueChange={v => setDealSource(v as DealSource)} aria-label="Deal source"
            className="col-span-2 flex items-center gap-4 h-9 px-3 rounded-md border bg-card">
            {(['erp', 'all'] as DealSource[]).map(s => (
              <label key={s} className="flex items-center gap-2 text-sm cursor-pointer whitespace-nowrap">
                <RadioGroupItem value={s} />
                {DEAL_SOURCE_LABEL[s]}
              </label>
            ))}
          </RadioGroup>
          <div className="col-span-2 flex items-center gap-2 h-9" title="Which tasks the card task icons count">
            <span className="text-xs text-muted-foreground">Tasks</span>
            <TaskSourceSwitch value={taskSource} onChange={setTaskSource} />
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
            <SelectTrigger aria-label="Filter by brand" className="w-full sm:w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All pipelines</SelectItem>
              {brands.map(b => <SelectItem key={b} value={b}>{WHATSAPP_BRAND_LABELS[b]} pipeline</SelectItem>)}
            </SelectContent>
          </Select>
          {isAdmin && (
            <Select value={owner} onValueChange={setOwner}>
              <SelectTrigger aria-label="Filter by owner" className="w-full sm:w-44 max-sm:col-span-2"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sales</SelectItem>
                <SelectItem value="unassigned">No owner</SelectItem>
                {salesUsers.map(u => <SelectItem key={u.id} value={u.id}>{u.name ?? u.email}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      {/* Triage strip — WhatsApp chats nobody has categorised yet */}
      {(channel === 'all' || channel === 'whatsapp') && (
        <div className="rounded-xl border bg-card">
          <button type="button" aria-expanded={triageOpen} onClick={() => setTriageOpen(o => !o)} className="w-full flex items-center justify-between px-4 py-3">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <Inbox className="h-4 w-4" /> Uncategorized WhatsApp chats
              <Badge variant="secondary" className={unsorted.length ? 'bg-warning/15 text-warning' : ''}>{unsorted.length}</Badge>
            </span>
            {triageOpen ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
          </button>
          {triageOpen && (
            <div className="border-t divide-y max-h-72 overflow-y-auto">
              {unsorted.length === 0 ? (
                <p className="px-4 py-4 text-sm text-muted-foreground">All chats have been categorized.</p>
              ) : unsorted.map(c => (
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
                      <Button key={cat} size="sm" variant={cat === 'SALES' ? 'default' : 'outline'} className="h-7 px-2.5 text-xs max-sm:h-8 max-sm:px-1"
                        style={cat === 'SALES' ? { backgroundColor: WA_GREEN } : undefined}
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

      {/* Lead detail */}
      <Sheet open={!!selected} onOpenChange={v => { if (!v) setSelectedId(null) }}>
        <SheetContent className="w-full sm:max-w-md overflow-y-auto p-0 gap-0">
          {selected && (() => {
            const value = dealValue(selected)
            const contact = [selected.phone, selected.email].filter(Boolean).join(' · ')
            const hasChannel = selected._count.inquiries > 0 || selected.whatsappConversations.length > 0 || selected.instagramConversations.length > 0
            return (
              <div className="divide-y">
                {/* Deal header — same name as on the card, the guest page and booking history */}
                <div className="px-5 pt-5 pb-4 pr-12 space-y-2">
                  {nameDraft === null ? (
                    <div className="flex items-start gap-1.5">
                      <SheetTitle className="text-base font-semibold leading-snug text-primary break-words">{cardTitle(selected)}</SheetTitle>
                      {(!isClosed(selected.stage) || isAdmin) && (
                        <button type="button" onClick={() => setNameDraft(cardTitle(selected))}
                          className="mt-0.5 shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                          title="Rename deal" aria-label="Rename deal">
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ) : (
                    <form className="space-y-1.5" onSubmit={e => { e.preventDefault(); void saveDealName(selected, nameDraft.trim() && nameDraft.trim() !== autoTitle(selected) ? nameDraft : null) }}>
                      <SheetTitle className="sr-only">{cardTitle(selected)}</SheetTitle>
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
                  <p className="text-[11px] text-muted-foreground flex flex-wrap gap-x-2">
                    <span>{WHATSAPP_BRAND_LABELS[selected.brand]}</span>
                    {selected.orderId && <span className="font-mono" title={selected.freshsalesDealId ? 'Freshsales deal ID (Order ID in Google / Meta uploads)' : 'Order ID in Google / Meta uploads'}>Order ID {selected.orderId}</span>}
                  </p>
                  <p className="text-sm text-muted-foreground break-words">
                    {viaAgent(selected) && <span>Guest <span className="font-medium text-foreground">{selected.guestName}</span> · via </span>}
                    <span className="font-medium text-foreground">{selected.name}</span>
                    {viaAgent(selected) && selected.agentName && selected.agentName !== selected.name && <span> ({selected.agentName})</span>}
                    {contact && <> · {contact}</>}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xl font-semibold tabular-nums">{value ? money(value.amount, value.currency) : '—'}</span>
                    {value?.estimate && <span className="text-[11px] text-muted-foreground">budget estimate</span>}
                    {selected.booking && (
                      <button type="button" disabled={!onOpenBooking} onClick={() => onOpenBooking?.(selected.booking!.id)}
                        className="ml-auto text-[11px] font-mono rounded bg-muted px-1.5 py-0.5 enabled:hover:bg-primary/15 enabled:hover:text-primary transition-colors"
                        title="Open booking">
                        {selected.booking.bookingCode} · {selected.booking.status.replace(/_/g, ' ')}
                      </button>
                    )}
                    {selected.leadId && !isClosed(selected.stage) && (
                      <Button size="sm" variant="outline" className={cn('h-7 px-2 text-xs', !selected.booking && 'ml-auto')} onClick={() => setNewDealFor(selected)}
                        title="An agent asking for another client? Give that guest a deal of their own.">
                        <Plus className="h-3.5 w-3.5" /> Another guest
                      </Button>
                    )}
                    {!selected.booking && !isClosed(selected.stage) && (
                      <Button size="sm" variant="outline" className={cn('h-7 px-2 text-xs', !selected.leadId && 'ml-auto')} onClick={() => setLinkDeal(selected)}
                        title="Booked under another name (agent's guest, repeat guest)? Link the booking so it moves this deal.">
                        <Link2 className="h-3.5 w-3.5" /> Link booking
                      </Button>
                    )}
                  </div>
                </div>

                {/* Closed deal = history: say so up top and point to the guest's live deal, or start a new one */}
                {isClosed(selected.stage) && (() => {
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

                {/* Stage */}
                <section className="px-5 py-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Stage</p>
                    <Badge className={`${LEAD_STAGE_COLOR[selected.stage]} border-transparent`}>{LEAD_STAGE_LABEL[selected.stage]}</Badge>
                  </div>
                  <Select value={selected.stage} onValueChange={v => changeStage(selected, v as LeadStage)} disabled={busy || (isClosed(selected.stage) && !isAdmin)}>
                    <SelectTrigger aria-label="Move to stage" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {LEAD_STAGES.map(s => <SelectItem key={s} value={s}>{LEAD_STAGE_LABEL[s]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {isFollowUpDue(selected) && (
                    <p className="text-[11px] text-destructive flex items-center gap-1"><BellRing className="h-3 w-3" /> No reply for {FOLLOW_UP_DUE_DAYS}+ days since your last message — time to follow up.</p>
                  )}
                  {!isClosed(selected.stage) && <details className="text-[11px] text-muted-foreground">
                    <summary className="cursor-pointer select-none flex items-center gap-1 w-fit"><Zap className="h-3 w-3" /> How stages move on their own</summary>
                    <p className="mt-1.5 pl-4">First reply from the ERP → Initial Message Sent; customer answers → In Active Communication (once the trip type is set); you write again {'≥'}24h later with no answer → 1st / 2nd Follow-Up; booking created → Booking Confirmation; invoice generated → Invoice; deposit (DP) confirmed → Won. Moving by hand into In Active Communication or later needs the trip type, and Won needs the payment status.</p>
                  </details>}
                </section>

                {/* Owner */}
                <section className="px-5 py-4 space-y-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Owner</p>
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
                    <p className="text-sm font-medium">{selected.owner.id === myId ? 'You' : (selected.owner.name ?? selected.owner.email)}</p>
                  ) : isClosed(selected.stage) ? (
                    <p className="text-sm text-muted-foreground">No owner</p>
                  ) : (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => myId && setOwnerOf(selected, myId)}>
                      <UserPlus className="h-3.5 w-3.5" /> Claim this deal
                    </Button>
                  )}
                  {selected.owner && selected.ownerAssignedAt && !selected.stage.startsWith('CLOSED') && (
                    <p className="text-[11px] text-muted-foreground">
                      Assigned {relTime(selected.ownerAssignedAt)}{selected.leadId ? ' · this person’s chats and open deals follow the owner.' : ''}
                    </p>
                  )}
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
                </section>

                {/* Tasks (Freshsales-style) — each one also sits in its owner's My Works */}
                <DealTasksSection key={selected.id} dealId={selected.id} dealName={cardTitle(selected)} dealOwnerId={selected.owner?.id ?? null} onChanged={load} />

                {/* Trip details */}
                <section className="px-5 py-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Trip details</p>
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
                    {isClosed(selected.stage) && !isAdmin ? (
                      <p className={cn('text-sm font-medium', !selected.tripType && 'text-muted-foreground font-normal')}>
                        {selected.tripType === 'PRIVATE_CHARTER' ? 'Private Charter' : selected.tripType === 'OPEN_TRIP' ? 'Open Trip' : '—'}
                      </p>
                    ) : (
                    <Select value={selected.tripType ?? undefined} onValueChange={v => setTripTypeOf(selected, v as DealTripType)}
                      disabled={busy}>
                      <SelectTrigger aria-label="Trip type"
                        className={cn('w-full', !selected.tripType && 'border-warning text-warning')}>
                        <SelectValue placeholder="Set trip type — Private Charter / Open Trip" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="PRIVATE_CHARTER">Private Charter</SelectItem>
                        <SelectItem value="OPEN_TRIP">Open Trip</SelectItem>
                      </SelectContent>
                    </Select>
                    )}
                    {!selected.tripType && !isClosed(selected.stage) && (
                      <p className="text-[11px] text-muted-foreground">Needed before In Active Communication.</p>
                    )}
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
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

                {/* Deal timeline — enquiries that joined this deal, reopen notes (src/lib/deal-maker.ts).
                    Clicking it opens the lead's details (messages, needs) in a popup. */}
                {(selected.notes.length > 0 || selected.leadId) && (() => {
                  const openInfo = selected.leadId ? () => setInfoLead({ leadId: selected.leadId!, dealId: selected.id }) : null
                  return (
                    <section className="px-5 py-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Deal timeline</p>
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

                {/* Stage history (parity C2) — when the deal entered each stage; uploads use the first time */}
                {selected.stageChanges.length > 0 && (
                  <section className="px-5 py-4 space-y-2">
                    <details className="text-xs">
                      <summary className="cursor-pointer select-none w-fit text-xs font-medium uppercase tracking-wide text-muted-foreground">Stage history ({selected.stageChanges.length})</summary>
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

                {/* The same person's other deals — jump between the live one and the closed history */}
                {personDeals && personDeals.some(d => d.id !== selected.id) && (
                  <section className="px-5 py-4 space-y-2">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground flex items-center gap-1.5"><History className="h-3 w-3" /> Other deals of this contact</p>
                    <ul className="space-y-1">
                      {personDeals.filter(d => d.id !== selected.id).map(d => {
                        const onBoard = allLeads.some(l => l.id === d.id)
                        return (
                          <li key={d.id}>
                            <button type="button" disabled={!onBoard} onClick={() => setSelectedId(d.id)}
                              title={onBoard ? 'Open this deal' : 'Not on the board with the current filters / period'}
                              className="w-full text-left rounded-md border px-2.5 py-2 text-xs flex items-start gap-2 enabled:hover:bg-muted/40 disabled:opacity-70 transition-colors">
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

                {/* Freshsales deals + history (the source of truth for this pipeline) */}
                <section className="px-5 py-4">
                  {selected.leadId ? <FreshsalesHistory leadId={selected.leadId} /> : null}
                </section>

                {/* Channels */}
                <section className="px-5 py-4 pb-6 space-y-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Channels</p>
                  {selected._count.inquiries > 0 && (
                    <button type="button" disabled={!selected.leadId}
                      onClick={() => selected.leadId && setInfoLead({ leadId: selected.leadId, dealId: selected.id })}
                      className="w-full text-left rounded-lg border p-2.5 text-xs flex items-center gap-1.5 enabled:hover:bg-muted/40 transition-colors">
                      <Globe className="h-3.5 w-3.5 text-muted-foreground" />
                      {selected._count.inquiries} website form(s) <span className="text-muted-foreground">— {selected.leadId ? 'view messages' : 'details in the Leads menu'}</span>
                    </button>
                  )}
                  {selected.whatsappConversations.map(c => (
                    <button key={c.id} type="button" onClick={() => onOpenChat(c.id)}
                      className="w-full text-left rounded-lg border p-2.5 hover:bg-muted/40 transition-colors">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium flex items-center gap-1"><MessageCircle className="h-3.5 w-3.5" style={{ color: WA_GREEN }} /> WhatsApp {WHATSAPP_BRAND_LABELS[c.brand]}</span>
                        <span className="text-muted-foreground">{relTime(c.lastMessageAt)}</span>
                      </div>
                      <p className="text-xs text-muted-foreground truncate mt-1">{c.lastMessagePreview || '—'}</p>
                    </button>
                  ))}
                  {selected.instagramConversations.map(c => {
                    const Icon = c.platform === 'MESSENGER' ? Facebook : Instagram
                    return (
                      <button key={c.id} type="button" disabled={!onOpenMetaChat} onClick={() => onOpenMetaChat?.(c.id)}
                        className="w-full text-left rounded-lg border p-2.5 enabled:hover:bg-muted/40 transition-colors">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium flex items-center gap-1">
                            <Icon className="h-3.5 w-3.5" style={{ color: c.platform === 'MESSENGER' ? FB_BLUE : IG_PINK }} />
                            {c.platform === 'MESSENGER' ? 'Messenger' : 'Instagram'}{c.brand ? ` ${WHATSAPP_BRAND_LABELS[c.brand]}` : ''}
                          </span>
                          <span className="text-muted-foreground">{relTime(c.lastMessageAt)}</span>
                        </div>
                        <p className="text-xs text-muted-foreground truncate mt-1">{c.lastMessagePreview || '—'}</p>
                      </button>
                    )
                  })}
                  {!hasChannel && <p className="text-xs text-muted-foreground">Manual entry — no form or chat yet.</p>}
                </section>
              </div>
            )
          })()}
        </SheetContent>
      </Sheet>

      <LeadDetailDialog leadId={infoLead?.leadId ?? null} dealId={infoLead?.dealId} onClose={() => setInfoLead(null)}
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
        busy={busy}
        onCancel={() => setReq(null)}
        onConfirm={v => req && changeStage(req.target, req.stage, { ...req.given, ...v })}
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
