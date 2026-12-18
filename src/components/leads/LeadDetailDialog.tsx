'use client'

import { useEffect, useState } from 'react'
import { Loader2, Target, UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { formatDate } from '@/lib/format'
import { isHttpUrl } from '@/lib/url-safety'
import { LEAD_ORIGIN_LABEL, LEAD_ORIGIN_COLOR, INQUIRY_FORM_LABEL, classifyLeadOrigin, formPageLabel } from '@/lib/lead-origin'
import { pairChatInquiries, CONTACT_CHANNEL_LABEL, CONTACT_CHANNEL_COLOR, type LeadContact } from '@/lib/lead-contact-timeline'
import { AdConsentBadge } from '@/components/shared/AdConsentBadge'
import { InquiryAttributionDialog, WaMatchBadge, hasAttribution, hasWaBadge, type AttributionInquiry } from '@/components/shared/InquiryAttributionDialog'
import LeadConversations, { type OpenConversation } from '@/components/leads/LeadConversations'

interface LeadInfo {
  id: string
  name: string
  email?: string | null
  phone?: string | null
  instagram?: string | null
  nationality?: string | null
  notes?: string | null
  productInterest?: string | null
  destination?: { name: string } | null
  travelStartDate?: string | null
  travelEndDate?: string | null
  travelSeason?: string | null
  guestCount?: number | null
  leadQuality?: string | null
  budgetMin?: number | null
  budgetMax?: number | null
  budgetCurrency?: string | null
  tripType?: string | null
  source?: string | null
  createdAt: string
}

interface Inquiry extends AttributionInquiry {
  id: string
  source: string
  checkInDate?: string | null
  checkOutDate?: string | null
  guestCount?: number | null
  tripType?: string | null
  message?: string | null
  website?: string | null
  url?: string | null
  whatsappConversationId?: string | null
  adConsent?: string | null
  consentRegion?: string | null
  createdAt: string
}

const TRIP_TYPE_LABEL: Record<string, string> = { PRIVATE_CHARTER: 'Private Charter', OPEN_TRIP: 'Open Trip' }

/**
 * Read-only popup with everything on a lead — profile, what they're looking for, notes and every
 * form message / chat they sent, plus a read-only preview of every conversation — opened from the Sales
 * Pipeline deal panel without leaving the board. Replying happens in Chat / Email (`onOpenConversation`).
 * `dealId` makes the trip fields the deal's own (same as the Edit form).
 */
export default function LeadDetailDialog({ leadId, dealId, onClose, onOpenConversation, onOpenProfile }: {
  leadId: string | null
  dealId?: string | null
  onClose: () => void
  onOpenConversation?: OpenConversation
  /** Full Contact profile (lead + guest + marketing, src/components/contacts) — leaves the board. */
  onOpenProfile?: (leadId: string) => void
}) {
  // Each fetch result is tagged with the lead/deal it belongs to, so switching leads never shows stale data
  const key = leadId ? `${leadId}|${dealId ?? ''}` : null
  const [loaded, setLoaded] = useState<{ key: string; lead?: LeadInfo; failed?: boolean; inquiries?: Inquiry[]; contacts?: LeadContact[] } | null>(null)
  const [attribution, setAttribution] = useState<Inquiry | null>(null)

  useEffect(() => {
    if (!leadId || !key) return
    let alive = true
    const put = (patch: Omit<NonNullable<typeof loaded>, 'key'>) => {
      if (alive) setLoaded(cur => ({ ...(cur?.key === key ? cur : {}), ...patch, key }))
    }
    const json = (r: Response) => (r.ok ? r.json() : Promise.reject(r.status))
    fetch(`/api/leads/${leadId}${dealId ? `?deal=${encodeURIComponent(dealId)}` : ''}`).then(json)
      .then(d => put({ lead: d })).catch(() => put({ failed: true }))
    fetch(`/api/leads/${leadId}/inquiries`).then(json)
      .then(d => put({ inquiries: d })).catch(() => put({ inquiries: [] }))
    fetch(`/api/leads/${leadId}/contacts`).then(json)
      .then(d => put({ contacts: d })).catch(() => put({ contacts: [] }))
    return () => { alive = false }
  }, [leadId, dealId, key])

  const cur = loaded && loaded.key === key ? loaded : null
  const lead = cur?.lead ?? null
  const failed = !!cur?.failed
  const inquiries = cur?.inquiries ?? null
  const contacts = cur?.contacts ?? null

  const profile: [string, string | number | null | undefined][] = lead ? [
    ['Email', lead.email],
    ['Phone', lead.phone],
    ['Instagram', lead.instagram ? `@${lead.instagram}` : null],
    ['Country', lead.nationality],
    ['Lead source', lead.source],
    ['Received', formatDate(lead.createdAt)],
  ] : []
  const needs: [string, string | number | null | undefined][] = lead ? [
    ['Trip type', lead.tripType ? TRIP_TYPE_LABEL[lead.tripType] ?? lead.tripType : null],
    ['Yacht / Product interest', lead.productInterest],
    ['Destination', lead.destination?.name],
    ['Travel dates', lead.travelStartDate
      ? `${formatDate(lead.travelStartDate)}${lead.travelEndDate ? ` → ${formatDate(lead.travelEndDate)}` : ''}`
      : lead.travelSeason],
    ['Guests', lead.guestCount],
    ['Budget', lead.budgetMin || lead.budgetMax ? `${lead.budgetCurrency ?? ''} ${lead.budgetMin ?? '?'} – ${lead.budgetMax ?? '?'}`.trim() : null],
    ['Lead quality', lead.leadQuality],
  ] : []
  const fieldGrid = (rows: [string, string | number | null | undefined][]) => (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className={k === 'Email' || k === 'Yacht / Product interest' ? 'col-span-2 min-w-0' : 'min-w-0'}>
          <dt className="text-[11px] text-muted-foreground">{k}</dt>
          <dd className={v == null || v === '' ? 'text-muted-foreground' : 'font-medium [overflow-wrap:anywhere]'}>{v == null || v === '' ? '—' : v}</dd>
        </div>
      ))}
    </dl>
  )
  const heading = (t: string) => <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t}</p>

  return (
    <>
      <Dialog open={!!leadId} onOpenChange={v => { if (!v) onClose() }}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="break-words">{lead?.name ?? 'Lead details'}</DialogTitle>
            <DialogDescription>Everything about this lead — profile, what they need, their enquiry and the conversation so far. To reply, open the chat.</DialogDescription>
            {onOpenProfile && leadId && (
              <Button size="sm" variant="outline" className="w-fit mt-1" onClick={() => { onClose(); onOpenProfile(leadId) }}>
                <UserRound className="h-3.5 w-3.5 mr-1.5" /> Open full profile
              </Button>
            )}
          </DialogHeader>

          {failed ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Couldn’t load this lead.</p>
          ) : !lead ? (
            <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : (
            <div className="space-y-5">
              <section className="space-y-2">{heading('Contact')}{fieldGrid(profile)}</section>
              <section className="space-y-2">{heading('What they need')}{fieldGrid(needs)}</section>
              {lead.notes && (
                <section className="space-y-1">
                  {heading('Notes')}
                  <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{lead.notes}</p>
                </section>
              )}

              <section className="space-y-2">
                {heading('Conversation')}
                <LeadConversations leadId={lead.id} onOpen={onOpenConversation} />
              </section>

              <section className="space-y-2">
                {heading('Enquiry & first contacts')}
                {inquiries === null || contacts === null ? (
                  <p className="text-xs text-muted-foreground">Loading…</p>
                ) : inquiries.length === 0 && contacts.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No form submissions or chats yet</p>
                ) : (
                  <div className="space-y-2">
                    {pairChatInquiries(contacts, inquiries).map(({ inq, chat }) => {
                      const origin = inq ? classifyLeadOrigin(inq) : null
                      const message = chat?.message || inq?.message
                      return (
                        <div key={chat?.id ?? inq?.id} className="rounded-lg border px-3 py-2 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex flex-wrap items-center gap-1.5 min-w-0">
                              {chat && <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${CONTACT_CHANNEL_COLOR[chat.channel]}`}>{CONTACT_CHANNEL_LABEL[chat.channel]}</span>}
                              {chat?.brand && <span className="text-[11px] text-muted-foreground truncate">to {chat.brand.charAt(0) + chat.brand.slice(1).toLowerCase()}</span>}
                              {chat?.isFirstContact && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">First contact</span>}
                              {origin && <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${LEAD_ORIGIN_COLOR[origin]}`}>{LEAD_ORIGIN_LABEL[origin]}</span>}
                              {inq && !chat && origin !== 'META_LEAD_AD' && <span className="text-[11px] text-muted-foreground truncate">via {INQUIRY_FORM_LABEL[inq.source] ?? inq.source}</span>}
                            </span>
                            <span className="text-[11px] text-muted-foreground shrink-0">{formatDate((chat ?? inq)!.createdAt, 'datetime')}</span>
                          </div>
                          {inq && (inq.checkInDate || inq.checkOutDate || inq.guestCount || inq.tripType) && (
                            <p className="text-xs text-muted-foreground">
                              {[
                                inq.checkInDate || inq.checkOutDate ? `${inq.checkInDate ? formatDate(inq.checkInDate) : '—'} → ${inq.checkOutDate ? formatDate(inq.checkOutDate) : '—'}` : null,
                                inq.guestCount ? `${inq.guestCount} guest${inq.guestCount > 1 ? 's' : ''}` : null,
                                inq.tripType,
                              ].filter(Boolean).join(' · ')}
                            </p>
                          )}
                          {message && <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{message}</p>}
                          {inq?.website && (
                            <p className="text-xs text-muted-foreground">
                              {isHttpUrl(inq.url) ? <a href={inq.url} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">{formPageLabel(inq.url, inq.website)}</a> : inq.website}
                            </p>
                          )}
                          {inq && (inq.adConsent || hasWaBadge(inq)) && (
                            <div className="flex flex-wrap gap-1">
                              <WaMatchBadge inquiry={inq} />
                              <AdConsentBadge consent={inq.adConsent} region={inq.consentRegion} />
                            </div>
                          )}
                          {inq && hasAttribution(inq) && (
                            <button type="button" onClick={() => setAttribution(inq)}
                              className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground pt-0.5 transition-colors">
                              <Target className="h-3 w-3" /> View attribution
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <InquiryAttributionDialog inquiry={attribution} onClose={() => setAttribution(null)} />
    </>
  )
}
