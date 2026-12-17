import { Bell, CalendarCheck, CircleStop, Clock, FileDown, GitFork, Inbox, ListTodo, Mail, MailCheck, MailX, Kanban, Plane, StickyNote, Thermometer } from 'lucide-react'
import type { StepPosition, StepType, TriggerType, WorkflowSettings, WorkflowStep, WorkflowTrigger } from '@/lib/workflow-def'

export const STEP_ICON: Record<StepType, React.ElementType> = {
  EMAIL: Mail, NOTIFY: Bell, TASK: ListTodo, NOTE: StickyNote, LEAD_QUALITY: Thermometer, UNSUBSCRIBE: MailX, WAIT: Clock, IF: GitFork, END: CircleStop,
}
/** Icon colours by what the step is for: messages, the contact, the flow itself. */
export const STEP_TINT: Record<StepType, string> = {
  EMAIL: 'bg-info/15 text-info', NOTIFY: 'bg-info/15 text-info',
  TASK: 'bg-success/15 text-success', NOTE: 'bg-success/15 text-success', LEAD_QUALITY: 'bg-success/15 text-success', UNSUBSCRIBE: 'bg-success/15 text-success',
  WAIT: 'bg-warning/15 text-warning', IF: 'bg-warning/15 text-warning', END: 'bg-muted text-muted-foreground',
}
export const TRIGGER_ICON: Record<TriggerType, React.ElementType> = {
  LEAD_MAGNET: FileDown, SUBSCRIBED: MailCheck, DEAL_CREATED: Inbox, DEAL_STAGE: Kanban, BEFORE_TRIP: Plane, AFTER_TRIP: CalendarCheck,
}

export interface WorkflowOptions { templates: { id: string; name: string }[]; senders: { fromEmail: string; fromName: string }[]; users: { id: string; name: string | null }[] }
export interface StepStats { here: number; done: number; skipped: number; failed: number; opened: number; clicked: number }
export interface WorkflowDetail {
  id: string; name: string; status: 'DRAFT' | 'ACTIVE'; trigger: WorkflowTrigger | null; steps: WorkflowStep[]; settings: WorkflowSettings; updatedAt: string
  stats: { people: Partial<Record<'ACTIVE' | 'COMPLETED' | 'STOPPED', number>>; steps: Record<string, StepStats> }
}
export type Selection = { kind: 'trigger' } | { kind: 'step'; id: string } | { kind: 'add'; pos: StepPosition } | null
