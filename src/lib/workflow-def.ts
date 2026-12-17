// Marketing › Workflows — what a workflow is made of. Shared by the builder UI, the API and the
// engine (src/lib/workflow-engine.ts), so no server imports here.
//
// A workflow = one trigger + a tree of steps. An IF step is always the last of its list: whatever
// follows lives in its yes / no branch (branches don't join again).
import { LEAD_LOST_REASONS, LEAD_LOST_REASON_LABEL, LEAD_STAGES, LEAD_STAGE_LABEL } from '@/lib/lead-pipeline'

// ─── trigger ────────────────────────────────────────────────────────────────

export const TRIGGER_TYPES = ['LEAD_MAGNET', 'SUBSCRIBED', 'DEAL_CREATED', 'DEAL_STAGE', 'BEFORE_TRIP', 'AFTER_TRIP'] as const
export type TriggerType = typeof TRIGGER_TYPES[number]
export interface WorkflowTrigger {
  type: TriggerType
  brand?: string
  tripType?: string
  channel?: string
  stage?: string
  lostReason?: string
  days?: number
}
export const TRIGGER_INFO: Record<TriggerType, { label: string; description: string; filters: ('brand' | 'tripType' | 'channel' | 'stage' | 'days')[] }> = {
  LEAD_MAGNET: { label: 'Lead magnet requested', description: 'Someone asked for a PDF guide and the PDF email was sent', filters: ['brand'] },
  SUBSCRIBED: { label: 'Newsletter sign-up', description: 'A new subscriber from a newsletter form', filters: ['brand'] },
  DEAL_CREATED: { label: 'New enquiry', description: 'A new deal opened from a form, chat, email or by hand', filters: ['brand', 'tripType', 'channel'] },
  DEAL_STAGE: { label: 'Deal moves to a stage', description: 'For example Lost with reason “Price too high”, or Won', filters: ['stage', 'brand', 'tripType'] },
  BEFORE_TRIP: { label: 'Before a trip', description: 'A number of days before the guest departs', filters: ['days', 'tripType'] },
  AFTER_TRIP: { label: 'After a trip', description: 'A number of days after the guest returns', filters: ['days', 'tripType'] },
}
export const TRIGGER_CHANNELS = { WEBSITE_FORM: 'Website form', META_FORM: 'Meta lead form', WHATSAPP: 'WhatsApp', INSTAGRAM: 'Instagram', MESSENGER: 'Messenger', EMAIL: 'Email', MANUAL: 'Typed in by staff' } as const
export const TRIP_TYPE_LABELS = { PRIVATE_CHARTER: 'Private Charter', OPEN_TRIP: 'Open Trip' } as const

// ─── steps ──────────────────────────────────────────────────────────────────

export const STEP_TYPES = ['EMAIL', 'WAIT', 'IF', 'TASK', 'NOTIFY', 'NOTE', 'LEAD_QUALITY', 'UNSUBSCRIBE', 'END'] as const
export type StepType = typeof STEP_TYPES[number]
export type WaitUnit = 'minutes' | 'hours' | 'days'
export const IF_CHECKS = ['REPLIED', 'OPENED_LAST', 'CLICKED_LAST', 'OPENED_ANY', 'CLICKED_ANY', 'BOOKED', 'IS_LEAD', 'DEAL_STAGE', 'TRIP_TYPE'] as const
export type IfCheck = typeof IF_CHECKS[number]
export const IF_CHECK_LABEL: Record<IfCheck, string> = {
  REPLIED: 'Did the contact reply?',
  OPENED_LAST: 'Opened the last email?',
  CLICKED_LAST: 'Clicked a link in the last email?',
  OPENED_ANY: 'Opened any email of this workflow?',
  CLICKED_ANY: 'Clicked any link of this workflow?',
  BOOKED: 'Made a booking since joining?',
  IS_LEAD: 'Is already a lead?',
  DEAL_STAGE: 'Deal is in stage…',
  TRIP_TYPE: 'Trip type is…',
}

export interface WorkflowStep {
  id: string
  type: StepType
  // EMAIL
  templateId?: string
  subject?: string
  fromEmail?: string
  fromName?: string
  /** MARKETING = only people who agreed to marketing mail; SERVICE = about their own enquiry / booking */
  emailKind?: 'MARKETING' | 'SERVICE'
  // WAIT
  amount?: number
  unit?: WaitUnit
  untilReply?: boolean
  // IF
  check?: IfCheck
  value?: string
  yes?: WorkflowStep[]
  no?: WorkflowStep[]
  // TASK / NOTIFY / NOTE: title = task title or notice title, body = details
  title?: string
  body?: string
  /** 'OWNER' = the sales owner of the deal / lead, else a user id */
  assignTo?: string
  // LEAD_QUALITY
  quality?: string
}
export const STEP_INFO: Record<StepType, { label: string; description: string; group: 'Communication' | 'Contact' | 'Flow' }> = {
  EMAIL: { label: 'Send email', description: 'One of your Email Templates', group: 'Communication' },
  NOTIFY: { label: 'Notify a teammate', description: 'Bell and phone push in the ERP', group: 'Communication' },
  TASK: { label: 'Add task', description: 'On My Works, with a due time', group: 'Contact' },
  NOTE: { label: 'Add note', description: 'On the deal’s timeline', group: 'Contact' },
  LEAD_QUALITY: { label: 'Set lead quality', description: 'Hot, Warm or Cold', group: 'Contact' },
  UNSUBSCRIBE: { label: 'Unsubscribe contact', description: 'No more marketing emails to them', group: 'Contact' },
  WAIT: { label: 'Wait', description: 'A set time, or until they reply', group: 'Flow' },
  IF: { label: 'If / Else', description: 'Split into a Yes and a No path', group: 'Flow' },
  END: { label: 'End workflow', description: 'Stop here', group: 'Flow' },
}

export interface WorkflowSettings { allowReentry: boolean; stopOnReply: boolean; stopOnEnquiry: boolean; stopOnBooking: boolean }
export const DEFAULT_SETTINGS: WorkflowSettings = { allowReentry: false, stopOnReply: true, stopOnEnquiry: true, stopOnBooking: true }

export const MAX_STEPS = 100

export const newStepId = () => `s_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
export function createStep(type: StepType): WorkflowStep {
  const id = newStepId()
  switch (type) {
    case 'EMAIL': return { id, type, emailKind: 'MARKETING' }
    case 'WAIT': return { id, type, amount: 2, unit: 'days', untilReply: false }
    case 'IF': return { id, type, check: 'REPLIED', yes: [], no: [] }
    case 'TASK': return { id, type, assignTo: 'OWNER', amount: 1, unit: 'days' }
    case 'NOTIFY': return { id, type, assignTo: 'OWNER' }
    case 'LEAD_QUALITY': return { id, type, quality: 'WARM' }
    default: return { id, type }
  }
}

// ─── tree helpers (immutable) ───────────────────────────────────────────────

/** Where a step goes: position `index` of the top list (parentId null) or of an IF step's branch. */
export interface StepPosition { parentId: string | null; branch?: 'yes' | 'no'; index: number }

export function walkSteps(steps: WorkflowStep[], fn: (s: WorkflowStep) => void) {
  for (const s of steps) { fn(s); if (s.type === 'IF') { walkSteps(s.yes ?? [], fn); walkSteps(s.no ?? [], fn) } }
}
export function findStep(steps: WorkflowStep[], id: string): WorkflowStep | null {
  let hit: WorkflowStep | null = null
  walkSteps(steps, s => { if (s.id === id) hit = s })
  return hit
}
export function countSteps(steps: WorkflowStep[]): number { let n = 0; walkSteps(steps, () => { n++ }); return n }

/** Id of the step after `id` in the same list; null = that path ends there. */
export function nextStepId(steps: WorkflowStep[], id: string): string | null {
  const i = steps.findIndex(s => s.id === id)
  if (i >= 0) return steps[i + 1]?.id ?? null
  for (const s of steps) {
    if (s.type !== 'IF') continue
    for (const b of [s.yes ?? [], s.no ?? []]) if (findStep(b, id)) return nextStepId(b, id)
  }
  return null
}

export function updateStep(steps: WorkflowStep[], id: string, patch: Partial<WorkflowStep>): WorkflowStep[] {
  return steps.map(s => s.id === id ? { ...s, ...patch }
    : s.type === 'IF' ? { ...s, yes: updateStep(s.yes ?? [], id, patch), no: updateStep(s.no ?? [], id, patch) } : s)
}
export function removeStep(steps: WorkflowStep[], id: string): WorkflowStep[] {
  return steps.filter(s => s.id !== id).map(s => s.type === 'IF' ? { ...s, yes: removeStep(s.yes ?? [], id), no: removeStep(s.no ?? [], id) } : s)
}
export function insertStep(steps: WorkflowStep[], pos: StepPosition, step: WorkflowStep): WorkflowStep[] {
  if (pos.parentId === null) {
    const before = steps.slice(0, pos.index), after = steps.slice(pos.index)
    // An IF placed in the middle takes the rest of the path into its No branch ("didn't reply → carry on")
    return step.type === 'IF' ? [...before, { ...step, no: [...(step.no ?? []), ...after] }] : [...before, step, ...after]
  }
  return steps.map(s => {
    if (s.type !== 'IF') return s
    if (s.id === pos.parentId) return { ...s, [pos.branch!]: insertStep(s[pos.branch!] ?? [], { parentId: null, index: pos.index }, step) }
    return { ...s, yes: insertStep(s.yes ?? [], pos, step), no: insertStep(s.no ?? [], pos, step) }
  })
}

/** Swaps a step with its neighbour in the same list; a no-op at the ends and past an IF (always last). */
export function moveStep(steps: WorkflowStep[], id: string, by: -1 | 1): WorkflowStep[] {
  const i = steps.findIndex(s => s.id === id)
  if (i < 0) return steps.map(s => s.type === 'IF' ? { ...s, yes: moveStep(s.yes ?? [], id, by), no: moveStep(s.no ?? [], id, by) } : s)
  const j = i + by
  if (j < 0 || j >= steps.length || steps[i].type === 'IF' || steps[j].type === 'IF') return steps
  const out = [...steps]
  ;[out[i], out[j]] = [out[j], out[i]]
  return out
}
/** The same step again, right below (an IF isn't copied: it must stay last). */
export function duplicateStep(steps: WorkflowStep[], id: string): WorkflowStep[] {
  return steps.flatMap(s => s.id === id && s.type !== 'IF' ? [s, { ...s, id: newStepId() }]
    : [s.type === 'IF' ? { ...s, yes: duplicateStep(s.yes ?? [], id), no: duplicateStep(s.no ?? [], id) } : s])
}

// ─── reading stored / posted JSON ───────────────────────────────────────────

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const str = (v: unknown, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list as readonly unknown[]).includes(v) ? v as T : undefined
const int = (v: unknown, min: number, max: number) => { const n = Number(v); return v !== '' && v != null && Number.isInteger(n) && n >= min && n <= max ? n : undefined }

export function readTrigger(v: unknown): WorkflowTrigger | null {
  const o = obj(v)
  const type = oneOf(o.type, TRIGGER_TYPES)
  if (!type) return null
  const f = TRIGGER_INFO[type].filters
  return {
    type,
    ...(f.includes('brand') && { brand: str(o.brand, 30) }),
    ...(f.includes('tripType') && { tripType: oneOf(o.tripType, ['PRIVATE_CHARTER', 'OPEN_TRIP'] as const) }),
    ...(f.includes('channel') && { channel: oneOf(o.channel, Object.keys(TRIGGER_CHANNELS)) }),
    ...(f.includes('stage') && { stage: oneOf(o.stage, LEAD_STAGES), lostReason: o.stage === 'CLOSED_LOST' ? oneOf(o.lostReason, LEAD_LOST_REASONS) : undefined }),
    ...(f.includes('days') && { days: int(o.days, 0, 365) }),
  }
}

export function readSteps(v: unknown, depth = 0): WorkflowStep[] {
  if (!Array.isArray(v) || depth > 15) return []
  const out: WorkflowStep[] = []
  for (const raw of v) {
    const o = obj(raw)
    const type = oneOf(o.type, STEP_TYPES), id = str(o.id, 60)
    if (!type || !id) continue
    const unit = oneOf(o.unit, ['minutes', 'hours', 'days'] as const)
    const s: WorkflowStep = { id, type }
    if (type === 'EMAIL') Object.assign(s, { templateId: str(o.templateId, 60), subject: str(o.subject), fromEmail: str(o.fromEmail, 200), fromName: str(o.fromName, 120), emailKind: o.emailKind === 'SERVICE' ? 'SERVICE' : 'MARKETING' })
    if (type === 'WAIT') Object.assign(s, { amount: int(o.amount, 1, 1000), unit: unit ?? 'days', untilReply: o.untilReply === true })
    if (type === 'TASK') Object.assign(s, { title: str(o.title, 200), body: str(o.body, 2000), assignTo: str(o.assignTo, 60) ?? 'OWNER', amount: int(o.amount, 1, 1000), unit: unit ?? 'days' })
    if (type === 'NOTIFY') Object.assign(s, { title: str(o.title, 200), body: str(o.body, 1000), assignTo: str(o.assignTo, 60) ?? 'OWNER' })
    if (type === 'NOTE') Object.assign(s, { body: str(o.body, 2000) })
    if (type === 'LEAD_QUALITY') Object.assign(s, { quality: oneOf(o.quality, ['HOT', 'WARM', 'COLD'] as const) })
    if (type === 'IF') Object.assign(s, { check: oneOf(o.check, IF_CHECKS), value: str(o.value, 60), yes: readSteps(o.yes, depth + 1), no: readSteps(o.no, depth + 1) })
    out.push(s)
    if (type === 'IF') break // nothing can follow a split in the same list
  }
  return out
}

export function readSettings(v: unknown): WorkflowSettings {
  const o = obj(v)
  const b = (k: keyof WorkflowSettings) => (typeof o[k] === 'boolean' ? o[k] as boolean : DEFAULT_SETTINGS[k])
  return { allowReentry: b('allowReentry'), stopOnReply: b('stopOnReply'), stopOnEnquiry: b('stopOnEnquiry'), stopOnBooking: b('stopOnBooking') }
}

// ─── validation — a workflow is only published (or kept live) with no problem left ───────────

/** stepId 'trigger' = the trigger card, 'steps' = the workflow as a whole. */
export interface WorkflowProblem { stepId: string; message: string }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export function stepProblem(s: WorkflowStep): string | null {
  switch (s.type) {
    case 'EMAIL':
      if (!s.templateId) return 'Choose an email template'
      if (!s.subject?.trim()) return 'Write a subject'
      if (!s.fromEmail?.trim() || !EMAIL_RE.test(s.fromEmail.trim())) return 'Fill in the From email'
      return null
    case 'WAIT': return s.amount && s.amount > 0 ? null : 'Set how long to wait'
    case 'TASK': return !s.title?.trim() ? 'Write the task' : !s.amount ? 'Set when it is due' : null
    case 'NOTIFY': return s.title?.trim() ? null : 'Write the message'
    case 'NOTE': return s.body?.trim() ? null : 'Write the note'
    case 'LEAD_QUALITY': return s.quality ? null : 'Pick a quality'
    case 'IF':
      if (!s.check) return 'Pick a question'
      if ((s.check === 'DEAL_STAGE' || s.check === 'TRIP_TYPE') && !s.value) return 'Pick a value'
      return null
    default: return null
  }
}
export function triggerProblem(t: WorkflowTrigger | null): string | null {
  if (!t) return 'Choose what starts this workflow'
  if (t.type === 'DEAL_STAGE' && !t.stage) return 'Pick the stage'
  if ((t.type === 'BEFORE_TRIP' || t.type === 'AFTER_TRIP') && t.days == null) return 'Set the number of days'
  return null
}
export function workflowProblems(trigger: WorkflowTrigger | null, steps: WorkflowStep[]): WorkflowProblem[] {
  const out: WorkflowProblem[] = []
  const t = triggerProblem(trigger)
  if (t) out.push({ stepId: 'trigger', message: t })
  if (!steps.length) out.push({ stepId: 'steps', message: 'Add at least one step' })
  if (countSteps(steps) > MAX_STEPS) out.push({ stepId: 'steps', message: `A workflow can have at most ${MAX_STEPS} steps` })
  const seen = new Set<string>()
  walkSteps(steps, s => {
    const p = stepProblem(s)
    if (p) out.push({ stepId: s.id, message: p })
    if (seen.has(s.id)) out.push({ stepId: s.id, message: 'Duplicate step' })
    seen.add(s.id)
  })
  return out
}

// ─── labels ─────────────────────────────────────────────────────────────────

const plural = (n: number, unit: string) => `${n} ${n === 1 ? unit.replace(/s$/, '') : unit}`
export function triggerSummary(t: WorkflowTrigger, brandLabel: (b: string) => string = b => b): string {
  const bits: string[] = []
  if (t.type === 'DEAL_STAGE' && t.stage) bits.push(LEAD_STAGE_LABEL[t.stage as keyof typeof LEAD_STAGE_LABEL] + (t.lostReason ? ` · ${LEAD_LOST_REASON_LABEL[t.lostReason as keyof typeof LEAD_LOST_REASON_LABEL]}` : ''))
  if (t.type === 'BEFORE_TRIP' && t.days != null) bits.push(t.days === 0 ? 'On departure day' : `${plural(t.days, 'days')} before`)
  if (t.type === 'AFTER_TRIP' && t.days != null) bits.push(t.days === 0 ? 'On the return day' : `${plural(t.days, 'days')} after`)
  if (t.brand) bits.push(brandLabel(t.brand))
  if (t.tripType) bits.push(TRIP_TYPE_LABELS[t.tripType as keyof typeof TRIP_TYPE_LABELS])
  if (t.channel) bits.push(TRIGGER_CHANNELS[t.channel as keyof typeof TRIGGER_CHANNELS])
  return bits.join(' · ')
}
export function stepTitle(s: WorkflowStep): string {
  if (s.type === 'WAIT') return s.amount ? `Wait ${s.untilReply ? 'for a reply, or ' : ''}${plural(s.amount, s.unit ?? 'days')}` : 'Wait'
  if (s.type === 'IF') {
    if (s.check === 'DEAL_STAGE' && s.value) return `Deal is in ${LEAD_STAGE_LABEL[s.value as keyof typeof LEAD_STAGE_LABEL]}?`
    if (s.check === 'TRIP_TYPE' && s.value) return `Trip type is ${TRIP_TYPE_LABELS[s.value as keyof typeof TRIP_TYPE_LABELS]}?`
    return s.check ? IF_CHECK_LABEL[s.check] : 'If / Else'
  }
  if (s.type === 'LEAD_QUALITY' && s.quality) return `Set lead quality: ${s.quality[0]}${s.quality.slice(1).toLowerCase()}`
  return STEP_INFO[s.type].label
}

// ─── ready-made recipes ─────────────────────────────────────────────────────

export interface WorkflowRecipe { id: string; name: string; description: string; build: () => { trigger: WorkflowTrigger; steps: WorkflowStep[]; settings: WorkflowSettings } }
const email = (subject: string): WorkflowStep => ({ ...createStep('EMAIL'), subject })
const wait = (amount: number): WorkflowStep => ({ ...createStep('WAIT'), amount })
export const WORKFLOW_RECIPES: WorkflowRecipe[] = [
  {
    id: 'nurture', name: 'Lead magnet nurture (D2–D14)',
    description: 'Follows the PDF email with itinerary, reviews, pricing and availability. Stops when they reply, enquire or book.',
    build: () => ({
      trigger: { type: 'LEAD_MAGNET' }, settings: { ...DEFAULT_SETTINGS },
      steps: [wait(2), email('A day on board, hour by hour'), wait(3), email('What our guests say'), wait(4), email('Pricing and what is included'), wait(5), email('Availability for your dates')],
    }),
  },
  {
    id: 'winback', name: 'Win back: lost on price',
    description: 'A week after a deal is lost on price, offer an alternative. If they reply, sales gets a task.',
    build: () => ({
      trigger: { type: 'DEAL_STAGE', stage: 'CLOSED_LOST', lostReason: 'PRICE' }, settings: { ...DEFAULT_SETTINGS, stopOnReply: false },
      steps: [wait(7), email('Another way to sail Komodo'), { ...wait(7), untilReply: true },
        { ...createStep('IF'), check: 'REPLIED', yes: [{ ...createStep('TASK'), title: 'Follow up {{full_name}}: replied to the win-back email' }], no: [createStep('END')] }],
    }),
  },
  {
    id: 'review', name: 'Ask for a review after the trip',
    description: 'Three days after the guest returns, thank them and ask for a review.',
    build: () => ({
      trigger: { type: 'AFTER_TRIP', days: 3 }, settings: { ...DEFAULT_SETTINGS, allowReentry: true, stopOnEnquiry: false, stopOnBooking: false },
      steps: [{ ...email('How was your trip?'), emailKind: 'SERVICE' }],
    }),
  },
]
