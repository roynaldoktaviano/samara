'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { CalendarDays, Loader2, MessageCircle, Search, Clock, Inbox, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Globe, UserPen, Instagram, BellRing, Facebook, Mail, SlidersHorizontal, CheckCircle2, Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { formatDate } from '@/lib/format'
import { roleMatches } from '@/lib/role-utils'
import {
  LEAD_STAGES, LEAD_STAGE_LABEL, LEAD_LOST_REASON_LABEL, CONVERSATION_STAGES, FOLLOW_UP_DUE_DAYS,
  isFollowUpDue, DEAL_PAYMENT_STATUS_LABEL, type LeadStage,
} from '@/lib/lead-pipeline'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { knownDealYacht } from '@/lib/deal-product-interest'
import { useTenantBrands, useKeepBrandInTenant } from '@/hooks/useTenantBrands'
import { WHATSAPP_CHAT_CATEGORY_LABEL, type WhatsappChatCategory } from '@/lib/whatsapp-chat-category'
import LeadEditSheet from '@/components/leads/LeadEditSheet'
import LostReasonDialog from '@/components/leads/LostReasonDialog'
import DealRequirementsDialog, { missingFrom, type DealRequirementValues, type PendingRequirements } from '@/components/leads/DealRequirementsDialog'
import LinkBookingDialog from '@/components/leads/LinkBookingDialog'
import NewDealDialog from '@/components/leads/NewDealDialog'
import NewDealContactPicker, { type DealContactTarget } from '@/components/leads/NewDealContactPicker'
import EmailFollowUpDialog from '@/components/email-inbox/EmailFollowUpDialog'
import { NewChatForm, type NewChatPayload } from '@/components/chat/UnifiedInbox'
import LogFollowUpDialog from '@/components/leads/LogFollowUpDialog'
import type { DealTripType } from '@/lib/deal-name'
import { DealTaskButton, TaskSourceSwitch, useTaskSource } from '@/components/leads/DealTasks'
import DealProfile from '@/components/leads/DealProfile'
import { RecordPage } from '@/components/shared/RecordPage'
import { useDetailHistory } from '@/components/marketing/shared/DetailPage'
import {
  FB_BLUE, IG_PINK, SHORT_DATE, TRIP_TYPE_LABEL, WA_GREEN, dealTitle, dealValue, dealViaAgent, isClosedStage, money, relTime,
  type PipelineLead, type SalesUser,
} from '@/components/leads/pipeline-deal'

// Same columns, same order as the Freshsales Deals board.
const COLUMNS: readonly LeadStage[] = LEAD_STAGES
const TRIAGE_OPTIONS: Exclude<WhatsappChatCategory, 'UNSORTED'>[] = ['SALES', 'GUEST', 'VENDOR', 'SPAM']
const TRIAGE_SHORT: Record<Exclude<WhatsappChatCategory, 'UNSORTED'>, string> = { SALES: 'Sales', GUEST: 'Guest', VENDOR: 'Vendor', SPAM: 'Spam' }
const STAGNANT_HOURS = 24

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

interface Column { stage: LeadStage; items: PipelineLead[]; total: number }
interface UnsortedChat {
  id: string; phone: string; contactName: string | null; brand: WhatsappBrand; lastMessageAt: string
  lastMessagePreview: string | null; unreadCount: number
  assignedTo: { id: string; name: string | null; email: string } | null
}

const QUALITY_COLOR = { HOT: 'bg-destructive/15 text-destructive', WARM: 'bg-warning/15 text-warning', COLD: 'bg-info/15 text-info' }

// Hours the customer has been waiting on a reply — across this lead's WhatsApp chats and the
// lead's own last in/out timestamps (all channels). null = nobody waiting. A WhatsApp chat counts
// as answered when we wrote on any channel after it (asked on WhatsApp, answered by email).
function waitingHours(lead: PipelineLead): number | null {
  const chats = lead.whatsappConversations
  const leadOut = lead.lastOutboundAt ? new Date(lead.lastOutboundAt) : null
  let max: number | null = null
  if (lead.lastInboundAt && (!lead.lastOutboundAt || new Date(lead.lastOutboundAt) < new Date(lead.lastInboundAt))) {
    max = (Date.now() - new Date(lead.lastInboundAt).getTime()) / 3600000
  }
  for (const c of chats) {
    if (!c.lastInboundAt) continue
    if (c.lastOutboundAt && new Date(c.lastOutboundAt) >= new Date(c.lastInboundAt)) continue
    if (leadOut && leadOut >= new Date(c.lastInboundAt)) continue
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
  // Bumped by every board load — an open deal that isn't on the board refetches with it
  const [loadTick, setLoadTick] = useState(0)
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
  // Deal page (DealProfile.tsx) shown instead of the board — in browser history, so the phone /
  // browser Back button returns to the board.
  const [selectedId, openDealId, closeDeal, swapDealId] = useDetailHistory('pipelineDeal')
  const [editLeadId, setEditLeadId] = useState<string | null>(null)
  const [editDealId, setEditDealId] = useState<string | null>(null)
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
  // The open deal's card as last seen — a deal opened by id (My Works, a contact's deal) that the
  // filters keep off the board, or one that left it (moved out of the period) while open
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
    setLoadTick(t => t + 1)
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
  const boardCard = selectedId ? allLeads.find(l => l.id === selectedId) ?? null : null
  const selected = boardCard ?? (selectedId && extraCard?.id === selectedId ? extraCard : null)

  // A deal page whose deal isn't on the board (My Works, a contact's deal, Back to an earlier deal,
  // or it left the board after a move) — fetched by id, again after every board refresh so it stays live.
  const offBoardId = selectedId && !boardCard ? selectedId : null
  useEffect(() => {
    if (!offBoardId) return
    let alive = true
    fetch(`/api/sales-pipeline?dealId=${encodeURIComponent(offBoardId)}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!alive) return
        if (d?.card) setExtraCard(d.card)
        else { toast.error('This deal is not available to you on Deals'); closeDeal() }
      })
      .catch(() => {})
    return () => { alive = false }
  }, [offBoardId, loadTick, closeDeal])

  // My Works "Open deal" / a contact's deal → its page
  const deepLinkDone = useRef(onDeepLinkHandled)
  useEffect(() => { deepLinkDone.current = onDeepLinkHandled })
  useEffect(() => {
    if (!deepLinkId) return
    openDealId(deepLinkId)
    deepLinkDone.current?.()
  }, [deepLinkId, openDealId])

  // The person's deals changed (New deal) — the deal page reloads them
  const [newDealFor, setNewDealFor] = useState<PipelineLead | null>(null)
  // "New deal" button on the board: pick the contact, then the trip (NewDealContactPicker → NewDealDialog)
  const [pickContactOpen, setPickContactOpen] = useState(false)
  const [newDealContact, setNewDealContact] = useState<DealContactTarget | null>(null)
  const [personDealsTick, setPersonDealsTick] = useState(0)

  // Deal page: its place in its board column, for the previous / next arrows
  const selectedCol = selected ? byStage[selected.stage]?.items ?? [] : []
  const selectedIdx = selected ? selectedCol.findIndex(l => l.id === selected.id) : -1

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


  function onDrop(stage: LeadStage) {
    const lead = allLeads.find(l => l.id === dragId)
    setDragId(null)
    setDropStage(null)
    if (lead) changeStage(lead, stage)
  }
  const isClosed = isClosedStage
  const cardTitle = dealTitle
  const viaAgent = dealViaAgent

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
                        onClick={() => { setExtraCard(l); openDealId(l.id) }}
                        className={cn('rounded-lg border bg-card p-3.5 max-md:rounded-xl shadow-xs cursor-pointer hover:shadow-md hover:border-info/30 transition-[box-shadow,border-color] space-y-1.5',
                          overdue && 'border-destructive/40 bg-destructive/5',
                          dragId === l.id && 'opacity-50')}>
                        <div className="flex items-start justify-between gap-2">
                          {/* Freshsales-style card (Roy, 19 Dec 2026): blue 15px name, then value • agent, then trip in grey */}
                          <p className={cn('min-w-0 text-[15px] font-medium leading-snug line-clamp-3 break-words', overdue ? 'text-destructive' : 'text-info')} title={cardTitle(l)}>{cardTitle(l)}</p>
                          <span className="flex items-center gap-1.5 shrink-0">
                            {unread > 0 && <span className="rounded-full px-1.5 text-[10px] font-semibold text-white" style={{ backgroundColor: WA_GREEN }}>{unread}</span>}
                            <ChannelIcons lead={l} />
                          </span>
                        </div>
                        {(value || viaAgent(l)) && (
                          <p className="flex items-center gap-1.5 min-w-0 text-sm text-muted-foreground">
                            {value && (
                              <span className="shrink-0 tabular-nums">
                                {money(value.amount, value.currency)}
                                {value.estimate && <span className="ml-1 text-[10px]">budget</span>}
                              </span>
                            )}
                            {value && viaAgent(l) && <span aria-hidden className="size-1 shrink-0 rounded-full bg-muted-foreground/60" />}
                            {viaAgent(l) && <span className="truncate text-info" title={`Enquiry from ${viaAgent(l)}`}>{viaAgent(l)}</span>}
                          </p>
                        )}
                        {summary && <p className="text-sm text-muted-foreground truncate">{summary}</p>}
                        {l.request && (
                          <p className="text-xs leading-snug text-foreground/80 line-clamp-2 [overflow-wrap:anywhere] border-l-2 border-info/40 pl-2" title={l.request}>{l.request}</p>
                        )}
                        {l.booking && (
                          <p className="text-xs text-muted-foreground truncate">
                            {l.booking.bookingCode} · {l.booking.status.replace(/_/g, ' ')}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-1">
                          {Array.from(new Set(l.whatsappConversations.map(c => c.brand))).map(b => (
                            <span key={b} className="text-[10px] rounded bg-success/10 text-success px-1.5 py-0.5">{WHATSAPP_BRAND_LABELS[b]}</span>
                          ))}
                          {l.leadQuality && <span className={`text-[10px] rounded px-1.5 py-0.5 ${QUALITY_COLOR[l.leadQuality]}`}>{l.leadQuality}</span>}
                          {!l.owner && <span className="text-[10px] rounded bg-warning/10 text-warning px-1.5 py-0.5">No owner</span>}
                          {!l.tripType && !isClosed(stage) && <span className="text-[10px] rounded bg-warning/10 text-warning px-1.5 py-0.5" title="Trip type not set — fill in Private Charter / Open Trip">Trip type?</span>}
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
                        <div className="flex items-center justify-between gap-2 pt-0.5 text-xs text-muted-foreground">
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
    <div>
      {/* Deal page — laid out like the Contact page (src/components/shared/RecordPage.tsx). The board
          stays mounted (hidden) under it, so Back keeps filters, loaded columns and scroll. */}
      {selectedId && (selected ? (
        <DealProfile
          key={selected.id}
          deal={selected}
          isAdmin={isAdmin}
          myId={myId}
          canFollowUp={canFollowUp}
          salesUsers={salesUsers}
          busy={busy}
          reloadKey={personDealsTick}
          position={selectedIdx >= 0 ? { index: selectedIdx, total: selectedCol.length } : null}
          onPrev={selectedIdx > 0 ? () => swapDealId(selectedCol[selectedIdx - 1].id) : undefined}
          onNext={selectedIdx >= 0 && selectedIdx < selectedCol.length - 1 ? () => swapDealId(selectedCol[selectedIdx + 1].id) : undefined}
          onBack={closeDeal}
          onChanged={load}
          onOpenDeal={id => { const card = allLeads.find(l => l.id === id); if (card) setExtraCard(card); openDealId(id) }}
          onChangeStage={stage => changeStage(selected, stage)}
          onSetOwner={ownerId => setOwnerOf(selected, ownerId)}
          onSetTripType={tripType => setTripTypeOf(selected, tripType)}
          onWhatsapp={canWhatsapp(selected) ? () => openWhatsapp(selected) : undefined}
          onEmail={canEmail(selected) ? () => setEmailFollowUp(selected) : undefined}
          onLogFollowUp={() => setLogFollowUpFor(selected)}
          onNewDeal={() => setNewDealFor(selected)}
          onLinkBooking={() => setLinkDeal(selected)}
          onEdit={() => { if (selected.leadId) { setEditLeadId(selected.leadId); setEditDealId(selected.id) } }}
          onOpenChat={onOpenChat}
          onOpenMetaChat={onOpenMetaChat}
          onOpenEmail={onOpenEmail}
          onOpenBooking={onOpenBooking}
          onOpenGuest={onOpenGuest}
          onOpenLead={onOpenLead}
        />
      ) : (
        <RecordPage backLabel="Deals" onBack={closeDeal} loading aside={null} tabs={[]} tab="" onTabChange={() => {}}>{null}</RecordPage>
      ))}

      <div className={selectedId ? 'hidden' : 'space-y-4'}>
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-2xl font-bold tracking-tight">Deals</h2>
            <p className="max-sm:hidden text-sm text-muted-foreground max-w-4xl">One card per deal from website, WhatsApp, Instagram, email and manual entry. Cards move on their own as you chat, book and invoice — drag to move by hand. Won and Lost deals are read-only.</p>
          </div>
          {/* A deal made by hand for any contact — always a new one, next to their other deals */}
          {canFollowUp && (
            <Button type="button" variant="brand" className="shrink-0 max-sm:rounded-full" onClick={() => setPickContactOpen(true)}>
              <Plus className="h-4 w-4" /> New deal
            </Button>
          )}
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
                <div className="flex items-center justify-between gap-2 px-1 text-[13px] text-muted-foreground">
                  <span className="flex items-center gap-1 min-w-0">
                    {col && col.total > items.length ? `${items.length} of ${col.total.toLocaleString('en-US')}` : items.length} deal{items.length === 1 ? '' : 's'}
                    {isClosed(mobileStage) && <>{' · '}{periodPicker('-ml-1 data-[size=sm]:h-7 text-xs')}</>}
                  </span>
                  <span className="shrink-0">Total revenue <span className="font-semibold text-foreground tabular-nums">{money(usdTotal, 'USD')}</span></span>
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
                className={cn('w-72 shrink-0 rounded-xl border bg-muted/30 flex flex-col max-h-[calc(100vh-18rem)]',
                  dropStage === stage && 'ring-2 ring-primary/50 bg-primary/5')}>
                <div className="px-3.5 py-3 border-b space-y-1">
                  <p className="text-[15px] font-semibold leading-tight truncate"
                    title={col && col.total > items.length ? `${items.length} shown of ${col.total}` : undefined}>
                    {LEAD_STAGE_LABEL[stage]} <span className="tabular-nums">({(col?.total ?? items.length).toLocaleString('en-US')})</span>
                  </p>
                  {/* Same height in every column, so the boards line up */}
                  <div className="flex items-center justify-between gap-1 h-5">
                    <span className="text-[13px] text-muted-foreground truncate">
                      Total revenue <span className="font-semibold text-foreground tabular-nums">{money(usdTotal, 'USD')}</span>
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

      </div>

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

      {pickContactOpen && (
        <NewDealContactPicker onClose={() => setPickContactOpen(false)}
          onPick={target => { setPickContactOpen(false); setNewDealContact(target) }} />
      )}
      {newDealContact && (
        <NewDealDialog open leadId={newDealContact.leadId} customerId={newDealContact.leadId ? null : newDealContact.customerId}
          contactName={newDealContact.name}
          onClose={() => setNewDealContact(null)}
          onCreated={async dealId => { setNewDealContact(null); await load(); setPersonDealsTick(t => t + 1); openDealId(dealId) }} />
      )}
      {newDealFor?.leadId && (
        <NewDealDialog open leadId={newDealFor.leadId} contactName={newDealFor.name} anotherGuest={!isClosed(newDealFor.stage)} defaultBrand={newDealFor.brand}
          onClose={() => setNewDealFor(null)}
          onCreated={async dealId => { setNewDealFor(null); await load(); setPersonDealsTick(t => t + 1); openDealId(dealId) }} />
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
