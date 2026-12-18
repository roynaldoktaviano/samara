'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import type React from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import {
  CalendarDays, ChevronDown, ChevronLeft, Clock, Edit, Globe, Inbox, Instagram, LayoutGrid, Link2, Loader2, Mail,
  MapPin, MessageCircle, MessagesSquare, Phone, Route, Send, Ship, Star, Target, Unlink, UserRound, Users, Wallet,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { formatDate, formatMoney } from '@/lib/format'
import { LEAD_STAGES, LEAD_STAGE_LABEL, LEAD_STAGE_COLOR, type LeadStage } from '@/lib/lead-pipeline'
import { LEAD_ENTRY_SOURCE_LABEL } from '@/lib/lead-entry-source'
import { LEAD_ORIGIN_LABEL, classifyLeadOrigin } from '@/lib/lead-origin'
import { pairChatInquiries, CONTACT_CHANNEL_LABEL, type LeadContact } from '@/lib/lead-contact-timeline'
import { WebsiteJourney } from '@/components/shared/WebsiteJourney'
import { DealAttributionList } from '@/components/shared/DealAttributionList'
import { InquiryAttributionDialog } from '@/components/shared/InquiryAttributionDialog'
import FreshsalesHistory from '@/components/freshsales/FreshsalesHistory'
import LeadConversations, { type OpenConversation } from '@/components/leads/LeadConversations'
import LeadEditSheet from '@/components/leads/LeadEditSheet'
import GuestEditSheet from '@/components/customers/GuestEditSheet'
import LostReasonDialog from '@/components/leads/LostReasonDialog'
import DealRequirementsDialog, { missingFrom, type DealRequirementValues, type PendingRequirements } from '@/components/leads/DealRequirementsDialog'
import EmailFollowUpDialog from '@/components/email-inbox/EmailFollowUpDialog'
import { NewChatForm, type NewChatPayload } from '@/components/chat/UnifiedInbox'
import { DETAIL_TAB, LeadMagnetPill, OwnerChangeAck, SubscriberPill, TabCount, UNOWNED_OWNER, nameInitials, type SalesOwnerOption } from '@/components/leads/lead-ui'
import ContactActivity from './ContactActivity'
import ContactTrips from './ContactTrips'
import ContactMarketing from './ContactMarketing'
import ContactRelated, { type OpenContact } from './ContactRelated'
import LinkRecordDialog from './LinkRecordDialog'
import type { ContactDeal, ContactGuestDetail, ContactInquiry, ContactLeadDetail, ContactMarketing as MarketingData, ContactPageView, ContactPerson, ContactRelated as RelatedData } from './types'

const SECTION = 'text-xs font-semibold text-muted-foreground uppercase tracking-wide'
// More leads than this for one person is a data problem, not a profile — the rest stay one click away.
const MAX_LEADS_LOADED = 5

const byNewest = <T,>(at: (x: T) => string) => (a: T, b: T) => at(b).localeCompare(at(a))
function mergeById<T extends { id: string }>(lists: T[][]): T[] {
  const seen = new Map<string, T>()
  for (const l of lists) for (const x of l) if (!seen.has(x.id)) seen.set(x.id, x)
  return [...seen.values()]
}
const getJson = <T,>(url: string, fallback: T): Promise<T> =>
  fetch(url).then(r => (r.ok ? r.json() : fallback)).catch(() => fallback)

type DetailRow = [typeof Mail, string, string | number | null | undefined]
function DetailList({ rows }: { rows: DetailRow[] }) {
  const shown = rows.filter(([, , v]) => v !== null && v !== undefined && v !== '')
  if (!shown.length) return <p className="text-xs text-muted-foreground">Nothing recorded yet</p>
  return (
    <dl className="space-y-2.5 text-sm">
      {shown.map(([Icon, label, value]) => (
        <div key={label} className="grid grid-cols-[16px_104px_minmax(0,1fr)] items-start gap-2.5">
          <Icon className="h-4 w-4 text-muted-foreground mt-0.5" />
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium [overflow-wrap:anywhere] whitespace-pre-wrap">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Tile({ icon: Icon, label, onClick, children }: { icon: typeof Mail; label: string; onClick?: () => void; children: React.ReactNode }) {
  const C = onClick ? 'button' : 'div'
  return (
    <C {...(onClick && { type: 'button' as const, onClick })} className={`text-left rounded-xl border bg-card p-4 min-w-0 ${onClick ? 'hover:bg-muted/40 transition-colors' : ''}`}>
      <p className="text-xs text-muted-foreground flex items-center gap-1.5"><Icon className="h-3.5 w-3.5" /> {label}</p>
      {children}
    </C>
  )
}

/**
 * Contact profile — one page for one person (Freshsales-style): their lead(s), guest profile, deals,
 * trips, enquiries & chats, website visits, ad attribution and marketing (subscriber, lead magnet,
 * campaign emails). Opened from Leads, Guests, the Sales Pipeline or Marketing › Subscribers with
 * whichever record that page has; GET /api/contacts/profile works out the rest (Lead.customerId).
 */
type ContactProfileProps = {
  leadId?: string | null
  customerId?: string | null
  subscriberId?: string | null
  backLabel: string
  onBack: () => void
  /** Something on the lead / guest changed (stage, owner, edit, link) — refresh the list behind. */
  onChanged?: () => void
  onOpenWhatsapp?: (conversationId: string) => void
  onOpenMetaChat?: (conversationId: string) => void
  onOpenEmail?: (conversationId: string) => void
  onOpenLeadMagnet?: (sendId: string) => void
  onOpenBooking?: (bookingId: string) => void
}

/**
 * The page hosts render (Leads / Guests / Subscribers). Opening a related person (travel companion,
 * the lead who got in touch) stacks their profile on top; Back walks the stack, then leaves.
 */
export default function ContactProfile(props: ContactProfileProps) {
  type Target = { customerId?: string; leadId?: string }
  const anchorKey = `${props.leadId ?? ''}|${props.customerId ?? ''}|${props.subscriberId ?? ''}`
  const [nav, setNav] = useState<{ anchorKey: string; stack: Target[] }>({ anchorKey, stack: [] })
  // A new person opened from the host page starts a fresh stack (state reset during render).
  const stack = nav.anchorKey === anchorKey ? nav.stack : []
  if (nav.anchorKey !== anchorKey) setNav({ anchorKey, stack: [] })
  const top = stack[stack.length - 1]
  const push: OpenContact = t => setNav({ anchorKey, stack: [...stack, t] })
  return (
    <ContactProfileView
      {...props}
      {...(top && {
        leadId: top.leadId ?? null, customerId: top.customerId ?? null, subscriberId: null,
        backLabel: 'Back', onBack: () => setNav({ anchorKey, stack: stack.slice(0, -1) }),
      })}
      onOpenContact={push}
    />
  )
}

function ContactProfileView({
  leadId, customerId, subscriberId, backLabel, onBack, onChanged,
  onOpenWhatsapp, onOpenMetaChat, onOpenEmail, onOpenLeadMagnet, onOpenBooking, onOpenContact,
}: ContactProfileProps & { onOpenContact?: OpenContact }) {
  const { data: session } = useSession()
  const role = (session?.user as { role?: string })?.role ?? ''
  const isAdmin = role === 'ADMIN'
  // Follow-ups go out through the Chat module's WA/Email APIs, which only ADMIN/SALES can use.
  const canFollowUp = ['ADMIN', 'SALES'].includes(role)

  const [reloadKey, setReloadKey] = useState(0)
  const reload = () => setReloadKey(k => k + 1)
  const [person, setPerson] = useState<ContactPerson | null>(null)
  const [failed, setFailed] = useState(false)
  const [activeLeadId, setActiveLeadId] = useState<string | null>(null)
  const [leadDetails, setLeadDetails] = useState<Record<string, ContactLeadDetail>>({})
  const [guest, setGuest] = useState<ContactGuestDetail | null>(null)
  const [inquiries, setInquiries] = useState<ContactInquiry[] | null>(null)
  const [contacts, setContacts] = useState<LeadContact[] | null>(null)
  const [ownPageViews, setPageViews] = useState<ContactPageView[] | null>(null)
  const [marketing, setMarketing] = useState<MarketingData | null>(null)
  const [related, setRelated] = useState<RelatedData | null>(null)
  const [tab, setTab] = useState('overview')

  // ── Load the person, then every section from the existing per-lead / per-guest endpoints ──
  useEffect(() => {
    let cancelled = false
    const anchor = new URLSearchParams()
    if (leadId) anchor.set('leadId', leadId)
    else if (customerId) anchor.set('customerId', customerId)
    else if (subscriberId) anchor.set('subscriberId', subscriberId)
    const first = reloadKey === 0
    if (first) { setPerson(null); setGuest(null); setLeadDetails({}) }
    setFailed(false)
    setInquiries(null); setContacts(null); setPageViews(null); setMarketing(null); setRelated(null)
    ;(async () => {
      const res = await fetch(`/api/contacts/profile?${anchor}`).catch(() => null)
      if (cancelled) return
      if (!res?.ok) { setFailed(true); return }
      const p = (await res.json()) as ContactPerson
      if (cancelled) return
      setPerson(p)
      setActiveLeadId(cur => (cur && p.leads.some(l => l.id === cur) ? cur : p.primaryLeadId))
      const leadIds = p.leads.slice(0, MAX_LEADS_LOADED).map(l => l.id)
      const cid = p.customer?.id ?? null

      getJson<MarketingData | null>(`/api/contacts/marketing?${anchor}`, null).then(m => { if (!cancelled) setMarketing(m ?? { emails: p.emails, subscribers: [], leadMagnets: [], welcomes: [], unsubscribes: [], campaigns: [], newsletters: [], pageViews: [] }) })
      Promise.all(leadIds.map(id => getJson<ContactLeadDetail | null>(`/api/leads/${id}`, null)))
        .then(ds => { if (!cancelled) setLeadDetails(Object.fromEntries(ds.filter((d): d is ContactLeadDetail => !!d).map(d => [d.id, d]))) })
      if (cid) {
        getJson<ContactGuestDetail | null>(`/api/customers/${cid}`, null).then(g => { if (!cancelled) setGuest(g) })
        getJson<RelatedData>(`/api/contacts/related?${anchor}`, { trips: [], people: [] }).then(r => { if (!cancelled) setRelated(r) })
      } else {
        setGuest(null)
        setRelated({ trips: [], people: [] })
      }

      Promise.all([
        ...leadIds.map(id => getJson<ContactInquiry[]>(`/api/leads/${id}/inquiries`, [])),
        ...(cid ? [getJson<ContactInquiry[]>(`/api/customers/${cid}/inquiries`, [])] : []),
      ]).then(l => { if (!cancelled) setInquiries(mergeById(l).sort(byNewest(i => i.createdAt))) })
      Promise.all(leadIds.map(id => getJson<LeadContact[]>(`/api/leads/${id}/contacts`, [])))
        .then(l => { if (!cancelled) setContacts(mergeById(l).sort(byNewest(c => c.createdAt))) })
      Promise.all([
        ...leadIds.map(id => getJson<ContactPageView[]>(`/api/leads/${id}/page-views`, [])),
        ...(cid ? [getJson<ContactPageView[]>(`/api/customers/${cid}/page-views`, [])] : []),
      ]).then(l => { if (!cancelled) setPageViews(mergeById(l).sort(byNewest(v => v.occurredAt))) })
    })()
    return () => { cancelled = true }
  }, [leadId, customerId, subscriberId, reloadKey])

  // Fresh page → Overview at the top; a reload (after an edit) keeps the tab.
  useEffect(() => {
    setTab('overview')
    document.getElementById('contact-profile-top')?.scrollIntoView({ block: 'start' })
  }, [leadId, customerId, subscriberId])

  const lead = activeLeadId ? leadDetails[activeLeadId] ?? null : null
  const leadRow = person?.leads.find(l => l.id === activeLeadId) ?? null
  const hasLead = !!person?.leads.length
  const hasGuest = !!person?.customer
  const name = lead?.name ?? guest?.name ?? person?.customer?.name ?? leadRow?.name ?? person?.subscriber?.name ?? person?.subscriber?.email ?? ''
  const email = lead?.email || guest?.email || person?.subscriber?.email || null
  const phone = lead?.phone || guest?.phone || null
  const owner = leadRow?.owner ?? person?.customer?.owner ?? null

  const deals: ContactDeal[] = useMemo(
    () => mergeById(Object.values(leadDetails).map(d => d.deals ?? [])).sort(byNewest(d => d.createdAt)),
    [leadDetails],
  )
  // Lead / guest page views + the visits behind their subscriber / lead-magnet forms
  const pageViews = useMemo(
    () => ownPageViews && (marketing ? mergeById([ownPageViews, marketing.pageViews]).sort(byNewest(v => v.occurredAt)) : ownPageViews),
    [ownPageViews, marketing],
  )
  const trips = guest?.tripHistory ?? []
  const realTrips = trips.filter(t => !t.isWaitingList)
  const timeline = inquiries && contacts ? pairChatInquiries(contacts, inquiries) : null
  const subscriberSince = marketing?.subscribers.length
    ? [...marketing.subscribers].sort((a, b) => a.subscribedAt.localeCompare(b.subscribedAt))[0]
    : null
  const unsubscribed = !!marketing && (marketing.unsubscribes.length > 0 || (marketing.subscribers.length > 0 && marketing.subscribers.every(s => s.status === 'UNSUBSCRIBED')))

  const refreshLead = useCallback(async (id: string) => {
    const d = await getJson<ContactLeadDetail | null>(`/api/leads/${id}`, null)
    if (d) setLeadDetails(cur => ({ ...cur, [id]: d }))
  }, [])

  // ── Pipeline stage (the lead's primary deal) ──
  const [stageBusy, setStageBusy] = useState(false)
  const [lostOpen, setLostOpen] = useState(false)
  const [req, setReq] = useState<PendingRequirements<ContactLeadDetail> | null>(null)
  const changeStage = async (stage: LeadStage, extra?: { lostReason: string; lostNote: string } | DealRequirementValues) => {
    if (!lead) return
    if (stage === 'CLOSED_LOST' && !extra) { setLostOpen(true); return }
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
      setLostOpen(false)
      setReq(null)
      setPerson(p => p && { ...p, leads: p.leads.map(l => (l.id === lead.id ? { ...l, stage } : l)) })
      refreshLead(lead.id)
      onChanged?.()
    } finally {
      setStageBusy(false)
    }
  }

  // ── Sales owner (ADMIN / OWNER) ──
  const [salesUsers, setSalesUsers] = useState<SalesOwnerOption[]>([])
  const [ownerConfirm, setOwnerConfirm] = useState<{ ownerId: string | null } | null>(null)
  const [ownerAck, setOwnerAck] = useState(false)
  const [ownerBusy, setOwnerBusy] = useState(false)
  useEffect(() => {
    if (!isAdmin) return
    getJson<SalesOwnerOption[]>('/api/leads/sales-owners', []).then(setSalesUsers)
  }, [isAdmin])
  const repName = (u: { name: string | null; email?: string | null }) => u.name || u.email || 'Unnamed rep'
  const salesLabel = (id: string | null | undefined) => {
    if (!id) return 'nobody (unassigned)'
    const u = salesUsers.find(x => x.id === id)
    return u ? repName(u) : 'the selected rep'
  }
  const changeOwner = async () => {
    if (!ownerConfirm || !leadRow) return
    setOwnerBusy(true)
    try {
      const res = await fetch(`/api/leads/${leadRow.id}/owner`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ownerId: ownerConfirm.ownerId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to change owner'); return }
      const next = (data?.owner ?? null) as ContactPerson['leads'][number]['owner']
      setPerson(p => p && { ...p, leads: p.leads.map(l => (l.id === leadRow.id ? { ...l, owner: next } : l)) })
      toast.success(ownerConfirm.ownerId ? `${leadRow.name} → ${salesLabel(ownerConfirm.ownerId)}` : `${leadRow.name} is now unassigned`)
      setOwnerConfirm(null)
      onChanged?.()
    } finally {
      setOwnerBusy(false)
    }
  }

  // ── Follow-ups, edits, links ──
  const [waOpen, setWaOpen] = useState(false)
  const [emailOpen, setEmailOpen] = useState(false)
  const [editLeadOpen, setEditLeadOpen] = useState(false)
  const [editGuestOpen, setEditGuestOpen] = useState(false)
  const [linkMode, setLinkMode] = useState<'guest' | 'lead' | null>(null)
  const [unlinkOpen, setUnlinkOpen] = useState(false)
  const [unlinkBusy, setUnlinkBusy] = useState(false)
  const [attributionInquiry, setAttributionInquiry] = useState<ContactInquiry | null>(null)
  const afterChange = () => { reload(); onChanged?.() }

  const openConversation: OpenConversation = t => {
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
    setWaOpen(false)
    if (data.providerError) toast.error(`Saved, but WhatsApp rejected it: ${data.providerError}`)
    else toast.success('WhatsApp follow-up sent')
    onOpenWhatsapp?.(data.conversationId)
    return { ok: true }
  }
  const unlinkGuest = async () => {
    if (!leadRow) return
    setUnlinkBusy(true)
    try {
      const res = await fetch(`/api/leads/${leadRow.id}/customer`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId: null }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to unlink'); return }
      toast.success('Guest unlinked')
      setUnlinkOpen(false)
      afterChange()
    } finally {
      setUnlinkBusy(false)
    }
  }

  if (failed) {
    return (
      <div className="space-y-4">
        <Button variant="outline" size="sm" onClick={onBack} className="max-md:rounded-full"><ChevronLeft className="h-4 w-4 mr-1" /> {backLabel}</Button>
        <Card className="p-8 text-center text-sm text-muted-foreground">Couldn&rsquo;t load this contact — it may have been removed or you don&rsquo;t have access to it.</Card>
      </div>
    )
  }

  const travelDates = lead?.travelStartDate && lead?.travelEndDate
    ? `${formatDate(lead.travelStartDate)} → ${formatDate(lead.travelEndDate)}`
    : lead?.travelSeason
  const openDeals = deals.filter(d => d.stage !== 'CLOSED_WON' && d.stage !== 'CLOSED_LOST')

  return (
    <div className="space-y-4" id="contact-profile-top">
      <div className="flex items-center">
        <Button variant="outline" size="sm" onClick={onBack} aria-label={`Back to ${backLabel}`} className="max-md:rounded-full">
          <ChevronLeft className="h-4 w-4 mr-1" /> {backLabel}
        </Button>
      </div>

      {!person ? (
        <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
          <Skeleton className="h-96 rounded-xl" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)] items-start">
          {/* ── Profile ─────────────────────────────────────────────── */}
          <div className="space-y-4 min-w-0 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
            <Card className="py-0 gap-0 overflow-hidden">
              <div className="p-5 space-y-4">
                <div className="flex items-start gap-3">
                  <div className="h-14 w-14 rounded-full bg-primary/10 text-primary flex items-center justify-center text-lg font-semibold shrink-0" aria-hidden>
                    {nameInitials(name)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-xl font-bold tracking-tight leading-tight break-words">{name || '—'}</h3>
                    {lead?.dealName && lead.dealName !== name && (
                      <p className="text-xs font-medium text-primary break-words mt-0.5">{lead.dealName}</p>
                    )}
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {leadRow && <Badge className={`${LEAD_STAGE_COLOR[leadRow.stage]} border-transparent`}>{LEAD_STAGE_LABEL[leadRow.stage]}</Badge>}
                      {hasGuest && (
                        <Badge variant="outline" className="font-normal border-primary/30 text-primary">
                          <Ship className="h-3 w-3" /> Guest{guest ? ` · ${realTrips.length} trip${realTrips.length === 1 ? '' : 's'}` : ''}
                        </Badge>
                      )}
                      {!hasLead && !hasGuest && <Badge variant="outline" className="font-normal">Subscriber only</Badge>}
                      {leadRow?.entrySource && (
                        <Badge variant="outline" className="font-normal text-muted-foreground">via {LEAD_ENTRY_SOURCE_LABEL[leadRow.entrySource]}</Badge>
                      )}
                      {subscriberSince && <SubscriberPill subscriber={{ source: subscriberSince.source, subscribedAt: subscriberSince.subscribedAt }} />}
                      <LeadMagnetPill sends={marketing?.leadMagnets} />
                      {unsubscribed && <span className="inline-flex items-center rounded-full bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">Unsubscribed</span>}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {canFollowUp && phone && (
                    <Button size="sm" variant="outline" className="flex-1 text-success border-success/30 hover:bg-success/10 hover:text-success" onClick={() => setWaOpen(true)}>
                      <MessageCircle className="h-3.5 w-3.5 mr-1.5" /> WhatsApp
                    </Button>
                  )}
                  {canFollowUp && email && (
                    <Button size="sm" variant="outline" className="flex-1 text-info border-info/30 hover:bg-info/10 hover:text-info" onClick={() => setEmailOpen(true)}>
                      <Mail className="h-3.5 w-3.5 mr-1.5" /> Email
                    </Button>
                  )}
                  {hasLead && (
                    <Button size="icon" variant="outline" className="h-8 w-8 shrink-0" onClick={() => setTab('conversations')} title="Conversations" aria-label="View conversations">
                      <MessagesSquare className="h-4 w-4" />
                    </Button>
                  )}
                  {hasLead && hasGuest ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="sm" variant="outline" className="h-8 shrink-0 px-2" aria-label="Edit">
                          <Edit className="h-4 w-4" /><ChevronDown className="h-3 w-3" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => setEditLeadOpen(true)}>Edit lead</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setEditGuestOpen(true)}>Edit guest profile</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (hasLead || hasGuest) && (
                    <Button size="icon" variant="outline" className="h-8 w-8 shrink-0" title={hasLead ? 'Edit lead' : 'Edit guest'} aria-label={hasLead ? 'Edit lead' : 'Edit guest'}
                      onClick={() => (hasLead ? setEditLeadOpen(true) : setEditGuestOpen(true))}>
                      <Edit className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>

              <div className="border-t px-5 py-4">
                <p className={`${SECTION} mb-3`}>Details</p>
                <DetailList rows={[
                  [Mail, 'Email', email],
                  [Phone, 'Phone', phone],
                  [Instagram, 'Instagram', lead?.instagram ? `@${lead.instagram}` : null],
                  [Globe, 'Country', lead?.nationality || guest?.nationality],
                  [UserRound, 'Sales Owner', isAdmin && leadRow ? null : (owner ? (owner.name || 'Unnamed rep') : hasLead || hasGuest ? 'Unassigned' : null)],
                  [Ship, 'Interest', lead?.productInterest],
                  [MapPin, 'Destination', lead?.destination?.name],
                  [CalendarDays, 'Travel Dates', travelDates],
                  [Users, 'Guests', lead?.guestCount],
                  [Star, 'Lead Quality', lead?.leadQuality],
                  [Wallet, 'Budget', lead && (lead.budgetMin || lead.budgetMax) ? `${lead.budgetCurrency ?? ''} ${lead.budgetMin ?? '?'} - ${lead.budgetMax ?? '?'}`.trim() : null],
                  [Clock, 'Lead since', leadRow ? formatDate(leadRow.createdAt) : null],
                  [Clock, 'Guest since', guest ? formatDate(guest.createdAt) : null],
                ]} />
              </div>

              {guest && (
                <div className="border-t px-5 py-4">
                  <p className={`${SECTION} mb-3`}>Guest profile</p>
                  <DetailList rows={[
                    [UserRound, 'Gender', guest.gender],
                    [CalendarDays, 'Date of Birth', guest.dateOfBirth ? formatDate(guest.dateOfBirth) : null],
                    [Globe, 'Passport / ID', guest.passport],
                    [CalendarDays, 'Passport Expiry', guest.passportExpiry ? formatDate(guest.passportExpiry) : null],
                    [MapPin, 'Address', guest.address],
                    [Phone, 'Emergency', guest.emergencyContact],
                    [Star, 'Dietary', guest.dietaryRequirements],
                    [Star, 'Allergies', guest.allergies],
                    [Star, 'Drinks', guest.drinkPreferences],
                    [Star, 'Equipment', guest.equipmentSizes],
                    [Edit, 'Ops Notes', guest.operationalNotes],
                  ]} />
                </div>
              )}

              {lead?.notes && (
                <div className="border-t px-5 py-4 text-sm">
                  <p className={`${SECTION} mb-2`}>Notes</p>
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{lead.notes}</p>
                </div>
              )}
            </Card>

            {/* ── Pipeline stage + sales owner (the selected lead) ── */}
            {leadRow && (
              <Card className="py-0 gap-0">
                <div className="px-5 py-4 space-y-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <p className={SECTION}>Pipeline Stage</p>
                    <Badge className={`${LEAD_STAGE_COLOR[leadRow.stage]} border-transparent`}>{LEAD_STAGE_LABEL[leadRow.stage]}</Badge>
                  </div>
                  {/* Won / Lost deals are read-only except for admins (parity B4) */}
                  <Select value={leadRow.stage} onValueChange={v => changeStage(v as LeadStage)}
                    disabled={!lead || stageBusy || ((leadRow.stage === 'CLOSED_WON' || leadRow.stage === 'CLOSED_LOST') && !isAdmin)}>
                    <SelectTrigger aria-label="Move to stage" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {LEAD_STAGES.map(s => <SelectItem key={s} value={s}>{LEAD_STAGE_LABEL[s]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="max-md:hidden text-[11px] text-muted-foreground">
                    Stages move on their own as you reply from the ERP, create a booking, generate the invoice and confirm the first payment — pick one here to move it by hand.
                  </p>
                </div>
                {isAdmin && (
                  <div className="border-t px-5 py-4 space-y-2.5">
                    <p className={SECTION}>Sales Owner</p>
                    <Select
                      value={leadRow.owner?.id ?? UNOWNED_OWNER}
                      onValueChange={v => {
                        const next = v === UNOWNED_OWNER ? null : v
                        if ((leadRow.owner?.id ?? null) === next) return
                        setOwnerAck(false)
                        setOwnerConfirm({ ownerId: next })
                      }}
                      disabled={ownerBusy}
                    >
                      <SelectTrigger aria-label="Sales owner" className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={UNOWNED_OWNER}>No owner</SelectItem>
                        {/* Current owner who has left / is no longer a SALES user still shows by name */}
                        {leadRow.owner && !salesUsers.some(u => u.id === leadRow.owner?.id) && (
                          <SelectItem value={leadRow.owner.id}>{repName(leadRow.owner)} (inactive)</SelectItem>
                        )}
                        {salesUsers.map(u => <SelectItem key={u.id} value={u.id}>{`${repName(u)}${u.status ? ` (${u.status})` : ''}`}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <p className="max-md:hidden text-[11px] text-muted-foreground">
                      This person&rsquo;s WhatsApp / Instagram chats and open deals move with the owner. The new owner gets a notification.
                    </p>
                  </div>
                )}
              </Card>
            )}

            {/* ── Linked records: the lead(s), guest and subscriber this person is ── */}
            <Card className="py-0 gap-0">
              <div className="px-5 py-4 space-y-3 text-sm">
                <p className={SECTION}>Linked records</p>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">Lead{person.leads.length > 1 ? `s (${person.leads.length})` : ''}</span>
                    {hasGuest && (
                      <button type="button" onClick={() => setLinkMode('lead')} className="text-[11px] text-primary hover:underline flex items-center gap-1">
                        <Link2 className="h-3 w-3" /> Link lead
                      </button>
                    )}
                  </div>
                  {person.leads.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No lead — never enquired, or not linked yet.</p>
                  ) : person.leads.map(l => (
                    <button key={l.id} type="button" onClick={() => setActiveLeadId(l.id)} disabled={person.leads.length === 1}
                      className={`w-full text-left rounded-lg border px-2.5 py-1.5 transition-colors ${l.id === activeLeadId && person.leads.length > 1 ? 'border-primary bg-primary/5' : ''} ${person.leads.length > 1 ? 'hover:bg-muted/40' : ''}`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium truncate">{l.name}</span>
                        <span className={`shrink-0 text-[10px] rounded px-1.5 py-0.5 font-medium ${LEAD_STAGE_COLOR[l.stage]}`}>{LEAD_STAGE_LABEL[l.stage]}</span>
                      </div>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {formatDate(l.createdAt)}{l.entrySource ? ` · ${LEAD_ENTRY_SOURCE_LABEL[l.entrySource]}` : ''}{l.owner ? ` · ${l.owner.name ?? 'Unnamed rep'}` : ''}
                      </p>
                    </button>
                  ))}
                  {person.hiddenLeadCount > 0 && (
                    <p className="text-[11px] text-muted-foreground">+{person.hiddenLeadCount} lead{person.hiddenLeadCount === 1 ? '' : 's'} owned by another rep</p>
                  )}
                </div>

                <div className="space-y-1.5 border-t pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">Guest</span>
                    {leadRow && !hasGuest && !person.customerHidden && (
                      <button type="button" onClick={() => setLinkMode('guest')} className="text-[11px] text-primary hover:underline flex items-center gap-1">
                        <Link2 className="h-3 w-3" /> Link guest
                      </button>
                    )}
                    {leadRow && hasGuest && (
                      <button type="button" onClick={() => setUnlinkOpen(true)} className="text-[11px] text-muted-foreground hover:text-destructive flex items-center gap-1">
                        <Unlink className="h-3 w-3" /> Unlink
                      </button>
                    )}
                  </div>
                  {person.customer ? (
                    <div className="rounded-lg border px-2.5 py-1.5">
                      <p className="font-medium truncate">{person.customer.name}</p>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {guest ? `${realTrips.length} trip${realTrips.length === 1 ? '' : 's'}` : '…'}
                        {leadRow?.customerLinkSource === 'MANUAL' ? ' · linked by hand' : leadRow?.customerLinkSource === 'AUTO' ? ' · matched automatically' : ''}
                      </p>
                    </div>
                  ) : person.customerHidden ? (
                    <p className="text-xs text-muted-foreground">Linked to a guest profile you can&rsquo;t open (another rep&rsquo;s guest).</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">{leadRow?.customerLinkSource === 'MANUAL' ? 'Marked as not a guest.' : 'Not a guest yet — no booking under this email / phone.'}</p>
                  )}
                </div>

                <div className="space-y-1.5 border-t pt-3">
                  <span className="text-xs text-muted-foreground">Subscriber</span>
                  {subscriberSince ? (
                    <p className="text-xs">
                      Since {formatDate(subscriberSince.subscribedAt)}
                      <span className="text-muted-foreground"> · {marketing!.subscribers.length} subscription{marketing!.subscribers.length === 1 ? '' : 's'}</span>
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">{marketing ? 'Not on the subscriber list.' : '…'}</p>
                  )}
                </div>
              </div>
            </Card>
          </div>

          {/* ── Tabs ────────────────────────────────────────────────── */}
          <Tabs value={tab} onValueChange={setTab} className="gap-4 min-w-0">
            <TabsList className="w-full h-auto justify-start overflow-x-auto bg-transparent p-0 rounded-none border-b gap-1">
              <TabsTrigger value="overview" className={DETAIL_TAB}><LayoutGrid /> Overview</TabsTrigger>
              <TabsTrigger value="activity" className={DETAIL_TAB}><Inbox /> Enquiries &amp; Chats{timeline && <TabCount n={timeline.length} />}</TabsTrigger>
              {hasLead && <TabsTrigger value="conversations" className={DETAIL_TAB}><MessagesSquare /> Conversations</TabsTrigger>}
              {hasGuest && <TabsTrigger value="trips" className={DETAIL_TAB}><Ship /> Trips{guest && <TabCount n={trips.length} />}</TabsTrigger>}
              {hasGuest && <TabsTrigger value="related" className={DETAIL_TAB}><Users /> Related{related && <TabCount n={related.people.length} />}</TabsTrigger>}
              <TabsTrigger value="marketing" className={DETAIL_TAB}><Send /> Marketing</TabsTrigger>
              {(hasLead || hasGuest) && <TabsTrigger value="attribution" className={DETAIL_TAB}><Target /> Attribution</TabsTrigger>}
              <TabsTrigger value="journey" className={DETAIL_TAB}><Route /> Website Journey{pageViews && <TabCount n={pageViews.length} />}</TabsTrigger>
            </TabsList>

            {/* Overview: highlights, deals, recent trips, Freshsales history */}
            <TabsContent value="overview" className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {(() => {
                  const latest = timeline?.[0]
                  const at = latest ? (latest.chat?.createdAt ?? latest.inq?.createdAt) : null
                  const label = latest?.chat ? CONTACT_CHANNEL_LABEL[latest.chat.channel] : latest?.inq ? LEAD_ORIGIN_LABEL[classifyLeadOrigin(latest.inq)] : null
                  const msg = latest?.chat?.message || latest?.inq?.message
                  return (
                    <Tile icon={Inbox} label="Latest enquiry" onClick={() => setTab('activity')}>
                      {timeline === null ? <Skeleton className="h-4 w-24 mt-2" /> : !latest ? <p className="text-sm text-muted-foreground mt-2">None yet</p> : (
                        <>
                          <p className="text-sm font-medium mt-2 truncate">{label}</p>
                          <p className="text-[11px] text-muted-foreground">{at ? formatDate(at, 'datetime') : ''}</p>
                          {msg && <p className="text-xs mt-1.5 line-clamp-2 text-muted-foreground">{msg}</p>}
                        </>
                      )}
                    </Tile>
                  )
                })()}
                <Tile icon={CalendarDays} label="Travel plan">
                  {lead && (lead.travelStartDate || lead.travelSeason || lead.guestCount) ? (
                    <>
                      <p className="text-sm font-medium mt-2">{lead.travelStartDate ? formatDate(lead.travelStartDate) : (lead.travelSeason || 'Dates TBC')}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {[lead.travelEndDate && lead.travelStartDate ? `until ${formatDate(lead.travelEndDate)}` : null,
                          lead.guestCount ? `${lead.guestCount} guest${lead.guestCount > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ')}
                      </p>
                      {(lead.productInterest || lead.destination) && (
                        <p className="text-xs mt-1.5 text-muted-foreground truncate">{[lead.productInterest, lead.destination?.name].filter(Boolean).join(' · ')}</p>
                      )}
                    </>
                  ) : <p className="text-sm text-muted-foreground mt-2">Not shared yet</p>}
                </Tile>
                <Tile icon={Target} label="Deals">
                  {hasLead && Object.keys(leadDetails).length === 0 ? <Skeleton className="h-4 w-24 mt-2" /> : (
                    <>
                      <p className="text-sm font-medium mt-2">{openDeals.length} open · {deals.filter(d => d.stage === 'CLOSED_WON').length} won</p>
                      <p className="text-[11px] text-muted-foreground">{deals.filter(d => d.stage === 'CLOSED_LOST').length} lost · {deals.length} in total</p>
                    </>
                  )}
                </Tile>
                <Tile icon={Ship} label="Trips" onClick={hasGuest ? () => setTab('trips') : undefined}>
                  {!hasGuest ? <p className="text-sm text-muted-foreground mt-2">Not a guest yet</p> : !guest ? <Skeleton className="h-4 w-24 mt-2" /> : (
                    <>
                      <p className="text-sm font-medium mt-2">{realTrips.length} trip{realTrips.length === 1 ? '' : 's'}</p>
                      {realTrips[0] && <p className="text-[11px] text-muted-foreground">latest {formatDate(realTrips[0].startDate)}</p>}
                    </>
                  )}
                </Tile>
                <Tile icon={Route} label="Website visits" onClick={() => setTab('journey')}>
                  {pageViews === null ? <Skeleton className="h-4 w-24 mt-2" /> : (
                    <>
                      <p className="text-sm font-medium mt-2">{pageViews.length} page view{pageViews.length === 1 ? '' : 's'}</p>
                      {pageViews[0] && <p className="text-[11px] text-muted-foreground">last {formatDate(pageViews[0].occurredAt, 'datetime')}</p>}
                    </>
                  )}
                </Tile>
                <Tile icon={Send} label="Marketing" onClick={() => setTab('marketing')}>
                  {!marketing ? <Skeleton className="h-4 w-24 mt-2" /> : (
                    <>
                      <p className="text-sm font-medium mt-2">{unsubscribed ? 'Unsubscribed' : subscriberSince ? 'Subscribed' : 'Not subscribed'}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {marketing.leadMagnets.length} lead magnet · {[...marketing.campaigns, ...marketing.newsletters].filter(c => c.openedAt).length}/{marketing.campaigns.length + marketing.newsletters.length} emails opened
                      </p>
                    </>
                  )}
                </Tile>
              </div>

              {(hasLead || hasGuest) && (
                <Card className="py-0 gap-0 px-5 py-4 space-y-3">
                  <p className="text-sm font-semibold flex items-center gap-2"><Target className="h-4 w-4 text-muted-foreground" /> Deals</p>
                  {hasLead && Object.keys(leadDetails).length === 0 ? (
                    <Skeleton className="h-14 w-full" />
                  ) : deals.length > 0 ? (
                    <div className="space-y-2">
                      {deals.map(d => (
                        <div key={d.id} className="rounded-lg border p-3 text-sm flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-medium text-primary break-words">{d.name}</p>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {formatDate(d.createdAt)}{d.owner?.name ? ` · ${d.owner.name}` : ''}
                              {d.amount ? ` · ${formatMoney(d.amount, { currency: d.currency || 'USD' })}` : ''}
                              {d.stage === 'CLOSED_LOST' && d.lostReason ? ` · lost: ${d.lostReason.toLowerCase().replace(/_/g, ' ')}` : ''}
                            </p>
                            {d.booking && (
                              onOpenBooking ? (
                                <button type="button" onClick={() => onOpenBooking(d.booking!.id)}
                                  className="mt-1 font-mono text-[11px] bg-muted px-1.5 py-0.5 rounded hover:bg-primary/15 hover:text-primary transition-colors">{d.booking.bookingCode}</button>
                              ) : <span className="mt-1 inline-block font-mono text-[11px] bg-muted px-1.5 py-0.5 rounded">{d.booking.bookingCode}</span>
                            )}
                          </div>
                          <span className={`shrink-0 text-[10px] rounded px-1.5 py-0.5 font-medium ${LEAD_STAGE_COLOR[d.stage]}`}>{LEAD_STAGE_LABEL[d.stage]}</span>
                        </div>
                      ))}
                    </div>
                  ) : guest?.pipelineLeads?.length ? (
                    <div className="space-y-2">
                      {guest.pipelineLeads.map(l => (
                        <div key={l.id} className="rounded-lg border p-3 text-sm flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-medium text-primary break-words">{l.dealName}</p>
                            <p className="text-xs text-muted-foreground mt-0.5">{formatDate(l.createdAt)}{l.ownerName ? ` · ${l.ownerName}` : ''}</p>
                          </div>
                          <span className={`shrink-0 text-[10px] rounded px-1.5 py-0.5 font-medium ${LEAD_STAGE_COLOR[l.stage]}`}>{LEAD_STAGE_LABEL[l.stage]}</span>
                        </div>
                      ))}
                    </div>
                  ) : <p className="text-sm text-muted-foreground">No deals yet.</p>}
                </Card>
              )}

              {hasGuest && (
                <Card className="py-0 gap-0 px-5 py-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold flex items-center gap-2"><Ship className="h-4 w-4 text-muted-foreground" /> Recent trips</p>
                    {trips.length > 3 && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setTab('trips')}>View all {trips.length}</Button>}
                  </div>
                  {!guest ? <Skeleton className="h-14 w-full" /> : <ContactTrips trips={trips} guestName={guest.name} limit={3} onOpenBooking={onOpenBooking} />}
                </Card>
              )}

              {hasGuest && !!related?.people.length && (
                <Card className="py-0 gap-0 px-5 py-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold flex items-center gap-2"><Users className="h-4 w-4 text-muted-foreground" /> Travel companions</p>
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setTab('related')}>View all {related.people.length}</Button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {related.people.slice(0, 8).map(p => (
                      <button key={p.customerId} type="button" disabled={!p.canOpen || !onOpenContact} onClick={() => onOpenContact?.({ customerId: p.customerId })}
                        className="rounded-full border px-2.5 py-1 text-xs inline-flex items-center gap-1.5 hover:bg-muted/40 transition-colors disabled:hover:bg-transparent">
                        <span className="font-medium">{p.name}</span>
                        <span className="text-[10px] text-muted-foreground">{p.bookedForMe > 0 ? 'booked for them' : `${p.tripsTogether} trip${p.tripsTogether === 1 ? '' : 's'}`}</span>
                      </button>
                    ))}
                  </div>
                </Card>
              )}

              {(lead?.id || person.customer?.id) && (
                <div className="rounded-xl border bg-card px-5 py-4 empty:hidden">
                  <FreshsalesHistory leadId={lead?.id ?? null} customerId={lead?.id ? null : person.customer?.id ?? null} />
                </div>
              )}
            </TabsContent>

            <TabsContent value="activity" className="text-sm">
              <ContactActivity inquiries={inquiries} contacts={contacts}
                onOpenWhatsapp={onOpenWhatsapp} onOpenMetaChat={onOpenMetaChat} onOpenEmail={onOpenEmail}
                onOpenLeadMagnet={onOpenLeadMagnet} onAttribution={setAttributionInquiry} />
            </TabsContent>

            {hasLead && (
              <TabsContent value="conversations" className="space-y-4">
                {person.leads.slice(0, MAX_LEADS_LOADED).map(l => (
                  <div key={l.id} className="space-y-2">
                    {person.leads.length > 1 && <p className="text-xs font-medium text-muted-foreground">{l.name} · lead since {formatDate(l.createdAt)}</p>}
                    <LeadConversations leadId={l.id} onOpen={openConversation} />
                  </div>
                ))}
              </TabsContent>
            )}

            {hasGuest && (
              <TabsContent value="trips">
                {!guest ? <Skeleton className="h-32 w-full" /> : <ContactTrips trips={trips} guestName={guest.name} onOpenBooking={onOpenBooking} />}
              </TabsContent>
            )}

            {hasGuest && (
              <TabsContent value="related">
                <ContactRelated data={related} onOpenContact={onOpenContact} onOpenBooking={onOpenBooking} />
              </TabsContent>
            )}

            <TabsContent value="marketing">
              <ContactMarketing data={marketing} onOpenLeadMagnet={onOpenLeadMagnet} />
            </TabsContent>

            {(hasLead || hasGuest) && (
              <TabsContent value="attribution" className="text-sm">
                {/* A guest's attribution covers the deals of every lead linked to it */}
                <DealAttributionList customerId={person.customer?.id ?? null} leadId={person.customer ? null : person.primaryLeadId} />
              </TabsContent>
            )}

            <TabsContent value="journey" className="text-sm">
              <WebsiteJourney pageViews={pageViews} />
            </TabsContent>
          </Tabs>
        </div>
      )}

      {/* ── Dialogs ─────────────────────────────────────────────────── */}
      <InquiryAttributionDialog
        inquiry={attributionInquiry}
        onClose={() => setAttributionInquiry(null)}
        onUpdated={u => {
          setAttributionInquiry(prev => (prev ? { ...prev, ...u } : prev))
          setInquiries(prev => prev?.map(i => (i.id === u.id ? { ...i, ...u } : i)) ?? prev)
        }}
      />
      <DealRequirementsDialog
        open={!!req}
        dealName={req ? req.target.dealName || req.target.name : undefined}
        stage={req?.stage ?? null}
        missing={req?.missing ?? []}
        amount={req?.target.tripAmount}
        currency={req?.target.tripAmountCurrency}
        busy={stageBusy}
        onCancel={() => setReq(null)}
        onConfirm={v => req && changeStage(req.stage, { ...req.given, ...v })}
      />
      <LostReasonDialog
        open={lostOpen}
        leadName={lead?.name}
        busy={stageBusy}
        onCancel={() => setLostOpen(false)}
        onConfirm={(lostReason, lostNote) => changeStage('CLOSED_LOST', { lostReason, lostNote })}
      />
      <LeadEditSheet
        open={editLeadOpen}
        leadId={editLeadOpen ? activeLeadId : null}
        onClose={() => setEditLeadOpen(false)}
        onSaved={() => afterChange()}
      />
      <GuestEditSheet
        open={editGuestOpen}
        guestId={editGuestOpen ? person?.customer?.id ?? null : null}
        onClose={() => setEditGuestOpen(false)}
        onSaved={() => afterChange()}
      />
      <LinkRecordDialog
        mode={linkMode}
        leadId={leadRow?.id}
        customerId={person?.customer?.id}
        defaultSearch={linkMode === 'guest' ? (email || name) : (email || person?.customer?.name || '')}
        onClose={() => setLinkMode(null)}
        onLinked={() => { setLinkMode(null); afterChange() }}
      />

      <Dialog open={waOpen} onOpenChange={setWaOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Follow up by WhatsApp</DialogTitle>
            <DialogDescription>First message must be an approved template — replies continue in Chat.</DialogDescription>
          </DialogHeader>
          {waOpen && <NewChatForm onSubmit={sendWhatsappFollowUp} initialPhone={phone ?? ''} initialName={name} leadId={leadRow?.id} />}
        </DialogContent>
      </Dialog>
      <EmailFollowUpDialog
        recipient={emailOpen && email ? { key: leadRow?.id ?? person?.customer?.id ?? email, name, firstName: lead?.firstName, email } : null}
        onClose={() => setEmailOpen(false)}
        onSent={id => { setEmailOpen(false); onOpenEmail?.(id) }}
      />

      <AlertDialog open={unlinkOpen} onOpenChange={o => { if (!o && !unlinkBusy) setUnlinkOpen(false) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unlink guest?</AlertDialogTitle>
            <AlertDialogDescription>
              {leadRow?.name} and guest {person?.customer?.name} will show as two separate people. The lead stays marked as
              &ldquo;not this guest&rdquo; — automatic matching won&rsquo;t link them again. You can link a guest again any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={unlinkBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={unlinkBusy} onClick={e => { e.preventDefault(); unlinkGuest() }}>
              {unlinkBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Unlink'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!ownerConfirm} onOpenChange={o => { if (!o && !ownerBusy) setOwnerConfirm(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change sales owner?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  <span className="font-medium text-foreground">{leadRow?.name}</span>:{' '}
                  {leadRow?.owner ? (leadRow.owner.name || 'Unnamed rep') : 'no owner'}
                  {' → '}
                  <span className="font-medium text-foreground">{ownerConfirm?.ownerId ? salesLabel(ownerConfirm.ownerId) : 'no owner'}</span>
                </p>
                <ul className="list-disc pl-5 space-y-0.5 text-[13px]">
                  <li>{ownerConfirm?.ownerId ? 'All WhatsApp / Instagram chats of this lead move to the new owner.' : 'All WhatsApp / Instagram chats of this lead become unassigned.'}</li>
                  <li>Its open deals move along.</li>
                  {ownerConfirm?.ownerId && <li>{salesLabel(ownerConfirm.ownerId)} gets a notification.</li>}
                  {leadRow?.owner && <li>{leadRow.owner.name || 'The current owner'} is told the lead moved away.</li>}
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

    </div>
  )
}
