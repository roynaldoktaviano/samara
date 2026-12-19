'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { AlertTriangle, BriefcaseBusiness, ChevronRight, History, Loader2, Lock, Plus, UserPlus, UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { WON_CURRENCY_OPTIONS } from '@/components/leads/WonPaymentDialog'
import DealRequirementsDialog, { missingFrom, type DealRequirementValues, type PendingRequirements } from '@/components/leads/DealRequirementsDialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { LEAD_FORM_EMPTY, ProfileFields, QualificationFields, TRIP_TYPE_OPTIONS, toLeadFormState, type LeadFormState } from '@/components/leads/LeadEditSheet'
import {
  DEAL_PAYMENT_STATUS_LABEL, LEAD_LOST_REASONS, LEAD_LOST_REASON_LABEL, LEAD_STAGES, LEAD_STAGE_COLOR, LEAD_STAGE_LABEL, WON_PAYMENT_STATUSES,
  type DealPaymentStatus, type LeadLostReason, type LeadStage,
} from '@/lib/lead-pipeline'
import { chatRole, roleMatches } from '@/lib/role-utils'
import NewDealDialog from '@/components/leads/NewDealDialog'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'

/** One of the lead's deals as GET /api/leads/[id] lists them (`deals`). */
interface LeadDeal {
  id: string; name: string; brand: WhatsappBrand; stage: LeadStage; stageUpdatedAt: string | null; createdAt: string
  amount: number | null; currency: string | null; lostReason: LeadLostReason | null; qualifiedLeadAt: string | null
  owner: { id: string; name: string | null } | null; booking: { id: string; bookingCode: string } | null
  guestName: string | null
}
const isClosedStage = (s: LeadStage | null | undefined) => s === 'CLOSED_WON' || s === 'CLOSED_LOST'

// Lead panel open/closed beside a chat thread — remembered per browser, shared by the
// WhatsApp and Instagram/Messenger threads (new key so it starts open for everyone).
export const CHAT_LEAD_PANEL_KEY = 'chat-lead-panel-open'

/**
 * The chat's Lead, editable in place beside a WA / Instagram / Messenger thread — pipeline
 * stage up top, the full Lead form below, saved with one button. No sheet to open: the rep
 * keeps the conversation and the lead side by side while they talk.
 *
 * A chat with no Lead yet gets one via POST /api/{whatsapp|instagram}/conversations/[id]/lead
 * (email: /api/email-inbox/conversations/[id]/lead — an email thread's Lead is matched by address).
 * A lead with no open deal (an Instagram / Messenger DM, or a WhatsApp lead whose last deal is
 * closed — src/lib/deal-chat.ts) gets "Create deal": the deal is built from the lead's fields below and
 * its name is formatted from them (src/lib/deal-name.ts), never typed.
 * Auto stage moves (src/lib/lead-stage-auto.ts) are picked up on the 'chat-changed' event
 * without overwriting unsaved edits in the form.
 */
export default function ChatLeadSection({ channel, conversationId, leadId, assignedToId, onChanged }: {
  channel: 'whatsapp' | 'instagram' | 'email'
  conversationId: string
  leadId: string | null | undefined
  assignedToId: string | null | undefined
  // The thread re-reads itself (chat name follows the Lead, stage badge, list preview…).
  onChanged: () => void
}) {
  const { data: session } = useSession()
  const role = (session?.user as { role?: string } | undefined)?.role
  // SALES may only edit Leads they own, which follow the chat holder — so only their own chats.
  const canEdit = !!session?.user && (role !== 'SALES' || assignedToId === session.user.id)
  const isAdmin = roleMatches(chatRole(role), ['ADMIN'])
  const confirm = useConfirm()

  const [stage, setStage] = useState<LeadStage | null>(null)
  // Formatted deal name ("PC/Samara I/Private Charter 3D2N Komodo/Guest") + whether an open deal exists.
  const [dealName, setDealName] = useState<string | null>(null)
  const [hasDeals, setHasDeals] = useState(false)
  const [hasOpenDeal, setHasOpenDeal] = useState(true)
  // All of this person's deals — the Won / Lost ones are shown as history, never as the live deal.
  const [deals, setDeals] = useState<LeadDeal[]>([])
  const [leadName, setLeadName] = useState('')
  // 'next' = new trip after a closed deal; 'another' = another guest's deal next to an open one (agent)
  const [newDealOpen, setNewDealOpen] = useState<false | 'next' | 'another'>(false)
  // The open deal picked when the contact has several (an agent's guests) — null = the newest open one
  const [pickedDealId, setPickedDealId] = useState<string | null>(null)
  const pickedRef = useRef<string | null>(null)
  pickedRef.current = pickedDealId
  const [creatingDeal, setCreatingDeal] = useState(false)
  // The deal shown (open, else newest — may be Won / Lost) and its "Qualified lead" tick (Deal.qualifiedLeadAt)
  const [dealId, setDealId] = useState<string | null>(null)
  const [qualifiedAt, setQualifiedAt] = useState<string | null>(null)
  const [qualBusy, setQualBusy] = useState(false)
  const [form, setForm] = useState<LeadFormState>(LEAD_FORM_EMPTY)
  const [saved, setSaved] = useState<LeadFormState>(LEAD_FORM_EMPTY)
  const [loading, setLoading] = useState(false)
  // The lead exists but this user can't open it (SALES, someone else's lead).
  const [noAccess, setNoAccess] = useState(false)
  const [saving, setSaving] = useState(false)
  const [creating, setCreating] = useState(false)
  const [stageBusy, setStageBusy] = useState(false)
  // Lost opens a dialog: a reason plus a required Yes / No on "Qualified lead" before the move goes through.
  const [lostPending, setLostPending] = useState(false)
  const [lostReason, setLostReason] = useState<LeadLostReason | ''>('')
  const [lostNote, setLostNote] = useState('')
  const [lostQualified, setLostQualified] = useState<'yes' | 'no' | ''>('')
  // Won needs the payment status first (parity C3 — Won = deposit received).
  const [wonPending, setWonPending] = useState(false)
  // A stage move waiting on missing deal fields — asked for in one popup, then resent with them.
  const [req, setReq] = useState<PendingRequirements<null> | null>(null)
  const [wonPayment, setWonPayment] = useState<DealPaymentStatus | ''>('')
  const [wonAmount, setWonAmount] = useState('')
  const [wonCurrency, setWonCurrency] = useState('USD')

  const dirty = JSON.stringify(form) !== JSON.stringify(saved)
  const closedStage = stage === 'CLOSED_WON' || stage === 'CLOSED_LOST'
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const sectionRef = useRef<HTMLElement>(null)

  const load = useCallback(async (initial: boolean, force = false) => {
    if (!leadId) return
    if (initial) setLoading(true)
    try {
      const res = await fetch(`/api/leads/${leadId}${pickedRef.current ? `?deal=${encodeURIComponent(pickedRef.current)}` : ''}`)
      if (!res.ok) { if (initial) setNoAccess(res.status === 404 || res.status === 403); return }
      setNoAccess(false)
      const data = await res.json()
      setStage(data.stage ?? null)
      setDealName(data.dealName ?? null)
      setHasDeals(Array.isArray(data.deals) && data.deals.length > 0)
      setDeals(Array.isArray(data.deals) ? data.deals : [])
      setLeadName(data.name ?? '')
      setHasOpenDeal(!!data.hasOpenDeal)
      setDealId(data.dealId ?? null)
      setQualifiedAt(data.dealQualifiedAt ?? null)
      const next = toLeadFormState(data)
      setSaved(next)
      // Never wipe what the rep is typing — a background refresh only fills a clean form.
      if (initial || force || !dirtyRef.current) setForm(next)
    } catch { /* offline — keep what's shown */ } finally {
      if (initial) setLoading(false)
    }
  }, [leadId])

  useEffect(() => {
    setLostPending(false)
    setWonPending(false)
    pickedRef.current = null
    setPickedDealId(null)
    if (!leadId) { setStage(null); setDealId(null); setQualifiedAt(null); setForm(LEAD_FORM_EMPTY); setSaved(LEAD_FORM_EMPTY); return }
    load(true)
  }, [leadId, load])

  // Stage moves on its own as messages go back and forth — keep it current.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => { clearTimeout(timer); timer = setTimeout(() => load(false), 800) }
    window.addEventListener('chat-changed', refresh)
    return () => { clearTimeout(timer); window.removeEventListener('chat-changed', refresh) }
  }, [load])

  async function createLead() {
    setCreating(true)
    try {
      const base = channel === 'email' ? '/api/email-inbox' : `/api/${channel}`
      const res = await fetch(`${base}/conversations/${conversationId}/lead`, { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.leadId) { toast.error(body?.error ?? 'Could not create a lead for this chat'); return }
      toast.success('Lead created')
      onChanged()
    } finally {
      setCreating(false)
    }
  }

  async function save(quiet = false): Promise<boolean> {
    if (!leadId || !form.firstName.trim()) return false
    setSaving(true)
    try {
      const res = await fetch(`/api/leads/${leadId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...form, ...(pickedDealId && { dealId: pickedDealId }) }) })
      if (!res.ok) { const b = await res.json().catch(() => ({})); toast.error(b?.error ?? 'Failed to save lead'); return false }
      setSaved(form)
      if (!quiet) toast.success('Lead saved')
      onChanged()
      load(false, true)
      return true
    } finally {
      setSaving(false)
    }
  }

  // The deal is built from the form, which after a closed deal still holds that trip's details —
  // so the rep confirms what the new deal will get before it is made.
  async function confirmCreateDeal() {
    if (!leadId) return
    const destinations: { id: string; name: string }[] = form.destinationId
      ? await fetch('/api/destinations').then(r => (r.ok ? r.json() : [])).catch(() => [])
      : []
    const fmt = (d: string) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
    const dates = [fmt(form.travelStartDate), fmt(form.travelEndDate)].filter(Boolean).join(' – ')
    const rows: [string, string][] = [
      ['Trip type', TRIP_TYPE_OPTIONS.find(t => t.value === form.tripType)?.label ?? ''],
      ['Yacht', form.productInterest],
      ['Destination', destinations.find(d => d.id === form.destinationId)?.name ?? ''],
      ['Travel dates', dates],
      ['Guests', form.guestCount],
      ...(form.tripAmount ? [['Trip amount', `${form.tripAmountCurrency || 'USD'} ${form.tripAmount}`] as [string, string]] : []),
    ]
    const ok = await confirm({
      title: hasDeals ? 'Create another deal?' : 'Create deal?',
      description: (
        <span className="block space-y-3">
          <span className="block">Check that these are the details of <b>this</b> enquiry. The new deal and its name are made from them.</span>
          <span className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1 rounded-md border bg-muted/40 p-3 text-xs">
            {rows.map(([k, v]) => (
              <span key={k} className="contents">
                <span className="text-muted-foreground">{k}</span>
                <span className={v ? 'font-medium text-foreground' : 'text-destructive'}>{v || 'Not set'}</span>
              </span>
            ))}
          </span>
          {hasDeals && (
            <span className="block rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs text-foreground">
              These details may still be from the previous deal. If this is a different trip, choose <b>Check again</b> and update them first.
            </span>
          )}
        </span>
      ),
      confirmLabel: hasDeals ? 'Yes, create another deal' : 'Yes, create deal',
      cancelLabel: 'Check again',
    })
    if (ok) await createDeal()
  }

  // Unsaved edits go in first, so the deal is made from what the rep sees.
  async function createDeal() {
    if (!leadId) return
    if (dirty && !(await save(true))) return
    setCreatingDeal(true)
    try {
      const res = await fetch(`/api/leads/${leadId}/deal`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, conversationId }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body?.error ?? 'Could not create a deal'); return }
      toast.success(body.created ? 'Deal created' : 'This lead already has an open deal')
      await load(false, true)
      onChanged()
    } finally {
      setCreatingDeal(false)
    }
  }

  // Won or Lost, a lead like this is what we want more of — sent to Google (QL) and Meta (QualifiedLead).
  async function setQualified(qualified: boolean, quiet = false): Promise<boolean> {
    if (!leadId || !dealId) return false
    setQualBusy(true)
    try {
      const res = await fetch(`/api/leads/${leadId}/qualified`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dealId, qualified }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body?.error ?? 'Failed to update qualified lead'); return false }
      setQualifiedAt(body.qualifiedLeadAt ?? null)
      if (!quiet) toast.success(qualified ? 'Marked as qualified lead' : 'Marked as not qualified')
      return true
    } finally {
      setQualBusy(false)
    }
  }

  // Lost dialog: stage first, then the Yes / No (the qualified route accepts closed deals too).
  async function confirmLost() {
    if (!lostReason || !lostQualified) return
    const moved = await moveStage('CLOSED_LOST', { lostReason, lostNote })
    if (moved) await setQualified(lostQualified === 'yes', true)
  }

  async function moveStage(target: LeadStage, extra?: { lostReason: LeadLostReason; lostNote: string } | DealRequirementValues): Promise<boolean> {
    if (!leadId) return false
    setStageBusy(true)
    try {
      const res = await fetch(`/api/leads/${leadId}/stage`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: target, ...extra, ...(pickedDealId && { dealId: pickedDealId }) }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        // Missing trip type / channel / booking type / payment → ask for them right here
        const missing = missingFrom(body)
        if (res.status === 400 && missing.length && target !== 'CLOSED_LOST') {
          setReq({ target: null, stage: target, missing, given: (extra ?? {}) as DealRequirementValues })
          return false
        }
        toast.error(body?.error ?? 'Failed to move stage')
        return false
      }
      setReq(null)
      setStage(target)
      setLostPending(false)
      setWonPending(false)
      toast.success(`Moved to ${LEAD_STAGE_LABEL[target]}`)
      onChanged()
      // A deal just Won / Lost leaves the live slot for the history list (back to the newest open deal)
      if (isClosedStage(target)) { pickedRef.current = null; setPickedDealId(null); void load(false, true) }
      return true
    } finally {
      setStageBusy(false)
    }
  }

  function onPickStage(v: string) {
    const target = v as LeadStage
    if (target === stage) return
    if (target === 'CLOSED_LOST') {
      setWonPending(false); setLostReason(''); setLostNote('')
      setLostQualified(qualifiedAt ? 'yes' : '')
      setLostPending(true)
      return
    }
    if (target === 'CLOSED_WON') {
      setLostPending(false); setWonPayment('')
      setWonAmount(Number(form.tripAmount) > 0 ? form.tripAmount : '')
      setWonCurrency((WON_CURRENCY_OPTIONS as readonly string[]).includes(form.tripAmountCurrency) ? form.tripAmountCurrency : 'USD')
      setWonPending(true)
      return
    }
    setLostPending(false)
    setWonPending(false)
    moveStage(target)
  }

  const closedDeals = deals.filter(d => isClosedStage(d.stage))
  const openDeals = deals.filter(d => !isClosedStage(d.stage))

  async function pickDeal(id: string) {
    if (id === dealId) return
    if (dirty && !(await confirm({ title: 'Discard unsaved changes?', description: 'Switching deal reloads the form.', confirmLabel: 'Discard', cancelLabel: 'Keep editing' }))) return
    pickedRef.current = id
    setPickedDealId(id)
    setLostPending(false); setWonPending(false)
    void load(false, true)
  }
  const historyOnly = hasDeals && !hasOpenDeal

  if (!leadId) {
    return (
      <section className="space-y-2">
        <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"><UserRound className="h-3 w-3" /> Lead</h3>
        <p className="text-xs text-muted-foreground">{channel === 'email' ? 'No Lead with this email address yet.' : 'This chat isn\u2019t linked to a Lead yet.'}</p>
        {canEdit && (
          <Button size="sm" variant="outline" className="h-8 w-full text-xs" onClick={createLead} loading={creating}>
            {!creating && <UserPlus className="h-3.5 w-3.5" />} Create lead
          </Button>
        )}
      </section>
    )
  }

  if (noAccess) {
    return <p className="text-xs text-muted-foreground">This {channel === 'email' ? 'email' : 'chat'}&apos;s lead belongs to another sales rep.</p>
  }

  if (loading) {
    return <div className="flex flex-col items-center gap-2 pt-8 text-xs text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading lead…</div>
  }

  return (
    <section ref={sectionRef} className="space-y-4">
      {hasOpenDeal && openDeals.length > 1 ? (
        // An agent with several guests: one open deal each — pick which one this panel works on
        <div className="space-y-1.5">
          <Label htmlFor={`deal-pick-${conversationId}`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Open deals ({openDeals.length})</Label>
          <Select value={dealId ?? undefined} onValueChange={v => void pickDeal(v)}>
            <SelectTrigger id={`deal-pick-${conversationId}`} className="h-auto min-h-9 w-full text-left text-xs font-medium text-primary whitespace-normal">
              <SelectValue placeholder="Select deal" />
            </SelectTrigger>
            <SelectContent>
              {openDeals.map(d => (
                <SelectItem key={d.id} value={d.id} className="text-xs whitespace-normal">
                  {d.name} <span className="text-muted-foreground">· {LEAD_STAGE_LABEL[d.stage]}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-[11px] text-muted-foreground">Chat messages don&apos;t move these deals by themselves — move each guest&apos;s deal here.</p>
        </div>
      ) : hasOpenDeal && dealName && (
        <p className="flex items-start gap-1.5 text-xs font-medium text-primary break-words">
          <BriefcaseBusiness className="mt-0.5 h-3.5 w-3.5 shrink-0" />{dealName}
        </p>
      )}
      {hasOpenDeal && hasDeals && canEdit && (
        <Button size="sm" variant="outline" className="h-7 w-full text-xs" onClick={() => setNewDealOpen('another')} disabled={saving}
          title="An agent asking for another client? Give that guest a deal of their own.">
          <Plus className="h-3.5 w-3.5" /> Deal for another guest
        </Button>
      )}
      {historyOnly && (
        <div className="rounded-md border border-dashed p-2.5 space-y-2">
          <p className="text-xs font-medium">No open deal{leadName ? ` for ${leadName}` : ''}</p>
          <p className="text-[11px] text-muted-foreground">
            The earlier deal is closed and kept below as history. A new trip for this guest? Start a new deal.
          </p>
          {canEdit && (
            <Button size="sm" variant="brand" className="h-8 w-full text-xs" onClick={() => setNewDealOpen('next')} disabled={saving}>
              <Plus className="h-3.5 w-3.5" /> New deal
            </Button>
          )}
        </div>
      )}
      {!hasOpenDeal && !hasDeals && (
        <div className="rounded-md border border-dashed p-2.5 space-y-2">
          <p className="text-[11px] text-muted-foreground">
            {hasDeals ? 'No open deal — the earlier one is closed.' : channel === 'whatsapp' ? 'No deal yet.' : `No deal yet — ${channel === 'email' ? 'an email' : 'this chat'} doesn\u2019t open one by itself.`}{' '}
            Fill in trip type, yacht, dates and pax below, then create the deal. Its name is made from them.
          </p>
          {canEdit && (
            <Button size="sm" variant="brand" className="h-8 w-full text-xs" onClick={confirmCreateDeal} loading={creatingDeal} disabled={saving || !form.firstName.trim()}>
              {!creatingDeal && <BriefcaseBusiness className="h-3.5 w-3.5" />} {hasDeals ? 'Create another deal' : 'Create deal'}
            </Button>
          )}
        </div>
      )}
      {hasOpenDeal && hasDeals && (
      <div className="space-y-1.5">
        <Label htmlFor={`stage-${conversationId}`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Pipeline Stage</Label>
        <Select value={lostPending ? 'CLOSED_LOST' : wonPending ? 'CLOSED_WON' : stage ?? undefined} onValueChange={onPickStage} disabled={!canEdit || stageBusy || (closedStage && !isAdmin)}>
          <SelectTrigger id={`stage-${conversationId}`} className="h-9 w-full text-xs">
            {stageBusy ? <span className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Moving…</span> : <SelectValue placeholder="Select stage" />}
          </SelectTrigger>
          <SelectContent>
            {LEAD_STAGES.map(s => (
              <SelectItem key={s} value={s} className="text-xs">
                <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${LEAD_STAGE_COLOR[s]}`}>{LEAD_STAGE_LABEL[s]}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {wonPending && (
          <div className="rounded-md border border-success/30 bg-success/5 p-2.5 space-y-2">
            <Select value={wonPayment || undefined} onValueChange={v => setWonPayment(v as DealPaymentStatus)}>
              <SelectTrigger aria-label="Payment status" className="h-8 w-full text-xs"><SelectValue placeholder="Payment status (Won = deposit received)" /></SelectTrigger>
              <SelectContent>
                {WON_PAYMENT_STATUSES.map(s => <SelectItem key={s} value={s} className="text-xs">{DEAL_PAYMENT_STATUS_LABEL[s]}</SelectItem>)}
              </SelectContent>
            </Select>
            <div className="flex items-center gap-2">
              <Input type="number" min={0} inputMode="decimal" aria-label="Deal amount" placeholder="Deal amount *" className="h-8 min-w-0 text-xs"
                value={wonAmount} onChange={e => setWonAmount(e.target.value)} />
              <Select value={wonCurrency} onValueChange={setWonCurrency}>
                <SelectTrigger aria-label="Currency" className="h-8 w-20 shrink-0 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {WON_CURRENCY_OPTIONS.map(c => <SelectItem key={c} value={c} className="text-xs">{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="h-7 flex-1 text-xs" onClick={() => setWonPending(false)} disabled={stageBusy}>Cancel</Button>
              <Button size="sm" className="h-7 flex-1 text-xs" disabled={!wonPayment || !(Number(wonAmount) > 0)} loading={stageBusy}
                onClick={() => wonPayment && Number(wonAmount) > 0 && moveStage('CLOSED_WON', { paymentStatus: wonPayment, amount: Number(wonAmount), currency: wonCurrency })}>Mark Won</Button>
            </div>
          </div>
        )}
        {/* The deal moves on through the chat without a trip type (lead-stage-auto.ts) — so ask for it here. */}
        {!closedStage && !saved.tripType && (
          <div role="alert" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs text-foreground">
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warning" />
            <div className="space-y-1">
              <p><b className="font-semibold">Trip type not set.</b> Fill in Private Charter or Open Trip for this deal.</p>
              {canEdit && (
                <button type="button" className="font-medium text-primary underline-offset-2 hover:underline"
                  onClick={() => {
                    const el = sectionRef.current?.querySelector<HTMLElement>('#lead-trip-type')
                    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                    el?.focus()
                  }}>Set trip type</button>
              )}
            </div>
          </div>
        )}
        {closedStage && !lostPending && (
          <p className="text-[11px] text-muted-foreground">{LEAD_STAGE_LABEL[stage!]} deals are read-only{isAdmin ? ' — as admin you can still reopen it.' : '. A new enquiry opens a new deal.'}</p>
        )}
        <Dialog open={lostPending} onOpenChange={v => { if (!v && !stageBusy) setLostPending(false) }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Mark as Lost{dealName ? ` — ${dealName}` : ''}</DialogTitle>
              <DialogDescription>Lost deals become read-only. Tell us why, and whether it was still a lead we want.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Lost reason <span className="text-destructive">*</span></Label>
                <Select value={lostReason || undefined} onValueChange={v => setLostReason(v as LeadLostReason)}>
                  <SelectTrigger aria-label="Lost reason" className="h-9 w-full text-sm"><SelectValue placeholder="Why was it lost?" /></SelectTrigger>
                  <SelectContent>
                    {LEAD_LOST_REASONS.map(r => <SelectItem key={r} value={r}>{LEAD_LOST_REASON_LABEL[r]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`lost-note-${conversationId}`} className="text-xs">Note</Label>
                <Textarea id={`lost-note-${conversationId}`} value={lostNote} onChange={e => setLostNote(e.target.value)} rows={3} placeholder="Optional" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Qualified lead? <span className="text-destructive">*</span></Label>
                <p className="text-[11px] text-muted-foreground">The kind of lead we want, even though it ended Lost. Yes is sent to Google &amp; Meta Ads.</p>
                <QualifiedRadio id={`lost-ql-${conversationId}`} value={lostQualified} onChange={setLostQualified} disabled={stageBusy} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setLostPending(false)} disabled={stageBusy}>Cancel</Button>
              <Button variant="destructive" disabled={!lostReason || !lostQualified} loading={stageBusy || qualBusy} onClick={confirmLost}>Mark Lost</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {dealId && (
          <div className="rounded-md border px-2.5 py-2 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-medium">
              Qualified lead {stage === 'CLOSED_LOST' && <span className="text-destructive">*</span>}
              {qualBusy && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            </div>
            <QualifiedRadio id={`ql-${conversationId}`} disabled={!canEdit || qualBusy}
              value={qualifiedAt ? 'yes' : stage === 'CLOSED_LOST' ? 'no' : ''}
              onChange={v => setQualified(v === 'yes')} />
            <p className="text-[11px] text-muted-foreground">
              {qualifiedAt
                ? `Marked ${new Date(qualifiedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} — sent to Google & Meta Ads as a lead we want more of.`
                : 'The kind of lead we want, even if it ends Lost — Yes is sent to Google & Meta Ads.'}
            </p>
          </div>
        )}
      </div>
      )}

      {closedDeals.length > 0 && (
        <DealHistory deals={closedDeals} canEdit={canEdit} isAdmin={isAdmin} defaultOpen={historyOnly}
          onChanged={() => { void load(false); onChanged() }} leadId={leadId} />
      )}

      {/* fieldset: a SALES rep looking at someone else's chat sees the lead read-only. */}
      <fieldset disabled={!canEdit} className="space-y-5 min-w-0">
        <ProfileFields form={form} setForm={setForm} narrow />
        {/* With only closed deals, the trip fields would still show the closed trip — a new trip goes through "New deal". */}
        {historyOnly
          ? <p className="text-[11px] text-muted-foreground border-t pt-3">Trip details belong to a deal — use <b>New deal</b> above for this guest&apos;s next trip.</p>
          : <QualificationFields form={form} setForm={setForm} narrow stage={lostPending ? 'CLOSED_LOST' : stage} />}
      </fieldset>

      {canEdit && dirty && (
        <div className="sticky bottom-0 -mx-4 px-4 py-2.5 border-t bg-card flex gap-2">
          <Button size="sm" variant="outline" className="h-8 flex-1 text-xs" onClick={() => setForm(saved)} disabled={saving}>Discard</Button>
          <Button size="sm" variant="brand" className="h-8 flex-1 text-xs" onClick={() => save()} loading={saving} disabled={!form.firstName.trim()}>Save lead</Button>
        </div>
      )}

      {leadId && newDealOpen && (
        <NewDealDialog open leadId={leadId} contactName={leadName || form.firstName} anotherGuest={newDealOpen === 'another'}
          chat={{ channel, conversationId }}
          onClose={() => setNewDealOpen(false)}
          onCreated={id => { setNewDealOpen(false); pickedRef.current = id; setPickedDealId(id); void load(false, true); onChanged() }} />
      )}

      <DealRequirementsDialog
        open={!!req}
        dealName={dealName ?? undefined}
        stage={req?.stage ?? null}
        missing={req?.missing ?? []}
        amount={Number(form.tripAmount) > 0 ? Number(form.tripAmount) : null}
        currency={form.tripAmountCurrency}
        brand={deals.find(d => d.id === (pickedDealId ?? dealId))?.brand}
        busy={stageBusy}
        onCancel={() => setReq(null)}
        onConfirm={v => { if (req) void moveStage(req.stage, { ...req.given, ...v }) }}
      />
    </section>
  )
}

// ── Deal history ──────────────────────────────────────────────────────────────

const OPEN_STAGE_LIST = LEAD_STAGES.filter(s => !isClosedStage(s))
const fmtDay = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')

/** The person's Won / Lost deals — read-only history; each opens to its Qualified lead tick and (admin) Reopen. */
function DealHistory({ deals, leadId, canEdit, isAdmin, defaultOpen, onChanged }: {
  deals: LeadDeal[]; leadId: string; canEdit: boolean; isAdmin: boolean; defaultOpen: boolean; onChanged: () => void
}) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const confirm = useConfirm()

  async function setQualified(d: LeadDeal, qualified: boolean) {
    setBusy(d.id)
    try {
      const res = await fetch(`/api/leads/${leadId}/qualified`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dealId: d.id, qualified }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body?.error ?? 'Failed to update qualified lead'); return }
      toast.success(qualified ? 'Marked as qualified lead' : 'Marked as not qualified')
      onChanged()
    } finally { setBusy(null) }
  }

  async function reopen(d: LeadDeal, stage: LeadStage) {
    const ok = await confirm({
      title: 'Reopen this deal?',
      description: `${d.name} moves from ${LEAD_STAGE_LABEL[d.stage]} back to ${LEAD_STAGE_LABEL[stage]} and becomes the live deal again.`,
      confirmLabel: 'Reopen',
    })
    if (!ok) return
    setBusy(d.id)
    try {
      const res = await fetch(`/api/deals/${d.id}/stage`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body?.error ?? 'Failed to reopen the deal'); return }
      toast.success(`Reopened — ${LEAD_STAGE_LABEL[stage]}`)
      onChanged()
    } finally { setBusy(null) }
  }

  return (
    <details open={defaultOpen} className="group/hist rounded-md border">
      <summary className="flex cursor-pointer select-none items-center gap-1.5 px-2.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        <History className="h-3 w-3" /> Deal history ({deals.length})
        <ChevronRight className="ml-auto h-3.5 w-3.5 transition-transform group-open/hist:rotate-90" />
      </summary>
      <ul className="divide-y border-t">
        {deals.map(d => {
          const expanded = openId === d.id
          return (
            <li key={d.id} className="text-xs">
              <button type="button" onClick={() => setOpenId(expanded ? null : d.id)} aria-expanded={expanded}
                className="flex w-full items-start gap-2 px-2.5 py-2 text-left hover:bg-muted/40">
                <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${LEAD_STAGE_COLOR[d.stage]}`}>{d.stage === 'CLOSED_WON' ? 'Won' : 'Lost'}</span>
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-medium leading-snug">{d.name}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {d.stage === 'CLOSED_WON' ? 'Won' : 'Lost'} {fmtDay(d.stageUpdatedAt)}{d.amount ? ` · ${d.currency ?? 'USD'} ${d.amount.toLocaleString()}` : ''}
                  </span>
                </span>
                <ChevronRight className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`} />
              </button>
              {expanded && (
                <div className="space-y-2 px-2.5 pb-2.5">
                  <dl className="grid grid-cols-[6.5rem_1fr] gap-x-2 gap-y-0.5 text-[11px]">
                    <dt className="text-muted-foreground">Brand</dt><dd>{WHATSAPP_BRAND_LABELS[d.brand] ?? d.brand}</dd>
                    <dt className="text-muted-foreground">Opened</dt><dd>{fmtDay(d.createdAt)}</dd>
                    {d.owner?.name && <><dt className="text-muted-foreground">Owner</dt><dd>{d.owner.name}</dd></>}
                    {d.booking && <><dt className="text-muted-foreground">Booking</dt><dd className="font-mono">{d.booking.bookingCode}</dd></>}
                    {d.lostReason && <><dt className="text-muted-foreground">Lost reason</dt><dd>{LEAD_LOST_REASON_LABEL[d.lostReason]}</dd></>}
                  </dl>
                  <div className="space-y-1">
                    <p className="flex items-center gap-1.5 text-[11px] font-medium">
                      Qualified lead {busy === d.id && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
                    </p>
                    <QualifiedRadio id={`hist-ql-${d.id}`} disabled={!canEdit || busy === d.id}
                      value={d.qualifiedLeadAt ? 'yes' : d.stage === 'CLOSED_LOST' ? 'no' : ''}
                      onChange={v => setQualified(d, v === 'yes')} />
                  </div>
                  {isAdmin ? (
                    <Select value="" onValueChange={v => reopen(d, v as LeadStage)} disabled={busy === d.id}>
                      <SelectTrigger aria-label="Reopen deal" className="h-8 w-full text-xs"><SelectValue placeholder="Reopen to stage… (admin)" /></SelectTrigger>
                      <SelectContent>
                        {OPEN_STAGE_LIST.map(s => <SelectItem key={s} value={s} className="text-xs">{LEAD_STAGE_LABEL[s]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className="flex items-center gap-1 text-[11px] text-muted-foreground"><Lock className="h-3 w-3" /> Closed — read-only.</p>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </details>
  )
}

// Yes / No for "Qualified lead" — no default, so the rep has to pick one.
function QualifiedRadio({ id, value, onChange, disabled }: {
  id: string
  value: 'yes' | 'no' | ''
  onChange: (v: 'yes' | 'no') => void
  disabled?: boolean
}) {
  return (
    <RadioGroup value={value} onValueChange={v => onChange(v as 'yes' | 'no')} disabled={disabled} className="flex gap-2">
      {(['yes', 'no'] as const).map(v => (
        <label key={v} htmlFor={`${id}-${v}`}
          className="flex flex-1 items-center gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5 has-disabled:cursor-default">
          <RadioGroupItem id={`${id}-${v}`} value={v} />
          {v === 'yes' ? 'Yes' : 'No'}
        </label>
      ))}
    </RadioGroup>
  )
}
