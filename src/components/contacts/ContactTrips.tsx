'use client'

import { Calendar } from 'lucide-react'
import { StatusBadge, BookingStatusBadge } from '@/components/ui/status-badge'
import { formatDateRange, formatMoney } from '@/lib/format'
import { LEAD_STAGE_COLOR, LEAD_STAGE_LABEL } from '@/lib/lead-pipeline'
import type { ContactTrip } from './types'

/** The guest's trips (as booker or companion) + waiting-list entries, newest first. */
export default function ContactTrips({ trips, guestName, limit, onOpenBooking }: {
  trips: ContactTrip[]
  guestName: string
  limit?: number
  onOpenBooking?: (bookingId: string) => void
}) {
  if (trips.length === 0) return <p className="text-sm text-muted-foreground">No trips yet.</p>
  return (
    <div className="space-y-2">
      {trips.slice(0, limit ?? trips.length).map(t => (
        <div key={t.id} className={`rounded-lg border p-3 text-sm ${t.isWaitingList ? 'border-warning/30 bg-warning/5' : ''}`}>
          <div className="flex items-start justify-between gap-2">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                {onOpenBooking && !t.isWaitingList ? (
                  <button type="button" onClick={() => onOpenBooking(t.id)} title="Open booking"
                    className="font-semibold font-mono text-xs bg-muted px-1.5 py-0.5 rounded hover:bg-primary/15 hover:text-primary transition-colors">{t.bookingCode}</button>
                ) : (
                  <span className="font-semibold font-mono text-xs bg-muted px-1.5 py-0.5 rounded">{t.bookingCode}</span>
                )}
                {t.pipelineLead && (
                  <span title={`Deal${t.pipelineLead.ownerName ? ` · owner ${t.pipelineLead.ownerName}` : ''}`}
                    className={`text-[10px] rounded px-1.5 py-0.5 font-medium ${LEAD_STAGE_COLOR[t.pipelineLead.stage]}`}>
                    {LEAD_STAGE_LABEL[t.pipelineLead.stage]}{t.pipelineLead.ownerName ? ` · ${t.pipelineLead.ownerName}` : ''}
                  </span>
                )}
                {t.isWaitingList && (
                  <span className="text-[10px] bg-warning/15 text-warning border border-warning/30 rounded px-1.5 py-0.5 font-medium">Waiting List</span>
                )}
                {!t.isWaitingList && t.isLead && <span className="text-[10px] bg-primary/20 text-primary-strong rounded px-1.5 py-0.5 font-medium">Booker</span>}
                {t.cabin && <span className="text-[10px] text-muted-foreground">{t.cabin}</span>}
              </div>
              <p className="font-medium mt-1 break-words">{t.dealName || t.tripTitle || t.destination || '—'}</p>
              {!t.dealName && t.yachtName && <p className="text-xs text-muted-foreground">{t.yachtName}</p>}
              {t.bookerName && t.bookerName !== guestName && (
                <p className="text-xs text-muted-foreground">Booked by {t.bookerName}</p>
              )}
              <div className="flex items-center gap-1 text-xs text-muted-foreground mt-1">
                <Calendar className="h-3 w-3" />
                {formatDateRange(t.startDate, t.endDate)}
              </div>
            </div>
            <div className="text-right shrink-0">
              {t.isWaitingList ? (
                <StatusBadge size="sm" tone={t.wlStatus === 'waiting' ? 'warning' : t.wlStatus === 'promoted' ? 'success' : 'neutral'}>
                  {t.wlStatus === 'waiting' ? 'Waiting' : t.wlStatus === 'promoted' ? 'Promoted' : 'Cancelled'}
                </StatusBadge>
              ) : (
                <BookingStatusBadge status={t.status} size="sm" />
              )}
              {!t.isWaitingList && (
                <p className="text-xs text-muted-foreground mt-1.5">{formatMoney(t.totalPrice, { currency: t.currency || 'USD' })}</p>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}
