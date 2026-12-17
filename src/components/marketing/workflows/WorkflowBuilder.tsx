'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { ArrowLeft, FlaskConical, Loader2, Minus, Plus, Save, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { StatusBadge } from '@/components/ui/status-badge'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTenantBrands } from '@/hooks/useTenantBrands'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import {
  TRIGGER_INFO, countSteps, createStep, duplicateStep, findStep, insertStep, moveStep, removeStep, stepTitle, updateStep, walkSteps, workflowProblems,
  type StepType, type WorkflowSettings, type WorkflowStep, type WorkflowTrigger,
} from '@/lib/workflow-def'
import { WorkflowCanvas } from './WorkflowCanvas'
import { EnrollmentHistory, ExecutionLogs } from './WorkflowHistory'
import { ActionPicker, StepPanel, TriggerPanel } from './WorkflowPanel'
import type { Selection, WorkflowDetail, WorkflowOptions } from './shared'

interface Draft { name: string; trigger: WorkflowTrigger | null; steps: WorkflowStep[]; settings: WorkflowSettings }
const draftOf = (w: WorkflowDetail): Draft => ({ name: w.name, trigger: w.trigger, steps: w.steps, settings: w.settings })
/** Edits left behind by opening another menu — put back when the workflow is opened again in this tab. */
const unsaved = new Map<string, { draft: Draft; base: string }>()

const brandLabel = (b: string) => WHATSAPP_BRAND_LABELS[b as WhatsappBrand] ?? b
const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25]

export function WorkflowBuilder({ id, onBack }: { id: string; onBack: () => void }) {
  const brands = useTenantBrands(), confirm = useConfirm()
  const [wf, setWf] = useState<WorkflowDetail | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [options, setOptions] = useState<WorkflowOptions | null>(null)
  const [failed, setFailed] = useState(false)
  const [tab, setTab] = useState('builder')
  const [selection, setSelection] = useState<Selection>(null)
  const [zoom, setZoom] = useState(1)
  const [saving, setSaving] = useState(false), [testing, setTesting] = useState(false)

  const load = useCallback(async () => {
    const r = await fetch(`/api/marketing/workflows/${id}`).catch(() => null)
    if (!r?.ok) { setFailed(true); return }
    const w: WorkflowDetail = await r.json()
    setWf(w)
    return w
  }, [id])
  useEffect(() => {
    let live = true
    load().then(w => {
      if (!w || !live) return
      const kept = unsaved.get(id)
      unsaved.delete(id)
      if (kept && kept.base === w.updatedAt) { setDraft(kept.draft); toast.info('Your unsaved changes are back') } else setDraft(draftOf(w))
      if (!w.trigger && !kept) setSelection({ kind: 'trigger' })
    })
    fetch('/api/marketing/workflows/options').then(r => r.ok ? r.json() : null).then(o => { if (live && o) setOptions(o) }).catch(() => {})
    return () => { live = false }
  }, [id, load])

  const dirty = !!wf && !!draft && JSON.stringify(draft) !== JSON.stringify(draftOf(wf))
  const latest = useRef({ dirty, draft, base: wf?.updatedAt })
  useEffect(() => { latest.current = { dirty, draft, base: wf?.updatedAt } })
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (latest.current.dirty) e.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      const l = latest.current
      if (l.dirty && l.draft && l.base) unsaved.set(id, { draft: l.draft, base: l.base })
    }
  }, [id])

  const problems = useMemo(() => draft ? workflowProblems(draft.trigger, draft.steps) : [], [draft])

  if (failed) return <div className="p-10 text-center text-sm text-muted-foreground"><p>This workflow could not be opened.</p><Button variant="outline" className="mt-3" onClick={onBack}>Back to workflows</Button></div>
  if (!wf || !draft) return <div className="grid h-60 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>

  const active = wf.status === 'ACTIVE', inside = wf.stats.people.ACTIVE ?? 0
  const setSteps = (fn: (s: WorkflowStep[]) => WorkflowStep[]) => setDraft(d => d && { ...d, steps: fn(d.steps) })
  const problemOf = (stepId: string) => problems.find(p => p.stepId === stepId)?.message

  const showProblem = () => {
    const p = problems[0]
    setTab('builder')
    setSelection(p.stepId === 'trigger' ? { kind: 'trigger' } : p.stepId === 'steps' ? { kind: 'add', pos: { parentId: null, index: 0 } } : { kind: 'step', id: p.stepId })
    toast.error(`${p.message}${problems.length > 1 ? ` (and ${problems.length - 1} more to finish)` : ''}`)
  }

  const save = async (status: 'ACTIVE' | 'DRAFT' = wf.status): Promise<boolean> => {
    if (status === 'ACTIVE' && problems.length) { showProblem(); return false }
    if (!draft.name.trim()) { toast.error('Give the workflow a name'); return false }
    setSaving(true)
    try {
      const r = await fetch(`/api/marketing/workflows/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...draft, status, baseUpdatedAt: wf.updatedAt }) })
      const data = await r.json().catch(() => null)
      if (!r.ok) { toast.error(data?.error ?? 'Could not save'); return false }
      const w = await load()
      if (w) setDraft(draftOf(w))
      toast.success(status !== wf.status ? (status === 'ACTIVE' ? 'Published' : 'Back to draft: nothing is sent') : 'Saved')
      return true
    } catch { toast.error('Could not save. Check your connection.'); return false } finally { setSaving(false) }
  }

  const togglePublish = async (on: boolean) => {
    if (on) {
      if (problems.length) { showProblem(); return }
      const what = TRIGGER_INFO[draft.trigger!.type]
      if (!(await confirm({
        title: `Publish “${draft.name}”?`, confirmLabel: 'Publish',
        description: `From now on, every contact with “${what.label}” enters by itself, and the emails go to them without anyone checking.${inside ? ` ${inside} ${inside === 1 ? 'person' : 'people'} still inside will continue, and steps that are overdue run right away.` : ''}`,
      }))) return
      await save('ACTIVE')
    } else {
      if (!(await confirm({ title: 'Back to draft?', confirmLabel: 'Back to draft', description: inside ? `Nobody new enters. ${inside} ${inside === 1 ? 'person stays' : 'people stay'} where they are and get nothing until you publish again.` : 'Nobody new enters until you publish again.' }))) return
      await save('DRAFT')
    }
  }

  const addStep = (type: StepType) => {
    if (selection?.kind !== 'add') return
    let step = createStep(type)
    if (type === 'EMAIL') {
      // Same sender as the emails already in here
      let from: Partial<WorkflowStep> = {}
      walkSteps(draft.steps, s => { if (s.type === 'EMAIL' && s.fromEmail) from = { fromEmail: s.fromEmail, fromName: s.fromName, emailKind: s.emailKind } })
      if (!from.fromEmail && options?.senders.length === 1) from = options.senders[0]
      step = { ...step, ...from }
    }
    const pos = selection.pos
    setSteps(s => insertStep(s, pos, step))
    setSelection({ kind: 'step', id: step.id })
  }
  const deleteStep = async (s: WorkflowStep) => {
    const under = countSteps(s.yes ?? []) + countSteps(s.no ?? [])
    const here = wf.stats.steps[s.id]?.here ?? 0
    if ((under || here) && !(await confirm({
      title: `Delete “${stepTitle(s)}”?`, destructive: true,
      description: [under && `The ${under} step${under === 1 ? '' : 's'} in its Yes and No paths go too.`, here && `${here} ${here === 1 ? 'person is' : 'people are'} at this step and will leave the workflow.`].filter(Boolean).join(' '),
    }))) return
    setSteps(x => removeStep(x, s.id))
    setSelection(null)
  }
  const removeWorkflow = async () => {
    if (!(await confirm({ title: `Delete “${wf.name}”?`, description: `Its history and logs go too${inside ? `, and ${inside} ${inside === 1 ? 'person' : 'people'} inside get nothing more` : ''}. This cannot be undone.`, destructive: true }))) return
    const r = await fetch(`/api/marketing/workflows/${id}`, { method: 'DELETE' })
    if (!r.ok) { toast.error('Could not delete'); return }
    latest.current.dirty = false
    toast.success('Workflow deleted')
    onBack()
  }
  const back = async () => {
    if (dirty) {
      if (!(await confirm({ title: 'Leave without saving?', description: 'Your changes to this workflow are lost.', confirmLabel: 'Leave', destructive: true }))) return
      latest.current.dirty = false
    }
    onBack()
  }

  const step = selection?.kind === 'step' ? findStep(draft.steps, selection.id) : null
  const zoomBy = (d: -1 | 1) => setZoom(z => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(z) + d))])
  const setting = (key: keyof WorkflowSettings, label: string, hint: string) => (
    <div className="flex items-start justify-between gap-4 py-3">
      <div><Label htmlFor={`wf-${key}`}>{label}</Label><p className="mt-1 text-xs text-muted-foreground">{hint}</p></div>
      <Switch id={`wf-${key}`} checked={draft.settings[key]} onCheckedChange={v => setDraft({ ...draft, settings: { ...draft.settings, [key]: v } })} />
    </div>
  )

  return (
    <div className="-m-3 flex h-[calc(100dvh-3rem)] flex-col overflow-hidden bg-background sm:m-0 sm:h-[calc(100dvh-6rem)] sm:rounded-xl sm:border">
      <header className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2">
        <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" aria-label="Back to workflows" onClick={back}><ArrowLeft className="h-4 w-4" /></Button>
        <Input value={draft.name} maxLength={120} aria-label="Workflow name" onChange={e => setDraft({ ...draft, name: e.target.value })} className="h-9 min-w-0 flex-1 border-transparent bg-transparent text-sm font-semibold shadow-none hover:border-input sm:max-w-xs" />
        {dirty && <StatusBadge tone="warning">Unsaved</StatusBadge>}
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setTesting(true)}><FlaskConical className="h-4 w-4 sm:mr-1.5" /><span className="hidden sm:inline">Test workflow</span></Button>
          <Button size="sm" disabled={!dirty || saving} onClick={() => save()}>{saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Save className="mr-1.5 h-4 w-4" />}Save</Button>
          <label className="flex items-center gap-2 pl-1 text-sm font-medium"><span className={active ? 'text-success' : 'text-muted-foreground'}>{active ? 'Published' : 'Draft'}</span><Switch aria-label="Published" checked={active} disabled={saving} onCheckedChange={togglePublish} /></label>
        </div>
      </header>
      <div className="flex justify-start overflow-x-auto border-b bg-card px-3 py-1.5 sm:justify-center">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList><TabsTrigger value="builder">Builder</TabsTrigger><TabsTrigger value="settings">Settings</TabsTrigger><TabsTrigger value="history">Enrollment History</TabsTrigger><TabsTrigger value="logs">Execution Logs</TabsTrigger></TabsList>
        </Tabs>
      </div>

      <div className="relative min-h-0 flex-1">
        {tab === 'builder' && (
          <div className="flex h-full">
            <div className="relative min-w-0 flex-1">
              <WorkflowCanvas trigger={draft.trigger} steps={draft.steps} stats={wf.stats.steps} problems={problems} options={options} selection={selection} onSelect={setSelection} brandLabel={brandLabel} zoom={zoom} />
              <div className="absolute bottom-4 left-4 flex items-center rounded-lg border bg-card shadow-sm">
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Zoom out" disabled={zoom === ZOOMS[0]} onClick={() => zoomBy(-1)}><Minus className="h-4 w-4" /></Button>
                <button type="button" title="Back to 100%" onClick={() => setZoom(1)} className="w-12 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</button>
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Zoom in" disabled={zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => zoomBy(1)}><Plus className="h-4 w-4" /></Button>
              </div>
            </div>
            {selection?.kind === 'trigger' && <TriggerPanel trigger={draft.trigger} problem={problemOf('trigger')} brands={brands} brandLabel={brandLabel} onChange={trigger => setDraft({ ...draft, trigger })} onClose={() => setSelection(null)} />}
            {selection?.kind === 'add' && <ActionPicker onPick={addStep} onClose={() => setSelection(null)} middle={hasStepsAfter(draft.steps, selection.pos)} />}
            {step && <StepPanel key={step.id} step={step} problem={problemOf(step.id)} options={options} settings={draft.settings} onChange={p => setSteps(s => updateStep(s, step.id, p))} onMove={by => setSteps(s => moveStep(s, step.id, by))} onDuplicate={() => setSteps(s => duplicateStep(s, step.id))} onDelete={() => deleteStep(step)} onClose={() => setSelection(null)} />}
          </div>
        )}
        {tab === 'settings' && (
          <div className="h-full overflow-auto p-4 md:p-6">
            <div className="mx-auto max-w-2xl space-y-5">
              <section className="rounded-xl border bg-card px-5 py-2">
                <h2 className="pt-3 text-sm font-semibold">Take people out automatically</h2>
                <div className="divide-y">
                  {setting('stopOnReply', 'Stop when they reply', 'By email, WhatsApp, Instagram or Messenger. Out-of-office replies don’t count.')}
                  {setting('stopOnEnquiry', 'Stop when they send a new enquiry', 'Sales takes over from there.')}
                  {setting('stopOnBooking', 'Stop when they book', 'They become a guest, so nurture emails no longer fit.')}
                </div>
                <p className="border-t py-3 text-xs text-muted-foreground">Unsubscribed and bounced addresses always leave.</p>
              </section>
              <section className="rounded-xl border bg-card px-5 py-2">
                <h2 className="pt-3 text-sm font-semibold">Entering again</h2>
                {setting('allowReentry', 'Let the same person enter more than once', 'For example for every trip they take. Never twice at the same time.')}
              </section>
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-5 py-4">
                <div><h2 className="text-sm font-semibold">Delete this workflow</h2><p className="text-xs text-muted-foreground">Its history and logs go too.</p></div>
                <Button variant="outline" className="text-destructive hover:text-destructive" onClick={removeWorkflow}><Trash2 className="mr-1.5 h-4 w-4" />Delete</Button>
              </section>
            </div>
          </div>
        )}
        {tab === 'history' && <EnrollmentHistory workflowId={id} steps={wf.steps} live={active} />}
        {tab === 'logs' && <ExecutionLogs workflowId={id} steps={wf.steps} />}
      </div>

      {testing && <TestDialog id={id} steps={draft.steps} dirty={dirty} save={save} onClose={() => setTesting(false)} />}
    </div>
  )
}

function hasStepsAfter(steps: WorkflowStep[], pos: { parentId: string | null; branch?: 'yes' | 'no'; index: number }) {
  const list = pos.parentId ? findStep(steps, pos.parentId)?.[pos.branch!] ?? [] : steps
  return pos.index < list.length
}

function TestDialog({ id, steps, dirty, save, onClose }: { id: string; steps: WorkflowStep[]; dirty: boolean; save: () => Promise<boolean>; onClose: () => void }) {
  const { data: session } = useSession()
  const [to, setTo] = useState(session?.user?.email ?? ''), [name, setName] = useState(session?.user?.name ?? ''), [branch, setBranch] = useState<'yes' | 'no'>('no')
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<{ stepId: string; status: string; message: string | null }[] | null>(null)
  const last = steps[steps.length - 1]
  const run = async () => {
    setBusy(true)
    try {
      if (dirty && !(await save())) return
      const r = await fetch(`/api/marketing/workflows/${id}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, name, branch }) })
      const data = await r.json().catch(() => null)
      if (!r.ok) toast.error(data?.error ?? 'The test did not run')
      else setResults(data.results)
    } catch { toast.error('The test did not run. Check your connection.') } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={o => { if (!o && !busy) onClose() }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Test workflow</DialogTitle><DialogDescription>Sends the emails to this address one after another, without waiting. Tasks, notices and changes to contacts are not carried out.</DialogDescription></DialogHeader>
        {results ? (
          <ol className="max-h-80 divide-y overflow-y-auto rounded-lg border text-sm">
            {results.map(r => { const s = findStep(steps, r.stepId); return (
              <li key={r.stepId} className="flex items-start justify-between gap-3 px-3 py-2"><span className="min-w-0"><span className="block font-medium">{s ? stepTitle(s) : 'Step'}</span>{r.message && <span className="block break-words text-xs text-muted-foreground">{r.message}</span>}</span><StatusBadge tone={r.status === 'SENT' || r.status === 'DONE' ? 'success' : r.status === 'FAILED' ? 'destructive' : 'neutral'}>{r.status === 'SENT' ? 'Sent' : r.status === 'DONE' ? 'Done' : r.status === 'FAILED' ? 'Failed' : 'Skipped'}</StatusBadge></li>
            ) })}
          </ol>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5"><Label htmlFor="wf-test-to">Send to</Label><Input id="wf-test-to" type="email" value={to} onChange={e => setTo(e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="wf-test-name">Contact name</Label><Input id="wf-test-name" value={name} onChange={e => setName(e.target.value)} /></div>
            {last?.type === 'IF' && <div className="space-y-1.5"><Label htmlFor="wf-test-branch">At every If / Else, follow</Label><NativeSelect id="wf-test-branch" value={branch} onChange={e => setBranch(e.target.value as 'yes' | 'no')}><option value="no">the No path</option><option value="yes">the Yes path</option></NativeSelect></div>}
            {dirty && <p className="text-xs text-muted-foreground">Your changes are saved first.</p>}
          </div>
        )}
        <DialogFooter>
          {results ? <><Button variant="outline" onClick={() => setResults(null)}>Test again</Button><Button onClick={onClose}>Close</Button></>
            : <><Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || !to.trim()} onClick={run}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}{busy ? 'Sending' : 'Send test'}</Button></>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
