'use client'

import { useCallback, useEffect, useState } from 'react'
import { format } from 'date-fns'
import { ChevronRight, FileText, Loader2, Plus, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import { PageHeader } from '@/components/marketing/shared/MarketingUI'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { StatusBadge } from '@/components/ui/status-badge'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { TRIGGER_INFO, WORKFLOW_RECIPES, triggerSummary, type WorkflowRecipe, type WorkflowTrigger } from '@/lib/workflow-def'
import { WorkflowBuilder } from './WorkflowBuilder'
import { TRIGGER_ICON } from './shared'

interface Row { id: string; name: string; status: 'DRAFT' | 'ACTIVE'; trigger: WorkflowTrigger | null; stepCount: number; createdByName: string | null; updatedAt: string; enrolled: number; inside: number; emailsSent: number }

export default function WorkflowsPage({ tabs }: { tabs?: React.ReactNode } = {}) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false), [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/marketing/workflows')
      if (!r.ok) throw new Error()
      setRows(await r.json()); setFailed(false)
    } catch { setFailed(true) }
  }, [])
  useEffect(() => { if (!openId) load() }, [openId, load])

  const create = async (recipe: WorkflowRecipe | null) => {
    setBusy(true)
    try {
      const r = await fetch('/api/marketing/workflows', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: recipe?.name ?? 'New workflow', ...recipe?.build() }) })
      const data = await r.json().catch(() => null)
      if (!r.ok) { toast.error(data?.error ?? 'Could not create the workflow'); return }
      setCreating(false); setOpenId(data.id)
    } catch { toast.error('Could not create the workflow. Check your connection.') } finally { setBusy(false) }
  }

  if (openId) return <WorkflowBuilder key={openId} id={openId} onBack={() => setOpenId(null)} />
  return (
    <div className="space-y-5 p-4 md:p-6">
      <PageHeader eyebrow="MARKETING" title="Automations" subtitle="Emails and follow-ups that start by themselves when something happens." action={<Button onClick={() => setCreating(true)}><Plus className="mr-2 h-4 w-4" />New workflow</Button>} />
      {tabs}
      {failed ? (
        <div className="rounded-xl border p-12 text-center text-sm text-muted-foreground"><p>Workflows could not be loaded.</p><Button variant="outline" className="mt-3" onClick={load}>Try again</Button></div>
      ) : !rows ? (
        <div className="grid h-40 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : !rows.length ? (
        <div className="rounded-xl border border-dashed p-12 text-center">
          <Workflow className="mx-auto mb-3 h-8 w-8 text-muted-foreground/50" /><p className="text-sm font-medium">No workflows yet</p>
          <p className="mt-1 text-xs text-muted-foreground">Start from a ready-made one, or build your own.</p>
          <Button className="mt-4" onClick={() => setCreating(true)}><Plus className="mr-2 h-4 w-4" />New workflow</Button>
        </div>
      ) : (
        <div className="divide-y overflow-hidden rounded-xl border bg-card">
          {rows.map(w => {
            const Icon = w.trigger ? TRIGGER_ICON[w.trigger.type] : Workflow
            const filters = w.trigger ? triggerSummary(w.trigger, b => WHATSAPP_BRAND_LABELS[b as WhatsappBrand] ?? b) : ''
            return (
              <button key={w.id} type="button" onClick={() => setOpenId(w.id)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary-strong"><Icon className="h-4 w-4" /></span>
                <span className="min-w-52 flex-1">
                  <span className="flex items-center gap-2 text-sm font-semibold">{w.name}<StatusBadge size="sm" tone={w.status === 'ACTIVE' ? 'success' : 'neutral'}>{w.status === 'ACTIVE' ? 'Published' : 'Draft'}</StatusBadge></span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{w.trigger ? `${TRIGGER_INFO[w.trigger.type].label}${filters ? ` · ${filters}` : ''}` : 'No trigger yet'} · {w.stepCount} step{w.stepCount === 1 ? '' : 's'}</span>
                </span>
                {([['Entered', w.enrolled], ['Inside now', w.inside], ['Emails sent', w.emailsSent]] as const).map(([l, n]) => (
                  <span key={l} className="w-20 text-right"><span className="block text-sm font-semibold tabular-nums">{n.toLocaleString('en-US')}</span><span className="block text-[11px] text-muted-foreground">{l}</span></span>
                ))}
                <span className="hidden w-32 text-right text-[11px] text-muted-foreground lg:block">Edited {format(new Date(w.updatedAt), 'd MMM yyyy')}</span>
                <ChevronRight className="hidden h-4 w-4 text-muted-foreground sm:block" />
              </button>
            )
          })}
        </div>
      )}

      <Dialog open={creating} onOpenChange={o => { if (!busy) setCreating(o) }}>
        <DialogContent>
          <DialogHeader><DialogTitle>New workflow</DialogTitle><DialogDescription>It starts as a draft. Nothing is sent until you publish it.</DialogDescription></DialogHeader>
          <div className="space-y-2">
            {[null, ...WORKFLOW_RECIPES].map(r => {
              const Icon = r ? TRIGGER_ICON[r.build().trigger.type] : FileText
              return (
                <button key={r?.id ?? 'blank'} type="button" disabled={busy} onClick={() => create(r)} className="flex w-full items-center gap-3 rounded-lg border p-3 text-left transition-colors hover:border-primary/50 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary-strong"><Icon className="h-4 w-4" /></span>
                  <span><span className="block text-sm font-medium">{r?.name ?? 'Start from scratch'}</span><span className="block text-xs text-muted-foreground">{r?.description ?? 'Pick your own trigger and steps.'}</span></span>
                </button>
              )
            })}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
