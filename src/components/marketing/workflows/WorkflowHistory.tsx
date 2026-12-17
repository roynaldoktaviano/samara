'use client'

import { useCallback, useEffect, useState } from 'react'
import { format } from 'date-fns'
import { ChevronLeft, ChevronRight, Loader2, RefreshCw, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { STEP_INFO, findStep, stepTitle, type StepType, type WorkflowStep } from '@/lib/workflow-def'

interface Person { id: string; name: string | null; email: string | null; isTest: boolean; status: 'ACTIVE' | 'COMPLETED' | 'STOPPED'; stopReason: string | null; currentStepId: string | null; waitingStepId: string | null; nextRunAt: string; startedAt: string; finishedAt: string | null }
interface Log { id: string; stepId: string; stepType: StepType; status: 'RUNNING' | 'DONE' | 'SENT' | 'SKIPPED' | 'FAILED'; message: string | null; openedAt: string | null; clickedAt: string | null; bouncedAt: string | null; createdAt: string; enrollment: { name: string | null; email: string | null; isTest: boolean } }

const PERSON_STATUS: Record<Person['status'], { label: string; tone: StatusTone }> = { ACTIVE: { label: 'In progress', tone: 'info' }, COMPLETED: { label: 'Finished', tone: 'success' }, STOPPED: { label: 'Left early', tone: 'neutral' } }
const LOG_STATUS: Record<Log['status'], { label: string; tone: StatusTone }> = { RUNNING: { label: 'Running', tone: 'info' }, DONE: { label: 'Done', tone: 'success' }, SENT: { label: 'Sent', tone: 'success' }, SKIPPED: { label: 'Skipped', tone: 'warning' }, FAILED: { label: 'Failed', tone: 'destructive' } }
const when = (d: string) => format(new Date(d), 'd MMM yyyy, HH:mm')

/** One page of `url`, with search, a status filter and paging. */
function useRows<T>(url: string) {
  const [q, setQ] = useState(''), [status, setStatus] = useState(''), [page, setPage] = useState(1)
  const [data, setData] = useState<{ total: number; pageSize: number; rows: T[] } | null>(null)
  const [loading, setLoading] = useState(true), [error, setError] = useState(false), [tick, setTick] = useState(0)
  useEffect(() => {
    const ctl = new AbortController()
    const t = setTimeout(async () => {
      setLoading(true)
      try {
        const r = await fetch(`${url}?${new URLSearchParams({ page: String(page), ...(q.trim() && { q: q.trim() }), ...(status && { status }) })}`, { signal: ctl.signal })
        if (!r.ok) throw new Error()
        setData(await r.json()); setError(false)
      } catch { if (!ctl.signal.aborted) setError(true) } finally { if (!ctl.signal.aborted) setLoading(false) }
    }, q ? 250 : 0)
    return () => { clearTimeout(t); ctl.abort() }
  }, [url, q, status, page, tick])
  const reload = useCallback(() => setTick(n => n + 1), [])
  return { q, setQ: (v: string) => { setQ(v); setPage(1) }, status, setStatus: (v: string) => { setStatus(v); setPage(1) }, page, setPage, data, loading, error, reload }
}

function Shell<T>({ t, statuses, empty, head, children }: { t: ReturnType<typeof useRows<T>>; statuses: Record<string, { label: string }>; empty: string; head: string[]; children: React.ReactNode }) {
  const pages = t.data ? Math.max(1, Math.ceil(t.data.total / t.data.pageSize)) : 1
  return (
    <div className="h-full overflow-auto p-4 md:p-6">
      <div className="mx-auto max-w-6xl space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1 sm:max-w-xs"><Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input value={t.q} onChange={e => t.setQ(e.target.value)} placeholder="Search name or email" aria-label="Search name or email" className="pl-9" /></div>
          <NativeSelect aria-label="Status" value={t.status} onChange={e => t.setStatus(e.target.value)} className="w-40"><option value="">All statuses</option>{Object.entries(statuses).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}</NativeSelect>
          <Button variant="outline" size="icon" aria-label="Refresh" title="Refresh" onClick={t.reload}>{t.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</Button>
          {t.data && <span className="ml-auto text-xs tabular-nums text-muted-foreground">{t.data.total.toLocaleString('en-US')} total</span>}
        </div>
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader><TableRow>{head.map((h, i) => <TableHead key={i}>{h}</TableHead>)}</TableRow></TableHeader>
            <TableBody>
              {t.data?.rows.length ? children : (
                <TableRow><TableCell colSpan={head.length} className="py-12 text-center text-sm text-muted-foreground">{t.error ? 'Could not load this. Press refresh to try again.' : !t.data ? 'Loading…' : t.q || t.status ? 'Nothing matches this search.' : empty}</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 text-sm">
            <Button variant="outline" size="icon" aria-label="Previous page" disabled={t.page <= 1} onClick={() => t.setPage(t.page - 1)}><ChevronLeft className="h-4 w-4" /></Button>
            <span className="tabular-nums text-muted-foreground">{t.page} / {pages}</span>
            <Button variant="outline" size="icon" aria-label="Next page" disabled={t.page >= pages} onClick={() => t.setPage(t.page + 1)}><ChevronRight className="h-4 w-4" /></Button>
          </div>
        )}
      </div>
    </div>
  )
}

const Contact = ({ name, email, isTest }: { name: string | null; email: string | null; isTest: boolean }) => (
  <div className="min-w-0"><p className="flex items-center gap-1.5 font-medium">{name || email || 'No name'}{isTest && <StatusBadge tone="purple" size="sm">Test</StatusBadge>}</p>{name && email && <p className="text-xs text-muted-foreground">{email}</p>}</div>
)

export function EnrollmentHistory({ workflowId, steps, live }: { workflowId: string; steps: WorkflowStep[]; live: boolean }) {
  const t = useRows<Person>(`/api/marketing/workflows/${workflowId}/enrollments`)
  const confirm = useConfirm()
  const remove = async (p: Person) => {
    if (!(await confirm({ title: `Take ${p.name || p.email || 'this contact'} out?`, description: 'They get nothing more from this workflow.', confirmLabel: 'Take out', destructive: true }))) return
    const r = await fetch(`/api/marketing/workflows/${workflowId}/enrollments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: p.id }) })
    if (r.ok) toast.success('Taken out of the workflow')
    else toast.error((await r.json().catch(() => null))?.error ?? 'Could not take them out')
    t.reload()
  }
  return (
    <Shell t={t} statuses={PERSON_STATUS} empty="Nobody has entered this workflow yet." head={['Contact', 'Entered', 'Status', 'Where they are', '']}>
      {t.data?.rows.map(p => {
        const at = p.currentStepId ? findStep(steps, p.currentStepId) : null
        return (
          <TableRow key={p.id}>
            <TableCell><Contact {...p} /></TableCell>
            <TableCell className="whitespace-nowrap tabular-nums">{when(p.startedAt)}</TableCell>
            <TableCell><StatusBadge tone={PERSON_STATUS[p.status].tone}>{PERSON_STATUS[p.status].label}</StatusBadge></TableCell>
            <TableCell className="text-muted-foreground">
              {p.status === 'ACTIVE' ? <>{at ? stepTitle(at) : 'Starting'}{p.waitingStepId && <span className="block text-xs">{live ? `Until ${when(p.nextRunAt)}` : 'On hold: the workflow is not published'}</span>}</>
                : <>{p.stopReason ?? 'Reached the end'}{p.finishedAt && <span className="block text-xs tabular-nums">{when(p.finishedAt)}</span>}</>}
            </TableCell>
            <TableCell className="text-right">{p.status === 'ACTIVE' && <Button variant="ghost" size="sm" onClick={() => remove(p)}>Take out</Button>}</TableCell>
          </TableRow>
        )
      })}
    </Shell>
  )
}

export function ExecutionLogs({ workflowId, steps }: { workflowId: string; steps: WorkflowStep[] }) {
  const t = useRows<Log>(`/api/marketing/workflows/${workflowId}/logs`)
  return (
    <Shell t={t} statuses={LOG_STATUS} empty="No step has run yet." head={['Time', 'Contact', 'Step', 'Result', 'Details']}>
      {t.data?.rows.map(l => {
        const s = findStep(steps, l.stepId)
        const seen = l.bouncedAt ? 'Bounced' : l.clickedAt ? 'Clicked' : l.openedAt ? 'Opened' : null
        return (
          <TableRow key={l.id}>
            <TableCell className="whitespace-nowrap tabular-nums">{when(l.createdAt)}</TableCell>
            <TableCell><Contact {...l.enrollment} /></TableCell>
            <TableCell>{s ? stepTitle(s) : `${STEP_INFO[l.stepType]?.label ?? l.stepType} (removed)`}</TableCell>
            <TableCell><span className="flex flex-wrap gap-1"><StatusBadge tone={LOG_STATUS[l.status].tone}>{LOG_STATUS[l.status].label}</StatusBadge>{seen && <StatusBadge tone={l.bouncedAt ? 'destructive' : 'info'}>{seen}</StatusBadge>}</span></TableCell>
            <TableCell className="max-w-md whitespace-normal text-muted-foreground">{l.message}</TableCell>
          </TableRow>
        )
      })}
    </Shell>
  )
}
