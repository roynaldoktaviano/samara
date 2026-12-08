'use client'

// Freshsales-style tasks on a Sales Pipeline deal: the task icon on each card, the "Add task" /
// edit form, and the Tasks section of the deal panel. A task is an ordinary My Works task of its
// owner (Todo with dealId — API src/app/api/deals/[id]/tasks); collaborators = My Works assignees.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { CalendarClock, Plus, Trash2, Loader2, CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { cn } from '@/lib/utils'
import { roleMatches } from '@/lib/role-utils'
import { TASK_TYPES, TASK_OUTCOMES, TASK_SOURCE_LABEL, taskSourceMatches, type TaskSource } from '@/lib/task-options'
import AssigneePicker from '@/components/my-works/AssigneePicker'
import { WorksContext, userLabel, type WorkUser } from '@/components/my-works/shared'

export interface DealTask {
  id: string; userId: string; title: string; notes: string | null; status: string
  dueAt: string | null; dueDate: string | null; completedAt: string | null
  taskType: string | null; outcome: string | null; assigneeIds: string[]
  freshsalesTaskId: string | null; createdAt: string
  user: { id: string; name: string | null; email: string } | null
}
/** The card's open-task summary (GET /api/sales-pipeline `openTasks`). */
export interface OpenTaskStub { id: string; dueAt: string | null; dueDate: string | null; fs: boolean }

const SOURCE_KEY = 'pipeline:task-source'
const SOURCES: TaskSource[] = ['all', 'erp', 'freshsales']

/** "All / ERP only / Freshsales only" for deal tasks — remembered per browser, shared by board and panel. */
export function useTaskSource(): [TaskSource, (s: TaskSource) => void] {
  const [source, setSource] = useState<TaskSource>('all')
  useEffect(() => {
    try { const v = localStorage.getItem(SOURCE_KEY); if (SOURCES.includes(v as TaskSource)) setSource(v as TaskSource) } catch { /* no storage */ }
    const onChange = (e: Event) => setSource((e as CustomEvent<TaskSource>).detail)
    window.addEventListener('pipeline-task-source', onChange)
    return () => window.removeEventListener('pipeline-task-source', onChange)
  }, [])
  const set = useCallback((s: TaskSource) => {
    try { localStorage.setItem(SOURCE_KEY, s) } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('pipeline-task-source', { detail: s }))
  }, [])
  return [source, set]
}

export function TaskSourceSwitch({ value, onChange, className }: { value: TaskSource; onChange: (s: TaskSource) => void; className?: string }) {
  return (
    <div role="radiogroup" aria-label="Task source" className={cn('inline-flex rounded-md border p-0.5 bg-card', className)}>
      {SOURCES.map(s => (
        <button key={s} type="button" role="radio" aria-checked={value === s} onClick={() => onChange(s)}
          className={cn('px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap', value === s ? 'bg-primary/10 text-primary-strong' : 'text-muted-foreground hover:text-foreground')}>
          {TASK_SOURCE_LABEL[s]}
        </button>
      ))}
    </div>
  )
}

// Users for owner / collaborators — one fetch per page load.
let usersCache: Promise<WorkUser[]> | null = null
function useWorkUsers() {
  const [users, setUsers] = useState<WorkUser[]>([])
  useEffect(() => {
    usersCache ??= fetch('/api/my-works/users').then(r => r.ok ? r.json() : { users: [] }).then(d => d.users ?? []).catch(() => [])
    let alive = true
    usersCache.then(u => { if (alive) setUsers(u) })
    return () => { alive = false }
  }, [])
  return users
}

const dueMs = (t: { dueAt: string | null; dueDate: string | null }) =>
  t.dueAt ? new Date(t.dueAt).getTime() : t.dueDate ? new Date(t.dueDate.slice(0, 10) + 'T23:59:59').getTime() : null
const isDone = (t: { status: string }) => t.status === 'DONE'
const isTaskOverdue = (t: { status: string; dueAt: string | null; dueDate: string | null }) => {
  const ms = dueMs(t)
  return !isDone(t) && ms !== null && ms < Date.now()
}
const fmtDue = (t: { dueAt: string | null; dueDate: string | null }) => {
  if (t.dueAt) {
    const d = new Date(t.dueAt)
    return `${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} | ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
  }
  return t.dueDate ? new Date(t.dueDate.slice(0, 10) + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '--'
}
const fmtStamp = (iso: string | null) => iso
  ? `${new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} | ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
  : '--'
const pad = (n: number) => String(n).padStart(2, '0')
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

/** Task icon colour for a card: none / green (upcoming) / red (something overdue). */
function stubState(stubs: OpenTaskStub[]) {
  if (!stubs.length) return 'none' as const
  const now = Date.now()
  return stubs.some(t => { const ms = dueMs(t); return ms !== null && ms < now }) ? 'overdue' as const : 'upcoming' as const
}

// ── Card button ──────────────────────────────────────────────────────────────

/** Round task icon at the bottom of a deal card; opens the deal's open tasks + "Add task". */
export function DealTaskButton({ dealId, dealName, dealOwnerId, openTasks, source, onChanged }: {
  dealId: string; dealName: string; dealOwnerId: string | null; openTasks: OpenTaskStub[]; source: TaskSource; onChanged: () => void
}) {
  const stubs = openTasks.filter(t => taskSourceMatches(source, t.fs ? 'fs' : null))
  const state = stubState(stubs)
  const [open, setOpen] = useState(false)
  const [tasks, setTasks] = useState<DealTask[] | null>(null)
  const [form, setForm] = useState<{ task: DealTask | null } | null>(null)
  const load = useCallback(async () => {
    const r = await fetch(`/api/deals/${dealId}/tasks`)
    setTasks(r.ok ? (await r.json()).tasks : [])
  }, [dealId])
  useEffect(() => { if (open) load() }, [open, load])
  const shown = (tasks ?? []).filter(t => !isDone(t) && taskSourceMatches(source, t.freshsalesTaskId))

  return (
    <span onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} draggable onDragStart={e => { e.preventDefault(); e.stopPropagation() }}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" aria-label={state === 'none' ? 'Add task' : `${stubs.length} open task${stubs.length === 1 ? '' : 's'}`}
            title={state === 'none' ? 'Add task' : state === 'overdue' ? 'Has an overdue task' : 'Upcoming task'}
            className={cn('relative inline-flex items-center justify-center size-6 rounded-full border transition-colors',
              state === 'none' && 'text-muted-foreground border-border hover:bg-muted',
              state === 'upcoming' && 'text-success border-success/50 bg-success/10 hover:bg-success/20',
              state === 'overdue' && 'text-destructive border-destructive/50 bg-destructive/10 hover:bg-destructive/20')}>
            <CalendarClock className="h-3.5 w-3.5" />
            {stubs.length > 1 && <span className={cn('absolute -top-1.5 -right-1.5 min-w-3.5 h-3.5 px-0.5 rounded-full text-[9px] leading-3.5 font-semibold text-white', state === 'overdue' ? 'bg-destructive' : 'bg-success')}>{stubs.length}</span>}
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 p-0">
          <div className="px-3 py-2 border-b flex items-center justify-between">
            <p className="text-xs font-semibold">Open tasks</p>
            {source !== 'all' && <span className="text-[10px] text-muted-foreground">{TASK_SOURCE_LABEL[source]}</span>}
          </div>
          <div className="max-h-64 overflow-y-auto">
            {tasks === null ? (
              <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
            ) : shown.length === 0 ? (
              <p className="px-3 py-3 text-xs text-muted-foreground">No open tasks.</p>
            ) : shown.map(t => (
              <button key={t.id} type="button" onClick={() => { setOpen(false); setForm({ task: t }) }}
                className="w-full text-left px-3 py-2 hover:bg-muted/60 border-b last:border-b-0">
                <p className="text-sm font-medium text-primary truncate">{t.title}</p>
                <p className={cn('text-[11px]', isTaskOverdue(t) ? 'text-destructive' : 'text-muted-foreground')}>
                  {fmtDue(t)} · {userLabel(t.user ?? undefined)}{t.freshsalesTaskId ? ' · Freshsales' : ''}
                </p>
              </button>
            ))}
          </div>
          <div className="p-2 border-t">
            <Button size="sm" variant="outline" className="w-full h-8 text-xs" onClick={() => { setOpen(false); setForm({ task: null }) }}>
              <Plus className="h-3.5 w-3.5" /> Add task
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {form && (
        <DealTaskDialog dealId={dealId} dealName={dealName} dealOwnerId={dealOwnerId} task={form.task}
          onClose={() => setForm(null)} onSaved={() => { setForm(null); onChanged() }} />
      )}
    </span>
  )
}

// ── Add / edit form ──────────────────────────────────────────────────────────

interface FormState {
  done: boolean; title: string; notes: string; taskType: string; outcome: string
  day: string; time: string; ownerId: string; assigneeIds: string[]
}

/** Freshsales-style task form — details left, Owner / Related to / Collaborators right. */
export function DealTaskDialog({ dealId, dealName, dealOwnerId, task, onClose, onSaved }: {
  dealId: string; dealName: string; dealOwnerId: string | null; task: DealTask | null
  onClose: () => void; onSaved: () => void
}) {
  const { data: session } = useSession()
  const me = session?.user?.id ?? ''
  const role = (session?.user as { role?: string })?.role ?? ''
  const users = useWorkUsers()
  const confirm = useConfirm()
  const ctx = useMemo(() => ({ meId: me, users, byId: new Map(users.map(u => [u.id, u])) }), [me, users])

  const full = !task || task.userId === me || roleMatches(role, ['ADMIN']) || dealOwnerId === me
  const collab = !!task && !full && task.assigneeIds.includes(me)
  const readOnly = !full && !collab

  const [form, setForm] = useState<FormState>(() => {
    if (task) {
      const at = task.dueAt ? new Date(task.dueAt) : null
      return {
        done: isDone(task), title: task.title, notes: task.notes ?? '', taskType: task.taskType ?? '', outcome: task.outcome ?? '',
        day: at ? localDay(at) : task.dueDate?.slice(0, 10) ?? '', time: at ? localTime(at) : '',
        ownerId: task.userId, assigneeIds: task.assigneeIds,
      }
    }
    // New task: due tomorrow, same time of day (5-minute steps), owner = me, me as collaborator off
    const d = new Date(Date.now() + 24 * 60 * 60 * 1000)
    d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0)
    return { done: false, title: '', notes: '', taskType: '', outcome: '', day: localDay(d), time: localTime(d), ownerId: me, assigneeIds: [] }
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm(f => ({ ...f, [k]: v }))

  async function save() {
    if (!form.title.trim()) { setError('Title is required'); return }
    if (!form.day || !form.time) { setError('Due date and time are required'); return }
    const dueAt = new Date(`${form.day}T${form.time}:00`)
    if (isNaN(dueAt.getTime())) { setError('Invalid due date'); return }
    setSaving(true); setError('')
    const status = form.done ? 'DONE' : task && !isDone(task) ? task.status : 'TODO'
    const payload = collab
      ? { status, dueDate: form.day, dueAt: dueAt.toISOString(), outcome: form.outcome || null }
      : {
        title: form.title, notes: form.notes || null, taskType: form.taskType || null, outcome: form.outcome || null,
        dueDate: form.day, dueAt: dueAt.toISOString(), ownerId: form.ownerId || me, assigneeIds: form.assigneeIds, status,
      }
    const res = await fetch(task ? `/api/deals/${dealId}/tasks/${task.id}` : `/api/deals/${dealId}/tasks`, {
      method: task ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setError(data.error ?? 'Failed to save task'); return }
    toast.success(task ? 'Task saved' : 'Task added — it is in the owner’s My Works')
    onSaved()
  }

  async function remove() {
    if (!task || !(await confirm({ title: `Delete "${task.title}"?`, destructive: true }))) return
    const res = await fetch(`/api/deals/${dealId}/tasks/${task.id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Task deleted'); onSaved() }
    else toast.error((await res.json().catch(() => null))?.error ?? 'Failed to delete task')
  }

  const labelCls = 'text-xs font-medium text-muted-foreground'
  const ownerOptions = users.length ? users : (task?.user ? [task.user] : [])
  const typeOptions = form.taskType && !TASK_TYPES.includes(form.taskType as never) ? [form.taskType, ...TASK_TYPES] : [...TASK_TYPES]
  const outcomeOptions = form.outcome && !TASK_OUTCOMES.includes(form.outcome as never) ? [form.outcome, ...TASK_OUTCOMES] : [...TASK_OUTCOMES]

  return (
    <WorksContext.Provider value={ctx}>
      <Dialog open onOpenChange={o => { if (!o) onClose() }}>
        <DialogContent aria-describedby={undefined} onInteractOutside={e => e.preventDefault()} className="sm:max-w-4xl p-0 gap-0 overflow-hidden flex flex-col max-h-[90vh]">
          <div className="px-6 py-4 pr-12 border-b flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-primary" />
            <DialogTitle className="text-sm font-bold">{task ? (readOnly ? 'Task' : 'Edit task') : 'Add task'}</DialogTitle>
            {task?.freshsalesTaskId && <span className="text-[10px] rounded bg-muted px-1.5 py-0.5 text-muted-foreground">From Freshsales</span>}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto md:overflow-hidden flex flex-col md:flex-row">
            <div className="md:flex-1 md:overflow-y-auto px-6 py-5 space-y-4">
              {error && <p className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-lg px-3 py-2">{error}</p>}
              {readOnly && <p className="text-xs text-warning bg-warning/10 border border-warning/30 rounded-lg px-3 py-2">Only the task owner, the deal owner or an admin can change this task.</p>}
              {collab && <p className="text-xs text-info bg-info/10 border border-info/30 rounded-lg px-3 py-2">You are a collaborator: you can complete the task, move its due time and set the outcome.</p>}
              <label className="flex items-center gap-2.5 rounded-md bg-muted/60 px-3 py-2.5 text-sm cursor-pointer select-none">
                <input type="checkbox" className="h-4 w-4 accent-primary" disabled={readOnly} checked={form.done} onChange={e => set('done', e.target.checked)} />
                Mark as completed
              </label>
              <fieldset disabled={!full} className="space-y-4 min-w-0">
                <div className="space-y-1.5">
                  <Label htmlFor="deal-task-title" className={labelCls}>Title <span className="text-destructive">*</span></Label>
                  <Input id="deal-task-title" autoFocus={full} value={form.title} onChange={e => set('title', e.target.value)} placeholder="e.g. 1st follow up" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="deal-task-notes" className={labelCls}>Description</Label>
                  <Textarea id="deal-task-notes" rows={4} className="resize-none" value={form.notes} onChange={e => set('notes', e.target.value)} placeholder="Start typing the details about the task…" />
                </div>
              </fieldset>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_8rem] gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="deal-task-type" className={labelCls}>Task type</Label>
                  <NativeSelect id="deal-task-type" disabled={!full} value={form.taskType} onChange={e => set('taskType', e.target.value)}>
                    <option value="">Select a type</option>
                    {typeOptions.map(t => <option key={t} value={t}>{t}</option>)}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="deal-task-day" className={labelCls}>Due date <span className="text-destructive">*</span></Label>
                  <Input id="deal-task-day" type="date" disabled={readOnly} value={form.day} onChange={e => set('day', e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="deal-task-time" className={labelCls}>Time <span className="text-destructive">*</span></Label>
                  <Input id="deal-task-time" type="time" disabled={readOnly} value={form.time} onChange={e => set('time', e.target.value)} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="deal-task-outcome" className={labelCls}>Outcome</Label>
                <NativeSelect id="deal-task-outcome" disabled={readOnly} value={form.outcome} onChange={e => set('outcome', e.target.value)}>
                  <option value="">Select an outcome</option>
                  {outcomeOptions.map(o => <option key={o} value={o}>{o}</option>)}
                </NativeSelect>
              </div>
              <p className="text-[11px] text-muted-foreground">You get a bell and phone notification at the due time. The task also shows in the owner’s My Works.</p>
            </div>
            <aside className="md:w-80 shrink-0 border-t md:border-t-0 md:border-l bg-muted/20 px-5 py-5 space-y-4 md:overflow-y-auto">
              <div className="space-y-1.5">
                <Label htmlFor="deal-task-owner" className={labelCls}>Owner</Label>
                <NativeSelect id="deal-task-owner" disabled={!full} value={form.ownerId || me} onChange={e => set('ownerId', e.target.value)}>
                  {ownerOptions.map(u => <option key={u.id} value={u.id}>{userLabel(u)}{u.id === me ? ' (me)' : ''}</option>)}
                </NativeSelect>
              </div>
              <div className="space-y-1.5">
                <p className={labelCls}>Related to</p>
                <p className="rounded-md border bg-card px-2.5 py-2 text-xs text-primary break-words">{dealName}</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="deal-task-collab" className={labelCls}>Collaborators ({form.assigneeIds.length})</Label>
                <div className="min-h-9 border border-input rounded-md bg-card px-3 flex items-center">
                  <AssigneePicker id="deal-task-collab" value={form.assigneeIds.filter(i => i !== (form.ownerId || me))} readOnly={!full} onChange={ids => set('assigneeIds', ids)} />
                </div>
                <p className="text-[11px] text-muted-foreground">Collaborators see the task in their My Works and get the reminder too.</p>
              </div>
            </aside>
          </div>
          <div className="flex flex-wrap items-center gap-2 px-6 py-3 border-t bg-muted/40">
            {task && (
              <p className="text-[11px] text-muted-foreground">
                Created {fmtStamp(task.createdAt)}{task.completedAt && isDone(task) ? ` · Completed ${fmtStamp(task.completedAt)}` : ''}
              </p>
            )}
            {task && full && (
              <Button variant="ghost" size="sm" onClick={remove} className="text-destructive hover:bg-destructive/10 hover:text-destructive">
                <Trash2 className="h-3.5 w-3.5" /> Delete
              </Button>
            )}
            <div className="ml-auto flex gap-2">
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              {!readOnly && <Button onClick={save} loading={saving} className="px-5 font-semibold">Save</Button>}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </WorksContext.Provider>
  )
}

// ── Deal panel section ───────────────────────────────────────────────────────

type TaskFilter = 'all' | 'upcoming' | 'overdue' | 'completed'
const FILTERS: { key: TaskFilter; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'upcoming', label: 'Upcoming' }, { key: 'overdue', label: 'Overdue' }, { key: 'completed', label: 'Completed' },
]

/** Tasks of the deal — All / Upcoming / Overdue / Completed, like the Freshsales deal page. */
export function DealTasksSection({ dealId, dealName, dealOwnerId, onChanged }: {
  dealId: string; dealName: string; dealOwnerId: string | null; onChanged: () => void
}) {
  const [source, setSource] = useTaskSource()
  const [tasks, setTasks] = useState<DealTask[] | null>(null)
  const [filter, setFilter] = useState<TaskFilter>('all')
  const [form, setForm] = useState<{ task: DealTask | null } | null>(null)
  const load = useCallback(async () => {
    const r = await fetch(`/api/deals/${dealId}/tasks`)
    setTasks(r.ok ? (await r.json()).tasks : [])
  }, [dealId])
  useEffect(() => { setTasks(null); load() }, [load])
  useEffect(() => {
    const onChange = () => { load() }
    window.addEventListener('my-works-changed', onChange)
    return () => window.removeEventListener('my-works-changed', onChange)
  }, [load])

  const inSource = (tasks ?? []).filter(t => taskSourceMatches(source, t.freshsalesTaskId))
  const groups: Record<TaskFilter, DealTask[]> = {
    all: inSource,
    upcoming: inSource.filter(t => !isDone(t) && !isTaskOverdue(t)),
    overdue: inSource.filter(isTaskOverdue),
    completed: inSource.filter(isDone),
  }
  const rows = groups[filter]

  return (
    <section className="px-5 py-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Tasks</p>
        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setForm({ task: null })}>
          <Plus className="h-3.5 w-3.5" /> Add task
        </Button>
      </div>
      <TaskSourceSwitch value={source} onChange={setSource} />
      <div className="grid grid-cols-4 gap-1.5">
        {FILTERS.map(f => (
          <button key={f.key} type="button" onClick={() => setFilter(f.key)} aria-pressed={filter === f.key}
            className={cn('rounded-md border px-1 py-1.5 text-center transition-colors', filter === f.key ? 'border-primary/50 bg-primary/5' : 'hover:bg-muted/50')}>
            <span className="block text-[10px] text-muted-foreground">{f.label}</span>
            <span className={cn('block text-sm font-semibold tabular-nums', f.key === 'overdue' && groups.overdue.length > 0 && 'text-destructive')}>{tasks ? groups[f.key].length : '–'}</span>
          </button>
        ))}
      </div>
      {tasks === null ? (
        <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
      ) : rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">{filter === 'all' ? 'No tasks yet.' : `No ${filter} tasks.`}</p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map(t => {
            const overdue = isTaskOverdue(t)
            return (
              <li key={t.id}>
                <button type="button" onClick={() => setForm({ task: t })}
                  className="w-full text-left rounded-md border px-2.5 py-2 hover:bg-muted/40 transition-colors space-y-0.5">
                  <span className="flex items-start gap-1.5">
                    {isDone(t) && <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0 text-success" />}
                    <span className={cn('text-sm font-medium text-primary break-words', isDone(t) && 'line-through text-muted-foreground')}>{t.title}</span>
                    {t.freshsalesTaskId && <span className="ml-auto shrink-0 text-[9px] rounded bg-muted px-1 py-0.5 text-muted-foreground">Freshsales</span>}
                  </span>
                  <span className="grid grid-cols-2 gap-x-3 text-[11px] text-muted-foreground">
                    <span className={cn(overdue && 'text-destructive font-medium')}>Due {fmtDue(t)}</span>
                    <span className="truncate text-right">{userLabel(t.user ?? undefined)}</span>
                    {isDone(t) && <span>Done {fmtStamp(t.completedAt)}</span>}
                    {(t.taskType || t.outcome) && <span className={cn('truncate', isDone(t) ? 'text-right' : 'col-span-2')}>{[t.taskType, t.outcome].filter(Boolean).join(' · ')}</span>}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {form && (
        <DealTaskDialog dealId={dealId} dealName={dealName} dealOwnerId={dealOwnerId} task={form.task}
          onClose={() => setForm(null)} onSaved={() => { setForm(null); load(); onChanged() }} />
      )}
    </section>
  )
}
