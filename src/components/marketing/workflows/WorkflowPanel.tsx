'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, ArrowDown, ArrowUp, Copy, Eye, EyeOff, Loader2, Search, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { SearchableSelect } from '@/components/ui/searchable-select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { LEAD_LOST_REASONS, LEAD_LOST_REASON_LABEL, LEAD_STAGES, LEAD_STAGE_LABEL } from '@/lib/lead-pipeline'
import {
  IF_CHECKS, IF_CHECK_LABEL, STEP_INFO, STEP_TYPES, TRIGGER_CHANNELS, TRIGGER_INFO, TRIGGER_TYPES, TRIP_TYPE_LABELS,
  type IfCheck, type StepType, type TriggerType, type WaitUnit, type WorkflowSettings, type WorkflowStep, type WorkflowTrigger,
} from '@/lib/workflow-def'
import { STEP_ICON, STEP_TINT, TRIGGER_ICON, type WorkflowOptions } from './shared'

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label htmlFor={htmlFor}>{label}</Label>{children}{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</div>
}

/** The right-hand column: pick an action, or fill in the selected trigger / step. */
export function Panel({ title, subtitle, problem, onClose, footer, children }: {
  title: string; subtitle?: string; problem?: string | null; onClose: () => void; footer?: React.ReactNode; children: React.ReactNode
}) {
  return (
    <aside className="absolute inset-0 z-10 flex flex-col border-l bg-card md:static md:w-[380px] md:shrink-0">
      <div className="flex items-start gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1"><h2 className="text-sm font-semibold">{title}</h2>{subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}</div>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Close panel" onClick={onClose}><X className="h-4 w-4" /></Button>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {problem && <p className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs font-medium text-warning"><AlertCircle className="h-4 w-4 shrink-0" />{problem}</p>}
        {children}
      </div>
      {footer && <div className="flex items-center gap-1 border-t px-3 py-2">{footer}</div>}
    </aside>
  )
}

// ─── pick an action ─────────────────────────────────────────────────────────

export function ActionPicker({ onPick, onClose, middle }: { onPick: (t: StepType) => void; onClose: () => void; middle: boolean }) {
  const [q, setQ] = useState('')
  const hits = STEP_TYPES.filter(t => `${STEP_INFO[t].label} ${STEP_INFO[t].description}`.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <Panel title="Add a step" subtitle="What should happen here?" onClose={onClose}>
      <div className="relative"><Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search steps" aria-label="Search steps" className="pl-9" /></div>
      {(['Communication', 'Contact', 'Flow'] as const).map(g => {
        const list = hits.filter(t => STEP_INFO[t].group === g)
        return list.length > 0 && (
          <div key={g} className="space-y-1.5">
            <p className="text-xs font-semibold text-muted-foreground">{g}</p>
            {list.map(t => {
              const Icon = STEP_ICON[t]
              return (
                <button key={t} type="button" onClick={() => onPick(t)} className="flex w-full items-center gap-3 rounded-lg border p-2.5 text-left transition-colors hover:border-primary/50 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-md', STEP_TINT[t])}><Icon className="h-4 w-4" /></span>
                  <span className="min-w-0"><span className="block text-sm font-medium">{STEP_INFO[t].label}</span><span className="block text-xs text-muted-foreground">{STEP_INFO[t].description}{t === 'IF' && middle ? '. The steps below move into No' : ''}</span></span>
                </button>
              )
            })}
          </div>
        )
      })}
      {!hits.length && <p className="py-6 text-center text-sm text-muted-foreground">No step matches “{q}”.</p>}
    </Panel>
  )
}

// ─── trigger ────────────────────────────────────────────────────────────────

export function TriggerPanel({ trigger: t, problem, brands, brandLabel, onChange, onClose }: {
  trigger: WorkflowTrigger | null; problem?: string | null; brands: readonly string[]; brandLabel: (b: string) => string; onChange: (t: WorkflowTrigger) => void; onClose: () => void
}) {
  const filters = t ? TRIGGER_INFO[t.type].filters : []
  const set = (patch: Partial<WorkflowTrigger>) => t && onChange({ ...t, ...patch })
  const pick = (type: TriggerType) => { if (type !== t?.type) onChange({ type, ...((type === 'BEFORE_TRIP' || type === 'AFTER_TRIP') && { days: type === 'BEFORE_TRIP' ? 7 : 3 }) }) }
  return (
    <Panel title="Trigger" subtitle="Who enters this workflow, and when" problem={t ? problem : null} onClose={onClose}>
      <div className="space-y-1.5" role="radiogroup" aria-label="Trigger">
        {TRIGGER_TYPES.map(type => {
          const Icon = TRIGGER_ICON[type], on = t?.type === type
          return (
            <button key={type} type="button" role="radio" aria-checked={on} onClick={() => pick(type)} className={cn('flex w-full items-center gap-3 rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', on ? 'border-primary bg-primary/10' : 'hover:border-primary/50 hover:bg-muted/50')}>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary/15 text-primary-strong"><Icon className="h-4 w-4" /></span>
              <span className="min-w-0"><span className="block text-sm font-medium">{TRIGGER_INFO[type].label}</span><span className="block text-xs text-muted-foreground">{TRIGGER_INFO[type].description}</span></span>
            </button>
          )
        })}
      </div>
      {t && filters.includes('stage') && (
        <Field label="Stage" htmlFor="wf-stage">
          <NativeSelect id="wf-stage" value={t.stage ?? ''} onChange={e => set({ stage: e.target.value || undefined, lostReason: undefined })}>
            <option value="">Pick a stage</option>{LEAD_STAGES.map(s => <option key={s} value={s}>{LEAD_STAGE_LABEL[s]}</option>)}
          </NativeSelect>
        </Field>
      )}
      {t?.stage === 'CLOSED_LOST' && (
        <Field label="Lost reason" htmlFor="wf-lost">
          <NativeSelect id="wf-lost" value={t.lostReason ?? ''} onChange={e => set({ lostReason: e.target.value || undefined })}>
            <option value="">Any reason</option>{LEAD_LOST_REASONS.map(r => <option key={r} value={r}>{LEAD_LOST_REASON_LABEL[r]}</option>)}
          </NativeSelect>
        </Field>
      )}
      {t && filters.includes('days') && (
        <Field label={t.type === 'BEFORE_TRIP' ? 'Days before departure' : 'Days after return'} htmlFor="wf-days" hint="Runs from 09:00 WITA on that day. 0 = the day itself.">
          <NumberInput id="wf-days" min={0} max={365} value={t.days} onChange={days => set({ days })} />
        </Field>
      )}
      {t && filters.includes('brand') && brands.length > 1 && (
        <Field label="Brand" htmlFor="wf-brand">
          <NativeSelect id="wf-brand" value={t.brand ?? ''} onChange={e => set({ brand: e.target.value || undefined })}><option value="">All brands</option>{brands.map(b => <option key={b} value={b}>{brandLabel(b)}</option>)}</NativeSelect>
        </Field>
      )}
      {t && filters.includes('tripType') && (
        <Field label="Trip type" htmlFor="wf-trip">
          <NativeSelect id="wf-trip" value={t.tripType ?? ''} onChange={e => set({ tripType: e.target.value || undefined })}><option value="">Any trip type</option>{Object.entries(TRIP_TYPE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</NativeSelect>
        </Field>
      )}
      {t && filters.includes('channel') && (
        <Field label="Came in through" htmlFor="wf-channel">
          <NativeSelect id="wf-channel" value={t.channel ?? ''} onChange={e => set({ channel: e.target.value || undefined })}><option value="">Any channel</option>{Object.entries(TRIGGER_CHANNELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</NativeSelect>
        </Field>
      )}
      <p className="text-xs text-muted-foreground">Only what happens after you publish counts. People from before are never added.{t?.type === 'DEAL_CREATED' || t?.type === 'DEAL_STAGE' ? ' Agent deals are left out.' : ''}</p>
    </Panel>
  )
}

/** Whole numbers; may be emptied while typing (= not filled in yet). */
function NumberInput({ value, onChange, ...p }: { id: string; min: number; max: number; value?: number; onChange: (n: number | undefined) => void; className?: string; 'aria-label'?: string }) {
  return <Input type="number" inputMode="numeric" step={1} {...p} value={value ?? ''} onChange={e => {
    const n = parseInt(e.target.value, 10)
    onChange(Number.isFinite(n) ? Math.min(p.max, Math.max(p.min, n)) : undefined)
  }} />
}
function Duration({ id, step, onChange }: { id: string; step: WorkflowStep; onChange: (p: Partial<WorkflowStep>) => void }) {
  return (
    <div className="flex gap-2">
      <NumberInput id={id} min={1} max={1000} value={step.amount} onChange={amount => onChange({ amount })} className="w-24" />
      <NativeSelect aria-label="Unit" value={step.unit ?? 'days'} onChange={e => onChange({ unit: e.target.value as WaitUnit })} className="flex-1"><option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option></NativeSelect>
    </div>
  )
}

// ─── one step ───────────────────────────────────────────────────────────────

const MERGE_HINT = <>You can use <code className="rounded bg-muted px-1">{'{{first_name}}'}</code> and <code className="rounded bg-muted px-1">{'{{full_name}}'}</code>.</>

export function StepPanel({ step: s, problem, options, settings, onChange, onMove, onDuplicate, onDelete, onClose }: {
  step: WorkflowStep; problem?: string | null; options: WorkflowOptions | null; settings: WorkflowSettings; onChange: (p: Partial<WorkflowStep>) => void
  onMove: (by: -1 | 1) => void; onDuplicate: () => void; onDelete: () => void; onClose: () => void
}) {
  const who = (
    <Field label={s.type === 'TASK' ? 'Give it to' : 'Notify'} htmlFor="wf-who" hint={!s.assignTo || s.assignTo === 'OWNER' ? 'Skipped when the contact has no sales owner yet.' : undefined}>
      <NativeSelect id="wf-who" value={s.assignTo ?? 'OWNER'} onChange={e => onChange({ assignTo: e.target.value })}>
        <option value="OWNER">The contact’s sales owner</option>{options?.users.map(u => <option key={u.id} value={u.id}>{u.name ?? 'No name'}</option>)}
      </NativeSelect>
    </Field>
  )
  return (
    <Panel title={STEP_INFO[s.type].label} subtitle={STEP_INFO[s.type].description} problem={problem} onClose={onClose} footer={<>
      {s.type !== 'IF' && <>
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Move up" title="Move up" onClick={() => onMove(-1)}><ArrowUp className="h-4 w-4" /></Button>
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Move down" title="Move down" onClick={() => onMove(1)}><ArrowDown className="h-4 w-4" /></Button>
        {s.type !== 'END' && <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Duplicate" title="Duplicate" onClick={onDuplicate}><Copy className="h-4 w-4" /></Button>}
      </>}
      <Button variant="ghost" size="sm" className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={onDelete}><Trash2 className="mr-1.5 h-4 w-4" />Delete step</Button>
    </>}>
      {s.type === 'EMAIL' && <EmailFields step={s} options={options} onChange={onChange} />}

      {s.type === 'WAIT' && <>
        <Field label="Wait for" htmlFor="wf-wait"><Duration id="wf-wait" step={s} onChange={onChange} /></Field>
        <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
          <div><Label htmlFor="wf-until">Continue early when they reply</Label><p className="mt-1 text-xs text-muted-foreground">Add an If / Else “Did the contact reply?” right after. Needs “Stop when they reply” off in Settings, or they leave the workflow instead.</p></div>
          <Switch id="wf-until" checked={!!s.untilReply} onCheckedChange={untilReply => onChange({ untilReply })} />
        </div>
      </>}

      {s.type === 'IF' && <>
        <Field label="Question" htmlFor="wf-check">
          <NativeSelect id="wf-check" value={s.check ?? ''} onChange={e => onChange({ check: e.target.value as IfCheck, value: undefined })}>{IF_CHECKS.map(c => <option key={c} value={c}>{IF_CHECK_LABEL[c]}</option>)}</NativeSelect>
        </Field>
        {s.check === 'DEAL_STAGE' && <Field label="Stage" htmlFor="wf-value"><NativeSelect id="wf-value" value={s.value ?? ''} onChange={e => onChange({ value: e.target.value || undefined })}><option value="">Pick a stage</option>{LEAD_STAGES.map(x => <option key={x} value={x}>{LEAD_STAGE_LABEL[x]}</option>)}</NativeSelect></Field>}
        {s.check === 'TRIP_TYPE' && <Field label="Trip type" htmlFor="wf-value"><NativeSelect id="wf-value" value={s.value ?? ''} onChange={e => onChange({ value: e.target.value || undefined })}><option value="">Pick a trip type</option>{Object.entries(TRIP_TYPE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</NativeSelect></Field>}
        {((s.check === 'REPLIED' && settings.stopOnReply) || (s.check === 'BOOKED' && settings.stopOnBooking)) && (
          <p className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs font-medium text-warning">Nobody will reach the Yes path: “{s.check === 'REPLIED' ? 'Stop when they reply' : 'Stop when they book'}” is on in Settings, so they leave the workflow before this question.</p>
        )}
        <p className="text-xs text-muted-foreground">Checked the moment someone gets here, so put a Wait before it.{s.check?.startsWith('OPENED') ? ' Some mail apps open every email by themselves and others hide it. A click is more reliable.' : ''}</p>
      </>}

      {s.type === 'TASK' && <>
        {who}
        <Field label="Task" htmlFor="wf-title" hint={MERGE_HINT}><Input id="wf-title" maxLength={200} value={s.title ?? ''} onChange={e => onChange({ title: e.target.value })} placeholder="Call {{full_name}}" /></Field>
        <Field label="Details" htmlFor="wf-body"><Textarea id="wf-body" rows={4} maxLength={2000} value={s.body ?? ''} onChange={e => onChange({ body: e.target.value })} /></Field>
        <Field label="Due after" htmlFor="wf-due"><Duration id="wf-due" step={s} onChange={onChange} /></Field>
      </>}

      {s.type === 'NOTIFY' && <>
        {who}
        <Field label="Title" htmlFor="wf-title" hint={MERGE_HINT}><Input id="wf-title" maxLength={200} value={s.title ?? ''} onChange={e => onChange({ title: e.target.value })} placeholder="{{full_name}} asked for the guide" /></Field>
        <Field label="Message" htmlFor="wf-body"><Textarea id="wf-body" rows={3} maxLength={1000} value={s.body ?? ''} onChange={e => onChange({ body: e.target.value })} /></Field>
      </>}

      {s.type === 'NOTE' && <Field label="Note" htmlFor="wf-body" hint={<>{MERGE_HINT} Skipped when the contact has no deal.</>}><Textarea id="wf-body" rows={5} maxLength={2000} value={s.body ?? ''} onChange={e => onChange({ body: e.target.value })} /></Field>}

      {s.type === 'LEAD_QUALITY' && (
        <Field label="Quality" htmlFor="wf-quality" hint="Replaces what sales set by hand. Skipped when the contact isn’t a lead yet.">
          <NativeSelect id="wf-quality" value={s.quality ?? ''} onChange={e => onChange({ quality: e.target.value })}><option value="HOT">Hot</option><option value="WARM">Warm</option><option value="COLD">Cold</option></NativeSelect>
        </Field>
      )}

      {s.type === 'UNSUBSCRIBE' && <p className="text-sm text-muted-foreground">The contact goes on the unsubscribe list: no campaigns, automations or workflow emails any more. Sales can still write to them.</p>}
      {s.type === 'END' && <p className="text-sm text-muted-foreground">People who get here have finished the workflow.</p>}
    </Panel>
  )
}

function EmailFields({ step: s, options, onChange }: { step: WorkflowStep; options: WorkflowOptions | null; onChange: (p: Partial<WorkflowStep>) => void }) {
  const [preview, setPreview] = useState(false)
  const [html, setHtml] = useState<{ id: string; html: string } | null>(null)
  useEffect(() => {
    if (!preview || !s.templateId) return
    let live = true
    const id = s.templateId
    fetch(`/api/marketing/templates/${id}`).then(r => r.ok ? r.json() : null).then(t => { if (live) setHtml({ id, html: t?.bodyHtml ?? '<p>This template could not be loaded.</p>' }) }).catch(() => { if (live) setHtml({ id, html: '<p>This template could not be loaded.</p>' }) })
    return () => { live = false }
  }, [preview, s.templateId])
  return (
    <>
      <Field label="Email template" hint={options && !options.templates.length ? 'No templates yet. Make one in Marketing › Email Templates first.' : 'Design and text come from Marketing › Email Templates.'}>
        <SearchableSelect aria-label="Email template" value={s.templateId ?? ''} onChange={templateId => onChange({ templateId })} options={(options?.templates ?? []).map(t => ({ value: t.id, label: t.name }))} placeholder="Choose a template" searchPlaceholder="Search templates" />
      </Field>
      {s.templateId && <Button variant="outline" size="sm" onClick={() => setPreview(v => !v)}>{preview ? <EyeOff className="mr-1.5 h-4 w-4" /> : <Eye className="mr-1.5 h-4 w-4" />}{preview ? 'Hide preview' : 'Preview'}</Button>}
      {preview && s.templateId && (html?.id === s.templateId
        ? <iframe title="Email preview" sandbox="" srcDoc={html.html} className="h-96 w-full rounded-lg border bg-white" />
        : <div className="grid h-32 place-items-center rounded-lg border"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>)}
      <Field label="Subject" htmlFor="wf-subject" hint={MERGE_HINT}><Input id="wf-subject" maxLength={300} value={s.subject ?? ''} onChange={e => onChange({ subject: e.target.value })} placeholder="What they see in their inbox" /></Field>
      {!!options?.senders.length && (
        <Field label="Sender" htmlFor="wf-sender">
          <NativeSelect id="wf-sender" value={options.senders.some(x => x.fromEmail === s.fromEmail) ? s.fromEmail : ''} onChange={e => { const x = options.senders.find(o => o.fromEmail === e.target.value); if (x) onChange({ fromEmail: x.fromEmail, fromName: x.fromName }) }}>
            <option value="">Saved senders</option>{options.senders.map(x => <option key={x.fromEmail} value={x.fromEmail}>{x.fromName ? `${x.fromName} (${x.fromEmail})` : x.fromEmail}</option>)}
          </NativeSelect>
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="From name" htmlFor="wf-from-name"><Input id="wf-from-name" maxLength={120} value={s.fromName ?? ''} onChange={e => onChange({ fromName: e.target.value })} /></Field>
        <Field label="From email" htmlFor="wf-from-email"><Input id="wf-from-email" type="email" maxLength={200} value={s.fromEmail ?? ''} onChange={e => onChange({ fromEmail: e.target.value })} /></Field>
      </div>
      <p className="text-xs text-muted-foreground">Replies land in Chat › Email.</p>
      <Field label="Type of email" htmlFor="wf-kind" hint={s.emailKind === 'SERVICE' ? 'For messages about their own enquiry or trip, not promotions. Skipped only for people who unsubscribed.' : 'Skipped for people who did not agree to marketing emails, or unsubscribed.'}>
        <NativeSelect id="wf-kind" value={s.emailKind ?? 'MARKETING'} onChange={e => onChange({ emailKind: e.target.value as 'MARKETING' | 'SERVICE' })}><option value="MARKETING">Marketing</option><option value="SERVICE">About their enquiry or trip</option></NativeSelect>
      </Field>
    </>
  )
}
