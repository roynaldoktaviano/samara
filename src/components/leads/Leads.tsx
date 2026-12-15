'use client'

import { useState, useEffect, useCallback } from 'react'
import EmailFollowUpDialog from '@/components/email-inbox/EmailFollowUpDialog'
import { useSession } from 'next-auth/react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { StatusBadge } from '@/components/ui/status-badge'
import { formatDate } from '@/lib/format'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tag, UserPlus, Plus, Edit, MessageCircle, Send, Search, Mail, Phone, ChevronRight, ChevronLeft, Trash2, X, Globe, RotateCw, Download, ArrowUp, ArrowDown, Target, AlertTriangle, Loader2, Ship, AtSign, Instagram, Facebook, MessagesSquare, HelpCircle, Briefcase, MoreHorizontal, UserRound, MapPin, CalendarDays, Users, Star, Wallet, Clock, LayoutGrid, Inbox, Route, FileDown, MailCheck } from 'lucide-react'
import LeadEditSheet from '@/components/leads/LeadEditSheet'
import LostReasonDialog from '@/components/leads/LostReasonDialog'
import { leadDealName, type DealTripType } from '@/lib/deal-name'
import DealRequirementsDialog, { missingFrom, type DealRequirementValues, type PendingRequirements } from '@/components/leads/DealRequirementsDialog'
import { isHttpUrl } from '@/lib/url-safety'
import { WebsiteJourney } from '@/components/shared/WebsiteJourney'
import { DealAttributionList } from '@/components/shared/DealAttributionList'
import { AdConsentBadge } from '@/components/shared/AdConsentBadge'
import { InquiryAttributionDialog, WaMatchBadge, hasAttribution, hasWaBadge, type AttributionInquiry } from '@/components/shared/InquiryAttributionDialog'
import { LEAD_ORIGINS, LEAD_ORIGIN_LABEL, LEAD_ORIGIN_COLOR, INQUIRY_FORM_LABEL, classifyLeadOrigin, formPageLabel, type LeadOrigin } from '@/lib/lead-origin'
import FreshsalesImportModal from '@/components/shared/FreshsalesImportModal'
import { LEAD_ENTRY_SOURCES, LEAD_ENTRY_SOURCE_LABEL, type LeadEntrySource } from '@/lib/lead-entry-source'
import { LEAD_TAGS, LEAD_TAG_LABEL, type LeadTag } from '@/lib/lead-tags'
import { LEAD_STAGES, LEAD_STAGE_LABEL, LEAD_STAGE_COLOR, type LeadStage } from '@/lib/lead-pipeline'
import { toast } from 'sonner'
import { NewChatForm, type NewChatPayload } from '@/components/chat/UnifiedInbox'
import DealBookingHistory from '@/components/leads/DealBookingHistory'
import LeadConversations, { type OpenConversation } from '@/components/leads/LeadConversations'
import FreshsalesHistory from '@/components/freshsales/FreshsalesHistory'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { useTenantBrands } from '@/hooks/useTenantBrands'
import { pairChatInquiries, CONTACT_CHANNEL_LABEL, CONTACT_CHANNEL_COLOR, type LeadContact } from '@/lib/lead-contact-timeline'

/* ─── Types ─────────────────────────────────────────────────────────────── */
interface Lead {
  id: string
  name: string
  firstName?: string
  lastName?: string
  email?: string
  phone?: string
  instagram?: string | null
  nationality?: string
  notes?: string
  createdAt: string
  isSubscribed: boolean | null
  stage: LeadStage
  owner?: { id: string; name: string | null } | null
  productInterest?: string | null
  destinationId?: string | null
  travelStartDate?: string | null
  travelEndDate?: string | null
  travelSeason?: string | null
  guestCount?: number | null
  leadQuality?: string | null
  budgetMin?: number | null
  budgetMax?: number | null
  budgetCurrency?: string | null
  // Only on the Instant Form tab: the latest instant-form inquiry.
  inquiries?: MetaInquiry[]
  // Only on the WhatsApp / Instagram tabs: the latest chat thread.
  whatsappConversations?: ChatThreadSummary[]
  instagramConversations?: ChatThreadSummary[]
  // Where the lead first came in from (src/lib/lead-entry-source.ts).
  entrySource?: LeadEntrySource | null
  // Website enquiry-form lead (src/lib/lead-tags.ts)
  leadTag?: LeadTag | null
  // PDF requests linked to this lead (list API) — the "Lead Magnet" pill
  leadMagnetSends?: { destinationName: string | null }[]
  // Was on the subscriber list before becoming a lead (list API) — the "Subscriber" pill
  subscriber?: { source: string; subscribedAt: string } | null
  // Detail only (GET /api/leads/[id]): deal name (src/lib/deal-name.ts) + the guest it became.
  dealName?: string
  guestId?: string | null
  bookingId?: string | null
}

// Form Lead tag — small pill under the name.
const LEAD_TAG_CLASS: Record<LeadTag, string> = {
  FORM_LEAD: 'bg-info/10 text-info',
}
function LeadTagPill({ tag }: { tag?: LeadTag | null }) {
  if (!tag || !LEAD_TAG_CLASS[tag]) return null
  return <span className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${LEAD_TAG_CLASS[tag]}`}>{LEAD_TAG_LABEL[tag]}</span>
}

// Was a subscriber (newsletter / lead-magnet sign-up) before becoming a lead
function SubscriberPill({ subscriber }: { subscriber?: { source: string; subscribedAt: string } | null }) {
  if (!subscriber) return null
  const via = subscriber.source === 'LEAD_MAGNET' ? 'lead-magnet form' : subscriber.source === 'NEWSLETTER' ? 'newsletter form' : subscriber.source.toLowerCase()
  return (
    <span title={`Subscriber since ${formatDate(subscriber.subscribedAt)} (${via}) — became a lead later`}
      className="inline-flex items-center gap-0.5 rounded-full bg-teal-100 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-teal-700 dark:bg-teal-950 dark:text-teal-300">
      <MailCheck className="size-2.5" /> Subscriber
    </span>
  )
}

// Asked for a lead-magnet PDF before becoming a lead (the PDFs on hover)
function LeadMagnetPill({ sends }: { sends?: { destinationName: string | null }[] }) {
  if (!sends?.length) return null
  const names = [...new Set(sends.map(s => s.destinationName).filter(Boolean))]
  return (
    <span title={`Lead magnet PDF${names.length ? `: ${names.join(', ')}` : ''}`}
      className="inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-violet-700 dark:bg-violet-950 dark:text-violet-300">
      <FileDown className="size-2.5" /> Lead Magnet
    </span>
  )
}

// Entry source shown as one small coloured icon in front of the contact details (label on hover).
const ENTRY_SOURCE_BADGE: Record<LeadEntrySource, { icon: typeof Globe; className: string }> = {
  WEBSITE_FORM: { icon: Globe,           className: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300' },
  INSTANT_FORM: { icon: Target,          className: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300' },
  WHATSAPP:     { icon: MessageCircle,   className: 'bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300' },
  INSTAGRAM:    { icon: Instagram,       className: 'bg-pink-100 text-pink-700 dark:bg-pink-950 dark:text-pink-300' },
  MESSENGER:    { icon: Facebook,        className: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300' },
  LIVE_CHAT:    { icon: MessagesSquare,  className: 'bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300' },
  EMAIL:        { icon: Mail,            className: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' },
  PHONE:        { icon: Phone,           className: 'bg-lime-100 text-lime-700 dark:bg-lime-950 dark:text-lime-300' },
  AGENT_OTA:    { icon: Briefcase,       className: 'bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300' },
  OTHER:        { icon: HelpCircle,      className: 'bg-muted text-muted-foreground' },
}

interface ChatThreadSummary {
  platform?: 'INSTAGRAM' | 'MESSENGER'
  brand?: WhatsappBrand | null
  lastMessageAt: string
  lastMessagePreview?: string | null
}

interface MetaInquiry {
  createdAt: string
  utmSource?: string | null
  utmCampaign?: string | null
  tripType?: string | null
  checkInDate?: string | null
  checkOutDate?: string | null
  guestCount?: number | null
}

// One tab per entry source — every lead sits in exactly one (where it first came in from).
type LeadChannel = 'all' | LeadEntrySource
const CHANNEL_TABS: { value: LeadChannel; label: string; title: string }[] = [
  { value: 'all', label: 'All Leads', title: 'All Leads' },
  ...LEAD_ENTRY_SOURCES.map(src => ({ value: src, label: LEAD_ENTRY_SOURCE_LABEL[src], title: `${LEAD_ENTRY_SOURCE_LABEL[src]} Leads` })),
]
// Tabs listing leads that came in by chat — filtered by brand instead of website/origin/source.
const isChatChannel = (c: LeadChannel) => c === 'WHATSAPP' || c === 'INSTAGRAM' || c === 'MESSENGER'

// The Marketing › Lead Magnet request a LEAD_MAGNET inquiry was made from
const leadMagnetSendIdOf = (inq: { source: string; rawPayload?: unknown }): string | null => {
  if (inq.source !== 'LEAD_MAGNET' || !inq.rawPayload || typeof inq.rawPayload !== 'object') return null
  const id = (inq.rawPayload as Record<string, unknown>).leadMagnetSendId
  return typeof id === 'string' ? id : null
}


interface Inquiry extends AttributionInquiry {
  id: string
  source: string
  // A LEAD_MAGNET inquiry carries its LeadMagnetSend id here (src/lib/lead-magnet-lead.ts)
  rawPayload?: unknown
  checkInDate?: string | null
  checkOutDate?: string | null
  guestCount?: number | null
  tripType?: string | null
  message?: string | null
  website?: string | null
  url?: string | null
  whatsappConversationId?: string | null
  // First touch — visitor's very first-ever session (Freshsales "Original" touch)
  utmSource?: string | null
  utmMedium?: string | null
  utmCampaign?: string | null
  utmTerm?: string | null
  utmContent?: string | null
  gclid?: string | null
  gbraid?: string | null
  wbraid?: string | null
  fbclid?: string | null
  // Last touch — this specific inquiry's own traffic source (Freshsales "Created from" touch)
  lastSource?: string | null
  lastMedium?: string | null
  lastCampaign?: string | null
  lastTerm?: string | null
  lastContent?: string | null
  lastGclid?: string | null
  lastGbraid?: string | null
  lastWbraid?: string | null
  lastFbclid?: string | null
  adConsent?: string | null
  consentRegion?: string | null
  createdAt: string
}

interface PageView {
  id: string
  url: string
  referrer?: string | null
  title?: string | null
  occurredAt: string
}

interface WebhookFailure {
  id: string
  reason: 'unknown_tenant' | 'unauthorized' | 'insufficient_contact_data' | 'domain_not_allowed' | 'exception'
  detail?: string | null
  rawPayload?: Record<string, unknown> | null
  createdAt: string
}

const FAILURE_REASON_LABEL: Record<WebhookFailure['reason'], string> = {
  unknown_tenant:              'Unrecognized tenant/website',
  unauthorized:                'Wrong/mismatched webhook secret',
  insufficient_contact_data:   'Form has no recognizable name/email/phone',
  domain_not_allowed:          'Pageview from a domain not in Allowed Domains',
  exception:                   'Server error while processing',
}

/* ─── Main Component ─────────────────────────────────────────────────────── */
// Select value for "no owner" (a Radix SelectItem can't use an empty string).
const UNOWNED_OWNER = '__unowned__'
// "I understand the chats move too" — must be ticked before an owner change goes through.
/* ─── Lead detail page bits ─────────────────────────────────────────────── */
const nameInitials = (name?: string | null) =>
  (name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?'
// Underline-style tab (overrides the pill look of the shared TabsTrigger).
const DETAIL_TAB = 'flex-none h-auto rounded-none border-0 border-b-2 border-transparent bg-transparent px-3 pt-1 pb-2.5 -mb-px text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-primary dark:data-[state=active]:bg-transparent'
function TabCount({ n }: { n: number }) {
  return <span className="ml-1 rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums">{n}</span>
}

function OwnerChangeAck({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <label className="flex items-start gap-2.5 rounded-lg border bg-muted/30 px-3 py-2.5 text-sm cursor-pointer select-none">
      <Checkbox checked={checked} onCheckedChange={v => onChange(v === true)} disabled={disabled} className="mt-0.5" />
      <span>{label}</span>
    </label>
  )
}
// GET /api/leads/sales-owners — reps a lead can be given to (resigned / inactive left out).
type SalesOwnerOption = { id: string; name: string | null; email: string; status: 'away' | 'on leave' | null }

export default function Leads({ deepLinkId, onDeepLinkHandled, onOpenWhatsapp, onOpenMetaChat, onOpenEmail, onOpenLeadMagnet, onOpenBooking, onOpenGuest }: {
  // "New lead" notice / push clicked → open that lead's detail once.
  deepLinkId?: string | null
  onDeepLinkHandled?: () => void
  // Hand-off to the Chat module once a follow-up is sent, so the rep lands in the thread.
  onOpenWhatsapp?: (conversationId: string) => void
  // Instagram / Messenger thread (Contact History card click).
  onOpenMetaChat?: (conversationId: string) => void
  onOpenEmail?: (conversationId: string) => void
  /** Marketing › Lead Magnet request detail — only passed when the user can open that menu */
  onOpenLeadMagnet?: (sendId: string) => void
  // Booking-history rows / guest profile link in the lead detail.
  onOpenBooking?: (bookingId: string) => void
  onOpenGuest?: (guestId: string) => void
} = {}) {
  const { data: session } = useSession()
  const isAdmin = (session?.user as { role?: string })?.role === 'ADMIN'
  const role = (session?.user as { role?: string })?.role ?? ''
  // Follow-ups go out through the Chat module's WA/Email APIs, which only ADMIN/SALES can use.
  const canFollowUp = ['ADMIN', 'SALES'].includes(role)
  const [waFollowUp, setWaFollowUp] = useState<Lead | null>(null)
  const [emailFollowUp, setEmailFollowUp] = useState<Lead | null>(null)
  const [convoLead, setConvoLead] = useState<Lead | null>(null)
  const canExportGoogleAds = ['ADMIN', 'MARKETING', 'SUPER_ADMIN'].includes(role)
  const [exportingGoogleAds, setExportingGoogleAds] = useState(false)

  const [leads, setLeads] = useState<Lead[]>([])
  const [totalLeads, setTotalLeads] = useState(0)
  const [sourceCounts, setSourceCounts] = useState<Record<string, number>>({})
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [websiteFilter, setWebsiteFilter] = useState('all')
  const [websites, setWebsites] = useState<string[]>([])
  const [sourceFilter, setSourceFilter] = useState('all')
  const [sources, setSources] = useState<string[]>([])
  const [originFilter, setOriginFilter] = useState<LeadOrigin | 'all'>('all')
  const [stageFilter, setStageFilter] = useState<LeadStage | 'all'>('all')
  const [tagFilter, setTagFilter] = useState<LeadTag | 'NONE' | 'all'>('all')
  const [channel, setChannel] = useState<LeadChannel>('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [campaignFilter, setCampaignFilter] = useState('all')
  const [yachtFilter, setYachtFilter] = useState('all')
  const [brandFilter, setBrandFilter] = useState<WhatsappBrand | 'all'>('all')
  const brands = useTenantBrands()
  const [metaCampaigns, setMetaCampaigns] = useState<string[]>([])
  const [metaYachts, setMetaYachts] = useState<string[]>([])
  const [stageBusy, setStageBusy] = useState(false)
  const [lostTarget, setLostTarget] = useState<Lead | null>(null)
  // A stage move waiting on missing deal fields — asked for in one popup, then resent with them.
  const [req, setReq] = useState<PendingRequirements<Lead> | null>(null)
  const [destinationMap, setDestinationMap] = useState<Record<string, string>>({})
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [sheetOpen, setSheetOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [sheetLeadId, setSheetLeadId] = useState<string | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [detail, setDetail] = useState<Lead | null>(null)
  const [inquiries, setInquiries] = useState<Inquiry[] | null>(null)
  const [contacts, setContacts] = useState<LeadContact[] | null>(null)
  const [attributionInquiry, setAttributionInquiry] = useState<Inquiry | null>(null)
  const [pageViews, setPageViews] = useState<PageView[] | null>(null)
  const [detailTab, setDetailTab] = useState('submissions')

  // single delete
  const [deleteTarget, setDeleteTarget] = useState<Lead | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  // bulk delete
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [bulkErrors, setBulkErrors] = useState<string[]>([])

  // Sales owner — changed by ADMIN / OWNER only (an OWNER's session role is ADMIN). The lead's
  // chats and open deals follow the owner (POST /api/leads/[id]/owner).
  const [salesUsers, setSalesUsers] = useState<SalesOwnerOption[]>([])
  const [ownerBusy, setOwnerBusy] = useState(false)
  const [bulkOwnerTarget, setBulkOwnerTarget] = useState<string | null>(null) // user id, or UNOWNED_OWNER
  const [bulkOwnerIds, setBulkOwnerIds] = useState<string[]>([])               // selection when the dialog opened
  const [bulkOwnerErrors, setBulkOwnerErrors] = useState<string[]>([])
  const [bulkOwnerFailed, setBulkOwnerFailed] = useState<string[]>([])
  // Confirm popup before a single lead's owner changes; the checkbox must be ticked first.
  const [ownerConfirm, setOwnerConfirm] = useState<{ lead: Lead; ownerId: string | null } | null>(null)
  const [ownerAck, setOwnerAck] = useState(false)

  // submissions the CF7 webhook rejected before they ever became a Lead
  const [failuresOpen, setFailuresOpen] = useState(false)
  const [failures, setFailures] = useState<WebhookFailure[]>([])
  const [loadingFailures, setLoadingFailures] = useState(false)

  const PAGE_SIZE = 20

  // "Open in Chat / Email" from the Conversations popup — replying happens in the inbox
  const openConversation: OpenConversation = t => {
    setConvoLead(null)
    if (t.type === 'whatsapp') onOpenWhatsapp?.(t.id)
    else if (t.type === 'meta') onOpenMetaChat?.(t.id)
    else onOpenEmail?.(t.id)
  }

  async function sendWhatsappFollowUp(payload: NewChatPayload) {
    const res = await fetch('/api/whatsapp/conversations', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: data?.error ?? 'Failed to start conversation' }
    setWaFollowUp(null)
    if (data.providerError) toast.error(`Saved, but WhatsApp rejected it: ${data.providerError}`)
    else toast.success('WhatsApp follow-up sent')
    onOpenWhatsapp?.(data.conversationId)
    return { ok: true }
  }

  const fetchLeads = useCallback(async (p = 1) => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ page: String(p), limit: String(PAGE_SIZE), sort: sortDir })
      if (search) params.set('search', search)
      if (isChatChannel(channel)) {
        if (brandFilter !== 'all') params.set('brand', brandFilter)
      } else {
        if (websiteFilter !== 'all') params.set('website', websiteFilter)
        if (sourceFilter !== 'all') params.set('source', sourceFilter)
        if (originFilter !== 'all' && channel !== 'INSTANT_FORM') params.set('origin', originFilter)
      }
      if (stageFilter !== 'all') params.set('stage', stageFilter)
      if (tagFilter !== 'all') params.set('tag', tagFilter)
      if (channel !== 'all') params.set('channel', channel)
      if (channel === 'INSTANT_FORM') {
        if (dateFrom) params.set('dateFrom', dateFrom)
        if (dateTo) params.set('dateTo', dateTo)
        if (campaignFilter !== 'all') params.set('campaign', campaignFilter)
        if (yachtFilter !== 'all') params.set('yacht', yachtFilter)
      }
      const res = await fetch(`/api/leads?${params}`)
      if (res.ok) {
        setLeads(await res.json())
        setTotalLeads(Number(res.headers.get('X-Total-Count')) || 0)
        try { setSourceCounts(JSON.parse(res.headers.get('X-Source-Counts') || '{}')) } catch { setSourceCounts({}) }
      }
    } finally {
      setLoading(false)
    }
  }, [search, websiteFilter, sourceFilter, originFilter, stageFilter, tagFilter, sortDir, channel, dateFrom, dateTo, campaignFilter, yachtFilter, brandFilter])

  useEffect(() => { setPage(1); fetchLeads(1) }, [fetchLeads])

  const fetchFailures = useCallback(async () => {
    setLoadingFailures(true)
    try {
      const res = await fetch('/api/leads/webhook-failures')
      if (res.ok) setFailures(await res.json())
    } finally {
      setLoadingFailures(false)
    }
  }, [])

  useEffect(() => { if (failuresOpen) fetchFailures() }, [failuresOpen, fetchFailures])

  useEffect(() => {
    fetch('/api/leads/websites').then(r => r.ok ? r.json() : []).then(setWebsites).catch(() => {})
    fetch('/api/leads/sources').then(r => r.ok ? r.json() : []).then(setSources).catch(() => {})
    fetch('/api/leads/meta-filters').then(r => r.ok ? r.json() : null).then((d: { campaigns: string[]; yachts: string[] } | null) => {
      if (d) { setMetaCampaigns(d.campaigns); setMetaYachts(d.yachts) }
    }).catch(() => {})
    fetch('/api/destinations').then(r => r.ok ? r.json() : []).then((d: { id: string; name: string }[]) => setDestinationMap(Object.fromEntries(d.map(x => [x.id, x.name])))).catch(() => {})
  }, [])

  const toggleSort = () => setSortDir(d => (d === 'desc' ? 'asc' : 'desc'))

  const totalPages = Math.max(1, Math.ceil(totalLeads / PAGE_SIZE))
  const goToPage = (p: number) => { setPage(p); fetchLeads(p) }

  // clear selection when list changes
  useEffect(() => { setSelectedIds(new Set()) }, [leads])

  const openDetail = (l: Lead) => {
    setDetail(l)
    setDetailOpen(true)
    setDetailTab('submissions')
    setInquiries(null)
    fetch(`/api/leads/${l.id}/inquiries`).then(r => r.ok ? r.json() : []).then(setInquiries).catch(() => setInquiries([]))
    setContacts(null)
    fetch(`/api/leads/${l.id}/contacts`).then(r => r.ok ? r.json() : []).then(setContacts).catch(() => setContacts([]))
    setPageViews(null)
    fetch(`/api/leads/${l.id}/page-views`).then(r => r.ok ? r.json() : []).then(setPageViews).catch(() => setPageViews([]))
    // Deal name + the guest/booking this lead is tied to (booking history section).
    fetch(`/api/leads/${l.id}`).then(r => r.ok ? r.json() : null)
      .then(d => d && setDetail(cur => cur?.id === l.id ? { ...cur, dealName: d.dealName, guestId: d.guestId, bookingId: d.bookingId } : cur))
      .catch(() => {})
  }

  // Deep link from a "New lead" notice: fetch that one row (same shape as the list) and open it.
  useEffect(() => {
    if (!deepLinkId) return
    let cancelled = false
    fetch(`/api/leads?id=${encodeURIComponent(deepLinkId)}&limit=1`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (cancelled) return
        const row = (Array.isArray(d) ? d : d?.leads)?.[0] as Lead | undefined
        if (row) openDetail(row)
        else toast.error('Lead not found — it may have been reassigned or removed')
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) onDeepLinkHandled?.() })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkId])

  // Enquiries + chats on one newest-first timeline (detail page: Submissions tab + Latest enquiry tile).
  const detailTimeline = inquiries && contacts ? pairChatInquiries(contacts, inquiries) : null

  const closeDetail = () => { setDetailOpen(false); setDetail(null); setInquiries(null); setContacts(null); setPageViews(null) }

  const changeStage = async (lead: Lead, stage: LeadStage, extra?: { lostReason: string; lostNote: string } | DealRequirementValues) => {
    if (stage === 'CLOSED_LOST' && !extra) { setLostTarget(lead); return }
    // Won = deposit received — always confirmed with the payment status + amount (parity C3)
    if (stage === 'CLOSED_WON' && !extra) { setReq({ target: lead, stage, missing: ['paymentStatus', 'amount'], given: {} }); return }
    setStageBusy(true)
    try {
      const res = await fetch(`/api/leads/${lead.id}/stage`, {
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
        toast.error(data?.error ?? 'Failed to update stage')
        return
      }
      toast.success(`Stage updated to ${LEAD_STAGE_LABEL[stage]}`)
      setLostTarget(null)
      setReq(null)
      setDetail(cur => cur ? { ...cur, ...data } : data)
      fetchLeads(page)
    } finally {
      setStageBusy(false)
    }
  }

  const openEdit = (l: Lead, e: React.MouseEvent) => {
    e.stopPropagation()
    setSheetLeadId(l.id)
    setSheetOpen(true)
  }

  /* ── checkbox helpers ── */
  const allSelected  = leads.length > 0 && selectedIds.size === leads.length
  const someSelected = selectedIds.size > 0 && selectedIds.size < leads.length

  const toggleAll = () => {
    if (allSelected) setSelectedIds(new Set())
    else setSelectedIds(new Set(leads.map(l => l.id)))
  }

  const toggleOne = (id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setSelectedIds(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  /* ── single delete ── */
  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    setDeleteError('')
    try {
      const res = await fetch(`/api/leads/${deleteTarget.id}`, { method: 'DELETE' })
      if (!res.ok) { const d = await res.json(); setDeleteError(d.error ?? 'Failed to delete'); return }
      setDeleteTarget(null)
      fetchLeads()
    } finally {
      setDeleting(false)
    }
  }

  /* ── sales owner (ADMIN / OWNER) ── */
  // Only reps who still work here (the API refuses the others); away / on leave come labelled.
  useEffect(() => {
    if (!isAdmin) return
    fetch('/api/leads/sales-owners')
      .then(r => r.ok ? r.json() : [])
      .then(setSalesUsers)
      .catch(() => {})
  }, [isAdmin])

  const repName = (u: { name: string | null; email?: string | null }) => u.name || u.email || 'Unnamed rep'
  const repOption = (u: SalesOwnerOption) => `${repName(u)}${u.status ? ` (${u.status})` : ''}`
  const salesLabel = (id: string | null | undefined) => {
    if (!id) return 'nobody (unassigned)'
    const u = salesUsers.find(x => x.id === id)
    return u ? repName(u) : 'the selected rep'
  }

  // One lead; returns the error text, or null when it worked. The list itself is refreshed by the
  // caller (fetchLeads) — patching `leads` here would fire the "clear selection when list changes"
  // effect in the middle of a bulk run.
  const postOwner = async (leadId: string, ownerId: string | null): Promise<string | null> => {
    const res = await fetch(`/api/leads/${leadId}/owner`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ownerId }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return data?.error ?? 'Failed to change owner'
    const owner = (data?.owner ?? null) as Lead['owner']
    setDetail(cur => cur?.id === leadId ? { ...cur, owner } : cur)
    return null
  }

  const openBulkOwner = (target: string) => {
    setBulkOwnerErrors([])
    setBulkOwnerFailed([])
    setBulkOwnerIds([...selectedIds])
    setOwnerAck(false)
    setBulkOwnerTarget(target)
  }
  const closeBulkOwner = () => {
    // Leads that failed stay selected, so the admin can retry them with another rep.
    if (bulkOwnerFailed.length) setSelectedIds(new Set(bulkOwnerFailed))
    setBulkOwnerTarget(null)
    setBulkOwnerErrors([])
    setBulkOwnerFailed([])
    setBulkOwnerIds([])
  }

  // Picking a rep only opens the confirm popup; the change happens on "Change owner".
  const askChangeOwner = (lead: Lead, ownerId: string | null) => {
    if ((lead.owner?.id ?? null) === ownerId) return
    setOwnerAck(false)
    setOwnerConfirm({ lead, ownerId })
  }

  const changeOwner = async () => {
    if (!ownerConfirm) return
    const { lead, ownerId } = ownerConfirm
    setOwnerBusy(true)
    try {
      const err = await postOwner(lead.id, ownerId)
      if (err) { toast.error(err); return }
      toast.success(ownerId ? `${lead.name} → ${salesLabel(ownerId)}` : `${lead.name} is now unassigned`)
      setOwnerConfirm(null)
      fetchLeads(page)
    } finally {
      setOwnerBusy(false)
    }
  }

  const confirmBulkOwner = async () => {
    if (!bulkOwnerTarget) return
    const ownerId = bulkOwnerTarget === UNOWNED_OWNER ? null : bulkOwnerTarget
    setOwnerBusy(true)
    setBulkOwnerErrors([])
    const errors: string[] = []
    const failed: string[] = []
    let changed = 0, already = 0
    try {
      for (const id of bulkOwnerIds) {
        const l = leads.find(x => x.id === id)
        if (l && (l.owner?.id ?? null) === ownerId) { already++; continue }
        const err = await postOwner(id, ownerId)
        if (err) { errors.push(`${l?.name ?? id}: ${err}`); failed.push(id) } else changed++
      }
    } finally {
      setOwnerBusy(false)
    }
    await fetchLeads(page)
    const summary = `${changed} lead${changed === 1 ? '' : 's'} → ${salesLabel(ownerId)}${already ? ` · ${already} already ${ownerId ? 'theirs' : 'unassigned'}` : ''}`
    if (errors.length) {
      setBulkOwnerErrors(errors)
      setBulkOwnerFailed(failed)
      if (changed) toast.success(summary)
      return
    }
    toast.success(summary)
    closeBulkOwner()
  }

  /* ── bulk delete ── */
  const confirmBulkDelete = async () => {
    setBulkDeleting(true)
    setBulkErrors([])
    const errors: string[] = []
    for (const id of selectedIds) {
      const res = await fetch(`/api/leads/${id}`, { method: 'DELETE' })
      if (!res.ok) {
        const d = await res.json()
        const l = leads.find(x => x.id === id)
        errors.push(`${l?.name ?? id}: ${d.error ?? 'Failed'}`)
      }
    }
    setBulkDeleting(false)
    if (errors.length > 0) {
      setBulkErrors(errors)
    } else {
      setBulkDeleteOpen(false)
      setSelectedIds(new Set())
      fetchLeads()
    }
  }

  /* ── Google Ads lead export ── */
  // Leads who clicked a Google Ads ad (have a gclid on their own inquiry) — same rule as
  // the Guest export (api/customers/google-ads-export). Lead-only, no Customer lookup.
  const handleExportGoogleAds = async () => {
    setExportingGoogleAds(true)
    try {
      const res = await fetch('/api/leads/google-ads-export')
      if (!res.ok) return
      const blob = await res.blob()
      const url  = URL.createObjectURL(blob)
      const a    = document.createElement('a')
      a.href     = url
      a.download = `leads-google-ads-${new Date().toISOString().split('T')[0]}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } finally { setExportingGoogleAds(false) }
  }

  return (
    <div className="space-y-6">
      {!detailOpen && <>
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-2xl font-bold tracking-tight">Leads</h3>
            <button onClick={() => fetchLeads()} title="Refresh" className="text-muted-foreground hover:text-foreground transition-colors mt-0.5">
              <RotateCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <p className="text-muted-foreground max-sm:text-sm">Manage lead profiles</p>
        </div>
        {/* Phones: primary action + the rest tucked into a menu */}
        <div className="md:hidden flex items-center gap-1.5 shrink-0">
          <Button onClick={() => { setSheetLeadId(null); setSheetOpen(true) }} className="h-9 rounded-full px-3.5">
            <Plus className="h-4 w-4" /> Add Lead
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="size-9 rounded-full" aria-label="More actions">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-52">
              <DropdownMenuItem onSelect={() => setFailuresOpen(true)} className="py-2.5"><AlertTriangle className="h-4 w-4" /> Failed Submissions</DropdownMenuItem>
              {canExportGoogleAds && (
                <DropdownMenuItem disabled={exportingGoogleAds} onSelect={handleExportGoogleAds} className="py-2.5"><Download className="h-4 w-4" /> Google Ads CSV</DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setImportOpen(true)} className="py-2.5"><Download className="h-4 w-4" /> Import from Freshsales</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="max-md:hidden flex items-center gap-2">
          <Button variant="outline" onClick={() => setFailuresOpen(true)}>
            <AlertTriangle className="mr-2 h-4 w-4" /> Failed Submissions
          </Button>
          {canExportGoogleAds && (
            <Button variant="outline" disabled={exportingGoogleAds} onClick={handleExportGoogleAds} title="Leads who clicked a Google Ads ad (have a Google Click ID)">
              {exportingGoogleAds ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
              Google Ads CSV
            </Button>
          )}
          <Button variant="outline" onClick={() => setImportOpen(true)}>
            <Download className="mr-2 h-4 w-4" /> Import from Freshsales
          </Button>
          <Button onClick={() => { setSheetLeadId(null); setSheetOpen(true) }}>
            <Plus className="mr-2 h-4 w-4" /> Add Lead
          </Button>
        </div>
      </div>

      {/* Channel — phones: dropdown (a scrolling tab strip gets cut off) */}
      <Select value={channel} onValueChange={v => setChannel(v as LeadChannel)}>
        <SelectTrigger aria-label="Lead channel" className="md:hidden w-full h-11 rounded-xl font-medium">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CHANNEL_TABS.map(t => (
            <SelectItem key={t.value} value={t.value}>
              {t.label}
              <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">
                {(t.value === 'all' ? Object.values(sourceCounts).reduce((a, b) => a + b, 0) : sourceCounts[t.value] ?? 0).toLocaleString()}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="max-md:hidden flex gap-1 border-b overflow-x-auto">
        {CHANNEL_TABS.map(t => (
          <button
            key={t.value}
            onClick={() => setChannel(t.value)}
            className={`px-4 py-2 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors ${channel === t.value ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {t.label}
            <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">
              {(t.value === 'all' ? Object.values(sourceCounts).reduce((a, b) => a + b, 0) : sourceCounts[t.value] ?? 0).toLocaleString()}
            </span>
          </button>
        ))}
      </div>

      {/* Table card (desktop) / card list (phones) */}
      <Card className="max-md:border-0 max-md:shadow-none max-md:bg-transparent max-md:py-0 max-md:gap-3 max-md:-mt-2">
        <CardHeader className="max-md:px-0">
          <CardTitle className="max-md:hidden">{CHANNEL_TABS.find(t => t.value === channel)?.title}</CardTitle>
          <CardDescription className="max-md:hidden">{totalLeads.toLocaleString()} lead(s) registered</CardDescription>
        </CardHeader>
        <CardContent className="max-md:px-0">
          {/* Phones: 2-column grid of full-width controls; desktop: one wrapping row */}
          <div className="grid grid-cols-2 gap-2 mb-4 md:flex md:flex-wrap md:items-center max-md:[&_[data-slot=select-trigger]]:w-full">
            <div className="relative col-span-2 md:w-full md:max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              <Input
                aria-label="Search leads"
                placeholder="Search by name, email, phone, passport…"
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="pl-9 pr-9 max-md:h-10 max-md:rounded-full max-md:bg-muted/60 max-md:border-0"
              />
              {search && <button type="button" aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2" onClick={() => setSearch('')}><X className="h-4 w-4 text-muted-foreground" /></button>}
            </div>

            {/* Stage — phones only (desktop keeps the chip row below) */}
            <Select value={stageFilter} onValueChange={v => setStageFilter(v as typeof stageFilter)}>
              <SelectTrigger aria-label="Filter by stage" className={`md:hidden ${stageFilter !== 'all' ? 'border-primary text-primary font-medium' : ''}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(['all', ...LEAD_STAGES] as const).map(st => <SelectItem key={st} value={st}>{st === 'all' ? 'All Stages' : LEAD_STAGE_LABEL[st]}</SelectItem>)}
              </SelectContent>
            </Select>

            <Select value={tagFilter} onValueChange={v => setTagFilter(v as typeof tagFilter)}>
              <SelectTrigger aria-label="Filter by lead tag" className={`md:w-[150px] ${tagFilter !== 'all' ? 'border-primary text-primary font-medium' : ''}`}>
                <Tag className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Tags</SelectItem>
                {LEAD_TAGS.map(t => <SelectItem key={t} value={t}>{LEAD_TAG_LABEL[t]}</SelectItem>)}
                <SelectItem value="NONE">No tag</SelectItem>
              </SelectContent>
            </Select>

            {channel === 'INSTANT_FORM' ? <>
              <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className={`md:w-[150px] ${dateFrom ? 'border-primary text-primary font-medium' : ''}`} title="Lead date from" aria-label="Lead date from" />
              <span className="max-md:hidden text-muted-foreground text-xs">–</span>
              <Input type="date" value={dateTo} min={dateFrom || undefined} onChange={e => setDateTo(e.target.value)} className={`md:w-[150px] ${dateTo ? 'border-primary text-primary font-medium' : ''}`} title="Lead date to" aria-label="Lead date to" />

              <Select value={campaignFilter} onValueChange={setCampaignFilter}>
                <SelectTrigger className={`w-[220px] ${campaignFilter !== 'all' ? 'border-primary text-primary font-medium' : ''}`}>
                  <Target className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                  <SelectValue placeholder="Campaign" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Campaigns</SelectItem>
                  {metaCampaigns.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>

              <Select value={yachtFilter} onValueChange={setYachtFilter}>
                <SelectTrigger className={`w-[160px] ${yachtFilter !== 'all' ? 'border-primary text-primary font-medium' : ''}`}>
                  <Ship className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                  <SelectValue placeholder="Yacht" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Yachts</SelectItem>
                  {metaYachts.map(y => <SelectItem key={y} value={y}>{y}</SelectItem>)}
                </SelectContent>
              </Select>

              {(dateFrom || dateTo || campaignFilter !== 'all' || yachtFilter !== 'all') && (
                <Button variant="ghost" size="sm" onClick={() => { setDateFrom(''); setDateTo(''); setCampaignFilter('all'); setYachtFilter('all') }}>
                  <X className="h-3.5 w-3.5 mr-1" /> Reset
                </Button>
              )}
            </> : isChatChannel(channel) ? (
              <Select value={brandFilter} onValueChange={v => setBrandFilter(v as WhatsappBrand | 'all')}>
                <SelectTrigger aria-label="Filter by brand" className={`w-[160px] ${brandFilter !== 'all' ? 'border-primary text-primary font-medium' : ''}`}>
                  <Ship className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                  <SelectValue placeholder="Brand" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Brands</SelectItem>
                  {brands.map(b => <SelectItem key={b} value={b}>{WHATSAPP_BRAND_LABELS[b]}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : <>
            <Select value={websiteFilter} onValueChange={setWebsiteFilter}>
              <SelectTrigger className={`w-[180px] ${websiteFilter !== 'all' ? 'border-primary text-primary font-medium' : ''}`}>
                <Globe className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                <SelectValue placeholder="Website" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Websites</SelectItem>
                {websites.map(w => <SelectItem key={w} value={w}>{w}</SelectItem>)}
              </SelectContent>
            </Select>

            <Select value={originFilter} onValueChange={v => setOriginFilter(v as LeadOrigin | 'all')}>
              <SelectTrigger className={`w-[200px] ${originFilter !== 'all' ? 'border-primary text-primary font-medium' : ''}`}>
                <Target className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                <SelectValue placeholder="Origin" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Origins</SelectItem>
                {LEAD_ORIGINS.filter(o => channel !== 'WEBSITE_FORM' || o !== 'META_LEAD_AD').map(o => <SelectItem key={o} value={o}>{LEAD_ORIGIN_LABEL[o]}</SelectItem>)}
              </SelectContent>
            </Select>

            <Select value={sourceFilter} onValueChange={setSourceFilter}>
              <SelectTrigger className={`w-[180px] ${sourceFilter !== 'all' ? 'border-primary text-primary font-medium' : ''}`}>
                <Target className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                <SelectValue placeholder="Source" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Sources</SelectItem>
                {sources.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
              </SelectContent>
            </Select>
            </>}

            {/* Bulk action bar */}
            {isAdmin && selectedIds.size > 0 && (
              <div className="max-md:hidden ml-auto flex items-center gap-2">
                <span className="text-sm text-muted-foreground">{selectedIds.size} selected</span>
                <Select value="" onValueChange={openBulkOwner} disabled={ownerBusy}>
                  <SelectTrigger aria-label="Assign selected leads to a sales owner" size="sm" className="h-8 w-44">
                    <SelectValue placeholder={<span className="flex items-center gap-1.5"><UserPlus className="h-3.5 w-3.5" /> Assign owner…</span>} />
                  </SelectTrigger>
                  <SelectContent>
                    {salesUsers.map(u => <SelectItem key={u.id} value={u.id}>{repOption(u)}</SelectItem>)}
                    <SelectItem value={UNOWNED_OWNER}>No owner (unassign)</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="destructive" size="sm"
                  onClick={() => { setBulkErrors([]); setBulkDeleteOpen(true) }}
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                  Delete {selectedIds.size}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
                  <X className="h-3.5 w-3.5 mr-1" /> Clear
                </Button>
              </div>
            )}
          </div>
          <div className="max-md:hidden flex flex-wrap gap-1.5 mb-4">
            {(['all', ...LEAD_STAGES] as const).map(s => (
              <button
                key={s}
                onClick={() => setStageFilter(s)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${stageFilter === s ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/70'}`}
              >
                {s === 'all' ? 'All Stages' : LEAD_STAGE_LABEL[s]}
              </button>
            ))}
          </div>
          {/* Phones: one card per lead */}
          <div className="md:hidden space-y-2.5">
            {loading ? (
              [...Array(6)].map((_, i) => <Skeleton key={i} className="h-28 w-full rounded-2xl" />)
            ) : leads.length === 0 ? (
              <p className="rounded-2xl border border-dashed py-10 text-center text-sm text-muted-foreground">No leads found</p>
            ) : leads.map(l => {
              const src = l.entrySource ? ENTRY_SOURCE_BADGE[l.entrySource] : null
              const mi = channel === 'INSTANT_FORM' ? l.inquiries?.[0] : undefined
              const chat = isChatChannel(channel) ? (channel === 'WHATSAPP' ? l.whatsappConversations : l.instagramConversations)?.[0] : undefined
              return (
                <div key={l.id} role="button" tabIndex={0} onClick={() => openDetail(l)} onKeyDown={e => { if (e.key === 'Enter') openDetail(l) }}
                  className="rounded-2xl border bg-card px-4 pt-3.5 pb-2 shadow-xs active:bg-muted/40 transition-colors cursor-pointer">
                  <div className="flex items-start gap-3">
                    <div className="relative shrink-0">
                      <div className="flex size-10 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary-strong">
                        {(l.name?.trim()?.[0] ?? '?').toUpperCase()}
                      </div>
                      {src && l.entrySource && (
                        <span title={`Came in via ${LEAD_ENTRY_SOURCE_LABEL[l.entrySource]}`}
                          className={`absolute -bottom-0.5 -right-0.5 size-4 rounded-full flex items-center justify-center ring-2 ring-card ${src.className}`}>
                          <src.icon className="size-2.5" />
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-semibold text-[15px] leading-snug truncate">{l.name} <LeadTagPill tag={l.leadTag} /> <SubscriberPill subscriber={l.subscriber} /> <LeadMagnetPill sends={l.leadMagnetSends} /></p>
                        <Badge className={`${LEAD_STAGE_COLOR[l.stage]} border-transparent shrink-0 text-[10px]`}>{LEAD_STAGE_LABEL[l.stage]}</Badge>
                      </div>
                      <div className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
                        {l.email && <p className="flex items-center gap-1.5 min-w-0"><Mail className="size-3 shrink-0" /><span className="truncate">{l.email}</span></p>}
                        {l.phone && <p className="flex items-center gap-1.5 min-w-0"><Phone className="size-3 shrink-0" /><span className="truncate">{l.phone}</span></p>}
                        {!l.email && !l.phone && l.instagram && <p className="flex items-center gap-1.5 min-w-0"><AtSign className="size-3 shrink-0" /><span className="truncate">{l.instagram}</span></p>}
                      </div>
                      {mi && (mi.utmCampaign || mi.checkInDate) && (
                        <p className="mt-1 text-xs text-foreground/80 truncate">
                          {[mi.tripType, mi.checkInDate && `${formatDate(mi.checkInDate, 'short', { utc: true })}${mi.checkOutDate ? ` – ${formatDate(mi.checkOutDate, 'short', { utc: true })}` : ''}`, mi.utmCampaign].filter(Boolean).join(' · ')}
                        </p>
                      )}
                      {chat?.lastMessagePreview && (
                        <p className="mt-1 text-xs text-foreground/80 truncate">
                          {chat.brand && <span className="font-medium">{WHATSAPP_BRAND_LABELS[chat.brand]}: </span>}{chat.lastMessagePreview}
                        </p>
                      )}
                      <p className="mt-1.5 text-[11px] text-muted-foreground truncate">
                        {[l.owner ? `Sales: ${l.owner.name || 'Unnamed rep'}` : 'Unassigned', l.nationality, formatDate(l.createdAt)].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                  </div>
                  {/* Quick actions */}
                  <div className="mt-2 pt-1.5 border-t flex items-center justify-end gap-0.5" onClick={e => e.stopPropagation()}>
                    {canFollowUp && l.email && (
                      <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs text-info hover:text-info hover:bg-info/10" onClick={() => setEmailFollowUp(l)}>
                        <Mail className="size-3.5" /> Email
                      </Button>
                    )}
                    {canFollowUp && l.phone && (
                      <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs text-success hover:text-success hover:bg-success/10" onClick={() => setWaFollowUp(l)}>
                        <MessageCircle className="size-3.5" /> WhatsApp
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-label={`Edit ${l.name}`} onClick={e => openEdit(l, e)}><Edit className="size-3.5" /></Button>
                    {isAdmin && (
                      <Button variant="ghost" size="icon" aria-label={`Delete ${l.name}`} className="size-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                        onClick={() => { setDeleteError(''); setDeleteTarget(l) }}>
                        <Trash2 className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          <div className="max-md:hidden rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  {isAdmin && (
                    <TableHead className="w-10">
                      <Checkbox
                        checked={allSelected}
                        ref={el => { if (el) (el as HTMLButtonElement).dataset.indeterminate = someSelected ? 'true' : 'false' }}
                        onCheckedChange={toggleAll}
                        aria-label="Select all"
                        className={someSelected ? 'opacity-70' : ''}
                      />
                    </TableHead>
                  )}
                  <TableHead>Name</TableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead>Sales</TableHead>
                  {channel === 'INSTANT_FORM' && <>
                    <TableHead>Yacht</TableHead>
                    <TableHead>Campaign</TableHead>
                    <TableHead>Trip</TableHead>
                  </>}
                  {isChatChannel(channel) && <>
                    <TableHead>Brand</TableHead>
                    <TableHead>Last Message</TableHead>
                  </>}
                  <TableHead>Contact</TableHead>
                  <TableHead>Subscribed</TableHead>
                  <TableHead>Country</TableHead>
                  <TableHead>
                    <button onClick={toggleSort} className="flex items-center gap-1 hover:text-foreground transition-colors">
                      Created
                      {sortDir === 'desc' ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />}
                    </button>
                  </TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  [...Array(6)].map((_, i) => (
                    <TableRow key={i}>
                      {isAdmin && <TableCell><Skeleton className="h-4 w-4 rounded" /></TableCell>}
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <Skeleton className="h-9 w-9 rounded-full shrink-0" />
                          <div className="space-y-1.5">
                            <Skeleton className="h-3.5 w-28" />
                            <Skeleton className="h-3 w-16" />
                          </div>
                        </div>
                      </TableCell>
                      <TableCell><Skeleton className="h-4 w-20 rounded-full" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-16" /></TableCell>
                      {channel === 'INSTANT_FORM' && <>
                        <TableCell><Skeleton className="h-3 w-16" /></TableCell>
                        <TableCell><Skeleton className="h-3 w-32" /></TableCell>
                        <TableCell><Skeleton className="h-3 w-20" /></TableCell>
                      </>}
                      {isChatChannel(channel) && <>
                        <TableCell><Skeleton className="h-4 w-16 rounded-full" /></TableCell>
                        <TableCell><Skeleton className="h-3 w-40" /></TableCell>
                      </>}
                      <TableCell><div className="space-y-1.5"><Skeleton className="h-3 w-36" /><Skeleton className="h-3 w-24" /></div></TableCell>
                      <TableCell><Skeleton className="h-3 w-16" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-20" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-20" /></TableCell>
                      <TableCell><div className="flex justify-end gap-1"><Skeleton className="h-8 w-8 rounded-md" /><Skeleton className="h-8 w-8 rounded-md" /></div></TableCell>
                    </TableRow>
                  ))
                ) : leads.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={(isAdmin ? 9 : 8) + (channel === 'INSTANT_FORM' ? 3 : isChatChannel(channel) ? 2 : 0)} className="py-12 text-center text-muted-foreground">No leads found</TableCell>
                  </TableRow>
                ) : leads.map(l => (
                  <TableRow
                    key={l.id}
                    className={`cursor-pointer hover:bg-muted/50 ${selectedIds.has(l.id) ? 'bg-muted/40' : ''}`}
                    onClick={() => openDetail(l)}
                  >
                    {isAdmin && (
                      <TableCell onClick={e => toggleOne(l.id, e)}>
                        <Checkbox
                          checked={selectedIds.has(l.id)}
                          onCheckedChange={() => {}}
                          aria-label={`Select ${l.name}`}
                        />
                      </TableCell>
                    )}
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 shrink-0">
                          <UserPlus className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium text-sm">{l.name}</p>
                          {(l.leadTag || l.subscriber || !!l.leadMagnetSends?.length) && (
                            <div className="flex flex-wrap items-center gap-1">
                              <LeadTagPill tag={l.leadTag} />
                              <SubscriberPill subscriber={l.subscriber} />
                              <LeadMagnetPill sends={l.leadMagnetSends} />
                            </div>
                          )}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge className={`${LEAD_STAGE_COLOR[l.stage]} border-transparent`}>{LEAD_STAGE_LABEL[l.stage]}</Badge>
                    </TableCell>
                    <TableCell>
                      {l.owner ? <span className="text-xs whitespace-nowrap">{l.owner.name || 'Unnamed rep'}</span> : <span className="text-muted-foreground text-xs">—</span>}
                    </TableCell>
                    {channel === 'INSTANT_FORM' && (() => {
                      const mi = l.inquiries?.[0]
                      return <>
                        <TableCell>
                          {mi?.tripType ? <Badge variant="outline" className="whitespace-nowrap">{mi.tripType}</Badge> : <span className="text-muted-foreground text-xs">—</span>}
                        </TableCell>
                        <TableCell className="max-w-[260px]">
                          <p className="text-xs truncate" title={mi?.utmCampaign ?? ''}>{mi?.utmCampaign ?? '—'}</p>
                          {mi && <p className="text-[11px] text-muted-foreground capitalize">{mi.utmSource} · {formatDate(mi.createdAt)}</p>}
                        </TableCell>
                        <TableCell>
                          <p className="text-xs whitespace-nowrap">{mi?.checkInDate ? `${formatDate(mi.checkInDate, 'short', { utc: true })}${mi.checkOutDate ? ` – ${formatDate(mi.checkOutDate, 'short', { utc: true })}` : ''}` : '—'}</p>
                          {mi?.guestCount != null && <p className="text-[11px] text-muted-foreground">{mi.guestCount} guest{mi.guestCount === 1 ? '' : 's'}</p>}
                        </TableCell>
                      </>
                    })()}
                    {isChatChannel(channel) && (() => {
                      const chat = (channel === 'WHATSAPP' ? l.whatsappConversations : l.instagramConversations)?.[0]
                      return <>
                        <TableCell>
                          {chat?.brand ? <Badge variant="outline" className="whitespace-nowrap">{WHATSAPP_BRAND_LABELS[chat.brand]}</Badge> : <span className="text-muted-foreground text-xs">—</span>}
                          {chat?.platform === 'MESSENGER' && <p className="text-[11px] text-muted-foreground mt-0.5">Messenger</p>}
                        </TableCell>
                        <TableCell className="max-w-[260px]">
                          <p className="text-xs truncate" title={chat?.lastMessagePreview ?? ''}>{chat?.lastMessagePreview || '—'}</p>
                          {chat && <p className="text-[11px] text-muted-foreground">{formatDate(chat.lastMessageAt, 'datetime')}</p>}
                        </TableCell>
                      </>
                    })()}
                    <TableCell>
                      <div className="flex items-start gap-2 max-w-[260px]">
                        {l.entrySource && (() => {
                          const ch = ENTRY_SOURCE_BADGE[l.entrySource]
                          const label = LEAD_ENTRY_SOURCE_LABEL[l.entrySource]
                          return (
                            <span title={`Came in via ${label}`} aria-label={`Came in via ${label}`}
                              className={`mt-0.5 h-5 w-5 shrink-0 rounded-full flex items-center justify-center ${ch.className}`}>
                              <ch.icon className="h-3 w-3" />
                            </span>
                          )
                        })()}
                        <div className="min-w-0 text-xs leading-5 text-muted-foreground">
                          {l.email && <p className="flex items-center gap-1.5 truncate"><Mail className="h-3 w-3 shrink-0" /><span className="truncate text-foreground">{l.email}</span></p>}
                          {l.phone && <p className="flex items-center gap-1.5 truncate"><Phone className="h-3 w-3 shrink-0" /><span className="truncate text-foreground">{l.phone}</span></p>}
                          {l.instagram && <p className="flex items-center gap-1.5 truncate"><AtSign className="h-3 w-3 shrink-0" /><span className="truncate text-foreground">{l.instagram}</span></p>}
                          {!l.email && !l.phone && !l.instagram && <p>{l.entrySource ? LEAD_ENTRY_SOURCE_LABEL[l.entrySource] : '—'}</p>}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      {l.isSubscribed === null ? (
                        <span className="text-muted-foreground text-xs">—</span>
                      ) : l.isSubscribed ? (
                        <StatusBadge tone="success">Subscribed</StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">Unsubscribed</StatusBadge>
                      )}
                    </TableCell>
                    <TableCell>
                      {l.nationality ? <div className="flex items-center gap-1 text-xs"><Globe className="h-3 w-3 text-muted-foreground" />{l.nationality}</div> : <span className="text-muted-foreground text-xs">—</span>}
                    </TableCell>
                    <TableCell>
                      <span className="text-xs text-muted-foreground">{formatDate(l.createdAt)}</span>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        {canFollowUp && l.email && (
                          <Button variant="ghost" size="icon" title="Follow up by Email" className="text-info hover:text-info hover:bg-info/10"
                            onClick={e => { e.stopPropagation(); setEmailFollowUp(l) }}>
                            <Mail className="h-4 w-4" />
                          </Button>
                        )}
                        {canFollowUp && l.phone && (
                          <Button variant="ghost" size="icon" title="Follow up by WhatsApp" className="text-success hover:text-success hover:bg-success/10"
                            onClick={e => { e.stopPropagation(); setWaFollowUp(l) }}>
                            <MessageCircle className="h-4 w-4" />
                          </Button>
                        )}
                        <Button variant="ghost" size="icon" onClick={e => openEdit(l, e)}><Edit className="h-4 w-4" /></Button>
                        {isAdmin && (
                          <Button
                            variant="ghost" size="icon"
                            className="text-destructive hover:text-destructive hover:bg-destructive/10"
                            onClick={e => { e.stopPropagation(); setDeleteError(''); setDeleteTarget(l) }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                        <Button variant="ghost" size="icon" onClick={e => { e.stopPropagation(); openDetail(l) }}><ChevronRight className="h-4 w-4" /></Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between text-sm pt-4">
              <p className="text-muted-foreground text-xs">Page {page.toLocaleString()} of {totalPages.toLocaleString()}<span className="max-md:hidden"> · {totalLeads} lead(s)</span></p>
              <div className="md:hidden flex items-center gap-2">
                <Button variant="outline" size="icon" className="size-9 rounded-full" disabled={page <= 1} onClick={() => goToPage(page - 1)} aria-label="Previous page">
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="icon" className="size-9 rounded-full" disabled={page >= totalPages} onClick={() => goToPage(page + 1)} aria-label="Next page">
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              <div className="max-md:hidden flex items-center gap-1">
                <Button variant="outline" size="icon" className="h-8 w-8" disabled={page <= 1} onClick={() => goToPage(1)}>
                  <ChevronLeft className="h-3 w-3" /><ChevronLeft className="h-3 w-3 -ml-2" />
                </Button>
                <Button variant="outline" size="icon" className="h-8 w-8" disabled={page <= 1} onClick={() => goToPage(page - 1)}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                {Array.from({ length: totalPages }, (_, i) => i + 1)
                  .filter(p => p === 1 || p === totalPages || Math.abs(p - page) <= 1)
                  .reduce<(number | '...')[]>((acc, p, i, arr) => {
                    if (i > 0 && (p as number) - (arr[i - 1] as number) > 1) acc.push('...')
                    acc.push(p)
                    return acc
                  }, [])
                  .map((p, i) =>
                    p === '...' ? (
                      <span key={`ellipsis-${i}`} className="px-1 text-muted-foreground text-xs">…</span>
                    ) : (
                      <Button
                        key={p}
                        variant={page === p ? 'default' : 'outline'}
                        size="icon" className="h-8 w-8 text-xs"
                        onClick={() => goToPage(p as number)}
                      >
                        {p}
                      </Button>
                    )
                  )}
                <Button variant="outline" size="icon" className="h-8 w-8" disabled={page >= totalPages} onClick={() => goToPage(page + 1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="icon" className="h-8 w-8" disabled={page >= totalPages} onClick={() => goToPage(totalPages)}>
                  <ChevronRight className="h-3 w-3" /><ChevronRight className="h-3 w-3 -ml-2" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      </>}

      {/* ── Add / Edit Lead Sheet ─────────────────────────────────────────── */}
      <DealRequirementsDialog
        open={!!req}
        dealName={req ? (detail?.id === req.target.id && detail.dealName) || leadDealName({ ...req.target, tripType: (req.target as { tripType?: DealTripType | null }).tripType ?? null }) : undefined}
        stage={req?.stage ?? null}
        missing={req?.missing ?? []}
        amount={(req?.target as { tripAmount?: number | null } | undefined)?.tripAmount}
        currency={(req?.target as { tripAmountCurrency?: string | null } | undefined)?.tripAmountCurrency}
        busy={stageBusy}
        onCancel={() => setReq(null)}
        onConfirm={v => req && changeStage(req.target, req.stage, { ...req.given, ...v })}
      />
      <LostReasonDialog
        open={!!lostTarget}
        leadName={lostTarget?.name}
        busy={stageBusy}
        onCancel={() => setLostTarget(null)}
        onConfirm={(lostReason, lostNote) => lostTarget && changeStage(lostTarget, 'CLOSED_LOST', { lostReason, lostNote })}
      />
      <LeadEditSheet
        open={sheetOpen}
        leadId={sheetLeadId}
        onClose={() => { setSheetOpen(false); setSheetLeadId(null) }}
        onSaved={() => fetchLeads()}
      />

      <FreshsalesImportModal open={importOpen} onOpenChange={setImportOpen} onImported={() => fetchLeads()} />

      {/* ── Detail (full page): profile on the left, tabs on the right ───── */}
      {detailOpen && (
        <>
          <div className="flex items-center">
            <Button variant="outline" size="sm" onClick={closeDetail} aria-label="Back to leads" className="max-md:rounded-full">
              <ChevronLeft className="h-4 w-4 mr-1" /> Leads
            </Button>
          </div>

          {detail && (
            <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)] items-start">
              {/* ── Profile ─────────────────────────────────────────────── */}
              <Card className="py-0 gap-0 overflow-hidden lg:sticky lg:top-4">
                <div className="p-5 space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="h-14 w-14 rounded-full bg-primary/10 text-primary flex items-center justify-center text-lg font-semibold shrink-0" aria-hidden>
                      {nameInitials(detail.name)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-xl font-bold tracking-tight leading-tight break-words">{detail.name}</h3>
                      {detail.dealName && detail.dealName !== detail.name && (
                        <p className="text-xs font-medium text-primary break-words mt-0.5">{detail.dealName}</p>
                      )}
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        <Badge className={`${LEAD_STAGE_COLOR[detail.stage]} border-transparent`}>{LEAD_STAGE_LABEL[detail.stage]}</Badge>
                        {detail.entrySource && (
                          <Badge variant="outline" className="font-normal text-muted-foreground">via {LEAD_ENTRY_SOURCE_LABEL[detail.entrySource]}</Badge>
                        )}
                        <SubscriberPill subscriber={detail.subscriber} />
                        {/* From the list row, else from its LEAD_MAGNET inquiries (deep link) */}
                        <LeadMagnetPill sends={detail.leadMagnetSends?.length ? detail.leadMagnetSends
                          : inquiries?.filter(i => i.source === 'LEAD_MAGNET').map(i => ({ destinationName: i.tripType?.replace(/^Lead magnet – /, '') ?? null }))} />
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {canFollowUp && detail.phone && (
                      <Button size="sm" variant="outline" className="flex-1 text-success border-success/30 hover:bg-success/10 hover:text-success" onClick={() => setWaFollowUp(detail)}>
                        <MessageCircle className="h-3.5 w-3.5 mr-1.5" /> WhatsApp
                      </Button>
                    )}
                    {canFollowUp && detail.email && (
                      <Button size="sm" variant="outline" className="flex-1 text-info border-info/30 hover:bg-info/10 hover:text-info" onClick={() => setEmailFollowUp(detail)}>
                        <Mail className="h-3.5 w-3.5 mr-1.5" /> Email
                      </Button>
                    )}
                    <Button size="icon" variant="outline" className="h-8 w-8 shrink-0" onClick={() => setConvoLead(detail)} title="Conversations" aria-label="View conversations">
                      <MessagesSquare className="h-4 w-4" />
                    </Button>
                    <Button size="icon" variant="outline" className="h-8 w-8 shrink-0" onClick={e => openEdit(detail, e)} title="Edit lead" aria-label="Edit lead">
                      <Edit className="h-4 w-4" />
                    </Button>
                  </div>
                </div>

                <div className="border-t px-5 py-4">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Details</p>
                  <dl className="space-y-2.5 text-sm">
                    {([
                      [Mail, 'Email', detail.email],
                      [Phone, 'Phone', detail.phone],
                      [Instagram, 'Instagram', detail.instagram ? `@${detail.instagram}` : null],
                      [Globe, 'Country', detail.nationality],
                      [UserRound, 'Sales Owner', isAdmin ? null : (detail.owner ? (detail.owner.name || 'Unnamed rep') : 'Unassigned')],
                      [Ship, 'Interest', detail.productInterest],
                      [MapPin, 'Destination', detail.destinationId ? destinationMap[detail.destinationId] : null],
                      [CalendarDays, 'Travel Dates', (detail.travelStartDate && detail.travelEndDate)
                        ? `${formatDate(detail.travelStartDate)} → ${formatDate(detail.travelEndDate)}`
                        : detail.travelSeason],
                      [Users, 'Guests', detail.guestCount],
                      [Star, 'Lead Quality', detail.leadQuality],
                      [Wallet, 'Budget', (detail.budgetMin || detail.budgetMax)
                        ? `${detail.budgetCurrency ?? ''} ${detail.budgetMin ?? '?'} - ${detail.budgetMax ?? '?'}`.trim()
                        : null],
                      [Clock, 'Created', formatDate(detail.createdAt)],
                    ] as [typeof Mail, string, string | number | null | undefined][]).filter(([, , v]) => v).map(([Icon, label, value]) => (
                      <div key={label} className="grid grid-cols-[16px_96px_minmax(0,1fr)] items-start gap-2.5">
                        <Icon className="h-4 w-4 text-muted-foreground mt-0.5" />
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>

                {detail.notes && (
                  <div className="border-t px-5 py-4 text-sm">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Notes</p>
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{detail.notes}</p>
                  </div>
                )}
              </Card>

              {/* ── Tabs ────────────────────────────────────────────────── */}
              <Tabs value={detailTab} onValueChange={setDetailTab} className="gap-4 min-w-0">
                <TabsList className="w-full h-auto justify-start overflow-x-auto bg-transparent p-0 rounded-none border-b gap-1">
                  <TabsTrigger value="submissions" className={DETAIL_TAB}>
                    <Inbox /> Submissions{detailTimeline && <TabCount n={detailTimeline.length} />}
                  </TabsTrigger>
                  <TabsTrigger value="attribution" className={DETAIL_TAB}><Target /> Attribution</TabsTrigger>
                  <TabsTrigger value="journey" className={DETAIL_TAB}>
                    <Route /> Website Journey{pageViews && <TabCount n={pageViews.length} />}
                  </TabsTrigger>
                  <TabsTrigger value="overview" className={DETAIL_TAB}><LayoutGrid /> Overview</TabsTrigger>
                </TabsList>

                {/* Overview: the deal (stage / owner), highlights, bookings, Freshsales history */}
                <TabsContent value="overview" className="space-y-4">
                  <Card className="py-0 gap-0">
                    <div className="px-5 py-4 space-y-2.5">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Pipeline Stage</p>
                          <Badge className={`${LEAD_STAGE_COLOR[detail.stage]} border-transparent`}>{LEAD_STAGE_LABEL[detail.stage]}</Badge>
                        </div>
                        {/* Won / Lost deals are read-only except for admins (parity B4) */}
                        <Select value={detail.stage} onValueChange={v => changeStage(detail, v as LeadStage)} disabled={stageBusy || ((detail.stage === 'CLOSED_WON' || detail.stage === 'CLOSED_LOST') && !isAdmin)}>
                          <SelectTrigger aria-label="Move to stage" className="w-full sm:w-56"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {LEAD_STAGES.map(s => <SelectItem key={s} value={s}>{LEAD_STAGE_LABEL[s]}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                      <p className="max-md:hidden text-[11px] text-muted-foreground">
                        Stages move on their own as you reply from the ERP, create a booking, generate the invoice and confirm the first payment — pick one here to move it by hand.
                      </p>
                    </div>
                    {isAdmin && (
                      <div className="border-t px-5 py-4 space-y-2.5">
                        <div className="flex items-center justify-between flex-wrap gap-2">
                          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Sales Owner</p>
                          <Select
                            value={detail.owner?.id ?? UNOWNED_OWNER}
                            onValueChange={v => askChangeOwner(detail, v === UNOWNED_OWNER ? null : v)}
                            disabled={ownerBusy}
                          >
                            <SelectTrigger aria-label="Sales owner" className="w-full sm:w-56"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value={UNOWNED_OWNER}>No owner</SelectItem>
                              {/* Current owner who has left / is no longer a SALES user still shows by name */}
                              {detail.owner && !salesUsers.some(u => u.id === detail.owner?.id) && (
                                <SelectItem value={detail.owner.id}>{repName(detail.owner)} (inactive)</SelectItem>
                              )}
                              {salesUsers.map(u => <SelectItem key={u.id} value={u.id}>{repOption(u)}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </div>
                        <p className="max-md:hidden text-[11px] text-muted-foreground">
                          This person&rsquo;s WhatsApp / Instagram chats and open deals move with the owner. The new owner gets a notification.
                        </p>
                      </div>
                    )}
                  </Card>

                  {/* Highlights — each tile jumps to the tab with the full story */}
                  <div className="grid gap-3 sm:grid-cols-3">
                    {(() => {
                      const latest = detailTimeline?.[0]
                      const at = latest ? (latest.chat?.createdAt ?? latest.inq?.createdAt) : null
                      const label = latest?.chat ? CONTACT_CHANNEL_LABEL[latest.chat.channel] : latest?.inq ? LEAD_ORIGIN_LABEL[classifyLeadOrigin(latest.inq)] : null
                      const msg = latest?.chat?.message || latest?.inq?.message
                      return (
                        <button type="button" onClick={() => setDetailTab('submissions')} className="text-left rounded-xl border bg-card p-4 hover:bg-muted/40 transition-colors min-w-0">
                          <p className="text-xs text-muted-foreground flex items-center gap-1.5"><Inbox className="h-3.5 w-3.5" /> Latest enquiry</p>
                          {detailTimeline === null ? (
                            <Skeleton className="h-4 w-24 mt-2" />
                          ) : !latest ? (
                            <p className="text-sm text-muted-foreground mt-2">None yet</p>
                          ) : (
                            <>
                              <p className="text-sm font-medium mt-2 truncate">{label}</p>
                              <p className="text-[11px] text-muted-foreground">{at ? formatDate(at, 'datetime') : ''}</p>
                              {msg && <p className="text-xs mt-1.5 line-clamp-2 text-muted-foreground">{msg}</p>}
                            </>
                          )}
                        </button>
                      )
                    })()}
                    <div className="rounded-xl border bg-card p-4 min-w-0">
                      <p className="text-xs text-muted-foreground flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" /> Travel plan</p>
                      {(detail.travelStartDate || detail.travelSeason || detail.guestCount) ? (
                        <>
                          <p className="text-sm font-medium mt-2">
                            {detail.travelStartDate ? formatDate(detail.travelStartDate) : (detail.travelSeason || 'Dates TBC')}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {[detail.travelEndDate && detail.travelStartDate ? `until ${formatDate(detail.travelEndDate)}` : null,
                              detail.guestCount ? `${detail.guestCount} guest${detail.guestCount > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ')}
                          </p>
                          {(detail.productInterest || detail.destinationId) && (
                            <p className="text-xs mt-1.5 text-muted-foreground truncate">
                              {[detail.productInterest, detail.destinationId ? destinationMap[detail.destinationId] : null].filter(Boolean).join(' · ')}
                            </p>
                          )}
                        </>
                      ) : (
                        <p className="text-sm text-muted-foreground mt-2">Not shared yet</p>
                      )}
                    </div>
                    <button type="button" onClick={() => setDetailTab('journey')} className="text-left rounded-xl border bg-card p-4 hover:bg-muted/40 transition-colors min-w-0">
                      <p className="text-xs text-muted-foreground flex items-center gap-1.5"><Route className="h-3.5 w-3.5" /> Website visits</p>
                      {pageViews === null ? (
                        <Skeleton className="h-4 w-24 mt-2" />
                      ) : (
                        <>
                          <p className="text-sm font-medium mt-2">{pageViews.length} page view{pageViews.length === 1 ? '' : 's'}</p>
                          {pageViews.length > 0 && (
                            <p className="text-[11px] text-muted-foreground">
                              last {formatDate(pageViews.reduce((a, p) => (p.occurredAt > a ? p.occurredAt : a), pageViews[0].occurredAt), 'datetime')}
                            </p>
                          )}
                        </>
                      )}
                    </button>
                  </div>

                  <Card className="py-0 gap-0 px-5 py-4">
                    <DealBookingHistory guestId={detail.guestId} currentBookingId={detail.bookingId} onOpenBooking={onOpenBooking} onOpenGuest={onOpenGuest} />
                  </Card>
                  <div className="rounded-xl border bg-card px-5 py-4 empty:hidden">
                    <FreshsalesHistory leadId={detail.id} />
                  </div>
                </TabsContent>

                {/* Submissions: website / instant-form enquiries and chats, newest first */}
                <TabsContent value="submissions" className="text-sm">
                  {inquiries === null || contacts === null ? (
                    <p className="text-xs text-muted-foreground">Loading…</p>
                  ) : inquiries.length === 0 && contacts.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No form submissions or chats yet</p>
                  ) : (
                    <div className="space-y-2">
                      {/* Website/Instant-form inquiries and chat contacts on one timeline, newest first. */}
                      {pairChatInquiries(contacts, inquiries).map(({ inq, chat }) => {
                        if (chat) {
                        const openChat = chat.whatsappConversationId && onOpenWhatsapp
                          ? () => onOpenWhatsapp(chat.whatsappConversationId!)
                          : chat.instagramConversationId && onOpenMetaChat
                            ? () => onOpenMetaChat(chat.instagramConversationId!)
                            : chat.emailConversationId && onOpenEmail
                              ? () => onOpenEmail(chat.emailConversationId!)
                              : null
                        return (
                        <div
                          key={chat.id}
                          {...(openChat && {
                            role: 'button', tabIndex: 0, title: 'Open chat',
                            onClick: openChat,
                            onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openChat() } },
                          })}
                          className={`rounded-lg border px-3 py-2 space-y-1 max-md:bg-card max-md:rounded-xl ${openChat ? 'cursor-pointer hover:bg-muted/40 transition-colors' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex flex-wrap items-center gap-1.5 min-w-0">
                              <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${CONTACT_CHANNEL_COLOR[chat.channel]}`}>{CONTACT_CHANNEL_LABEL[chat.channel]}</span>
                              {chat.brand && <span className="text-[11px] text-muted-foreground truncate">to {chat.brand.charAt(0) + chat.brand.slice(1).toLowerCase()}</span>}
                              {chat.isFirstContact && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">First contact</span>}
                              {inq && (() => {
                                const origin = classifyLeadOrigin(inq)
                                return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${LEAD_ORIGIN_COLOR[origin]}`}>{LEAD_ORIGIN_LABEL[origin]}</span>
                              })()}
                            </span>
                            <span className="text-[11px] text-muted-foreground shrink-0">{formatDate(chat.createdAt, 'datetime')}</span>
                          </div>
                          {(chat.message || inq?.message) && <p className="text-xs whitespace-pre-wrap line-clamp-4">{chat.message || inq?.message}</p>}
                          {inq?.website && (
                            <p className="text-xs text-muted-foreground">
                              {isHttpUrl(inq.url) ? <a href={inq.url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="underline hover:text-foreground">{formPageLabel(inq.url, inq.website)}</a> : inq.website}
                            </p>
                          )}
                          {inq && (inq.adConsent || hasWaBadge(inq)) && (
                            <div className="flex flex-wrap gap-1">
                              <WaMatchBadge inquiry={inq} />
                              <AdConsentBadge consent={inq.adConsent} region={inq.consentRegion} />
                            </div>
                          )}
                          {inq && hasAttribution(inq) && (
                            <button
                              onClick={e => { e.stopPropagation(); setAttributionInquiry(inq) }}
                              className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground pt-0.5 transition-colors"
                            >
                              <Target className="h-3 w-3" /> View attribution
                            </button>
                          )}
                        </div>
                        )
                        }
                        return inq && (
                        <div key={inq.id} className="rounded-lg border px-3 py-2 space-y-1 max-md:bg-card max-md:rounded-xl">
                          <div className="flex items-center justify-between gap-2">
                            {(() => {
                              const origin = classifyLeadOrigin(inq)
                              return (
                                <span className="flex items-center gap-1.5 min-w-0">
                                  <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${LEAD_ORIGIN_COLOR[origin]}`}>{LEAD_ORIGIN_LABEL[origin]}</span>
                                  {origin !== 'META_LEAD_AD' && <span className="text-[11px] text-muted-foreground truncate">via {INQUIRY_FORM_LABEL[inq.source] ?? inq.source}</span>}
                                </span>
                              )
                            })()}
                            <span className="text-[11px] text-muted-foreground">{formatDate(inq.createdAt, 'datetime')}</span>
                          </div>
                          {(inq.checkInDate || inq.checkOutDate) && (
                            <p className="text-xs text-muted-foreground">
                              {inq.checkInDate ? formatDate(inq.checkInDate) : '—'}
                              {' → '}
                              {inq.checkOutDate ? formatDate(inq.checkOutDate) : '—'}
                              {inq.guestCount ? ` · ${inq.guestCount} guest${inq.guestCount > 1 ? 's' : ''}` : ''}
                              {inq.tripType ? ` · ${inq.tripType}` : ''}
                            </p>
                          )}
                          {(inq.source === 'LEAD_MAGNET' || inq.source === 'NEWSLETTER') && inq.tripType && !(inq.checkInDate || inq.checkOutDate) && (
                            <p className="text-xs text-muted-foreground">{inq.tripType}</p>
                          )}
                          {inq.message && <p className="text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{inq.message}</p>}
                          {inq.website && (
                            <p className="text-xs text-muted-foreground">
                              {isHttpUrl(inq.url) ? <a href={inq.url} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">{formPageLabel(inq.url, inq.website)}</a> : inq.website}
                            </p>
                          )}
                          {(inq.adConsent || hasWaBadge(inq)) && (
                            <div className="flex flex-wrap gap-1">
                              <WaMatchBadge inquiry={inq} />
                              <AdConsentBadge consent={inq.adConsent} region={inq.consentRegion} />
                            </div>
                          )}
                          {(hasAttribution(inq) || (onOpenLeadMagnet && leadMagnetSendIdOf(inq))) && (
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5">
                              {hasAttribution(inq) && (
                                <button
                                  onClick={() => setAttributionInquiry(inq)}
                                  className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                                >
                                  <Target className="h-3 w-3" /> View attribution
                                </button>
                              )}
                              {onOpenLeadMagnet && leadMagnetSendIdOf(inq) && (
                                <button
                                  onClick={() => onOpenLeadMagnet(leadMagnetSendIdOf(inq)!)}
                                  className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                                >
                                  <FileDown className="h-3 w-3" /> Open in Lead Magnet
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        )
                      })}
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="attribution" className="text-sm">
                  <DealAttributionList leadId={detail.id} />
                </TabsContent>

                <TabsContent value="journey" className="text-sm">
                  <WebsiteJourney pageViews={pageViews} />
                </TabsContent>
              </Tabs>
            </div>
          )}
        </>
      )}

      {/* ── Attribution detail modal ──────────────────────────────────────── */}
      <InquiryAttributionDialog
        inquiry={attributionInquiry}
        onClose={() => setAttributionInquiry(null)}
        onUpdated={u => {
          setAttributionInquiry(prev => (prev ? { ...prev, ...u } : prev))
          setInquiries(prev => prev?.map(i => (i.id === u.id ? { ...i, ...u } : i)) ?? prev)
        }}
      />

      {/* ── Rejected webhook submissions — leads that never made it in ─────── */}
      <Dialog open={failuresOpen} onOpenChange={setFailuresOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Failed Submissions</DialogTitle>
            <DialogDescription>
              Website forms rejected before they became a Lead — use these to cross-check Freshchat/other sources when a lead seems &quot;missing&quot;.
            </DialogDescription>
          </DialogHeader>
          {loadingFailures ? (
            <div className="space-y-2">
              {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}
            </div>
          ) : failures.length === 0 ? (
            <p className="text-sm text-muted-foreground italic py-6 text-center">No failed submissions on record.</p>
          ) : (
            <div className="space-y-2">
              {failures.map(f => {
                const payload = f.rawPayload ?? {}
                const previewName  = (payload['field_FirstName'] ?? payload['first-name'] ?? payload['your-name'] ?? payload['name']) as string | undefined
                const previewEmail = (payload['field_Email'] ?? payload['email'] ?? payload['your-email']) as string | undefined
                const previewPhone = (payload['field_PhoneWA'] ?? payload['phone'] ?? payload['your-phone']) as string | undefined
                const hasPreview = previewName || previewEmail || previewPhone
                return (
                  <div key={f.id} className="rounded-lg border p-3 text-sm space-y-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <Badge variant="outline" className="text-warning border-warning/30 bg-warning/10">{FAILURE_REASON_LABEL[f.reason]}</Badge>
                      <span className="text-xs text-muted-foreground">
                        {formatDate(f.createdAt, 'datetime')}
                      </span>
                    </div>
                    {hasPreview ? (
                      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                        {previewName  && <span>{previewName}</span>}
                        {previewEmail && <span className="font-mono">{previewEmail}</span>}
                        {previewPhone && <span className="font-mono">{previewPhone}</span>}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground italic">No readable form data (empty submission or unrecognized format).</p>
                    )}
                    {f.detail && <p className="text-xs text-muted-foreground break-all">{f.detail}</p>}
                  </div>
                )
              })}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Follow up by WhatsApp ─────────────────────────────────────────── */}
      <Dialog open={!!waFollowUp} onOpenChange={open => { if (!open) setWaFollowUp(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Follow up by WhatsApp</DialogTitle>
            <DialogDescription>First message must be an approved template — replies continue in Chat.</DialogDescription>
          </DialogHeader>
          {waFollowUp && (
            <NewChatForm key={waFollowUp.id} onSubmit={sendWhatsappFollowUp} initialPhone={waFollowUp.phone ?? ''} initialName={waFollowUp.name} leadId={waFollowUp.id} />
          )}
        </DialogContent>
      </Dialog>

      {/* ── Conversations with sales (WhatsApp / Instagram / Messenger / email), read-only ── */}
      <Dialog open={!!convoLead} onOpenChange={open => { if (!open) setConvoLead(null) }}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Conversations{convoLead ? ` · ${convoLead.name}` : ''}</DialogTitle>
            <DialogDescription>Every chat and email between sales and this lead — open it in the inbox to reply.</DialogDescription>
          </DialogHeader>
          {convoLead && <LeadConversations leadId={convoLead.id} onOpen={openConversation} />}
        </DialogContent>
      </Dialog>

      {/* ── Follow up by Email ────────────────────────────────────────────── */}
      <EmailFollowUpDialog
        recipient={emailFollowUp ? { key: emailFollowUp.id, name: emailFollowUp.name, firstName: emailFollowUp.firstName, email: emailFollowUp.email } : null}
        onClose={() => setEmailFollowUp(null)}
        onSent={id => { setEmailFollowUp(null); onOpenEmail?.(id) }}
      />

      {/* ── Single Delete Confirmation ────────────────────────────────────── */}
      <AlertDialog open={!!deleteTarget} onOpenChange={open => { if (!open) { setDeleteTarget(null); setDeleteError('') } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Lead</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete <strong>{deleteTarget?.name}</strong>? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <p className="text-xs text-destructive bg-destructive/8 border border-destructive/20 rounded-lg px-3 py-2">{deleteError}</p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90 text-destructive-foreground"
              disabled={deleting}
              onClick={e => { e.preventDefault(); confirmDelete() }}
            >
              {deleting ? 'Deleting…' : 'Delete Lead'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Change Sales Owner Confirmation (one lead) ───────────────────── */}
      <AlertDialog open={!!ownerConfirm} onOpenChange={open => { if (!open && !ownerBusy) setOwnerConfirm(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change sales owner?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  <span className="font-medium text-foreground">{ownerConfirm?.lead.name}</span>:{' '}
                  {ownerConfirm?.lead.owner ? (ownerConfirm.lead.owner.name || 'Unnamed rep') : 'no owner'}
                  {' → '}
                  <span className="font-medium text-foreground">{ownerConfirm?.ownerId ? salesLabel(ownerConfirm.ownerId) : 'no owner'}</span>
                </p>
                <ul className="list-disc pl-5 space-y-0.5 text-[13px]">
                  <li>{ownerConfirm?.ownerId ? 'All WhatsApp / Instagram chats of this lead move to the new owner.' : 'All WhatsApp / Instagram chats of this lead become unassigned.'}</li>
                  <li>Its open deals move along.</li>
                  {ownerConfirm?.ownerId && <li>{salesLabel(ownerConfirm.ownerId)} gets a notification.</li>}
                  {ownerConfirm?.lead.owner && <li>{ownerConfirm.lead.owner.name || 'The current owner'} is told the lead moved away.</li>}
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <OwnerChangeAck
            checked={ownerAck}
            onChange={setOwnerAck}
            disabled={ownerBusy}
            label={ownerConfirm?.ownerId
              ? `I understand this lead's chats will also move to ${salesLabel(ownerConfirm.ownerId)}.`
              : "I understand this lead's chats will become unassigned."}
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ownerBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={ownerBusy || !ownerAck} onClick={e => { e.preventDefault(); if (ownerAck) changeOwner() }}>
              {ownerBusy ? 'Saving…' : 'Change owner'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Bulk Assign Owner Confirmation ────────────────────────────────── */}
      <AlertDialog open={!!bulkOwnerTarget} onOpenChange={open => { if (!open && !ownerBusy) closeBulkOwner() }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {bulkOwnerTarget === UNOWNED_OWNER ? 'Unassign' : 'Assign'} {bulkOwnerIds.length} Lead{bulkOwnerIds.length === 1 ? '' : 's'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {bulkOwnerTarget === UNOWNED_OWNER
                ? `Remove the sales owner from ${bulkOwnerIds.length} selected lead${bulkOwnerIds.length === 1 ? '' : 's'}? Their chats become unassigned too.`
                : `Give ${bulkOwnerIds.length} selected lead${bulkOwnerIds.length === 1 ? '' : 's'} to ${salesLabel(bulkOwnerTarget)}? Their chats and open deals move along, and ${salesLabel(bulkOwnerTarget)} is notified. Leads already theirs are skipped.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {bulkOwnerErrors.length === 0 && (
            <OwnerChangeAck
              checked={ownerAck}
              onChange={setOwnerAck}
              disabled={ownerBusy}
              label={bulkOwnerTarget === UNOWNED_OWNER
                ? 'I understand the WhatsApp / Instagram chats of these leads will become unassigned too.'
                : `I understand the WhatsApp / Instagram chats of these leads will also move to ${salesLabel(bulkOwnerTarget)}.`}
            />
          )}
          {bulkOwnerErrors.length > 0 && (
            <div className="text-xs text-destructive bg-destructive/8 border border-destructive/20 rounded-lg px-3 py-2 space-y-0.5">
              <p className="font-semibold mb-1">{bulkOwnerErrors.length} lead{bulkOwnerErrors.length === 1 ? '' : 's'} could not be changed (they stay selected):</p>
              {bulkOwnerErrors.map((e, i) => <p key={i}>• {e}</p>)}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ownerBusy} onClick={closeBulkOwner}>
              {bulkOwnerErrors.length > 0 ? 'Close' : 'Cancel'}
            </AlertDialogCancel>
            {bulkOwnerErrors.length === 0 && (
              <AlertDialogAction disabled={ownerBusy || !ownerAck} onClick={e => { e.preventDefault(); if (ownerAck) confirmBulkOwner() }}>
                {ownerBusy ? 'Saving…' : bulkOwnerTarget === UNOWNED_OWNER ? `Unassign ${bulkOwnerIds.length}` : `Assign ${bulkOwnerIds.length}`}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Bulk Delete Confirmation ──────────────────────────────────────── */}
      <AlertDialog open={bulkDeleteOpen} onOpenChange={open => { if (!open) { setBulkDeleteOpen(false); setBulkErrors([]) } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedIds.size} Lead{selectedIds.size > 1 ? 's' : ''}</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete {selectedIds.size} selected lead{selectedIds.size > 1 ? 's' : ''}? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {bulkErrors.length > 0 && (
            <div className="text-xs text-destructive bg-destructive/8 border border-destructive/20 rounded-lg px-3 py-2 space-y-0.5">
              <p className="font-semibold mb-1">Some leads could not be deleted:</p>
              {bulkErrors.map((e, i) => <p key={i}>• {e}</p>)}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkDeleting} onClick={() => { if (bulkErrors.length > 0) { setBulkDeleteOpen(false); setBulkErrors([]); setSelectedIds(new Set()); fetchLeads() } }}>
              {bulkErrors.length > 0 ? 'Close' : 'Cancel'}
            </AlertDialogCancel>
            {bulkErrors.length === 0 && (
              <AlertDialogAction
                className="bg-destructive hover:bg-destructive/90 text-destructive-foreground"
                disabled={bulkDeleting}
                onClick={e => { e.preventDefault(); confirmBulkDelete() }}
              >
                {bulkDeleting ? 'Deleting…' : `Delete ${selectedIds.size}`}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
