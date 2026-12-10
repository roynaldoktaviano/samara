'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { WhatsappBrand } from '@prisma/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusBadge } from '@/components/ui/status-badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { FileText, Loader2, Pencil, Plus, Send, Settings2, Trash2, Upload, RotateCcw, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { PageHeader } from '@/components/marketing/shared/MarketingUI'
import { FormsDialog } from '@/components/marketing/subscribers/SubscribersPage'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { AttributionView, DetailRows, DetailSection, EngagementBadges, EngagementRows, LinkValue, touchLabel } from '@/components/marketing/shared/AttributionDetails'
import type { FormAttribution } from '@/lib/form-attribution'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { formatDate } from '@/lib/format'
import { useFileDrop } from '@/hooks/useFileDrop'
import {
  DEFAULT_LEAD_MAGNET_SENDER, LEAD_MAGNET_VARIABLES, formatPdfPages, formatPdfSize, renderLeadMagnetHtml, renderLeadMagnetSubject, sampleLeadMagnetVars,
} from '@/lib/lead-magnet-template'

// Marketing › Lead Magnet (Roy, 9 Dec 2026): the PDF auto email per brand (one design + sender) and
// per destination (one PDF, picked by the form page's URL). Lead magnets are subscribers tagged Lead
// Magnet, not leads — no sales owner; the email goes out as the brand. Server: src/lib/lead-magnet.ts.

interface Template {
  id: string | null
  brand: WhatsappBrand
  enabled: boolean
  subject: string
  html: string
  senderName: string | null
  senderTitle: string | null
  senderEmail: string | null
  senderPhone: string | null
  replyTo: string | null
  heroImageUrl: string | null
  websiteUrl: string | null
  instagramUrl: string | null
  whatsappUrl: string | null
  companyAddress: string | null
}

interface Destination {
  id: string
  brand: WhatsappBrand
  name: string
  urlMatch: string
  pdfUrl: string | null
  pdfTitle: string | null
  pdfSizeBytes: number | null
  pdfPages: number | null
  heroImageUrl: string | null
  subject: string | null
  html: string | null
  isActive: boolean
}

interface SendRow {
  id: string
  email: string
  name: string | null
  brand: WhatsappBrand
  destinationName: string | null
  pageUrl: string | null
  status: 'SENT' | 'FAILED' | 'SKIPPED'
  error: string | null
  sentAt: string | null
  repliedAt: string | null
  dealId: string | null
  createdAt: string
  openedAt: string | null
  openCount: number
  downloadedAt: string | null
  lastDownloadedAt: string | null
  downloadCount: number
  pdfUrl: string | null
  conversationId: string | null
  tracking: FormAttribution | null
  /** 'request' = this request's own form data; 'signup' = the subscriber's first sign-up (sends before 10 Dec 2026) */
  trackingFrom: 'request' | 'signup' | null
}

async function uploadFile(file: File): Promise<string> {
  const res = await fetch('/api/marketing/lead-magnet/upload', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: file.name, contentType: file.type || 'application/octet-stream', size: file.size }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? 'Upload failed')
  const put = await fetch(data.url, { method: 'PUT', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file })
  if (!put.ok) throw new Error('Upload failed')
  return data.publicUrl as string
}

function UploadField({ label, value, onChange, accept, hint }: { label: string; value: string; onChange: (v: string) => void; accept: string; hint?: string }) {
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const handle = async (files: File[]) => {
    const f = files[0]
    if (!f) return
    setBusy(true)
    try { onChange(await uploadFile(f)); toast.success(`${f.name} uploaded`) } catch (e) { toast.error(e instanceof Error ? e.message : 'Upload failed') } finally { setBusy(false) }
  }
  const { isDragging, dropProps } = useFileDrop(handle, busy)
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div {...dropProps} className={`flex gap-2 rounded-md ${isDragging ? 'ring-2 ring-primary' : ''}`}>
        <Input value={value} onChange={e => onChange(e.target.value)} placeholder="https://… or drop a file here" />
        <input ref={inputRef} type="file" accept={accept} className="hidden" onChange={e => { handle([...(e.target.files ?? [])]); e.target.value = '' }} />
        <Button type="button" variant="outline" size="icon" onClick={() => inputRef.current?.click()} disabled={busy} aria-label={`Upload ${label}`}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
        </Button>
      </div>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

export default function LeadMagnetPage() {
  const [loading, setLoading] = useState(true)
  const [brands, setBrands] = useState<WhatsappBrand[]>([])
  const [brand, setBrand] = useState<WhatsappBrand | null>(null)
  const [templates, setTemplates] = useState<Template[]>([])
  const [destinations, setDestinations] = useState<Destination[]>([])
  const [defaultHtml, setDefaultHtml] = useState('')
  const [stats, setStats] = useState<{ sent: number; replied: number; opened?: number; downloaded?: number; byStatus: Record<string, number> }>({ sent: 0, replied: 0, byStatus: {} })
  const [draft, setDraft] = useState<Template | null>(null)
  const [saving, setSaving] = useState(false)
  const [testDest, setTestDest] = useState<string>('sample')
  const [testing, setTesting] = useState(false)
  const [editDest, setEditDest] = useState<Destination | 'new' | null>(null)
  const [formsOpen, setFormsOpen] = useState(false)

  const confirm = useConfirm()
  type LoadData = { brands: WhatsappBrand[]; templates: Template[]; destinations: Destination[]; defaultHtml: string; stats: typeof stats }
  const apply = useCallback((d: LoadData | null) => {
    if (!d) toast.error('Failed to load')
    else {
      setBrands(d.brands); setTemplates(d.templates); setDestinations(d.destinations); setDefaultHtml(d.defaultHtml); setStats(d.stats)
      setBrand(b => b ?? d.brands[0] ?? null)
    }
    setLoading(false)
  }, [])
  const fetchAll = () => fetch('/api/marketing/lead-magnet').then(r => r.ok ? r.json() as Promise<LoadData> : null).catch(() => null)
  const load = () => fetchAll().then(apply)
  useEffect(() => { fetchAll().then(apply) }, [apply])

  // The editor's draft follows the picked brand and every reload (adjusted while rendering)
  const draftKey = `${brand}|${templates.map(t => `${t.brand}:${t.id}:${t.enabled}:${t.subject.length}:${t.html.length}`).join(',')}`
  const [draftFor, setDraftFor] = useState('')
  if (draftFor !== draftKey) {
    setDraftFor(draftKey)
    const t = templates.find(x => x.brand === brand)
    setDraft(t ? { ...t } : null)
    setTestDest('sample')
  }

  const brandDests = destinations.filter(d => d.brand === brand)
  const previewDest = brandDests.find(d => d.id === testDest) ?? brandDests[0] ?? null
  const preview = (() => {
    if (!draft || !brand) return { subject: '', html: '' }
    const vars = sampleLeadMagnetVars(WHATSAPP_BRAND_LABELS[brand])
    Object.assign(vars, {
      brand_website: draft.websiteUrl || vars.brand_website, brand_instagram: draft.instagramUrl || vars.brand_instagram,
      brand_whatsapp: draft.whatsappUrl || vars.brand_whatsapp, company_address: draft.companyAddress || vars.company_address,
      sender_name: draft.senderName || vars.sender_name, sender_title: draft.senderTitle ?? '', sender_email: draft.senderEmail || draft.replyTo || vars.sender_email,
      sender_phone: draft.senderPhone || '', sender_whatsapp: (draft.senderPhone || '').replace(/\D/g, ''),
      hero_image: previewDest?.heroImageUrl || draft.heroImageUrl || vars.hero_image,
    })
    if (previewDest) Object.assign(vars, {
      destination: previewDest.name, pdf_title: previewDest.pdfTitle || `${previewDest.name} Charter Proposal`,
      pdf_size: formatPdfSize(previewDest.pdfSizeBytes) || vars.pdf_size, pdf_pages: formatPdfPages(previewDest.pdfPages) || vars.pdf_pages,
      pdf_link: previewDest.pdfUrl || vars.pdf_link,
    })
    return {
      subject: renderLeadMagnetSubject(previewDest?.subject || draft.subject, vars),
      html: renderLeadMagnetHtml(previewDest?.html || draft.html, vars),
    }
  })()

  const set = (patch: Partial<Template>) => setDraft(d => d ? { ...d, ...patch } : d)

  const save = async (enabled = draft?.enabled) => {
    if (!draft) return
    setSaving(true)
    try {
      const res = await fetch('/api/marketing/lead-magnet/template', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...draft, enabled }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error ?? 'Failed to save'); return }
      toast.success(enabled ? 'Saved — auto email is ON for this brand' : 'Saved (auto email is off)')
      await load()
    } finally { setSaving(false) }
  }

  const sendTest = async () => {
    if (!draft) return
    setTesting(true)
    try {
      const res = await fetch('/api/marketing/lead-magnet/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...draft, destinationId: testDest === 'sample' ? null : testDest }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error ?? 'Test failed'); return }
      toast.success(`Test sent to ${data.to}`)
    } finally { setTesting(false) }
  }

  const removeDest = async (d: Destination) => {
    if (!(await confirm({ title: `Delete destination "${d.name}"?`, description: 'Pages that matched it will use another destination (or none).', confirmLabel: 'Delete', destructive: true }))) return
    const res = await fetch(`/api/marketing/lead-magnet/destinations/${d.id}`, { method: 'DELETE' })
    if (!res.ok) { toast.error('Failed to delete'); return }
    toast.success('Deleted'); load()
  }

  if (loading) return <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="MARKETING"
        title="Lead Magnet"
        subtitle="When a guest asks for a PDF on a brand site, it's emailed automatically from the brand. They go into Subscribers tagged Lead Magnet — no sales owner, no lead. Replies land in Chat › Email."
        action={
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span><b className="text-foreground">{stats.sent.toLocaleString()}</b> sent</span>
            <span><b className="text-foreground">{(stats.opened ?? 0).toLocaleString()}</b> opened</span>
            <span><b className="text-foreground">{(stats.downloaded ?? 0).toLocaleString()}</b> downloaded</span>
            <span><b className="text-foreground">{stats.replied.toLocaleString()}</b> replied</span>
            {(stats.byStatus.FAILED || stats.byStatus.SKIPPED) ? <span className="text-warning"><b>{((stats.byStatus.FAILED ?? 0) + (stats.byStatus.SKIPPED ?? 0)).toLocaleString()}</b> not sent</span> : null}
            <Button variant="outline" size="sm" onClick={() => setFormsOpen(true)}><Settings2 className="h-4 w-4 mr-1.5" />Forms</Button>
          </div>
        }
      />

      <div className="flex flex-wrap gap-2">
        {brands.map(b => {
          const t = templates.find(x => x.brand === b)
          return (
            <button key={b} type="button" onClick={() => setBrand(b)}
              className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm transition-colors ${brand === b ? 'border-primary bg-primary/10 text-primary-strong font-medium' : 'bg-card hover:border-primary/50'}`}>
              {WHATSAPP_BRAND_LABELS[b]}
              <span className={`size-2 rounded-full ${t?.enabled ? 'bg-success' : 'bg-muted-foreground/40'}`} title={t?.enabled ? 'Auto email on' : 'Auto email off'} />
            </button>
          )
        })}
      </div>

      {draft && brand && <>
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle>{WHATSAPP_BRAND_LABELS[brand]} email design</CardTitle>
              <CardDescription>One design for every {WHATSAPP_BRAND_LABELS[brand]} destination — a destination can override the subject, hero image or whole design.</CardDescription>
            </div>
            <label className="flex items-center gap-2 text-sm font-medium shrink-0">
              <Switch checked={draft.enabled} onCheckedChange={v => set({ enabled: v })} />
              Auto email {draft.enabled ? 'on' : 'off'}
            </label>
          </CardHeader>
          <CardContent className="grid gap-5 xl:grid-cols-2">
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Subject</Label>
                <Input value={draft.subject} onChange={e => set({ subject: e.target.value })} />
              </div>
              <div className="rounded-lg border p-3 space-y-3 bg-muted/20">
                <p className="text-xs font-medium">Sender (signs the email)</p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5"><Label>Name</Label><Input value={draft.senderName ?? ''} onChange={e => set({ senderName: e.target.value })} placeholder={`The ${WHATSAPP_BRAND_LABELS[brand]} Team`} /></div>
                  <div className="space-y-1.5"><Label>Title</Label><Input value={draft.senderTitle ?? ''} onChange={e => set({ senderTitle: e.target.value })} placeholder="Charter Team" /></div>
                  <div className="space-y-1.5"><Label>From email</Label><Input value={draft.senderEmail ?? ''} onChange={e => set({ senderEmail: e.target.value })} placeholder={DEFAULT_LEAD_MAGNET_SENDER[brand] ?? 'info@yourbrand.com'} /></div>
                  <div className="space-y-1.5"><Label>Reply-To (optional)</Label><Input value={draft.replyTo ?? ''} onChange={e => set({ replyTo: e.target.value })} placeholder="Chat › Email inbox" /></div>
                  <div className="space-y-1.5 col-span-2"><Label>Phone / WhatsApp</Label><Input value={draft.senderPhone ?? ''} onChange={e => set({ senderPhone: e.target.value })} placeholder="+62 …" /></div>
                </div>
                <p className="text-[11px] text-muted-foreground">The From email must be on a domain verified in Resend{DEFAULT_LEAD_MAGNET_SENDER[brand] ? <>; empty = {DEFAULT_LEAD_MAGNET_SENDER[brand]}</> : '; empty = the company\'s Chat › Email address'}. Leave Reply-To empty so replies arrive in Chat › Email.</p>
              </div>
              <UploadField label="Hero image (default for every destination)" value={draft.heroImageUrl ?? ''} onChange={v => set({ heroImageUrl: v })} accept="image/*" hint="Wide photo, 1200×700 px recommended." />
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label>Website URL</Label><Input value={draft.websiteUrl ?? ''} onChange={e => set({ websiteUrl: e.target.value })} placeholder="https://" /></div>
                <div className="space-y-1.5"><Label>Instagram URL</Label><Input value={draft.instagramUrl ?? ''} onChange={e => set({ instagramUrl: e.target.value })} placeholder="https://instagram.com/…" /></div>
                <div className="space-y-1.5"><Label>WhatsApp URL</Label><Input value={draft.whatsappUrl ?? ''} onChange={e => set({ whatsappUrl: e.target.value })} placeholder="https://wa.me/…" /></div>
                <div className="space-y-1.5"><Label>Company address</Label><Input value={draft.companyAddress ?? ''} onChange={e => set({ companyAddress: e.target.value })} /></div>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>Email HTML</Label>
                  <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={async () => { if (await confirm({ title: 'Replace the HTML with the default design?', description: 'Your edits to this brand\'s HTML are lost unless you cancel.', confirmLabel: 'Replace' })) set({ html: defaultHtml }) }}>
                    <RotateCcw className="h-3.5 w-3.5 mr-1" />Default design
                  </Button>
                </div>
                <Textarea value={draft.html} onChange={e => set({ html: e.target.value })} rows={14} className="font-mono text-[11px] leading-relaxed" spellCheck={false} />
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">Variables you can use</summary>
                  <div className="mt-2 grid gap-1 sm:grid-cols-2">
                    {LEAD_MAGNET_VARIABLES.map(v => (
                      <button key={v.key} type="button" title="Copy" onClick={() => { navigator.clipboard?.writeText(`{{${v.key}}}`); toast.success(`{{${v.key}}} copied`) }}
                        className="text-left rounded px-1.5 py-1 hover:bg-muted">
                        <code className="text-primary-strong">{`{{${v.key}}}`}</code> <span className="text-muted-foreground">— {v.label}</span>
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-muted-foreground">Sender variables come from the Sender box above. The PDF is attached and linked.</p>
                </details>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button onClick={() => save()} disabled={saving}>{saving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Save</Button>
                <Select value={testDest} onValueChange={setTestDest}>
                  <SelectTrigger className="w-[200px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sample">Sample destination</SelectItem>
                    {brandDests.map(d => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button variant="outline" onClick={sendTest} disabled={testing}>{testing ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Send className="h-4 w-4 mr-1.5" />}Send test to me</Button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Preview{previewDest ? ` — ${previewDest.name}` : ''}</Label>
              <p className="text-xs text-muted-foreground truncate">Subject: <span className="text-foreground">{preview.subject}</span></p>
              <iframe title="Email preview" srcDoc={preview.html} sandbox="" className="w-full h-[720px] rounded-lg border bg-white" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle>{WHATSAPP_BRAND_LABELS[brand]} destinations</CardTitle>
              <CardDescription>
                Each destination has its own PDF. The form page&apos;s URL picks it: <code>/komodo</code> matches any page whose address contains &quot;/komodo&quot;
                (the longest match wins). Use <code>*</code> for a fallback that catches every other page.
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => setEditDest('new')}><Plus className="h-4 w-4 mr-1.5" />Add destination</Button>
          </CardHeader>
          <CardContent>
            {brandDests.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No destinations yet — add one per PDF.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Destination</TableHead><TableHead>Page match</TableHead><TableHead>PDF</TableHead><TableHead>Status</TableHead><TableHead className="w-24" /></TableRow>
                </TableHeader>
                <TableBody>
                  {brandDests.map(d => (
                    <TableRow key={d.id}>
                      <TableCell className="font-medium">{d.name}{(d.subject || d.html) && <p className="text-[11px] text-muted-foreground">Own {[d.subject && 'subject', d.html && 'design'].filter(Boolean).join(' + ')}</p>}</TableCell>
                      <TableCell className="text-xs font-mono">{d.urlMatch}</TableCell>
                      <TableCell className="text-xs">
                        {d.pdfUrl ? (
                          <a href={d.pdfUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary-strong hover:underline">
                            <FileText className="h-3.5 w-3.5" />{d.pdfTitle || 'PDF'}<ExternalLink className="h-3 w-3" />
                          </a>
                        ) : <StatusBadge tone="warning" size="sm">No PDF</StatusBadge>}
                        {d.pdfUrl && <p className="text-[11px] text-muted-foreground">{[formatPdfSize(d.pdfSizeBytes), formatPdfPages(d.pdfPages)].filter(Boolean).join(' · ') || '—'}</p>}
                        <RowPdfUpload dest={d} onDone={load} />
                      </TableCell>
                      <TableCell>{d.isActive ? <StatusBadge tone="success">Active</StatusBadge> : <StatusBadge tone="neutral">Off</StatusBadge>}</TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Edit ${d.name}`} onClick={() => setEditDest(d)}><Pencil className="h-3.5 w-3.5" /></Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" aria-label={`Delete ${d.name}`} onClick={() => removeDest(d)}><Trash2 className="h-3.5 w-3.5" /></Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </>}

      <SentLog />

      {editDest && brand && (
        <DestinationDialog brand={brand} dest={editDest === 'new' ? null : editDest} onClose={() => setEditDest(null)} onSaved={() => { setEditDest(null); load() }} />
      )}
      <FormsDialog open={formsOpen} onOpenChange={setFormsOpen} />
    </div>
  )
}

/** Upload / replace a destination's PDF straight from the table (also by dropping the file on it). */
function RowPdfUpload({ dest, onDone }: { dest: Destination; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const handle = async (files: File[]) => {
    const f = files.find(x => x.type === 'application/pdf' || x.name.toLowerCase().endsWith('.pdf'))
    if (!f) { toast.error('Choose a PDF file'); return }
    setBusy(true)
    try {
      const pdfUrl = await uploadFile(new File([f], f.name, { type: 'application/pdf' }))
      const res = await fetch(`/api/marketing/lead-magnet/destinations/${dest.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...dest, pdfUrl, pdfSizeBytes: null, pdfPages: null }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Failed to save')
      toast.success(`${f.name} is now the ${dest.name} PDF`)
      onDone()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Upload failed')
    } finally { setBusy(false) }
  }
  const { isDragging, dropProps } = useFileDrop(handle, busy)
  return (
    <div {...dropProps} className={`mt-1 rounded ${isDragging ? 'ring-2 ring-primary' : ''}`}>
      <input ref={inputRef} type="file" accept="application/pdf" className="hidden" onChange={e => { handle([...(e.target.files ?? [])]); e.target.value = '' }} />
      <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => inputRef.current?.click()}>
        {busy ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Upload className="h-3.5 w-3.5 mr-1" />}
        {dest.pdfUrl ? 'Replace PDF' : 'Upload PDF'}
      </Button>
    </div>
  )
}

function DestinationDialog({ brand, dest, onClose, onSaved }: { brand: WhatsappBrand; dest: Destination | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: dest?.name ?? '', urlMatch: dest?.urlMatch ?? '', pdfUrl: dest?.pdfUrl ?? '', pdfTitle: dest?.pdfTitle ?? '',
    pdfPages: dest?.pdfPages ? String(dest.pdfPages) : '', heroImageUrl: dest?.heroImageUrl ?? '', subject: dest?.subject ?? '',
    html: dest?.html ?? '', isActive: dest?.isActive ?? true,
  })
  const [busy, setBusy] = useState(false)
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }))
  const save = async () => {
    setBusy(true)
    try {
      const body = { ...f, brand, pdfPages: f.pdfPages ? Number(f.pdfPages) : null, pdfSizeBytes: dest && dest.pdfUrl === f.pdfUrl ? dest.pdfSizeBytes : null }
      const res = await fetch(dest ? `/api/marketing/lead-magnet/destinations/${dest.id}` : '/api/marketing/lead-magnet/destinations', {
        method: dest ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error ?? 'Failed to save'); return }
      toast.success('Destination saved'); onSaved()
    } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{dest ? `Edit ${dest.name}` : `New ${WHATSAPP_BRAND_LABELS[brand]} destination`}</DialogTitle>
          <DialogDescription>The PDF a guest gets when they ask for it on a page that matches.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label>Destination *</Label><Input value={f.name} onChange={e => set({ name: e.target.value })} placeholder="Komodo" /></div>
            <div className="space-y-1.5"><Label>PDF title</Label><Input value={f.pdfTitle} onChange={e => set({ pdfTitle: e.target.value })} placeholder="Komodo Charter Proposal 2026" /></div>
          </div>
          <div className="space-y-1.5">
            <Label>Page match *</Label>
            <Textarea rows={2} value={f.urlMatch} onChange={e => set({ urlMatch: e.target.value })} placeholder={'/komodo, /destinations/komodo\n(or * for every page no other destination matches)'} className="font-mono text-xs" />
            <p className="text-[11px] text-muted-foreground">Parts of the page address (or of the form&apos;s <code>lead_magnet</code> value), comma or one per line.</p>
          </div>
          <UploadField label="PDF *" value={f.pdfUrl} onChange={v => set({ pdfUrl: v })} accept="application/pdf" hint="Size and page count are read from the file when you save." />
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label>Pages (optional)</Label><Input type="number" min={1} value={f.pdfPages} onChange={e => set({ pdfPages: e.target.value })} placeholder="auto" /></div>
            <div className="flex items-end pb-2"><label className="flex items-center gap-2 text-sm"><Switch checked={f.isActive} onCheckedChange={v => set({ isActive: v })} />Active</label></div>
          </div>
          <UploadField label="Hero image (optional — else the brand's)" value={f.heroImageUrl} onChange={v => set({ heroImageUrl: v })} accept="image/*" />
          <div className="space-y-1.5"><Label>Subject (optional — else the brand's)</Label><Input value={f.subject} onChange={e => set({ subject: e.target.value })} /></div>
          <details>
            <summary className="cursor-pointer text-sm text-muted-foreground">Own email design for this destination (optional)</summary>
            <Textarea rows={8} value={f.html} onChange={e => set({ html: e.target.value })} className="mt-2 font-mono text-[11px]" placeholder="Leave empty to use the brand design" spellCheck={false} />
          </details>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={busy || !f.name.trim() || !f.urlMatch.trim()}>{busy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SentLog() {
  const [rows, setRows] = useState<SendRow[]>([])
  const [total, setTotal] = useState(0)
  const [status, setStatus] = useState('all')
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const [open, setOpen] = useState<SendRow | null>(null)
  const loading = loadedFor !== status
  useEffect(() => {
    let alive = true
    fetch(`/api/marketing/lead-magnet/sends${status !== 'all' ? `?status=${status}` : ''}`)
      .then(r => r.ok ? r.json() : { rows: [], total: 0 })
      .catch(() => ({ rows: [], total: 0 }))
      .then(d => { if (alive) { setRows(d.rows); setTotal(d.total); setLoadedFor(status) } })
    return () => { alive = false }
  }, [status])
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>Sent log</CardTitle>
          <CardDescription>Every lead-magnet request. Failed / skipped ones also notify Admin &amp; Marketing so the PDF can be sent by hand.</CardDescription>
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All ({total})</SelectItem>
            <SelectItem value="SENT">Sent</SelectItem>
            <SelectItem value="OPENED">Opened</SelectItem>
            <SelectItem value="DOWNLOADED">Downloaded</SelectItem>
            <SelectItem value="REPLIED">Replied</SelectItem>
            <SelectItem value="FAILED">Failed</SelectItem>
            <SelectItem value="SKIPPED">Skipped</SelectItem>
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {loading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : rows.length === 0 ? <p className="text-sm text-muted-foreground text-center py-8">Nothing yet</p>
          : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow><TableHead>When</TableHead><TableHead>Guest</TableHead><TableHead>Brand / destination</TableHead><TableHead>Status</TableHead><TableHead>Engagement</TableHead><TableHead>Source</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(r => (
                    <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpen(r)}>
                      <TableCell className="text-xs whitespace-nowrap">{formatDate(r.createdAt, 'datetime')}</TableCell>
                      <TableCell className="text-sm"><p>{r.name || '—'}</p><p className="text-[11px] text-muted-foreground">{r.email}</p></TableCell>
                      <TableCell className="text-xs">
                        <p>{WHATSAPP_BRAND_LABELS[r.brand]}{r.destinationName ? ` · ${r.destinationName}` : ''}</p>
                        {r.pageUrl && <p className="text-[11px] text-muted-foreground truncate max-w-[240px]" title={r.pageUrl}>{r.pageUrl}</p>}
                      </TableCell>
                      <TableCell>
                        {r.status === 'SENT' ? <StatusBadge tone="success">Sent</StatusBadge> : r.status === 'FAILED' ? <StatusBadge tone="destructive">Failed</StatusBadge> : <StatusBadge tone="warning">Skipped</StatusBadge>}
                        {r.error && <p className="text-[11px] text-muted-foreground mt-0.5 max-w-[260px]">{r.error}</p>}
                      </TableCell>
                      <TableCell><EngagementBadges s={r} />{r.status !== 'SENT' && <span className="text-xs text-muted-foreground">—</span>}</TableCell>
                      <TableCell className="text-xs">
                        <p className="truncate max-w-[180px]" title={touchLabel(r.tracking) ?? ''}>{touchLabel(r.tracking) ?? <span className="text-muted-foreground">{r.tracking ? 'Direct' : '—'}</span>}</p>
                        {r.tracking?.current.campaign && <p className="text-[11px] text-muted-foreground truncate max-w-[180px]" title={r.tracking.current.campaign}>{r.tracking.current.campaign}</p>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
      </CardContent>
      <SendDetailSheet send={open} onClose={() => setOpen(null)} />
    </Card>
  )
}

function SendDetailSheet({ send, onClose }: { send: SendRow | null; onClose: () => void }) {
  return (
    <Sheet open={!!send} onOpenChange={v => { if (!v) onClose() }}>
      <SheetContent className="w-[95vw] sm:w-[520px] sm:max-w-none overflow-y-auto">
        {send && (
          <>
            <SheetHeader>
              <SheetTitle>{send.name || send.email}</SheetTitle>
              <SheetDescription>{send.email} · {WHATSAPP_BRAND_LABELS[send.brand]}{send.destinationName ? ` · ${send.destinationName}` : ''}</SheetDescription>
            </SheetHeader>
            <div className="space-y-6 px-4 pb-6">
              <DetailSection title="Email">
                <div className="flex flex-wrap items-center gap-2">
                  {send.status === 'SENT' ? <StatusBadge tone="success">Sent</StatusBadge> : send.status === 'FAILED' ? <StatusBadge tone="destructive">Failed</StatusBadge> : <StatusBadge tone="warning">Skipped</StatusBadge>}
                  <EngagementBadges s={send} />
                </div>
                {send.error && <p className="text-xs text-destructive">{send.error}</p>}
                <DetailRows rows={[
                  ['Requested', formatDate(send.createdAt, 'datetime')],
                  ['Form page', <LinkValue key="p" href={send.pageUrl} />],
                  ['Chat › Email', send.conversationId ? 'Filed as an unassigned email thread' : null],
                ]} />
                <EngagementRows s={send} pdfUrl={send.pdfUrl} sentAt={send.sentAt} />
                {send.status === 'SENT' && (
                  <p className="text-[11px] text-muted-foreground">
                    “Opened” comes from Resend’s open pixel: Apple Mail can open it on its own, so it’s a signal, not proof.
                    “Downloaded” counts clicks on the View Document button; the attached PDF can’t be tracked.
                  </p>
                )}
              </DetailSection>
              <DetailSection title="Attribution">
                <AttributionView
                  a={send.tracking}
                  note={send.trackingFrom === 'signup' ? 'Requested before tracking was kept per request — shown from this guest’s first sign-up.' : undefined}
                />
              </DetailSection>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
