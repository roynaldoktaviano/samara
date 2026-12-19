'use client'

import type React from 'react'
import { FileDown, Target } from 'lucide-react'
import { formatDate } from '@/lib/format'
import { isHttpUrl } from '@/lib/url-safety'
import { LEAD_ORIGIN_LABEL, LEAD_ORIGIN_COLOR, INQUIRY_FORM_LABEL, classifyLeadOrigin, formPageLabel } from '@/lib/lead-origin'
import { pairChatInquiries, CONTACT_CHANNEL_LABEL, CONTACT_CHANNEL_COLOR, type LeadContact } from '@/lib/lead-contact-timeline'
import { AdConsentBadge } from '@/components/shared/AdConsentBadge'
import { WaMatchBadge, hasAttribution, hasWaBadge } from '@/components/shared/InquiryAttributionDialog'
import { leadMagnetSendIdOf } from '@/components/leads/lead-ui'
import type { ContactInquiry } from './types'

/** Website / instant-form enquiries and chat first-contacts of the person, one newest-first timeline. */
export default function ContactActivity({ inquiries, contacts, limit, onOpenWhatsapp, onOpenMetaChat, onOpenEmail, onOpenLeadMagnet, onAttribution }: {
  inquiries: ContactInquiry[] | null
  contacts: LeadContact[] | null
  /** Newest N only (the profile's Overview); the full list lives in Enquiries & Chats. */
  limit?: number
  onOpenWhatsapp?: (id: string) => void
  onOpenMetaChat?: (id: string) => void
  onOpenEmail?: (id: string) => void
  onOpenLeadMagnet?: (sendId: string) => void
  onAttribution: (inq: ContactInquiry) => void
}) {
  if (inquiries === null || contacts === null) return <p className="text-xs text-muted-foreground">Loading…</p>
  if (inquiries.length === 0 && contacts.length === 0) return <p className="text-xs text-muted-foreground">No form submissions or chats yet</p>

  return (
    <div className="space-y-2 text-sm">
      {pairChatInquiries(contacts, inquiries).slice(0, limit ?? Infinity).map(({ inq, chat }) => {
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
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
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
              {(chat.message || inq?.message) && <p className="text-xs whitespace-pre-wrap line-clamp-4 [overflow-wrap:anywhere]">{chat.message || inq?.message}</p>}
              {inq?.website && (
                <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {isHttpUrl(inq.url) ? <a href={inq.url!} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="underline hover:text-foreground">{formPageLabel(inq.url, inq.website)}</a> : inq.website}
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
                  onClick={e => { e.stopPropagation(); onAttribution(inq) }}
                  className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground pt-0.5 max-md:py-1 transition-colors"
                >
                  <Target className="h-3 w-3" /> View attribution
                </button>
              )}
            </div>
          )
        }
        if (!inq) return null
        const origin = classifyLeadOrigin(inq)
        const sendId = leadMagnetSendIdOf(inq)
        return (
          <div key={inq.id} className="rounded-lg border px-3 py-2 space-y-1 max-md:bg-card max-md:rounded-xl">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <span className="flex items-center gap-1.5 min-w-0">
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${LEAD_ORIGIN_COLOR[origin]}`}>{LEAD_ORIGIN_LABEL[origin]}</span>
                {origin !== 'META_LEAD_AD' && <span className="text-[11px] text-muted-foreground truncate">via {INQUIRY_FORM_LABEL[inq.source] ?? inq.source}</span>}
              </span>
              <span className="text-[11px] text-muted-foreground shrink-0">{formatDate(inq.createdAt, 'datetime')}</span>
            </div>
            {(inq.checkInDate || inq.checkOutDate) && (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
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
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {isHttpUrl(inq.url) ? <a href={inq.url!} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">{formPageLabel(inq.url, inq.website)}</a> : inq.website}
              </p>
            )}
            {(inq.adConsent || hasWaBadge(inq)) && (
              <div className="flex flex-wrap gap-1">
                <WaMatchBadge inquiry={inq} />
                <AdConsentBadge consent={inq.adConsent} region={inq.consentRegion} />
              </div>
            )}
            {(hasAttribution(inq) || (onOpenLeadMagnet && sendId)) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5">
                {hasAttribution(inq) && (
                  <button onClick={() => onAttribution(inq)} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors">
                    <Target className="h-3 w-3" /> View attribution
                  </button>
                )}
                {onOpenLeadMagnet && sendId && (
                  <button onClick={() => onOpenLeadMagnet(sendId)} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors">
                    <FileDown className="h-3 w-3" /> Open in Lead Magnet
                  </button>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
