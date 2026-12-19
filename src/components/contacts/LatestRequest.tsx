'use client'

import { ChevronRight, Inbox } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { RecordSection } from '@/components/shared/RecordPage'
import { formatDate } from '@/lib/format'
import { LEAD_ORIGIN_COLOR, LEAD_ORIGIN_LABEL, classifyLeadOrigin } from '@/lib/lead-origin'
import { CONTACT_CHANNEL_COLOR, CONTACT_CHANNEL_LABEL, type LeadContact } from '@/lib/lead-contact-timeline'
import type { ContactInquiry } from './types'

export type RequestItem = { chat: LeadContact | null; inq: ContactInquiry | null }

/**
 * "Latest request" — what the person actually asked for, at the top of the Contact / Deal card, so a
 * rep sees it without clicking around (Marc's voice note, 19 Dec 2026: "the request is essential,
 * always to see"). Source + date, the trip they asked for, and their own words.
 */
export function LatestRequest({ item, total, onShowAll }: {
  /** Newest enquiry / chat first-contact; undefined = still loading, null = none. */
  item: RequestItem | null | undefined
  /** All submissions + chats of the person (for "All N"). */
  total?: number | null
  onShowAll?: () => void
}) {
  if (item === null) return null
  const inq = item?.inq ?? null
  const chat = item?.chat ?? null
  const label = chat ? CONTACT_CHANNEL_LABEL[chat.channel] : inq ? LEAD_ORIGIN_LABEL[classifyLeadOrigin(inq)] : null
  const color = chat ? CONTACT_CHANNEL_COLOR[chat.channel] : inq ? LEAD_ORIGIN_COLOR[classifyLeadOrigin(inq)] : ''
  const at = chat?.createdAt ?? inq?.createdAt ?? null
  const message = chat?.message || inq?.message || null
  const trip = inq && [
    inq.checkInDate ? `${formatDate(inq.checkInDate)}${inq.checkOutDate ? ` → ${formatDate(inq.checkOutDate)}` : ''}` : null,
    inq.guestCount ? `${inq.guestCount} guest${inq.guestCount > 1 ? 's' : ''}` : null,
    inq.tripType,
  ].filter(Boolean).join(' · ')

  return (
    <RecordSection title="Latest request" icon={Inbox} tone="info"
      action={onShowAll && !!total && total > 1 ? (
        <button type="button" onClick={onShowAll} className="text-[11px] font-medium text-primary-strong hover:underline flex items-center gap-0.5 shrink-0">
          All {total} <ChevronRight className="h-3 w-3" />
        </button>
      ) : undefined}>
      {item === undefined ? (
        <div className="space-y-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-12 w-full" /></div>
      ) : (
        <div className="space-y-2 text-sm">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {label && <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${color}`}>{label}</span>}
            {at && <span className="text-xs text-muted-foreground">{formatDate(at, 'datetime')}</span>}
          </p>
          {trip && <p className="text-xs font-medium [overflow-wrap:anywhere]">{trip}</p>}
          {message ? (
            <blockquote className="border-l-2 border-info/40 pl-3 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] line-clamp-6">
              {message}
            </blockquote>
          ) : (
            <p className="text-xs text-muted-foreground">No message with this request.</p>
          )}
        </div>
      )}
    </RecordSection>
  )
}
