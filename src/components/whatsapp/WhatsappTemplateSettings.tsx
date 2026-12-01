'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { toast } from 'sonner'
import { FileText, Plus, Pencil, Trash2, RefreshCw, Send, Link2 } from 'lucide-react'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { useTenantBrands, useKeepBrandInTenant } from '@/hooks/useTenantBrands'
import { countTemplateParams, describeRejection } from '@/lib/whatsapp-templates'

interface TemplateRow {
  id: string; name: string; label: string; language: string; bodyText: string; paramLabels: string[]
  status: string; category: string | null; metaTemplateId: string | null; rejectedReason: string | null
  headerText: string | null; footerText: string | null; bodyExamples: string[]
}

/**
 * What the dialog is doing:
 *  submit   — new template, created on Meta and sent to review
 *  register — record a template that already exists in Meta Business Manager (manual)
 *  resubmit — fix a REJECTED/PAUSED template and send it back to Meta review
 *  local    — template already on Meta (approved / in review): only the ERP label + placeholder labels
 */
type DialogMode = 'submit' | 'register' | 'resubmit' | 'local'

interface FormState {
  id?: string
  mode: DialogMode
  name: string; label: string; language: string; category: string
  headerText: string; bodyText: string; footerText: string
  paramLabels: string[]; bodyExamples: string[]
}

const EMPTY_FORM: Omit<FormState, 'mode'> = {
  name: '', label: '', language: 'en', category: 'MARKETING',
  headerText: '', bodyText: '', footerText: '', paramLabels: [], bodyExamples: [],
}

const LANGUAGES = [
  { code: 'en', label: 'English (en)' },
  { code: 'en_US', label: 'English US (en_US)' },
  { code: 'en_GB', label: 'English UK (en_GB)' },
  { code: 'id', label: 'Indonesian (id)' },
  { code: 'fr', label: 'French (fr)' },
  { code: 'de', label: 'German (de)' },
  { code: 'es', label: 'Spanish (es)' },
  { code: 'it', label: 'Italian (it)' },
  { code: 'nl', label: 'Dutch (nl)' },
  { code: 'zh_CN', label: 'Chinese simplified (zh_CN)' },
]

const STATUS_UI: Record<string, { tone: StatusTone; label: string }> = {
  APPROVED: { tone: 'success', label: 'Approved' },
  PENDING: { tone: 'warning', label: 'In review' },
  IN_APPEAL: { tone: 'warning', label: 'In appeal' },
  REJECTED: { tone: 'destructive', label: 'Rejected' },
  PAUSED: { tone: 'neutral', label: 'Paused' },
  DISABLED: { tone: 'neutral', label: 'Disabled' },
}

const toForm = (row: TemplateRow, mode: DialogMode): FormState => ({
  id: row.id, mode, name: row.name, label: row.label, language: row.language, category: row.category ?? 'MARKETING',
  headerText: row.headerText ?? '', bodyText: row.bodyText, footerText: row.footerText ?? '',
  paramLabels: row.paramLabels, bodyExamples: row.bodyExamples,
})

/**
 * Chat › WhatsApp Templates (ADMIN + Marketing). Marketing writes a template here and submits it
 * straight to Meta for review; its status is tracked (In review → Approved / Rejected) and only
 * Approved templates are offered to sales when starting a chat or replying after the 24h window.
 */
export default function WhatsappTemplateSettings() {
  const brands = useTenantBrands()
  const [brand, setBrand] = useState<WhatsappBrand>(brands[0])
  useKeepBrandInTenant(brands, brand, setBrand)
  const [rows, setRows] = useState<TemplateRow[]>([])
  const [loading, setLoading] = useState(true)
  const [form, setForm] = useState<FormState | null>(null)
  const [saving, setSaving] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const confirm = useConfirm()

  const load = useCallback(async (forBrand: WhatsappBrand) => {
    const res = await fetch(`/api/whatsapp/templates?brand=${forBrand}&manage=1`)
    setRows(res.ok ? await res.json() : [])
  }, [])

  // quiet = background status refresh (no toasts unless a template's review finished).
  const syncFromMeta = useCallback(async (forBrand: WhatsappBrand, quiet = false) => {
    if (!quiet) setSyncing(true)
    try {
      const res = await fetch('/api/whatsapp/templates/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: forBrand }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to sync')
      for (const c of (data.statusChanges ?? []) as { name: string; status: string }[]) {
        if (c.status === 'APPROVED') toast.success(`Template "${c.name}" was approved by Meta`)
        else if (c.status === 'REJECTED') toast.error(`Template "${c.name}" was rejected by Meta`)
      }
      if (!quiet) {
        toast.success(`Synced from Meta: ${data.created} new, ${data.updated} updated`)
        if (data.skipped?.length) toast.warning(`Skipped ${data.skipped.length} template(s):\n${data.skipped.join('\n')}`, { duration: 10000 })
      }
      await load(forBrand)
    } catch (e) {
      if (!quiet) toast.error(e instanceof Error ? e.message : 'Failed to sync')
    } finally {
      if (!quiet) setSyncing(false)
    }
  }, [load])

  useEffect(() => {
    setLoading(true)
    load(brand).finally(() => setLoading(false))
  }, [brand, load])

  // While something is in Meta review, re-check every minute so the badge flips by itself.
  const hasPending = rows.some(r => r.status === 'PENDING' || r.status === 'IN_APPEAL')
  useEffect(() => {
    if (!hasPending) return
    syncFromMeta(brand, true)
    const t = setInterval(() => syncFromMeta(brand, true), 60_000)
    return () => clearInterval(t)
  }, [hasPending, brand, syncFromMeta])

  const paramCount = useMemo(() => countTemplateParams(form?.bodyText ?? ''), [form?.bodyText])
  const contentEditable = form?.mode === 'submit' || form?.mode === 'resubmit' || form?.mode === 'register'
  const metaFields = form?.mode === 'submit' || form?.mode === 'resubmit'

  const preview = useMemo(() => {
    if (!form) return ''
    return form.bodyText.replace(/\{\{(\d+)\}\}/g, (m, n) => form.bodyExamples[Number(n) - 1]?.trim() || m)
  }, [form])

  async function save() {
    if (!form) return
    setSaving(true)
    try {
      const payload = {
        ...form, brand,
        paramLabels: form.paramLabels.slice(0, paramCount),
        bodyExamples: form.bodyExamples.slice(0, paramCount),
        mode: form.mode === 'submit' ? 'submit' : 'register',
        resubmit: form.mode === 'resubmit',
      }
      const res = await fetch(form.id ? `/api/whatsapp/templates/${form.id}` : '/api/whatsapp/templates', {
        method: form.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to save')
      if (form.mode === 'submit' || form.mode === 'resubmit') {
        toast.success(data.status === 'APPROVED' ? 'Approved by Meta — sales can use it now' : 'Submitted to Meta for review. Status updates here automatically.')
      } else {
        toast.success('Template saved')
      }
      setForm(null)
      await load(brand)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  async function remove(row: TemplateRow) {
    const onMeta = !!row.metaTemplateId && (row.status === 'PENDING' || row.status === 'REJECTED')
    if (!(await confirm({
      title: `Delete template "${row.label}"?`,
      description: onMeta
        ? 'It is also deleted on Meta. Meta does not let you reuse this template name for 30 days.'
        : 'It is only removed from the ERP — the template in Meta is kept (it may be used elsewhere on this number).',
      destructive: true,
    }))) return
    const res = await fetch(`/api/whatsapp/templates/${row.id}`, { method: 'DELETE' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(data.error || 'Failed to delete'); return }
    await load(brand)
  }

  function openEdit(row: TemplateRow) {
    if (!row.metaTemplateId) return setForm(toForm(row, 'register'))
    setForm(toForm(row, row.status === 'REJECTED' || row.status === 'PAUSED' ? 'resubmit' : 'local'))
  }

  const setList = (key: 'paramLabels' | 'bodyExamples', i: number, value: string) => {
    if (!form) return
    const next = [...form[key]]
    next[i] = value
    setForm({ ...form, [key]: next })
  }

  const dialogTitle = !form ? '' : {
    submit: 'New template',
    register: form.id ? 'Edit template' : 'Register existing template',
    resubmit: 'Fix & resubmit template',
    local: 'Edit template',
  }[form.mode]

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <div>
        <h2 className="text-lg font-bold tracking-tight flex items-center gap-2">
          <FileText className="h-5 w-5" /> WhatsApp Templates
        </h2>
        <p className="text-sm text-muted-foreground mt-0.5">
          Templates are used to start a chat with a new customer, or to reply after the 24h window has passed. Write a new
          template here and submit it to Meta — review usually takes a few minutes, sometimes up to 24 hours. Only
          <b> Approved</b> templates show up for sales.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={brand} onValueChange={v => setBrand(v as WhatsappBrand)}>
          <TabsList>
            {brands.map(b => <TabsTrigger key={b} value={b}>{WHATSAPP_BRAND_LABELS[b]}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => setForm({ ...EMPTY_FORM, mode: 'register' })} title="Add a template that was already approved in Meta Business Manager">
            <Link2 className="h-4 w-4" /> Register existing
          </Button>
          <Button size="sm" variant="outline" onClick={() => syncFromMeta(brand)} loading={syncing}>
            {!syncing && <RefreshCw className="h-4 w-4" />} Sync from Meta
          </Button>
          <Button size="sm" onClick={() => setForm({ ...EMPTY_FORM, mode: 'submit' })}>
            <Plus className="h-4 w-4" /> New Template
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Templates — {WHATSAPP_BRAND_LABELS[brand]}</CardTitle>
          <CardDescription>&quot;Hello World (sample)&quot; is always available for testing and doesn&apos;t need to be added.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {loading ? (
            <p className="text-sm text-muted-foreground py-4 text-center">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">No templates for {WHATSAPP_BRAND_LABELS[brand]} yet.</p>
          ) : rows.map(row => {
            const st = STATUS_UI[row.status] ?? { tone: 'neutral' as StatusTone, label: row.status }
            const rejection = row.status === 'REJECTED' ? describeRejection(row.rejectedReason) ?? 'Meta did not give a reason — check WhatsApp Manager.' : null
            return (
              <div key={row.id} className="rounded-md border p-3 flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="text-sm font-medium">{row.label}</p>
                    <StatusBadge tone={st.tone} size="sm" dot>{st.label}</StatusBadge>
                    {row.category && <StatusBadge tone={row.category === 'UTILITY' ? 'info' : 'purple'} size="sm">{row.category === 'UTILITY' ? 'Utility' : 'Marketing'}</StatusBadge>}
                  </div>
                  <p className="text-xs text-muted-foreground font-mono">{row.name} · {row.language}</p>
                  {row.headerText && <p className="text-xs font-semibold mt-1.5">{row.headerText}</p>}
                  <p className="text-xs text-muted-foreground whitespace-pre-wrap mt-1.5 line-clamp-3">{row.bodyText}</p>
                  {row.footerText && <p className="text-[11px] text-muted-foreground/80 mt-1">{row.footerText}</p>}
                  {rejection && (
                    <p className="text-xs text-destructive mt-1.5">
                      Rejected: {rejection} Click the pencil to fix it and resubmit.
                    </p>
                  )}
                </div>
                <Button size="icon" variant="ghost" className="size-8 shrink-0" onClick={() => openEdit(row)} aria-label={`Edit template ${row.label}`}><Pencil className="size-3.5" /></Button>
                <Button size="icon" variant="ghost" className="size-8 shrink-0 text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => remove(row)} aria-label={`Delete template ${row.label}`}><Trash2 className="size-3.5" /></Button>
              </div>
            )
          })}
        </CardContent>
      </Card>

      <Dialog open={!!form} onOpenChange={open => { if (!open) setForm(null) }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" onInteractOutside={e => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{dialogTitle} — {WHATSAPP_BRAND_LABELS[brand]}</DialogTitle>
            <DialogDescription>
              {form?.mode === 'submit' && 'This is sent to Meta for review as soon as you submit. Name and language can’t be changed afterwards.'}
              {form?.mode === 'register' && 'For a template already approved in Meta Business Manager — copy its exact name, language and body.'}
              {form?.mode === 'resubmit' && 'Fix the content and send it back to Meta for review.'}
              {form?.mode === 'local' && 'This template is on Meta already, so its content can’t be changed here. To change the text, create a new template.'}
            </DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="wa-tpl-name" className="text-xs">Template name</Label>
                  <Input id="wa-tpl-name" value={form.name} disabled={!!form.id && form.mode !== 'register'}
                    onChange={e => setForm({ ...form, name: e.target.value.toLowerCase().replace(/[\s-]+/g, '_') })}
                    placeholder="follow_up_inquiry" className="h-9 font-mono" />
                  <p className="text-[11px] text-muted-foreground">Lowercase letters, numbers and _ only.</p>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="wa-tpl-language" className="text-xs">Language</Label>
                  {form.mode === 'register' ? (
                    <Input id="wa-tpl-language" value={form.language} onChange={e => setForm({ ...form, language: e.target.value })} placeholder="en / en_US / id" className="h-9 font-mono" />
                  ) : (
                    <NativeSelect id="wa-tpl-language" value={form.language} disabled={!!form.id} onChange={e => setForm({ ...form, language: e.target.value })}>
                      {!LANGUAGES.some(l => l.code === form.language) && <option value={form.language}>{form.language}</option>}
                      {LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
                    </NativeSelect>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="wa-tpl-label" className="text-xs">Label (shown to sales)</Label>
                  <Input id="wa-tpl-label" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} placeholder="Follow up inquiry" className="h-9" />
                </div>
                {metaFields && (
                  <div className="space-y-1">
                    <Label htmlFor="wa-tpl-category" className="text-xs">Category</Label>
                    <NativeSelect id="wa-tpl-category" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
                      <option value="MARKETING">Marketing — promos, offers, follow-ups</option>
                      <option value="UTILITY">Utility — booking / payment updates</option>
                    </NativeSelect>
                  </div>
                )}
              </div>

              {metaFields && (
                <div className="space-y-1">
                  <Label htmlFor="wa-tpl-header" className="text-xs">Header (optional, bold first line, max 60)</Label>
                  <Input id="wa-tpl-header" value={form.headerText} maxLength={60} onChange={e => setForm({ ...form, headerText: e.target.value })} placeholder="Your Komodo trip" className="h-9" />
                </div>
              )}

              <div className="space-y-1">
                <Label htmlFor="wa-tpl-body" className="text-xs">
                  Message {metaFields ? <>— use {'{{1}}'}, {'{{2}}'}, … for parts sales fill in per customer</> : form.mode === 'register' ? '(copy from Meta, including {{1}}, {{2}}, …)' : ''}
                </Label>
                <Textarea id="wa-tpl-body" value={form.bodyText} disabled={!contentEditable} maxLength={1024}
                  onChange={e => setForm({ ...form, bodyText: e.target.value })} rows={6}
                  placeholder={'Hi {{1}}, thank you for your interest in our {{2}} trip. Would you like us to check availability for you?'} />
                {metaFields && <p className="text-[11px] text-muted-foreground">The message can’t start or end with a variable, and two variables can’t be side by side. {form.bodyText.length}/1024</p>}
              </div>

              {metaFields && (
                <div className="space-y-1">
                  <Label htmlFor="wa-tpl-footer" className="text-xs">Footer (optional, small grey text, max 60)</Label>
                  <Input id="wa-tpl-footer" value={form.footerText} maxLength={60} onChange={e => setForm({ ...form, footerText: e.target.value })} placeholder="Samara Yachting" className="h-9" />
                </div>
              )}

              {paramCount > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium">Variables</p>
                  {Array.from({ length: paramCount }, (_, i) => (
                    <div key={i} className="grid grid-cols-[auto_1fr] sm:grid-cols-[auto_1fr_1fr] gap-2 items-center">
                      <span className="text-xs font-mono text-muted-foreground w-10">{`{{${i + 1}}}`}</span>
                      <Input aria-label={`What sales fill in for {{${i + 1}}}`} value={form.paramLabels[i] ?? ''} placeholder="Shown to sales, e.g. Customer name" className="h-9"
                        onChange={e => setList('paramLabels', i, e.target.value)} />
                      {metaFields && (
                        <Input aria-label={`Sample value for {{${i + 1}}}`} value={form.bodyExamples[i] ?? ''} placeholder="Sample for Meta, e.g. John" className="h-9 col-start-2 sm:col-start-auto"
                          onChange={e => setList('bodyExamples', i, e.target.value)} />
                      )}
                    </div>
                  ))}
                  {metaFields && <p className="text-[11px] text-muted-foreground">Meta reviews the message with the sample values filled in — use realistic ones.</p>}
                </div>
              )}

              {metaFields && form.bodyText.trim() && (
                <div className="space-y-1">
                  <p className="text-xs font-medium">Preview</p>
                  <div className="rounded-lg bg-muted/60 p-3">
                    <div className="max-w-sm rounded-lg bg-card border shadow-xs px-3 py-2 text-sm space-y-1">
                      {form.headerText.trim() && <p className="font-semibold">{form.headerText}</p>}
                      <p className="whitespace-pre-wrap">{preview}</p>
                      {form.footerText.trim() && <p className="text-xs text-muted-foreground">{form.footerText}</p>}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button onClick={save} loading={saving}>
              {!saving && (form?.mode === 'submit' || form?.mode === 'resubmit') && <Send className="h-4 w-4" />}
              {form?.mode === 'submit' ? 'Submit to Meta' : form?.mode === 'resubmit' ? 'Resubmit to Meta' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
