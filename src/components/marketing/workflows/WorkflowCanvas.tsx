'use client'

import { AlertCircle, Plus, Zap } from 'lucide-react'
import { cn } from '@/lib/utils'
import { STEP_INFO, TRIGGER_INFO, stepTitle, triggerSummary, type StepPosition, type WorkflowProblem, type WorkflowStep, type WorkflowTrigger } from '@/lib/workflow-def'
import { STEP_ICON, STEP_TINT, TRIGGER_ICON, type Selection, type StepStats, type WorkflowOptions } from './shared'

interface Props {
  trigger: WorkflowTrigger | null
  steps: WorkflowStep[]
  stats: Record<string, StepStats>
  problems: WorkflowProblem[]
  options: WorkflowOptions | null
  selection: Selection
  onSelect: (s: Selection) => void
  brandLabel: (b: string) => string
  zoom: number
}

/** The flow, drawn top to bottom: trigger card, steps joined by lines with a + on each, If / Else splitting in two. */
export function WorkflowCanvas(p: Props) {
  const TriggerIcon = p.trigger ? TRIGGER_ICON[p.trigger.type] : Zap
  const problem = p.problems.find(x => x.stepId === 'trigger')?.message
  const summary = p.trigger ? triggerSummary(p.trigger, p.brandLabel) : ''
  return (
    <div className="h-full overflow-auto bg-muted/40 bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:18px_18px]" onClick={() => p.onSelect(null)}>
      <div className="flex w-max min-w-full justify-center px-8 pb-28 pt-8" style={{ zoom: p.zoom }}>
        <div className="flex flex-col items-center">
          <Card
            icon={TriggerIcon} tint="bg-primary/15 text-primary-strong" eyebrow="Trigger"
            title={p.trigger ? TRIGGER_INFO[p.trigger.type].label : 'Choose a trigger'}
            detail={p.trigger ? summary || TRIGGER_INFO[p.trigger.type].description : 'What starts this workflow?'}
            problem={problem} selected={p.selection?.kind === 'trigger'} onClick={() => p.onSelect({ kind: 'trigger' })}
          />
          <StepList {...p} list={p.steps} parentId={null} />
        </div>
      </div>
    </div>
  )
}

function StepList({ list, parentId, branch, ...p }: Props & { list: WorkflowStep[]; parentId: string | null; branch?: 'yes' | 'no' }) {
  const last = list[list.length - 1]
  const open = last?.type !== 'IF' && last?.type !== 'END'
  const add = (index: number) => <AddButton {...p} pos={{ parentId, branch, index }} />
  return (
    <>
      {list.map((s, i) => (
        <div key={s.id} className="flex flex-col items-center">
          {add(i)}
          <StepCard {...p} step={s} />
          {s.type === 'IF' && (
            <>
              <Line className="h-5" />
              <div className="flex">
                {(['yes', 'no'] as const).map(b => (
                  <div key={b} className="relative flex flex-col items-center px-4">
                    {/* Half of the bar joining the two branches: from this column's centre to the other column */}
                    <span aria-hidden className={cn('absolute top-0 h-px bg-muted-foreground/40', b === 'yes' ? 'left-1/2 right-0' : 'left-0 right-1/2')} />
                    <Line className="h-4" />
                    <span className={cn('rounded-full border px-3 py-0.5 text-xs font-semibold', b === 'yes' ? 'border-success/30 bg-success/15 text-success' : 'border-destructive/30 bg-destructive/10 text-destructive')}>{b === 'yes' ? 'Yes' : 'No'}</span>
                    <StepList {...p} list={s[b] ?? []} parentId={s.id} branch={b} />
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ))}
      {open && <>{add(list.length)}<span className="rounded-full border bg-muted px-4 py-1 text-[11px] font-bold tracking-wider text-muted-foreground">END</span></>}
    </>
  )
}

const Line = ({ className }: { className: string }) => <span aria-hidden className={cn('w-px bg-muted-foreground/40', className)} />

function AddButton({ pos, selection, onSelect }: { pos: StepPosition; selection: Selection; onSelect: (s: Selection) => void }) {
  const active = selection?.kind === 'add' && selection.pos.parentId === pos.parentId && selection.pos.branch === pos.branch && selection.pos.index === pos.index
  return (
    <>
      <Line className="h-4" />
      <button
        type="button" aria-label="Add a step here" title="Add a step here" onClick={e => { e.stopPropagation(); onSelect({ kind: 'add', pos }) }}
        className={cn('grid h-6 w-6 place-items-center rounded-full border shadow-xs transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
          active ? 'border-primary bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:border-primary hover:text-primary-strong')}
      ><Plus className="h-3.5 w-3.5" /></button>
      <Line className="h-4" />
    </>
  )
}

function StepCard({ step: s, ...p }: Props & { step: WorkflowStep }) {
  const st = p.stats[s.id]
  const detail = s.type === 'EMAIL' ? [p.options?.templates.find(t => t.id === s.templateId)?.name, s.subject && `“${s.subject}”`].filter(Boolean).join(' · ')
    : s.type === 'TASK' || s.type === 'NOTIFY' ? s.title : s.type === 'NOTE' ? s.body : ''
  return (
    <Card
      icon={STEP_ICON[s.type]} tint={STEP_TINT[s.type]} title={stepTitle(s)} detail={detail || (s.type === 'IF' || s.type === 'WAIT' || s.type === 'LEAD_QUALITY' ? '' : STEP_INFO[s.type].description)}
      problem={p.problems.find(x => x.stepId === s.id)?.message} here={st?.here}
      stats={st && (s.type === 'EMAIL'
        ? [`${st.done} sent`, `${st.opened} opened`, `${st.clicked} clicked`, st.skipped > 0 && `${st.skipped} skipped`, st.failed > 0 && `${st.failed} failed`]
        : [st.done > 0 && `${st.done} passed`, st.skipped > 0 && `${st.skipped} skipped`, st.failed > 0 && `${st.failed} failed`]).filter(Boolean).join(' · ')}
      selected={p.selection?.kind === 'step' && p.selection.id === s.id} onClick={() => p.onSelect({ kind: 'step', id: s.id })}
    />
  )
}

function Card({ icon: Icon, tint, eyebrow, title, detail, problem, stats, here, selected, onClick }: {
  icon: React.ElementType; tint: string; eyebrow?: string; title: string; detail?: string | null; problem?: string; stats?: string; here?: number; selected: boolean; onClick: () => void
}) {
  return (
    <button
      type="button" onClick={e => { e.stopPropagation(); onClick() }} aria-pressed={selected}
      className={cn('relative w-72 rounded-xl border bg-card p-3 text-left shadow-xs transition-[box-shadow,border-color] hover:shadow-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        selected ? 'border-primary ring-2 ring-primary/25' : problem ? 'border-warning/60' : 'hover:border-primary/50')}
    >
      <span className="flex items-start gap-3">
        <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-lg', tint)}><Icon className="h-4 w-4" /></span>
        <span className="min-w-0 flex-1">
          {eyebrow && <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{eyebrow}</span>}
          <span className="block text-sm font-semibold leading-snug">{title}</span>
          {detail && <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{detail}</span>}
        </span>
      </span>
      {problem && <span className="mt-2 flex items-center gap-1.5 text-xs font-medium text-warning"><AlertCircle className="h-3.5 w-3.5 shrink-0" />{problem}</span>}
      {stats && <span className="mt-2 block border-t pt-2 text-[11px] tabular-nums text-muted-foreground">{stats}</span>}
      {!!here && <span title="People at this step now" className="absolute -right-2 -top-2 rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary-foreground shadow-sm">{here} here</span>}
    </button>
  )
}
