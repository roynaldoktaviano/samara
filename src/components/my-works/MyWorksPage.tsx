'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import { useSession } from 'next-auth/react'
import { Plus, Search, Kanban, GanttChart, List, Filter, Trash2, ListTodo, CalendarDays, Mail, Handshake } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import ListView from './ListView'
import KanbanView from './KanbanView'
import TimelineView from './TimelineView'
import CalendarView from './CalendarView'
import AttachmentsField from './AttachmentsField'
import SubtasksField from './SubtasksField'
import AssigneePicker from './AssigneePicker'
import ActivityField from './ActivityField'
import DueDateFilter, { ALL_DATES, matchesDue, parseDueFilter, type DueFilter } from './DueDateFilter'
import { STATUSES, PRIORITIES, RECURRENCES, dayKey, isOverdue, todayKey, type Todo, type Status, type Priority, type Recurrence, type Attachment, type Subtask, type WorkUser, WorksContext, canProgressTask, isOwnTask, userLabel } from './shared'
import { formatDate } from '@/lib/format'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { NativeSelect } from '@/components/ui/native-select'
import { Label } from '@/components/ui/label'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { TASK_TYPES, TASK_OUTCOMES, TASK_SOURCE_LABEL, taskSourceMatches, type TaskSource } from '@/lib/task-options'

type ViewMode = 'kanban' | 'timeline' | 'list' | 'calendar'
const VIEW_KEY = 'my-works:view'
// Kept for the browser tab only: opening a deal and coming back keeps the period.
const DUE_KEY = 'my-works:due'

const VIEWS: { key: ViewMode; label: string; icon: React.ElementType }[] = [
  { key: 'list', label: 'List', icon: List },
  { key: 'calendar', label: 'Calendar', icon: CalendarDays },
  { key: 'kanban', label: 'Kanban', icon: Kanban },
  { key: 'timeline', label: 'Timeline', icon: GanttChart },
]

// dueTime: optional HH:mm on the end date — the task then reminds at that moment (Todo.dueAt).
// taskType / outcome: Sales Pipeline tasks only.
interface FormState { title: string; notes: string; type: string; startDate: string; dueDate: string; dueTime: string; priority: Priority; status: Status; attachments: Attachment[]; subtasks: Subtask[]; assigneeIds: string[]; recurrence: Recurrence | ''; taskType: string; outcome: string }
const emptyForm = (status: Status = 'TODO'): FormState => ({ title: '', notes: '', type: '', startDate: '', dueDate: '', dueTime: '', priority: 'MEDIUM', status, attachments: [], subtasks: [], assigneeIds: [], recurrence: '', taskType: '', outcome: '' })
const pad2 = (n: number) => String(n).padStart(2, '0')
/** The local end date + HH:mm as an instant, or null when there's no time. */
const dueAtOf = (f: Pick<FormState, 'dueDate' | 'dueTime'>) => f.dueDate && f.dueTime ? new Date(`${f.dueDate}T${f.dueTime}:00`).toISOString() : null

type Source = 'all' | 'mine' | 'assigned'

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
/** "A new copy of this task is created every Monday" etc. for the Repeat field. */
function repeatHint(recurrence: Recurrence, day: string): string {
  const d = new Date(day + 'T00:00:00Z')
  const when = recurrence === 'WEEKLY' ? `every ${WEEKDAYS[d.getUTCDay()]}`
    : recurrence === 'MONTHLY' ? `on day ${d.getUTCDate()} of every month`
    : `every ${formatDate(d, 'short', { utc: true })}`
  return `A new copy of this task is created automatically ${when}, with the same dates, assignees and sub tasks.`
}

/**
 * One board for my own tasks (full edit) and tasks other people assigned to me or to one of
 * their sub tasks (progress only — see restrictToProgress in src/lib/todo.ts).
 */
export default function MyWorksPage({ onOpenDeal }: { onOpenDeal?: (dealId: string) => void } = {}) {
  const meId = useSession().data?.user?.id ?? ''
  const confirm = useConfirm()
  const [users, setUsers] = useState<WorkUser[]>([])
  const [source, setSource] = useState<Source>('all')
  const [loading, setLoading] = useState(true)
  const [todos, setTodos] = useState<Todo[]>([])
  const [view, setView] = useState<ViewMode>('list')
  const [search, setSearch] = useState('')
  const [priorityFilter, setPriorityFilter] = useState<Priority[]>([])
  const [typeFilter, setTypeFilter] = useState<string[]>([])
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [due, setDue] = useState<DueFilter>(ALL_DATES)
  // Made in the ERP vs imported from Freshsales (Sales Pipeline tasks)
  const [origin, setOrigin] = useState<TaskSource>('all')
  // null until loaded — the toggle stays hidden rather than flashing the wrong state.
  const [emailEnabled, setEmailEnabled] = useState<boolean | null>(null)

  // Modal: `editing` null + open = create
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<Todo | null>(null)
  const [form, setForm] = useState<FormState>(emptyForm())
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [uploadPrefix, setUploadPrefix] = useState('')
  const [uploadBusy, setUploadBusy] = useState(false)

  useEffect(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY)
      if (v === 'kanban' || v === 'timeline' || v === 'list' || v === 'calendar') setView(v)
      setDue(parseDueFilter(sessionStorage.getItem(DUE_KEY)))
    } catch { /* storage unavailable */ }
  }, [])
  function changeDue(f: DueFilter) {
    setDue(f)
    try { sessionStorage.setItem(DUE_KEY, JSON.stringify(f)) } catch { /* ignore */ }
  }
  function changeView(v: ViewMode) {
    setView(v)
    try { localStorage.setItem(VIEW_KEY, v) } catch { /* ignore */ }
  }

  const load = useCallback(async () => {
    const res = await fetch('/api/my-works')
    if (res.ok) {
      const data = await res.json()
      setTodos(data.todos ?? [])
      setUploadPrefix(data.uploadPrefix ?? '')
    }
    setLoading(false)
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    fetch('/api/my-works/email-prefs').then(r => r.ok ? r.json() : null).then(d => {
      if (d) setEmailEnabled(d.emailEnabled)
    }).catch(() => {})
  }, [])
  async function toggleEmail(on: boolean) {
    setEmailEnabled(on)
    const res = await fetch('/api/my-works/email-prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emailEnabled: on }) }).catch(() => null)
    if (!res?.ok) setEmailEnabled(!on)
  }
  useEffect(() => {
    fetch('/api/my-works/users').then(r => r.ok ? r.json() : null).then(d => {
      if (d) setUsers(d.users ?? [])
    }).catch(() => {})
  }, [])
  // src/app/page.tsx re-broadcasts the 'my-works' realtime topic (someone assigned/updated a
  // shared task) as this window event.
  useEffect(() => {
    const onChange = () => { load() }
    window.addEventListener('my-works-changed', onChange)
    return () => window.removeEventListener('my-works-changed', onChange)
  }, [load])
  const ctxValue = useMemo(() => ({ meId, users, byId: new Map(users.map(u => [u.id, u])) }), [meId, users])

  const sorted = useMemo(() => [...todos].sort((a, b) => a.sortOrder - b.sortOrder || b.createdAt.localeCompare(a.createdAt)), [todos])
  const types = useMemo(() => Array.from(new Set(todos.map(t => t.type).filter((t): t is string => !!t))).sort(), [todos])
  const today = todayKey()
  const overdueCount = todos.filter(t => isOverdue(t, today)).length
  const assignedCount = todos.filter(t => !isOwnTask(t, meId) && t.status !== 'DONE').length

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    return sorted.filter(t =>
      (!q || t.title.toLowerCase().includes(q) || (t.notes ?? '').toLowerCase().includes(q) || (t.guestName ?? '').toLowerCase().includes(q) || (t.dealName ?? '').toLowerCase().includes(q) || (t.type ?? '').toLowerCase().includes(q)) &&
      (!priorityFilter.length || priorityFilter.includes(t.priority)) &&
      (!typeFilter.length || (t.type && typeFilter.includes(t.type))) &&
      (!overdueOnly || isOverdue(t, today)) &&
      matchesDue(t, due, today) &&
      taskSourceMatches(origin, t.freshsalesTaskId) &&
      (source === 'all' || (source === 'mine') === isOwnTask(t, meId)))
  }, [sorted, search, priorityFilter, typeFilter, overdueOnly, due, today, source, meId, origin])
  const hasFreshsales = todos.some(t => t.freshsalesTaskId)

  const activeFilters = priorityFilter.length + typeFilter.length + (overdueOnly ? 1 : 0) + (source !== 'all' ? 1 : 0) + (origin !== 'all' ? 1 : 0)

  function openCreate(status: Status = 'TODO', day?: string) {
    setEditing(null); setForm({ ...emptyForm(status), ...(day ? { startDate: day, dueDate: day } : {}) }); setFormError(''); setModalOpen(true)
  }
  function openEdit(t: Todo) {
    setEditing(t)
    const at = t.dueAt ? new Date(t.dueAt) : null
    setForm({
      title: t.title, notes: t.notes ?? '', type: t.type ?? '',
      startDate: t.startDate ? dayKey(t.startDate) : '',
      // With a due time the end date is that moment's local day (what the time input is relative to)
      dueDate: at ? `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}` : t.dueDate ? dayKey(t.dueDate) : '',
      dueTime: at ? `${pad2(at.getHours())}:${pad2(at.getMinutes())}` : '',
      priority: t.priority, status: t.status, attachments: t.attachments ?? [], subtasks: t.subtasks ?? [], assigneeIds: t.assigneeIds ?? [], recurrence: t.recurrence ?? '',
      taskType: t.taskType ?? '', outcome: t.outcome ?? '',
    })
    setFormError(''); setModalOpen(true)
  }

  async function save() {
    if (!form.title.trim()) { setFormError('Task name is required'); return }
    if (uploadBusy) return
    if (form.startDate && form.dueDate && form.dueDate < form.startDate) { setFormError('End date must be on or after the start date'); return }
    if (form.recurrence && !form.startDate && !form.dueDate) { setFormError('A repeating task needs a start or end date'); return }
    setSaving(true); setFormError('')
    const ro = !!editing && !isOwnTask(editing, meId)
    const { dueTime: _t, taskType, outcome, ...rest } = form
    const dueAt = dueAtOf(form)
    const payload = ro
      ? { status: form.status, attachments: form.attachments, startDate: form.startDate || null, dueDate: form.dueDate || null, dueAt, ...(editing?.dealId ? { outcome: outcome || null } : {}) }
      : {
        ...rest, startDate: form.startDate || null, dueDate: form.dueDate || null, dueAt, recurrence: form.recurrence || null,
        ...(editing?.dealId ? { taskType: taskType || null, outcome: outcome || null } : {}),
      }
    const res = await fetch(editing ? `/api/my-works/${editing.id}` : '/api/my-works', {
      method: editing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const data = await res.json()
    setSaving(false)
    if (!res.ok) { setFormError(data.error ?? 'An error occurred'); return }
    setTodos(ts => editing ? ts.map(x => x.id === editing.id ? data.todo : x) : [data.todo, ...ts])
    setModalOpen(false)
  }

  async function remove(t: Todo) {
    if (!(await confirm({ title: `Delete "${t.title}"?`, destructive: true }))) return
    const res = await fetch(`/api/my-works/${t.id}`, { method: 'DELETE' })
    if (res.ok) { setTodos(ts => ts.filter(x => x.id !== t.id)); setModalOpen(false) }
    else toast.error((await res.json().catch(() => null))?.error ?? 'Failed to delete task')
  }

  async function changeStatus(t: Todo, status: Status) {
    // Optimistic — roll back if the server refuses.
    setTodos(ts => ts.map(x => x.id === t.id ? { ...x, status } : x))
    const res = await fetch(`/api/my-works/${t.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
    })
    if (res.ok) { const { todo } = await res.json(); setTodos(ts => ts.map(x => x.id === t.id ? todo : x)) }
    else setTodos(ts => ts.map(x => x.id === t.id ? t : x))
  }

  // Inline List view edits (cells + sub tasks) — optimistic, rolled back on failure.
  async function patchTodo(t: Todo, patch: Partial<Todo>) {
    setTodos(ts => ts.map(x => x.id === t.id ? { ...x, ...patch } : x))
    const res = await fetch(`/api/my-works/${t.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    })
    if (res.ok) { const { todo } = await res.json(); setTodos(ts => ts.map(x => x.id === t.id ? todo : x)) }
    else {
      setTodos(ts => ts.map(x => x.id === t.id ? t : x))
      toast.error((await res.json().catch(() => null))?.error ?? 'Failed to save')
    }
  }
  const changeSubtasks = (t: Todo, subtasks: Subtask[]) => patchTodo(t, { subtasks })

  async function moveDates(t: Todo, startDate: string | null, dueDate: string | null) {
    setTodos(ts => ts.map(x => x.id === t.id ? { ...x, startDate, dueDate } : x))
    const res = await fetch(`/api/my-works/${t.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ startDate, dueDate }),
    })
    if (res.ok) { const { todo } = await res.json(); setTodos(ts => ts.map(x => x.id === t.id ? todo : x)) }
    else setTodos(ts => ts.map(x => x.id === t.id ? t : x))
  }

  async function reorder(status: Status, ids: string[]) {
    // A task assigned to me keeps its owner's column order, so dropping it only changes its
    // status; the reorder route below ignores ids I don't own.
    for (const t of todos) if (!isOwnTask(t, meId) && ids.includes(t.id) && t.status !== status) changeStatus(t, status)
    // Kanban only sees the filtered cards; keep hidden ones of that column after them so
    // their relative order survives.
    const shown = new Set(ids)
    const hidden = sorted.filter(t => t.status === status && !shown.has(t.id)).map(t => t.id)
    const full = [...ids, ...hidden]
    const prev = todos
    const pos = new Map(full.map((id, i) => [id, i]))
    setTodos(ts => ts.map(x => pos.has(x.id) ? { ...x, status, sortOrder: pos.get(x.id)! } : x))
    const res = await fetch('/api/my-works/reorder', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, ids: full }),
    })
    if (!res.ok) setTodos(prev)
    else if (prev.some(t => pos.has(t.id) && t.status !== status)) load() // refresh completedAt
  }

  const toggle = <T,>(arr: T[], v: T) => arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]
  const labelCls = 'text-xs font-semibold text-muted-foreground uppercase tracking-wide'

  // Open task belongs to someone else (assigned to me): progress-only modal.
  const ro = !!editing && !isOwnTask(editing, meId)
  const canProgress = !editing || canProgressTask(editing, meId)
  const disabledCls = 'disabled:bg-muted/50 disabled:text-muted-foreground disabled:opacity-100 disabled:cursor-not-allowed'

  return (
    <WorksContext.Provider value={ctxValue}>
    <div className="space-y-5">
      {/* Title */}
      <div className="flex items-center gap-3">
        <div className="h-11 w-11 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shadow-sm">
          <ListTodo className="h-6 w-6" />
        </div>
        <div>
          <h2 className="text-2xl font-bold tracking-tight">My Works</h2>
          <p className="text-muted-foreground text-sm">
            Your tasks and tasks assigned to you
            {assignedCount > 0 && <> · <button onClick={() => setSource(s => s === 'assigned' ? 'all' : 'assigned')} className="font-medium text-info hover:underline">{assignedCount} assigned to you</button></>}
            {overdueCount > 0 && <> · <span className="font-medium text-destructive">{overdueCount} overdue</span></>}
          </p>
        </div>
      </div>

      {/* View tabs + actions */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 border-b">
        <div className="flex gap-1 -mb-px overflow-x-auto md:overflow-visible">
          {VIEWS.map(v => (
            <button key={v.key} onClick={() => changeView(v.key)} aria-pressed={view === v.key}
              className={`shrink-0 whitespace-nowrap flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${view === v.key ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
              <v.icon className="h-4 w-4" />{v.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 pb-2">
          <div className="relative w-full sm:w-auto sm:flex-1 md:flex-none">
            <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-9 w-full md:w-48" aria-label="Search tasks"
              placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <DueDateFilter value={due} onChange={changeDue} today={today} />
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" className={activeFilters ? 'border-primary text-primary-strong' : ''}>
                <Filter />Filter{activeFilters > 0 && <span className="text-xs bg-primary text-primary-foreground rounded-full px-1.5">{activeFilters}</span>}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 space-y-4">
              <div className="space-y-2">
                <p className={labelCls}>Show</p>
                <div className="flex flex-wrap gap-1.5">
                  {([['all', 'All'], ['mine', 'Created by me'], ['assigned', 'Assigned to me']] as const).map(([k, l]) => (
                    <button key={k} onClick={() => setSource(k)} aria-pressed={source === k}
                      className={`px-2.5 py-1 rounded-md border text-xs font-medium ${source === k ? 'bg-primary/10 border-primary/40 text-primary-strong' : 'text-muted-foreground hover:bg-muted'}`}>{l}</button>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                <p className={labelCls}>Priority</p>
                <div className="flex flex-wrap gap-1.5">
                  {PRIORITIES.map(p => (
                    <button key={p.key} onClick={() => setPriorityFilter(f => toggle(f, p.key))} aria-pressed={priorityFilter.includes(p.key)}
                      className={`px-2.5 py-1 rounded-md border text-xs font-medium ${priorityFilter.includes(p.key) ? p.cls : 'text-muted-foreground hover:bg-muted'}`}>{p.label}</button>
                  ))}
                </div>
              </div>
              {types.length > 0 && (
                <div className="space-y-2">
                  <p className={labelCls}>Type</p>
                  <div className="flex flex-wrap gap-1.5">
                    {types.map(t => (
                      <button key={t} onClick={() => setTypeFilter(f => toggle(f, t))} aria-pressed={typeFilter.includes(t)}
                        className={`px-2.5 py-1 rounded-md border text-xs font-medium ${typeFilter.includes(t) ? 'bg-primary/10 border-primary/40 text-primary-strong' : 'text-muted-foreground hover:bg-muted'}`}>{t}</button>
                    ))}
                  </div>
                </div>
              )}
              {(hasFreshsales || origin !== 'all') && (
                <div className="space-y-2">
                  <p className={labelCls}>Source</p>
                  <div className="flex flex-wrap gap-1.5">
                    {(['all', 'erp', 'freshsales'] as const).map(k => (
                      <button key={k} onClick={() => setOrigin(k)} aria-pressed={origin === k}
                        className={`px-2.5 py-1 rounded-md border text-xs font-medium ${origin === k ? 'bg-primary/10 border-primary/40 text-primary-strong' : 'text-muted-foreground hover:bg-muted'}`}>{TASK_SOURCE_LABEL[k]}</button>
                    ))}
                  </div>
                </div>
              )}
              <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                <input type="checkbox" className="h-4 w-4 accent-primary" checked={overdueOnly} onChange={e => setOverdueOnly(e.target.checked)} />
                Overdue only
              </label>
              {activeFilters > 0 && (
                <Button variant="link" size="sm" onClick={() => { setPriorityFilter([]); setTypeFilter([]); setOverdueOnly(false); setSource('all'); setOrigin('all') }} className="h-auto p-0 text-xs text-muted-foreground hover:text-foreground underline">Clear filters</Button>
              )}
            </PopoverContent>
          </Popover>
          {emailEnabled !== null && (
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="icon" title="Email notifications" aria-label="Email notifications" className={emailEnabled ? '' : 'text-muted-foreground'}>
                  <Mail />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72 space-y-2">
                <p className={labelCls}>Email notifications</p>
                <label className="flex items-start gap-2 text-sm cursor-pointer select-none">
                  <input type="checkbox" className="h-4 w-4 mt-0.5 accent-primary" checked={emailEnabled} onChange={e => toggleEmail(e.target.checked)} />
                  <span>Email me when someone assigns me a task, or completes a task I assigned</span>
                </label>
                <p className="text-xs text-muted-foreground">Bell and push notifications are always on.</p>
              </PopoverContent>
            </Popover>
          )}
          <Button onClick={() => openCreate()} className="gap-1.5 bg-foreground hover:bg-foreground/90 text-background">
            <Plus />New Task
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="rounded-lg border overflow-hidden animate-pulse">
          {[...Array(4)].map((_, i) => <div key={i} className="px-5 py-4 border-t first:border-t-0 flex gap-4"><div className="h-4 w-4 rounded bg-muted" /><div className="h-4 w-64 rounded bg-muted" /></div>)}
        </div>
      ) : view === 'list' ? (
        <ListView todos={visible} onAdd={openCreate} onEdit={openEdit} onDelete={remove} onStatus={changeStatus} onSubtasks={changeSubtasks} onPatch={patchTodo} types={types} onOpenDeal={onOpenDeal} />
      ) : view === 'kanban' ? (
        <KanbanView todos={visible} onAdd={openCreate} onEdit={openEdit} onReorder={reorder} onSubtasks={changeSubtasks} onOpenDeal={onOpenDeal} />
      ) : view === 'calendar' ? (
        <CalendarView todos={visible} onEdit={openEdit} onCreateOn={day => openCreate('TODO', day)} onMove={moveDates} onSubtasks={changeSubtasks} onOpenDeal={onOpenDeal} />
      ) : (
        <TimelineView todos={visible} onEdit={openEdit} onOpenDeal={onOpenDeal} />
      )}

      <Dialog open={modalOpen} onOpenChange={o => { if (!o) setModalOpen(false) }}>
          {/* Existing task = wide ClickUp-style layout: details left, Activity panel right. */}
          <DialogContent aria-describedby={undefined} onInteractOutside={e => e.preventDefault()}
            className={`p-0 gap-0 overflow-hidden flex flex-col ${editing ? 'sm:max-w-6xl h-[90vh]' : 'sm:max-w-lg'}`}>
            <div className="flex items-center px-6 py-4 pr-12 border-b shrink-0">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <ListTodo className="h-4 w-4 text-primary" />
                <DialogTitle className="font-bold text-sm leading-normal">{ro ? 'Task' : editing ? 'Edit Task' : 'New Task'}</DialogTitle>
                {ro && editing?.user && <span className="text-xs text-info">Assigned by {userLabel(editing.user)}</span>}
              </div>
            </div>
            <div className={editing ? 'flex-1 min-h-0 flex flex-col md:flex-row overflow-y-auto md:overflow-hidden' : ''}>
            <div className={editing ? 'md:flex-1 md:min-w-0 md:min-h-0 flex flex-col' : ''}>
            <div className={`px-6 py-5 space-y-4 ${editing ? 'md:flex-1 md:overflow-y-auto' : 'max-h-[70vh] overflow-y-auto'}`}>
              {formError && <p className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-lg px-3 py-2">{formError}</p>}
              {ro && (
                <p className="text-xs text-warning bg-warning/10 border border-warning/30 rounded-lg px-3 py-2">
                  {canProgress ? 'You can update the status, estimation dates, add files and tick sub tasks. Other fields belong to the task owner. Date changes are logged in Activity.' : 'Only sub tasks are assigned to you — tick them or change their dates from the List view.'}
                </p>
              )}
              {editing?.dealId && (
                <div className="rounded-lg border bg-muted/40 px-3 py-2.5 space-y-2.5">
                  <div className="flex items-start gap-2">
                    <Handshake className="h-4 w-4 mt-0.5 shrink-0 text-primary" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] text-muted-foreground">Sales Pipeline deal{editing.freshsalesTaskId ? ' · task from Freshsales' : ''}</p>
                      <p className="text-sm font-medium break-words">{editing.dealName ?? 'Deal'}</p>
                      {editing.guestName && <p className="text-xs text-muted-foreground break-words">Guest: <span className="font-medium text-foreground">{editing.guestName}</span></p>}
                    </div>
                    {onOpenDeal && <Button size="sm" variant="outline" className="h-7 px-2 text-xs shrink-0" onClick={() => { setModalOpen(false); onOpenDeal(editing.dealId!) }}>Open deal</Button>}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="work-task-type" className={labelCls}>Task type</Label>
                      <NativeSelect id="work-task-type" disabled={ro} className={disabledCls} value={form.taskType} onChange={e => setForm(f => ({ ...f, taskType: e.target.value }))}>
                        <option value="">Select a type</option>
                        {(form.taskType && !TASK_TYPES.includes(form.taskType as never) ? [form.taskType, ...TASK_TYPES] : TASK_TYPES).map(t => <option key={t} value={t}>{t}</option>)}
                      </NativeSelect>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="work-outcome" className={labelCls}>Outcome</Label>
                      <NativeSelect id="work-outcome" disabled={!canProgress} className={disabledCls} value={form.outcome} onChange={e => setForm(f => ({ ...f, outcome: e.target.value }))}>
                        <option value="">Select an outcome</option>
                        {(form.outcome && !TASK_OUTCOMES.includes(form.outcome as never) ? [form.outcome, ...TASK_OUTCOMES] : TASK_OUTCOMES).map(o => <option key={o} value={o}>{o}</option>)}
                      </NativeSelect>
                    </div>
                  </div>
                </div>
              )}
              {/* Owner-only fields; the disabled fieldset makes them read-only on the Assigned board. */}
              <fieldset disabled={ro} className="space-y-4 min-w-0">
              <div className="space-y-1.5">
                <Label htmlFor="work-title" className={labelCls}>Task Name</Label>
                <Input id="work-title" autoFocus={!ro} className={`${disabledCls} ${editing ? 'h-11 text-lg md:text-lg font-semibold' : ''}`} value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
                  onKeyDown={e => { if (e.key === 'Enter') save() }} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="work-notes" className={labelCls}>Description</Label>
                <Textarea id="work-notes" rows={3} className={`resize-none ${disabledCls}`}
                  value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} />
              </div>
              </fieldset>
              {/* Estimation stays editable for assignees on the task. */}
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_7.5rem] gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="work-start-date" className={labelCls}>Start Date</Label>
                  <Input id="work-start-date" type="date" disabled={!canProgress} className={disabledCls} value={form.startDate} onChange={e => setForm(f => ({ ...f, startDate: e.target.value }))} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="work-end-date" className={labelCls}>End Date</Label>
                  <Input id="work-end-date" type="date" disabled={!canProgress} className={disabledCls} min={form.startDate || undefined} value={form.dueDate} onChange={e => setForm(f => ({ ...f, dueDate: e.target.value, ...(e.target.value ? {} : { dueTime: '' }) }))} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="work-due-time" className={labelCls}>Due Time</Label>
                  <Input id="work-due-time" type="time" disabled={!canProgress || !form.dueDate} className={disabledCls} value={form.dueTime}
                    title={form.dueDate ? 'Optional — you get a bell and phone reminder at this time' : 'Set an end date first'}
                    onChange={e => setForm(f => ({ ...f, dueTime: e.target.value }))} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="work-repeat" className={labelCls}>Repeat</Label>
                {/* Picking a repeat on an undated task starts it today, since the series runs off the date. */}
                <NativeSelect id="work-repeat" disabled={ro} className={disabledCls} value={form.recurrence}
                  onChange={e => { const recurrence = e.target.value as Recurrence | ''; setForm(f => ({ ...f, recurrence, ...(recurrence && !f.startDate && !f.dueDate ? { startDate: todayKey() } : {}) })) }}>
                  <option value="">Does not repeat</option>
                  {RECURRENCES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
                </NativeSelect>
                {form.recurrence && (form.startDate || form.dueDate) && (
                  <p className="text-xs text-muted-foreground">{repeatHint(form.recurrence, form.startDate || form.dueDate)}</p>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="work-status" className={labelCls}>Status</Label>
                  <NativeSelect id="work-status" disabled={!canProgress} className={disabledCls} value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value as Status }))}>
                    {STATUSES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="work-priority" className={labelCls}>Priority</Label>
                  <NativeSelect id="work-priority" disabled={ro} className={disabledCls} value={form.priority} onChange={e => setForm(f => ({ ...f, priority: e.target.value as Priority }))}>
                    {PRIORITIES.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="work-type" className={labelCls}>Type</Label>
                  <Input id="work-type" list="my-works-types" disabled={ro} className={disabledCls} placeholder="e.g. Report" value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value }))} />
                  <datalist id="my-works-types">{types.map(t => <option key={t} value={t} />)}</datalist>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="work-assignees" className={labelCls}>Assignees</Label>
                <div className="min-h-9 border border-input rounded-md shadow-xs px-3 flex items-center">
                  <AssigneePicker id="work-assignees" value={form.assigneeIds} readOnly={ro} onChange={assigneeIds => setForm(f => ({ ...f, assigneeIds }))} />
                </div>
              </div>
              {!ro && <div role="group" aria-labelledby="work-subtasks-label" className="space-y-1.5">
                <p id="work-subtasks-label" className={labelCls}>Sub Tasks{form.subtasks.length > 0 && ` (${form.subtasks.filter(s => s.done).length}/${form.subtasks.length})`}</p>
                <SubtasksField value={form.subtasks} onChange={subtasks => setForm(f => ({ ...f, subtasks }))} />
              </div>}
              {canProgress && <div role="group" aria-labelledby="work-attachments-label" className="space-y-1.5">
                <p id="work-attachments-label" className={labelCls}>Attachments{form.attachments.length > 0 && ` (${form.attachments.length})`}</p>
                <AttachmentsField value={form.attachments} onChange={files => setForm(f => ({ ...f, attachments: files }))}
                  uploadPrefix={uploadPrefix} onBusyChange={setUploadBusy}
                  lockedUrls={ro ? new Set((editing?.attachments ?? []).map(a => a.url)) : undefined} />
              </div>}
            </div>
            <div className="flex flex-wrap items-center gap-2 px-6 py-4 border-t bg-muted/40 shrink-0">
              {editing && !ro && (
                <Button variant="ghost" onClick={() => remove(editing)} className="gap-1.5 px-3 text-destructive hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/10">
                  <Trash2 />Delete
                </Button>
              )}
              <div className="ml-auto flex gap-2">
                <Button variant="outline" onClick={() => setModalOpen(false)}>Cancel</Button>
                {canProgress && <Button onClick={save} loading={saving} disabled={uploadBusy} className="px-5 font-semibold">
                  {saving ? 'Saving…' : uploadBusy ? 'Uploading…' : editing ? 'Save' : 'Create Task'}
                </Button>}
              </div>
            </div>
            </div>
            {editing && (
              <aside className="h-[75vh] md:h-auto md:w-[400px] shrink-0 border-t md:border-t-0 md:border-l bg-muted/30 min-h-0">
                <ActivityField todoId={editing.id} uploadPrefix={uploadPrefix} createdAt={editing.createdAt}
                  createdBy={{ id: editing.userId, user: editing.user ?? users.find(u => u.id === editing.userId) }} />
              </aside>
            )}
            </div>
          </DialogContent>
      </Dialog>
    </div>
    </WorksContext.Provider>
  )
}
