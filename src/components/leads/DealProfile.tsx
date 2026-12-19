'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  BellRing, BriefcaseBusiness, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock, Facebook, Globe, History, Inbox, Instagram,
  LayoutGrid, Link2, Loader2, Lock, Mail, MapPin, MessageCircle, MessagesSquare, Pencil, Phone, Plus, Route, Ship,
  Star, Target, UserPlus, UserRound, Users, Wallet, Zap,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { TabsContent } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { formatDate } from '@/lib/format'
import {
  LEAD_STAGES, LEAD_STAGE_COLOR, LEAD_STAGE_LABEL, LEAD_LOST_REASON_LABEL, CONVERSATION_STAGES, FOLLOW_UP_DUE_DAYS,
  isFollowUpDue, DEAL_PAYMENT_STATUS_LABEL, type LeadStage,
} from '@/lib/lead-pipeline'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { LEAD_ORIGIN_LABEL, classifyLeadOrigin } from '@/lib/lead-origin'
import { pairChatInquiries, CONTACT_CHANNEL_LABEL, type LeadContact } from '@/lib/lead-contact-timeline'
import type { DealTripType } from '@/lib/deal-name'
import { nameInitials } from '@/components/leads/lead-ui'
import { DetailList, LinkedRow, RecordCard, RecordHeading, RecordHero, RecordPage, RecordSection, StageProgress, Tile } from '@/components/shared/RecordPage'
import { LatestRequest } from '@/components/contacts/LatestRequest'
import { WebsiteJourney } from '@/components/shared/WebsiteJourney'
import { DealAttributionList } from '@/components/shared/DealAttributionList'
import { InquiryAttributionDialog } from '@/components/shared/InquiryAttributionDialog'
import ContactActivity from '@/components/contacts/ContactActivity'
import type { ContactDeal, ContactInquiry, ContactLeadDetail, ContactPageView } from '@/components/contacts/types'
import FreshsalesHistory from '@/components/freshsales/FreshsalesHistory'
import AgentProfileSheet from '@/components/agents/AgentProfileSheet'
import LeadConversations, { type OpenConversation } from '@/components/leads/LeadConversations'
import DealBookingHistory from '@/components/leads/DealBookingHistory'
import { DealTasksSection } from '@/components/leads/DealTasks'
import {
  ASSIGN_REASON_LABEL, FB_BLUE, IG_PINK, STAMP, TRIP_TYPE_LABEL, UNOWNED, WA_GREEN,
  autoDealTitle, dealTitle, dealValue, dealViaAgent, isClosedStage, money, relTime,
  type PipelineLead, type SalesUser,
} from '@/components/leads/pipeline-deal'

type LeadInfo = Omit<ContactLeadDetail, 'deals'> & { guestId?: string | null; deals?: (ContactDeal & { stageUpdatedAt?: string | null })[] }
type Loaded = { key: string; lead?: LeadInfo | null; inquiries?: ContactInquiry[]; contacts?: LeadContact[]; pageViews?: ContactPageView[] }

const getJson = <T,>(url: string, fallback: T): Promise<T> =>
  fetch(url).then(r => (r.ok ? r.json() : fallback)).catch(() => fallback)

/**
 * Deal page — one Sales Pipeline deal, laid out like the Contact page (src/components/shared/RecordPage.tsx):
 * the deal, its pipeline controls and linked records on the left; Overview / Enquiries & Chats /
 * Conversations / Bookings / History / Attribution / Website Journey tabs on the right. Stage, owner
 * and trip-type moves go through the board's handlers (SalesPipeline.tsx), so its popups (Lost reason,
 * Won payment, missing fields) apply here too.
 */
export default function DealProfile({
  deal, isAdmin, myId, canFollowUp, salesUsers, busy, reloadKey, position, onPrev, onNext,
  onBack, onChanged, onOpenDeal, onChangeStage, onSetOwner, onSetTripType,
  onWhatsapp, onEmail, onLogFollowUp, onNewDeal, onLinkBooking, onEdit,
  onOpenChat, onOpenMetaChat, onOpenEmail, onOpenBooking, onOpenGuest, onOpenLead,
}: {
  deal: PipelineLead
  isAdmin: boolean
  myId?: string
  canFollowUp: boolean
  salesUsers: SalesUser[]
  busy: boolean
  /** Bumped by the board when this person's deals changed (New deal) — reloads the person's data. */
  reloadKey: number
  /** "3 / 12" in the deal's board column, with the previous / next deal there. */
  position?: { index: number; total: number } | null
  onPrev?: () => void
  onNext?: () => void
  onBack: () => void
  onChanged: () => void
  onOpenDeal: (dealId: string) => void
  onChangeStage: (stage: LeadStage) => void
  onSetOwner: (ownerId: string | null) => void
  onSetTripType: (tripType: DealTripType) => void
  onWhatsapp?: () => void
  onEmail?: () => void
  onLogFollowUp: () => void
  onNewDeal: () => void
  onLinkBooking: () => void
  onEdit: () => void
  onOpenChat: (conversationId: string) => void
  onOpenMetaChat?: (conversationId: string) => void
  onOpenEmail?: (conversationId: string) => void
  onOpenBooking?: (bookingId: string) => void
  onOpenGuest?: (guestId: string) => void
  onOpenLead?: (leadId: string) => void
}) {
  const leadId = deal.leadId
  const closed = isClosedStage(deal.stage)
  const [tab, setTab] = useState('overview')
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const [nameSaving, setNameSaving] = useState(false)
  const [attribution, setAttribution] = useState<ContactInquiry | null>(null)
  const [agentOpen, setAgentOpen] = useState(false)

  // Mounted per deal (key = deal id in SalesPipeline), so another deal starts on Overview with no
  // half-typed name — and at the top of the page.
  useEffect(() => {
    document.getElementById('deal-profile-top')?.scrollIntoView({ block: 'start' })
  }, [])

  // The person behind the deal: lead fields (deal's own trip fields via ?deal=), their other deals,
  // the guest they became, enquiries, chats and website visits. Tagged with the deal it belongs to.
  const key = `${leadId ?? ''}|${deal.id}|${reloadKey}`
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  useEffect(() => {
    if (!leadId) return
    let alive = true
    const put = (patch: Omit<Loaded, 'key'>) => { if (alive) setLoaded(cur => ({ ...(cur?.key === key ? cur : {}), ...patch, key })) }
    getJson<LeadInfo | null>(`/api/leads/${leadId}?deal=${encodeURIComponent(deal.id)}`, null).then(lead => put({ lead }))
    getJson<ContactInquiry[]>(`/api/leads/${leadId}/inquiries`, []).then(inquiries => put({ inquiries }))
    getJson<LeadContact[]>(`/api/leads/${leadId}/contacts`, []).then(contacts => put({ contacts }))
    getJson<ContactPageView[]>(`/api/leads/${leadId}/page-views`, []).then(pageViews => put({ pageViews }))
    return () => { alive = false }
  }, [leadId, deal.id, key])
  const cur = leadId ? (loaded?.key === key ? loaded : null) : { key, lead: null, inquiries: [], contacts: [], pageViews: [] }
  const lead = cur?.lead ?? null
  const inquiries = cur?.inquiries ?? null
  const contacts = cur?.contacts ?? null
  const pageViews = cur?.pageViews ?? null
  const personDeals = cur?.lead === undefined ? null : (lead?.deals ?? [])
  const otherDeals = (personDeals ?? []).filter(d => d.id !== deal.id)
  const openOther = otherDeals.find(d => !isClosedStage(d.stage)) ?? null
  const guestId = deal.booking?.customer.id ?? deal.customerId ?? lead?.guestId ?? null
  const timeline = inquiries && contacts ? pairChatInquiries(contacts, inquiries) : null

  const title = dealTitle(deal)
  const via = dealViaAgent(deal)
  const value = dealValue(deal)
  const followUpDue = isFollowUpDue(deal)
  const hasChannel = deal._count.inquiries > 0 || deal.whatsappConversations.length > 0 || deal.instagramConversations.length > 0

  const openConversation: OpenConversation = t => {
    if (t.type === 'whatsapp') onOpenChat(t.id)
    else if (t.type === 'meta') onOpenMetaChat?.(t.id)
    else onOpenEmail?.(t.id)
  }

  // Rename a deal (typed name wins over the automatic one); empty / null → back to automatic.
  const saveDealName = async (name: string | null) => {
    setNameSaving(true)
    try {
      const res = await fetch(`/api/deals/${deal.id}/name`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to rename deal'); return }
      toast.success(data?.customName ? 'Deal renamed' : 'Deal name set back to automatic')
      setNameDraft(null)
      onChanged()
    } finally {
      setNameSaving(false)
    }
  }

  const tripDates = deal.booking
    ? `${formatDate(deal.booking.startDate)} → ${formatDate(deal.booking.endDate)}`
    : deal.travelStartDate
      ? `${formatDate(deal.travelStartDate)}${deal.travelEndDate ? ` → ${formatDate(deal.travelEndDate)}` : ''}`
      : deal.travelSeason

  // ── Left column ─────────────────────────────────────────────────────────
  // Deal name, with the inline rename form while editing
  const titleNode = (() => {
    if (nameDraft === null) {
      return (
        <div className="flex items-start gap-1">
          <h3 className="text-xl font-bold tracking-tight leading-tight break-words">{title}</h3>
          {(!closed || isAdmin) && (
            <button type="button" onClick={() => setNameDraft(title)}
              className="mt-0.5 shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              title="Rename deal" aria-label="Rename deal">
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )
    }
    return (
      <form className="space-y-1.5" onSubmit={e => { e.preventDefault(); void saveDealName(nameDraft.trim() && nameDraft.trim() !== autoDealTitle(deal) ? nameDraft : null) }}>
        <Input autoFocus value={nameDraft} maxLength={300} disabled={nameSaving} aria-label="Deal name"
          onChange={e => setNameDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setNameDraft(null) } }}
          className="h-9 text-sm font-medium" />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="submit" size="sm" className="h-7 px-2.5 text-xs" disabled={nameSaving}>
            {nameSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2.5 text-xs" disabled={nameSaving} onClick={() => setNameDraft(null)}>Cancel</Button>
          {deal.customName && (
            <Button type="button" size="sm" variant="ghost" className="ml-auto h-7 px-2.5 text-xs" disabled={nameSaving}
              onClick={() => void saveDealName(null)} title={autoDealTitle(deal)}>
              Use automatic name
            </Button>
          )}
        </div>
        {deal.customName && <p className="text-[11px] text-muted-foreground break-words">Automatic: {autoDealTitle(deal)}</p>}
      </form>
    )
  })()

  const aside = (
    <>
      {/* Closed deal = history: say so up top and point to the guest's live deal, or start a new one */}
      {closed && (
        <Card className={cn('py-0 gap-0 px-4 sm:px-6 py-4 space-y-3', deal.stage === 'CLOSED_WON' ? 'bg-success/5' : 'bg-muted/50')}>
          <p className="text-xs flex items-start gap-1.5">
            <Lock className="h-3.5 w-3.5 mt-px shrink-0 text-muted-foreground" />
            <span>
              <span className="font-medium">{deal.stage === 'CLOSED_WON' ? 'Won' : 'Lost'}{deal.stageUpdatedAt ? ` on ${formatDate(deal.stageUpdatedAt)}` : ''}</span>
              {' '}— this deal is closed and kept as history{isAdmin ? ' (as admin you can still reopen it below)' : ''}.
            </span>
          </p>
          {openOther ? (
            <Button size="sm" variant="outline" className="h-8 w-full justify-start text-xs bg-card" onClick={() => onOpenDeal(openOther.id)}>
              <ChevronRight className="h-3.5 w-3.5" /> Open deal: <span className="truncate">{openOther.name}</span>
            </Button>
          ) : leadId ? (
            <Button size="sm" variant="brand" className="h-8 w-full text-xs" disabled={personDeals === null} onClick={onNewDeal}>
              <Plus className="h-3.5 w-3.5" /> New deal for {deal.name}
            </Button>
          ) : null}
        </Card>
      )}

      <RecordCard>
        <RecordHero
          kind="Deal"
          initials={nameInitials(deal.guestName || deal.name)}
          title={titleNode}
          subtitle={
            <p className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums text-primary-strong">{value ? money(value.amount, value.currency) : '—'}</span>
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
                {!value ? 'No value yet' : value.estimate ? 'Budget estimate' : deal.booking ? 'Booking total' : 'Quoted amount'}
              </span>
            </p>
          }
          badges={
            <>
              <Badge className={`${LEAD_STAGE_COLOR[deal.stage]} border-transparent`}>{LEAD_STAGE_LABEL[deal.stage]}</Badge>
              <Badge variant="outline" className="font-normal">{WHATSAPP_BRAND_LABELS[deal.brand]}</Badge>
              {deal.stage === 'CLOSED_WON' && deal.paymentStatus && <Badge variant="outline" className="font-normal border-success/30 text-success">{DEAL_PAYMENT_STATUS_LABEL[deal.paymentStatus]}</Badge>}
              {deal.stage === 'CLOSED_LOST' && deal.lostReason && <Badge variant="outline" className="font-normal">{LEAD_LOST_REASON_LABEL[deal.lostReason]}</Badge>}
              {followUpDue && <Badge variant="outline" className="font-normal border-destructive/30 text-destructive"><BellRing className="h-3 w-3" /> Follow-up due</Badge>}
            </>
          }
          actions={
            <>
              {onWhatsapp && (
                <Button size="sm" variant="outline" className="flex-1 text-success border-success/30 hover:bg-success/10 hover:text-success"
                  title={deal.whatsappConversations.length > 0 ? 'Open WhatsApp chat' : 'Follow up by WhatsApp'} onClick={onWhatsapp}>
                  <MessageCircle className="h-3.5 w-3.5 mr-1.5" /> WhatsApp
                </Button>
              )}
              {onEmail && (
                <Button size="sm" variant="outline" className="flex-1 text-info border-info/30 hover:bg-info/10 hover:text-info" title="Follow up by Email" onClick={onEmail}>
                  <Mail className="h-3.5 w-3.5 mr-1.5" /> Email
                </Button>
              )}
              {leadId && (
                <Button size="icon" variant="outline" className="h-8 w-8 shrink-0" onClick={() => setTab('conversations')} title="Conversations" aria-label="View conversations">
                  <MessagesSquare className="h-4 w-4" />
                </Button>
              )}
              {leadId && (
                <Button size="icon" variant="outline" className="h-8 w-8 shrink-0" onClick={onEdit} title="Edit deal details" aria-label="Edit deal details">
                  <Pencil className="h-4 w-4" />
                </Button>
              )}
            </>
          }
        />

        {/* What they asked for — this deal's own enquiry first, else the person's latest */}
        <LatestRequest
          item={timeline === null ? undefined : (timeline.find(t => t.inq?.dealId === deal.id) ?? timeline[0] ?? null)}
          total={timeline?.length} onShowAll={leadId ? () => setTab('activity') : undefined} />

        <RecordSection title="Contact" icon={UserRound} tone="teal">
          <DetailList empty="No contact details yet" rows={[
            [UserRound, via ? 'Guest' : 'Name', via ? deal.guestName : deal.name],
            [Users, 'Enquiry via', via ? `${deal.name}${deal.agentName && deal.agentName !== deal.name ? ` (${deal.agentName})` : ''}` : null],
            [BriefcaseBusiness, 'Agent', deal.agentId && deal.agentName ? (
              <button type="button" onClick={() => setAgentOpen(true)} title="Open agent profile"
                className="text-left text-info hover:underline">{deal.agentName} →</button>
            ) : null],
            [Phone, 'Phone', deal.phone ? <a href={`tel:${deal.phone.replace(/[^\d+]/g, '')}`} className="hover:underline tabular-nums">{deal.phone}</a> : null],
            [Globe, 'Country', lead?.nationality],
            [Mail, 'Email', deal.email ? <span className="select-all">{deal.email}</span> : null, true],
            [Instagram, 'Instagram', lead?.instagram ? `@${lead.instagram}` : null],
          ]} />
        </RecordSection>
      </RecordCard>

      {/* ── Pipeline: stage, trip type, owner ── */}
      <RecordCard>
        <div className="px-4 py-4 sm:px-6 sm:py-5 space-y-3">
          <RecordHeading icon={Target} tone="gold" action={<Badge className={`${LEAD_STAGE_COLOR[deal.stage]} border-transparent`}>{LEAD_STAGE_LABEL[deal.stage]}</Badge>}>
            Pipeline Stage
          </RecordHeading>
          <StageProgress stage={deal.stage} stages={LEAD_STAGES} />
          {/* Won / Lost deals are read-only except for admins (parity B4) */}
          <Select value={deal.stage} onValueChange={v => onChangeStage(v as LeadStage)} disabled={busy || (closed && !isAdmin)}>
            <SelectTrigger aria-label="Move to stage" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {LEAD_STAGES.map(s => <SelectItem key={s} value={s}>{LEAD_STAGE_LABEL[s]}</SelectItem>)}
            </SelectContent>
          </Select>
          {followUpDue ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 space-y-2">
              <p className="text-xs text-destructive flex items-start gap-1.5">
                <BellRing className="h-3.5 w-3.5 mt-px shrink-0" />
                <span>No reply for {FOLLOW_UP_DUE_DAYS}+ days since your last message — time to follow up. Already did it outside the ERP? Log it.</span>
              </p>
              {canFollowUp && leadId && (
                <Button size="sm" variant="outline" className="h-8 bg-card" onClick={onLogFollowUp}>
                  <CheckCircle2 className="h-3.5 w-3.5" /> Log follow-up
                </Button>
              )}
            </div>
          ) : canFollowUp && leadId && CONVERSATION_STAGES.includes(deal.stage) && (
            <Button size="sm" variant="ghost" className="h-7 -ml-2 px-2 text-xs text-muted-foreground" onClick={onLogFollowUp}
              title="Followed up outside the ERP (own WhatsApp, a call)? Log it — and move the deal if you like.">
              <CheckCircle2 className="h-3.5 w-3.5" /> Log follow-up done outside the ERP
            </Button>
          )}
          {!closed && (
            <details className="text-[11px] text-muted-foreground">
              <summary className="cursor-pointer select-none flex items-center gap-1 w-fit"><Zap className="h-3 w-3" /> How stages move on their own</summary>
              <p className="mt-1.5 pl-4">First reply from the ERP → Initial Message Sent; customer answers → In Active Communication (once the trip type is set); you write again (any channel) {'≥'}24h after your last message with no answer → 1st, then 2nd Follow-Up, even if they never answered; booking created → Booking Confirmation; invoice generated → Invoice; deposit (DP) confirmed → Won. Moving by hand into In Active Communication or later needs the trip type, and Won needs the payment status.</p>
            </details>
          )}
        </div>

        <RecordSection title="Trip Type" icon={Ship} tone="teal">
          {closed && !isAdmin ? (
            <p className={cn('text-sm font-medium', !deal.tripType && 'text-muted-foreground font-normal')}>
              {deal.tripType ? TRIP_TYPE_LABEL[deal.tripType] : '—'}
            </p>
          ) : (
            <Select value={deal.tripType ?? undefined} onValueChange={v => onSetTripType(v as DealTripType)} disabled={busy}>
              <SelectTrigger aria-label="Trip type" className={cn('w-full', !deal.tripType && 'border-warning text-warning')}>
                <SelectValue placeholder="Set trip type — Private Charter / Open Trip" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="PRIVATE_CHARTER">Private Charter</SelectItem>
                <SelectItem value="OPEN_TRIP">Open Trip</SelectItem>
              </SelectContent>
            </Select>
          )}
          {!deal.tripType && !closed && <p className="mt-1.5 text-[11px] text-muted-foreground">Needed before In Active Communication.</p>}
        </RecordSection>

        <RecordSection title="Sales Owner" icon={UserRound} tone="mist">
          {isAdmin ? (
            <Select value={deal.owner?.id ?? UNOWNED} onValueChange={v => onSetOwner(v === UNOWNED ? null : v)} disabled={busy}>
              <SelectTrigger aria-label="Owner" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={UNOWNED}>No owner</SelectItem>
                {deal.owner && !salesUsers.some(u => u.id === deal.owner?.id) && (
                  <SelectItem value={deal.owner.id}>{deal.owner.name ?? deal.owner.email}</SelectItem>
                )}
                {salesUsers.map(u => <SelectItem key={u.id} value={u.id}>{u.name ?? u.email}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : deal.owner ? (
            <p className="text-sm font-medium">{deal.owner.id === myId ? 'You' : (deal.owner.name ?? deal.owner.email)}</p>
          ) : closed ? (
            <p className="text-sm text-muted-foreground">No owner</p>
          ) : (
            <Button variant="outline" className="w-full" disabled={busy} onClick={() => myId && onSetOwner(myId)}>
              <UserPlus className="h-3.5 w-3.5" /> Claim this deal
            </Button>
          )}
          {deal.owner && deal.ownerAssignedAt && !closed && (
            <p className="mt-3 text-[11px] text-muted-foreground">
              Assigned {relTime(deal.ownerAssignedAt)}{leadId ? ' · this person’s chats and open deals follow the owner.' : ''}
            </p>
          )}
        </RecordSection>
      </RecordCard>

    </>
  )

  // Folded behind "More details" on a phone (src/components/shared/RecordPage.tsx); stage, trip type
  // and owner stay in view above — the controls sales use on the go.
  const asideMore = (
    <>
      <RecordCard className="[&>*:first-child]:border-t-0">
        <RecordSection title="Trip" icon={Ship} tone="gold">
          <DetailList empty="Not shared yet" rows={[
            [Ship, 'Interest', deal.booking?.yacht?.name ?? deal.productInterest, true],
            [CalendarDays, 'Trip Dates', tripDates, true],
            [MapPin, 'Destination', deal.booking?.destinationRef?.name ?? deal.destination?.name],
            [Users, 'Guests', deal.booking?.guestCount ?? deal.guestCount],
            [Wallet, 'Budget', deal.budgetMin || deal.budgetMax ? `${deal.budgetCurrency ?? ''} ${deal.budgetMin ?? '?'} - ${deal.budgetMax ?? '?'}`.trim() : null],
            [Star, 'Lead Quality', deal.leadQuality],
          ]} />
        </RecordSection>

        <RecordSection title="Activity" icon={Clock} tone="mist">
          <DetailList rows={[
            [Clock, 'Customer wrote', deal.lastInboundAt ? relTime(deal.lastInboundAt) : null],
            [Clock, 'We wrote', deal.lastOutboundAt ? relTime(deal.lastOutboundAt) : null],
            [Clock, 'Received', formatDate(deal.createdAt)],
            [Clock, 'Order ID', deal.orderId ? <span className="font-mono text-xs" title={deal.freshsalesDealId ? 'Freshsales deal ID (Order ID in Google / Meta uploads)' : 'Order ID in Google / Meta uploads'}>{deal.orderId}</span> : null],
          ]} />
        </RecordSection>

        {lead?.notes && (
          <RecordSection title="Notes" icon={Pencil} tone="muted" className="text-sm">
            <p className="leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{lead.notes}</p>
          </RecordSection>
        )}
      </RecordCard>

      {/* ── Linked records: the contact, guest, booking and the person's other deals ── */}
      <RecordCard>
        <div className="px-4 py-4 sm:px-6 sm:py-5 space-y-5 text-sm">
          <RecordHeading icon={Link2} tone="teal">Linked records</RecordHeading>

          {/* Contact: the person is one record (lead + guest profile, src/components/contacts) — one row.
              Only an agent deal keeps two: the agent who enquired and the guest it is for. */}
          {(() => {
            const guestName = deal.booking?.customer.name ?? deal.guestName ?? deal.name
            const pills = (
              <span className="flex shrink-0 gap-1">
                {leadId && <span className="rounded-full bg-brand/10 px-2 py-0.5 text-[10px] font-medium text-brand">Lead</span>}
                {guestId && <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary-strong">Guest</span>}
              </span>
            )
            const contactMeta = [deal.email, deal.phone].filter(Boolean).join(' · ') || 'No email / phone'
            if (via && leadId && guestId) {
              return (
                <>
                  <div className="space-y-2">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Enquiry via</p>
                    <LinkedRow icon={UserRound} tone="teal" title={deal.name} meta={contactMeta}
                      cta={onOpenLead ? 'Open' : undefined} onClick={onOpenLead ? () => onOpenLead(leadId) : undefined} />
                  </div>
                  <div className="space-y-2">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Guest</p>
                    <LinkedRow icon={Users} tone="gold" title={guestName} meta="Guest profile"
                      cta={onOpenGuest ? 'Open' : undefined} onClick={onOpenGuest ? () => onOpenGuest(guestId) : undefined} />
                  </div>
                </>
              )
            }
            const open = leadId && onOpenLead ? () => onOpenLead(leadId) : guestId && onOpenGuest ? () => onOpenGuest(guestId) : undefined
            return (
              <div className="space-y-2">
                <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Contact</p>
                {leadId || guestId ? (
                  <LinkedRow icon={UserRound} tone="teal" title={leadId ? deal.name : guestName} meta={contactMeta} right={pills}
                    cta={open ? 'Open' : undefined} onClick={open} />
                ) : (
                  <p className="text-xs text-muted-foreground">No contact — a Freshsales deal without a person.</p>
                )}
              </div>
            )
          })()}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Booking</p>
              {!deal.booking && !closed && (
                <button type="button" onClick={onLinkBooking} className="text-[11px] font-medium text-primary-strong hover:underline flex items-center gap-1"
                  title="Booked under another name (agent's guest, repeat guest)? Link the booking so it moves this deal.">
                  <Link2 className="h-3 w-3" /> Link booking
                </button>
              )}
            </div>
            {deal.booking ? (
              <LinkedRow icon={Ship} tone="success"
                title={<span className="font-mono text-xs">{deal.booking.bookingCode}</span>}
                meta={`${deal.booking.status.replace(/_/g, ' ').toLowerCase()} · ${formatDate(deal.booking.startDate)} · ${money(deal.booking.totalPrice, deal.booking.currency || 'USD')}`}
                cta={onOpenBooking ? 'Open' : undefined} onClick={onOpenBooking ? () => onOpenBooking(deal.booking!.id) : undefined} />
            ) : (
              <p className="text-xs text-muted-foreground">No booking yet.</p>
            )}
          </div>

          {leadId && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Other deals{otherDeals.length ? ` (${otherDeals.length})` : ''}</p>
                {!closed && (
                  <button type="button" onClick={onNewDeal} className="text-[11px] font-medium text-primary-strong hover:underline flex items-center gap-1"
                    title="An agent asking for another client? Give that guest a deal of their own.">
                    <Plus className="h-3 w-3" /> Another guest
                  </button>
                )}
              </div>
              {personDeals === null ? (
                <Skeleton className="h-14 w-full rounded-xl" />
              ) : otherDeals.length === 0 ? (
                <p className="text-xs text-muted-foreground">No other deals for this contact.</p>
              ) : otherDeals.map(d => (
                <LinkedRow key={d.id} icon={Target} tone={isClosedStage(d.stage) ? 'muted' : 'gold'} title={d.name}
                  meta={`${d.brand ? `${WHATSAPP_BRAND_LABELS[d.brand as keyof typeof WHATSAPP_BRAND_LABELS] ?? d.brand} · ` : ''}${isClosedStage(d.stage) && d.stageUpdatedAt ? `closed ${formatDate(d.stageUpdatedAt)}` : `opened ${formatDate(d.createdAt)}`}`}
                  right={<span className={`shrink-0 text-[10px] rounded-full px-2 py-0.5 font-medium ${LEAD_STAGE_COLOR[d.stage]}`}>{LEAD_STAGE_LABEL[d.stage]}</span>}
                  onClick={() => onOpenDeal(d.id)} />
              ))}
            </div>
          )}
        </div>
      </RecordCard>
    </>
  )

  // ── Overview pieces ─────────────────────────────────────────────────────
  const latest = timeline?.[0]
  const latestAt = latest ? (latest.chat?.createdAt ?? latest.inq?.createdAt) : null
  const latestLabel = latest?.chat ? CONTACT_CHANNEL_LABEL[latest.chat.channel] : latest?.inq ? LEAD_ORIGIN_LABEL[classifyLeadOrigin(latest.inq)] : null
  const latestMsg = latest?.chat?.message || latest?.inq?.message

  return (
    <>
      <RecordPage
        id="deal-profile-top"
        backLabel="Deals"
        onBack={onBack}
        nav={position && position.total > 1 && (
          <div className="flex items-center gap-1.5">
            <span className="max-sm:hidden text-xs text-muted-foreground tabular-nums">{position.index + 1} / {position.total} in {LEAD_STAGE_LABEL[deal.stage]}</span>
            <div className="inline-flex rounded-md border bg-card">
              <Button type="button" variant="ghost" size="icon" className="size-8 rounded-r-none" disabled={!onPrev} onClick={onPrev} aria-label="Previous deal" title="Previous deal">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button type="button" variant="ghost" size="icon" className="size-8 rounded-l-none border-l" disabled={!onNext} onClick={onNext} aria-label="Next deal" title="Next deal">
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
        tab={tab}
        onTabChange={setTab}
        tabs={[
          { value: 'overview', icon: LayoutGrid, label: 'Overview' },
          { value: 'activity', icon: Inbox, label: 'Enquiries & Chats', count: timeline?.length, show: !!leadId },
          { value: 'conversations', icon: MessagesSquare, label: 'Conversations', show: !!leadId },
          { value: 'bookings', icon: Ship, label: 'Bookings' },
          { value: 'history', icon: History, label: 'History', count: deal.stageChanges.length + deal.assignmentLogs.length + deal.notes.length },
          { value: 'attribution', icon: Target, label: 'Attribution', show: !!leadId },
          { value: 'journey', icon: Route, label: 'Website Journey', count: pageViews?.length, show: !!leadId },
        ]}
        aside={aside}
        asideMore={asideMore}
        asideMoreLabel="Trip, activity & linked records"
      >
        {/* Overview: highlights, tasks, channels, Freshsales */}
        <TabsContent value="overview" className="space-y-4 sm:space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
            <Tile icon={Inbox} tone="info" label="Latest enquiry" onClick={leadId ? () => setTab('activity') : undefined}>
              {timeline === null ? <Skeleton className="h-4 w-24 mt-2" /> : !latest ? <p className="text-sm text-muted-foreground mt-2">None yet</p> : (
                <>
                  <p className="text-sm font-medium mt-2 truncate">{latestLabel}</p>
                  <p className="text-[11px] text-muted-foreground">{latestAt ? formatDate(latestAt, 'datetime') : ''}</p>
                  {latestMsg && <p className="text-xs mt-1.5 line-clamp-2 text-muted-foreground">{latestMsg}</p>}
                </>
              )}
            </Tile>
            <Tile icon={CalendarDays} tone="gold" label="Travel plan">
              {tripDates || deal.guestCount || deal.booking ? (
                <>
                  <p className="text-sm font-medium mt-2">{tripDates || 'Dates TBC'}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {[deal.tripType ? TRIP_TYPE_LABEL[deal.tripType] : null, (deal.booking?.guestCount ?? deal.guestCount) ? `${deal.booking?.guestCount ?? deal.guestCount} guests` : null].filter(Boolean).join(' · ')}
                  </p>
                  {(deal.productInterest || deal.destination) && (
                    <p className="text-xs mt-1.5 text-muted-foreground truncate">{[deal.booking?.yacht?.name ?? deal.productInterest, deal.booking?.destinationRef?.name ?? deal.destination?.name].filter(Boolean).join(' · ')}</p>
                  )}
                </>
              ) : <p className="text-sm text-muted-foreground mt-2">Not shared yet</p>}
            </Tile>
            <Tile icon={Ship} tone="success" label="Booking" onClick={() => setTab('bookings')}>
              {deal.booking ? (
                <>
                  <p className="text-sm font-medium mt-2 font-mono">{deal.booking.bookingCode}</p>
                  <p className="text-[11px] text-muted-foreground">{deal.booking.status.replace(/_/g, ' ')} · {money(deal.booking.depositPaid, deal.booking.currency || 'USD')} paid</p>
                </>
              ) : <p className="text-sm text-muted-foreground mt-2">No booking yet</p>}
            </Tile>
          </div>

          {/* Tasks (Freshsales-style) — each one also sits in its owner's My Works */}
          <Card className="py-0 gap-0">
            <DealTasksSection key={deal.id} dealId={deal.id} dealName={title} dealOwnerId={deal.owner?.id ?? null} onChanged={onChanged} />
          </Card>

          <Card className="py-0 gap-0 px-4 py-4 sm:px-6 sm:py-5 space-y-3">
            <RecordHeading icon={MessageCircle} tone="success">Channels</RecordHeading>
            {deal._count.inquiries > 0 && (
              <button type="button" disabled={!leadId} onClick={() => setTab('activity')}
                className="w-full text-left rounded-lg border bg-card p-2.5 text-xs flex items-center gap-1.5 enabled:hover:bg-muted/40 transition-colors">
                <Globe className="h-3.5 w-3.5 text-muted-foreground" />
                {deal._count.inquiries} website form{deal._count.inquiries === 1 ? '' : 's'} <span className="text-muted-foreground">— {leadId ? 'view messages' : 'details in the Leads menu'}</span>
              </button>
            )}
            {deal.whatsappConversations.map(c => (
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
            {deal.instagramConversations.map(c => {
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
          </Card>

          {leadId && (
            <div className="rounded-xl border bg-card px-4 py-4 sm:px-6 sm:py-5 empty:hidden">
              <FreshsalesHistory leadId={leadId} />
            </div>
          )}
        </TabsContent>

        {leadId && (
          <TabsContent value="activity" className="text-sm">
            <ContactActivity inquiries={inquiries} contacts={contacts}
              onOpenWhatsapp={onOpenChat} onOpenMetaChat={onOpenMetaChat} onOpenEmail={onOpenEmail}
              onAttribution={setAttribution} />
          </TabsContent>
        )}

        {leadId && (
          <TabsContent value="conversations" className="space-y-4">
            <LeadConversations leadId={leadId} onOpen={openConversation} />
          </TabsContent>
        )}

        <TabsContent value="bookings">
          <Card className="py-0 gap-0 px-4 py-4 sm:px-6 sm:py-5">
            <DealBookingHistory guestId={guestId} currentBookingId={deal.booking?.id} onOpenBooking={onOpenBooking} onOpenGuest={onOpenGuest} />
          </Card>
        </TabsContent>

        {/* History: deal timeline (enquiries that joined it, reopen notes — src/lib/deal-maker.ts),
            stage moves (parity C2; uploads use the first time) and owner changes */}
        <TabsContent value="history" className="space-y-5">
          <Card className="py-0 gap-0 px-4 py-4 sm:px-6 sm:py-5 space-y-3">
            <RecordHeading icon={Inbox} tone="gold">Deal timeline</RecordHeading>
            {deal.notes.length > 0 ? (
              <ul className="space-y-1.5 text-xs">
                {deal.notes.map(n => (
                  <li key={n.id}>
                    <span className="text-muted-foreground">{formatDate(n.createdAt)}{n.createdBy?.name ? ` · ${n.createdBy.name}` : ''} — </span>
                    <span className="break-words">{n.body}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-muted-foreground">No timeline entries yet.</p>}
          </Card>
          <Card className="py-0 gap-0 px-4 py-4 sm:px-6 sm:py-5 space-y-3">
            <RecordHeading icon={Target} tone="teal">Stage history</RecordHeading>
            {deal.stageChanges.length > 0 ? (
              <ul className="space-y-1 text-xs tabular-nums">
                {deal.stageChanges.map(c => (
                  <li key={c.id} className="flex flex-wrap gap-x-1.5">
                    <span className="text-muted-foreground">{STAMP.format(new Date(c.changedAt))}</span>
                    <span>{c.fromStage ? `${LEAD_STAGE_LABEL[c.fromStage]} → ` : ''}<span className="font-medium">{LEAD_STAGE_LABEL[c.toStage]}</span></span>
                    <span className="text-muted-foreground">· {c.source === 'MANUAL' ? 'by hand' : c.source === 'FRESHSALES' ? 'Freshsales' : 'automatic'}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-muted-foreground">No stage moves recorded yet.</p>}
          </Card>
          <Card className="py-0 gap-0 px-4 py-4 sm:px-6 sm:py-5 space-y-3">
            <RecordHeading icon={UserRound} tone="mist">Owner history</RecordHeading>
            {deal.assignmentLogs.length > 0 ? (
              <ul className="space-y-1 text-xs">
                {deal.assignmentLogs.map(log => (
                  <li key={log.id}>
                    <span className="text-muted-foreground">{formatDate(log.createdAt)} · </span>
                    {log.fromUser ? (log.fromUser.name ?? log.fromUser.email) : '—'} → {log.toUser ? (log.toUser.name ?? log.toUser.email) : 'No owner'}
                    <span className="ml-1 italic text-muted-foreground">({ASSIGN_REASON_LABEL[log.reason]})</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-muted-foreground">No owner changes yet.</p>}
          </Card>
        </TabsContent>

        {leadId && (
          <TabsContent value="attribution" className="text-sm">
            <DealAttributionList leadId={leadId} />
          </TabsContent>
        )}

        {leadId && (
          <TabsContent value="journey" className="text-sm">
            <WebsiteJourney pageViews={pageViews} />
          </TabsContent>
        )}
      </RecordPage>

      <AgentProfileSheet agentId={agentOpen ? deal.agentId : null} onClose={() => setAgentOpen(false)} onOpenDeal={onOpenDeal} />
      <InquiryAttributionDialog inquiry={attribution} onClose={() => setAttribution(null)}
        onUpdated={u => setAttribution(prev => (prev ? { ...prev, ...u } : prev))} />
    </>
  )
}
