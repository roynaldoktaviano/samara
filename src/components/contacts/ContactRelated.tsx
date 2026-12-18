'use client'

import { Briefcase, Calendar, Crown, MessageCircle, Ship, UserRound, Users } from 'lucide-react'
import { BookingStatusBadge } from '@/components/ui/status-badge'
import { formatDate, formatDateRange } from '@/lib/format'
import { nameInitials } from '@/components/leads/lead-ui'
import type { ContactRelated as RelatedData } from './types'

export type OpenContact = (target: { customerId?: string; leadId?: string }) => void

function PersonButton({ name, canOpen, onOpen, children, className = '' }: { name: string; canOpen: boolean; onOpen?: () => void; children?: React.ReactNode; className?: string }) {
  const clickable = canOpen && !!onOpen
  const C = clickable ? 'button' : 'div'
  return (
    <C {...(clickable && { type: 'button' as const, onClick: onOpen, title: `Open ${name}` })}
      className={`text-left min-w-0 ${clickable ? 'hover:bg-muted/40 transition-colors' : ''} ${className}`}>
      {children}
    </C>
  )
}

/**
 * Contact profile › Related: everyone this person travelled with (de-duplicated, most trips first),
 * then each trip's party — who got in touch for it (lead / agent), who booked it, who came, which cabin.
 */
export default function ContactRelated({ data, onOpenContact, onOpenBooking }: {
  data: RelatedData | null
  onOpenContact?: OpenContact
  onOpenBooking?: (bookingId: string) => void
}) {
  if (!data) return <p className="text-xs text-muted-foreground">Loading…</p>
  if (!data.trips.length) return <p className="text-sm text-muted-foreground">No trips yet — related contacts come from the people on the same bookings.</p>

  return (
    <div className="space-y-4 text-sm">
      <section className="rounded-xl border bg-card px-5 py-4 space-y-3">
        <p className="text-sm font-semibold flex items-center gap-2">
          <Users className="h-4 w-4 text-muted-foreground" /> Travel companions
          <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums">{data.people.length}</span>
        </p>
        {data.people.length === 0 ? <p className="text-xs text-muted-foreground">Travelled alone so far.</p> : (
          <div className="grid gap-2 sm:grid-cols-2">
            {data.people.map(p => (
              <PersonButton key={p.customerId} name={p.name} canOpen={p.canOpen} onOpen={() => onOpenContact?.({ customerId: p.customerId })}
                className="rounded-lg border p-3 flex items-start gap-3">
                <div className="h-9 w-9 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-semibold shrink-0" aria-hidden>{nameInitials(p.name)}</div>
                <div className="min-w-0 flex-1">
                  <p className="font-medium truncate">{p.name}</p>
                  <div className="flex flex-wrap gap-1 mt-1">
                    {p.bookedForMe > 0 && <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">Booked for them</span>}
                    {p.bookedByMe > 0 && <span className="rounded bg-info/10 px-1.5 py-0.5 text-[10px] font-medium text-info">In their party</span>}
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{p.tripsTogether} trip{p.tripsTogether === 1 ? '' : 's'} together · last {formatDate(p.lastTrip)}</span>
                  </div>
                  {(p.email || p.phone || p.nationality) && (
                    <p className="text-[11px] text-muted-foreground truncate mt-1">{[p.email, p.phone, p.nationality].filter(Boolean).join(' · ')}</p>
                  )}
                  {!p.canOpen && <p className="text-[11px] text-muted-foreground mt-0.5">Another rep&rsquo;s guest</p>}
                </div>
              </PersonButton>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <p className="text-sm font-semibold flex items-center gap-2 px-1"><Ship className="h-4 w-4 text-muted-foreground" /> Trips &amp; parties</p>
        {data.trips.map(t => (
          <div key={t.bookingId} className="rounded-xl border bg-card px-4 py-3 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {onOpenBooking ? (
                    <button type="button" onClick={() => onOpenBooking(t.bookingId)} title="Open booking"
                      className="font-semibold font-mono text-xs bg-muted px-1.5 py-0.5 rounded hover:bg-primary/15 hover:text-primary transition-colors">{t.bookingCode}</button>
                  ) : <span className="font-semibold font-mono text-xs bg-muted px-1.5 py-0.5 rounded">{t.bookingCode}</span>}
                  <span className={`text-[10px] rounded px-1.5 py-0.5 font-medium ${t.role === 'BOOKER' ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'}`}>
                    {t.role === 'BOOKER' ? 'This contact booked it' : 'Guest on this trip'}
                  </span>
                </div>
                <p className="font-medium mt-1 break-words">{t.name}</p>
                <p className="flex items-center gap-1 text-xs text-muted-foreground mt-0.5"><Calendar className="h-3 w-3" /> {formatDateRange(t.startDate, t.endDate)}</p>
              </div>
              <BookingStatusBadge status={t.status} size="sm" />
            </div>

            {/* Who got in touch → who booked → who came */}
            <div className="grid gap-2 sm:grid-cols-2 text-xs">
              <div className="rounded-lg bg-muted/40 px-3 py-2">
                <p className="text-muted-foreground flex items-center gap-1"><MessageCircle className="h-3 w-3" /> Contacted us</p>
                {t.contact ? (
                  <PersonButton name={t.contact.name} canOpen={t.contact.canOpen} onOpen={() => onOpenContact?.({ leadId: t.contact!.leadId })} className="block rounded mt-0.5">
                    <span className={`font-medium ${t.contact.canOpen && onOpenContact ? 'text-primary' : ''}`}>{t.contact.name}</span>
                    <span className="text-muted-foreground"> · lead{t.contact.ownerName ? `, owner ${t.contact.ownerName}` : ''}</span>
                  </PersonButton>
                ) : t.agent ? (
                  <p className="font-medium mt-0.5 flex items-center gap-1"><Briefcase className="h-3 w-3" /> {t.agent.name} <span className="font-normal text-muted-foreground">· agent</span></p>
                ) : (
                  <p className="mt-0.5 text-muted-foreground">No lead on record — booked directly{t.salesperson ? ` by ${t.salesperson}` : ''}</p>
                )}
                {t.contact && t.agent && <p className="text-muted-foreground mt-0.5">via agent {t.agent.name}</p>}
              </div>
              <div className="rounded-lg bg-muted/40 px-3 py-2">
                <p className="text-muted-foreground flex items-center gap-1"><Crown className="h-3 w-3" /> Booked by</p>
                <PersonButton name={t.booker.name} canOpen={t.booker.canOpen && !t.booker.isMe} onOpen={() => onOpenContact?.({ customerId: t.booker.customerId })} className="block rounded mt-0.5">
                  <span className={`font-medium ${t.booker.canOpen && !t.booker.isMe && onOpenContact ? 'text-primary' : ''}`}>{t.booker.name}</span>
                  {t.booker.isMe && <span className="text-muted-foreground"> (this contact)</span>}
                  {t.salesperson && <span className="text-muted-foreground"> · sales {t.salesperson}</span>}
                </PersonButton>
              </div>
            </div>

            <div>
              <p className="text-xs text-muted-foreground mb-1.5">Party ({t.party.length + t.unnamedCount})</p>
              <div className="flex flex-wrap gap-1.5">
                {t.party.map(p => (
                  <PersonButton key={p.customerId} name={p.name} canOpen={p.canOpen && !p.isMe} onOpen={() => onOpenContact?.({ customerId: p.customerId })}
                    className={`rounded-full border px-2.5 py-1 text-xs inline-flex items-center gap-1.5 ${p.isMe ? 'border-primary bg-primary/5' : ''}`}>
                    <UserRound className="h-3 w-3 text-muted-foreground" />
                    <span className="font-medium">{p.name}</span>
                    {p.isBooker && <span className="text-[10px] text-primary">booker</span>}
                    {p.isLeadGuest && !p.isBooker && <span className="text-[10px] text-primary">lead guest</span>}
                    {p.cabin && <span className="text-[10px] text-muted-foreground">{p.cabin}</span>}
                    {p.isMe && <span className="text-[10px] text-muted-foreground">this contact</span>}
                  </PersonButton>
                ))}
                {t.unnamedCount > 0 && (
                  <span className="rounded-full border border-dashed px-2.5 py-1 text-xs text-muted-foreground" title="Guest slots on this booking with no name yet — filled in from the guest form">
                    +{t.unnamedCount} guest{t.unnamedCount === 1 ? '' : 's'} not named yet
                  </span>
                )}
              </div>
            </div>
          </div>
        ))}
      </section>
    </div>
  )
}
