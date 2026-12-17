'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Mail, MessageCircle, MoreHorizontal, Phone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { LEAD_STAGES, LEAD_STAGE_LABEL, type LeadStage } from '@/lib/lead-pipeline'

type Channel = 'WHATSAPP' | 'EMAIL' | 'PHONE' | 'OTHER'
const CHANNELS: { value: Channel; label: string; icon: typeof Mail }[] = [
  { value: 'WHATSAPP', label: 'WhatsApp', icon: MessageCircle },
  { value: 'EMAIL', label: 'Email', icon: Mail },
  { value: 'PHONE', label: 'Phone call', icon: Phone },
  { value: 'OTHER', label: 'Other', icon: MoreHorizontal },
]

const KEEP = '__keep__'
// Where a chased deal usually goes next — marked "suggested" in the list, never picked for them
const NEXT_STAGE: Partial<Record<LeadStage, LeadStage>> = {
  NEW: 'INITIAL_MESSAGE_SENT',
  INITIAL_MESSAGE_SENT: 'FOLLOW_UP_1',
  ACTIVE_COMMUNICATION: 'FOLLOW_UP_1',
  FOLLOW_UP_1: 'FOLLOW_UP_2',
}

/**
 * Sales followed up outside the ERP (own WhatsApp, WA Business app, a call) — log it so the deal
 * stops showing "Follow-up due". POST /api/deals/[id]/follow-up counts it as a message we sent
 * but never moves the stage: sales pick "Move deal to …" here (or leave it), and the parent moves
 * it through its usual stage flow (Lost reason / Won payment / missing fields popups).
 * Give it key={dealId} so every deal starts with a fresh form.
 */
export default function LogFollowUpDialog({ dealId, dealName, stage, onClose, onLogged }: {
  dealId: string | null
  dealName?: string
  /** The deal's current stage — "Don't move" keeps it here */
  stage?: LeadStage
  onClose: () => void
  /** moveTo = the stage sales picked, null = stay */
  onLogged: (moveTo: LeadStage | null) => void
}) {
  const [channel, setChannel] = useState<Channel>('WHATSAPP')
  const [moveTo, setMoveTo] = useState<LeadStage | typeof KEEP>(KEEP)
  const suggested = stage ? NEXT_STAGE[stage] : undefined
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)

  async function save() {
    if (!dealId) return
    setSaving(true)
    try {
      const res = await fetch(`/api/deals/${dealId}/follow-up`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, note }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to log follow-up'); return }
      toast.success('Follow-up logged')
      onLogged(moveTo === KEEP ? null : moveTo)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={!!dealId} onOpenChange={v => { if (!v && !saving) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Log follow-up</DialogTitle>
          <DialogDescription>
            Followed up outside the ERP{dealName ? <> for <span className="font-medium text-foreground">{dealName}</span></> : null}? It counts as your last message,
            so the deal stops showing Follow-up due.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <p className="text-sm font-medium">How did you follow up?</p>
            <div role="radiogroup" aria-label="Follow-up channel" className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {CHANNELS.map(c => (
                <button key={c.value} type="button" role="radio" aria-checked={channel === c.value} onClick={() => setChannel(c.value)}
                  className={cn('flex flex-col items-center justify-center gap-1 rounded-md border px-2 py-2.5 text-xs font-medium transition-colors',
                    channel === c.value ? 'border-primary/50 bg-primary/10 text-primary-strong' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground')}>
                  <c.icon className="h-4 w-4" />
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="follow-up-note" className="text-sm font-medium">Note <span className="font-normal text-muted-foreground">(optional)</span></label>
            <Textarea id="follow-up-note" value={note} onChange={e => setNote(e.target.value)} maxLength={1000} rows={3}
              placeholder="e.g. Sent the Komodo itinerary and asked about dates" />
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Move deal to</p>
            <Select value={moveTo} onValueChange={v => setMoveTo(v as LeadStage | typeof KEEP)}>
              <SelectTrigger aria-label="Move deal to" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={KEEP}>Don&rsquo;t move{stage ? ` — stay in ${LEAD_STAGE_LABEL[stage]}` : ''}</SelectItem>
                {LEAD_STAGES.filter(s => s !== stage).map(s => (
                  <SelectItem key={s} value={s}>
                    {LEAD_STAGE_LABEL[s]}{s === suggested && <span className="ml-1.5 text-xs text-muted-foreground">suggested</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {suggested && moveTo === KEEP && (
              <button type="button" onClick={() => setMoveTo(suggested)}
                className="text-xs text-primary-strong hover:underline underline-offset-2">
                Move to {LEAD_STAGE_LABEL[suggested]} instead
              </button>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} loading={saving}>{moveTo === KEEP ? 'Log follow-up' : `Log & move to ${LEAD_STAGE_LABEL[moveTo]}`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
