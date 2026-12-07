'use client'

import { useEffect, useRef, useState } from 'react'
import { BriefcaseBusiness } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDate } from '@/lib/format'
import { LEAD_STAGE_LABEL, type LeadStage } from '@/lib/lead-pipeline'

interface Candidate {
  id: string; name: string; stage: LeadStage; tripType: string | null; travelStartDate: string | null; guestCount: number | null
  owner: { id: string; name: string | null } | null; strong: boolean; reasons: string[]
}

export const NO_DEAL = 'none'

// Booking wizard: which Sales Pipeline deal this booking belongs to, when the booked guest isn't
// the person who enquired (agent's guest, repeat guest under a new name). Candidates come from
// GET /api/deals/candidates (same agent / guest email or WhatsApp + trip type, date, pax). The
// single strong match is preselected; nothing shows when there's no candidate (the server then
// still auto-links only a single strong match). `value`: '' = auto, NO_DEAL, or a deal id.
export default function BookingDealPicker({ agentId, customerIds, tripType, startDate, guestCount, value, onChange }: {
  agentId: string | null
  customerIds: string[]
  tripType: string
  startDate: string | null
  guestCount: number
  value: string
  onChange: (v: string) => void
}) {
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const touched = useRef(false)
  const valueRef = useRef(value)
  useEffect(() => { valueRef.current = value }, [value])
  const key = [agentId ?? '', customerIds.join(','), tripType, startDate ?? '', guestCount].join('|')

  useEffect(() => {
    if (!agentId && customerIds.length === 0) {
      setCandidates([])
      if (valueRef.current) { touched.current = false; onChange('') }
      return
    }
    const ctrl = new AbortController()
    const qs = new URLSearchParams({ tripType, guestCount: String(guestCount) })
    if (agentId) qs.set('agentId', agentId)
    if (customerIds.length) qs.set('customerIds', customerIds.join(','))
    if (startDate) qs.set('startDate', startDate)
    fetch(`/api/deals/candidates?${qs}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : { candidates: [], autoId: null })
      .then((d: { candidates: Candidate[]; autoId: string | null }) => {
        const list = d.candidates ?? []
        setCandidates(list)
        // Agent / guests / dates changed: a pick that no longer fits goes back to the auto choice
        const v = valueRef.current
        const stale = !!v && v !== NO_DEAL && !list.some(c => c.id === v)
        if (!touched.current || stale) { touched.current = false; onChange(d.autoId ?? '') }
      })
      .catch(() => {})
    return () => ctrl.abort()
  }, [key])

  if (candidates.length === 0) return null

  return (
    <div className="rounded-xl border p-3 space-y-2">
      <p className="flex items-center gap-1.5 font-semibold text-sm"><BriefcaseBusiness className="h-4 w-4" /> Sales Pipeline deal</p>
      <p className="text-xs text-muted-foreground">Open enquiries from this agent / guest. The picked deal moves with this booking (Booking Confirmation → Invoice → Won).</p>
      <Select value={value} onValueChange={v => { touched.current = true; onChange(v) }}>
        <SelectTrigger className="w-full"><SelectValue placeholder="Pick the deal" /></SelectTrigger>
        <SelectContent>
          {candidates.map(c => (
            <SelectItem key={c.id} value={c.id}>
              {c.name} · {LEAD_STAGE_LABEL[c.stage]}
              {c.travelStartDate ? ` · ${formatDate(c.travelStartDate)}` : ''}{c.guestCount ? ` · ${c.guestCount} pax` : ''}
              {c.owner?.name ? ` · ${c.owner.name}` : ''}
            </SelectItem>
          ))}
          <SelectItem value={NO_DEAL}>Don&apos;t link a deal</SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}
