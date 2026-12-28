'use client'

import { useEffect, useState } from 'react'
import { BriefcaseBusiness, Globe, Instagram, Mail, Percent, Phone, UserRound, Users } from 'lucide-react'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDate, formatMoney } from '@/lib/format'
import { LEAD_STAGE_LABEL, LEAD_STAGE_COLOR, type LeadStage } from '@/lib/lead-pipeline'
import { DetailList, LinkedRow, RecordSection, Tile } from '@/components/shared/RecordPage'
import { AGENT_TYPE_LABEL, type AgentTypeValue } from '@/lib/agent-type'

interface AgentProfile {
  agent: {
    id: string; name: string; agentType: AgentTypeValue; isActive: boolean; country: string | null; email: string | null; whatsapp: string | null
    website: string | null; instagram: string | null
    commissionOpenTrip: number; commissionPrivateCharter: number; commissionB2B: number
    createdAt: string; bookings: number; salespersonName: string | null
    contacts: { id: string; name: string; jobTitle: string | null; email: string | null; whatsapp: string | null }[]
  }
  deals: {
    id: string; name: string; stage: LeadStage; createdAt: string; amount: number | null; currency: string | null; amountUsd: number | null
    ownerName: string | null; guest: string | null; enquiredBy: string | null
  }[]
  hiddenDeals: number
}

const CLOSED = new Set<LeadStage>(['CLOSED_WON', 'CLOSED_LOST'])
const pct = (n: number) => (n ? `${n}%` : null)

/** Agent profile in a side panel — opened from a contact or deal, so sales never leave the record. */
export default function AgentProfileSheet({ agentId, onClose, onOpenDeal }: {
  agentId: string | null
  onClose: () => void
  /** Opens a deal from the list (the panel closes first). */
  onOpenDeal?: (dealId: string) => void
}) {
  // Keyed by agent id: a result for another agent counts as still loading, so no reset in the effect.
  const [result, setResult] = useState<{ id: string; data: AgentProfile | null } | null>(null)

  useEffect(() => {
    if (!agentId) return
    let alive = true
    fetch(`/api/agents/${agentId}/profile`)
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(d => { if (alive) setResult({ id: agentId, data: d }) })
      .catch(() => { if (alive) setResult({ id: agentId, data: null }) })
    return () => { alive = false }
  }, [agentId])

  const current = result && result.id === agentId ? result : null
  const data = current?.data ?? null
  const error = !!current && !current.data

  const a = data?.agent
  const deals = data?.deals ?? []
  const open = deals.filter(d => !CLOSED.has(d.stage)).length
  const won = deals.filter(d => d.stage === 'CLOSED_WON')
  const wonUsd = won.reduce((s, d) => s + (d.amountUsd ?? 0), 0)
  const guests = new Set(deals.map(d => d.guest?.trim().toLowerCase()).filter(Boolean)).size

  return (
    <Sheet open={!!agentId} onOpenChange={v => { if (!v) onClose() }}>
      <SheetContent className="w-[95vw] sm:w-[34rem] sm:max-w-none p-0 flex flex-col overflow-hidden">
        <div className="border-b px-4 py-4 sm:px-6 pr-12">
          <SheetTitle className="flex items-center gap-2 text-lg">
            <BriefcaseBusiness className="h-5 w-5 text-info shrink-0" />
            <span className="truncate">{a?.name ?? 'Agent'}</span>
          </SheetTitle>
          <SheetDescription className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <span>Travel agent{a?.country ? ` · ${a.country}` : ''}</span>
            {a && <Badge variant={a.isActive ? 'secondary' : 'outline'} className="text-[10px]">{a.isActive ? 'Active' : 'Inactive'}</Badge>}
          </SheetDescription>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 space-y-5">
          {error ? (
            <p className="text-sm text-muted-foreground">Couldn&rsquo;t load this agent.</p>
          ) : !a ? (
            <div className="space-y-3">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Tile icon={BriefcaseBusiness} tone="info" label="Deals">{deals.length + data!.hiddenDeals}</Tile>
                <Tile icon={BriefcaseBusiness} tone="warning" label="Open">{open}</Tile>
                <Tile icon={BriefcaseBusiness} tone="success" label="Won">{won.length}</Tile>
                <Tile icon={Users} tone="gold" label="Guests">{guests}</Tile>
              </div>
              {wonUsd > 0 && (
                <p className="text-xs text-muted-foreground -mt-2">Won revenue <span className="font-semibold text-foreground">{formatMoney(wonUsd, { currency: 'USD' })}</span></p>
              )}

              <RecordSection title="Contact" icon={UserRound} tone="teal">
                <DetailList empty="No contact details yet" rows={[
                  [Phone, 'WhatsApp', a.whatsapp ? <a href={`tel:${a.whatsapp.replace(/[^\d+]/g, '')}`} className="hover:underline tabular-nums">{a.whatsapp}</a> : null],
                  [UserRound, 'Salesperson', a.salespersonName],
                  [Mail, 'Email', a.email ? <span className="select-all">{a.email}</span> : null, true],
                  [Globe, 'Website', a.website ? <a href={/^https?:\/\//.test(a.website) ? a.website : `https://${a.website}`} target="_blank" rel="noreferrer" className="text-info hover:underline">{a.website}</a> : null, true],
                  [Instagram, 'Instagram', a.instagram ? `@${a.instagram.replace(/^@/, '')}` : null],
                  [BriefcaseBusiness, 'Bookings', a.bookings || null],
                ]} />
              </RecordSection>

              <RecordSection title="Commission" icon={Percent} tone="gold">
                <DetailList empty="No commission set" rows={[
                  [BriefcaseBusiness, 'Agent Type', AGENT_TYPE_LABEL[a.agentType] ?? null],
                  [Percent, 'Open Trip', pct(a.commissionOpenTrip)],
                  [Percent, 'Private Charter', pct(a.commissionPrivateCharter)],
                  [Percent, 'B2B', pct(a.commissionB2B)],
                ]} />
              </RecordSection>

              {a.contacts.length > 0 && (
                <RecordSection title={`Agent contacts (${a.contacts.length})`} icon={Users} tone="mist">
                  <div className="space-y-2">
                    {a.contacts.map(c => (
                      <div key={c.id} className="rounded-lg border px-3 py-2 text-sm">
                        <p className="font-medium [overflow-wrap:anywhere]">{c.name}{c.jobTitle ? <span className="text-muted-foreground font-normal"> · {c.jobTitle}</span> : null}</p>
                        {(c.whatsapp || c.email) && (
                          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{[c.whatsapp, c.email].filter(Boolean).join(' · ')}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </RecordSection>
              )}

              <RecordSection title={`Deals through this agent (${deals.length + data!.hiddenDeals})`} icon={BriefcaseBusiness} tone="info">
                {deals.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {data!.hiddenDeals ? `${data!.hiddenDeals} deal${data!.hiddenDeals === 1 ? '' : 's'} handled by other reps.` : 'No deals yet.'}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {deals.map(d => (
                      <LinkedRow key={d.id} icon={Users} tone="gold" title={d.name}
                        meta={[
                          d.guest ? `for ${d.guest}` : null,
                          d.enquiredBy ? `asked by ${d.enquiredBy}` : null,
                          formatDate(d.createdAt),
                          d.ownerName,
                          d.amount ? formatMoney(d.amount, { currency: d.currency || 'USD' }) : null,
                        ].filter(Boolean).join(' · ')}
                        right={<span className={`shrink-0 text-[10px] rounded-full px-2 py-0.5 font-medium ${LEAD_STAGE_COLOR[d.stage]}`}>{LEAD_STAGE_LABEL[d.stage]}</span>}
                        cta={onOpenDeal ? 'Open' : undefined}
                        onClick={onOpenDeal ? () => { onClose(); onOpenDeal(d.id) } : undefined} />
                    ))}
                    {data!.hiddenDeals > 0 && (
                      <p className="text-[11px] text-muted-foreground">+ {data!.hiddenDeals} more handled by other reps or older.</p>
                    )}
                  </div>
                )}
              </RecordSection>
              <p className="text-[11px] text-muted-foreground">Agent since {formatDate(a.createdAt)}</p>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
