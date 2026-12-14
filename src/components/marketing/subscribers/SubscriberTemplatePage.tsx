'use client'

import { useCallback, useEffect, useState } from 'react'
import type { WhatsappBrand } from '@prisma/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusBadge } from '@/components/ui/status-badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Loader2, RotateCcw, Send } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { PageHeader } from '@/components/marketing/shared/MarketingUI'
import { UploadField } from '@/components/marketing/lead-magnet/LeadMagnetTemplatePage'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { formatDate } from '@/lib/format'
import { DEFAULT_LEAD_MAGNET_SENDER, renderLeadMagnetHtml, renderLeadMagnetSubject } from '@/lib/lead-magnet-template'
import { SUBSCRIBER_WELCOME_VARIABLES, sampleSubscriberWelcomeVars, unsubscribeFooterHtml } from '@/lib/subscriber-welcome-template'

// Marketing › Subscriber Template (Roy, 14 Dec 2026): the welcome email a NEW newsletter subscriber
// gets right after signing up on a brand site — one design + sender per brand, switched on per brand.
// Server: src/lib/subscriber-welcome.ts. Layout mirrors Lead Magnet Template (LeadMagnetTemplatePage.tsx).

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

interface SendRow {
  id: string
  email: string
  name: string | null
  brand: WhatsappBrand
  status: string
  error: string | null
  sentAt: string | null
  createdAt: string
}

type LoadData = { brands: WhatsappBrand[]; templates: Template[]; defaultHtml: string; sends: SendRow[]; stats: Record<string, number>; replyAddress?: string | null }

const STATUS_TONE: Record<string, 'success' | 'destructive' | 'warning' | 'neutral'> = { SENT: 'success', FAILED: 'destructive', SKIPPED: 'warning', PENDING: 'neutral' }

export default function SubscriberTemplatePage() {
  const [data, setData] = useState<LoadData | null>(null)
  const [brand, setBrand] = useState<WhatsappBrand | null>(null)
  const [draft, setDraft] = useState<Template | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const confirm = useConfirm()

  const apply = useCallback((d: LoadData | null) => {
    if (!d) { toast.error('Failed to load'); return }
    setData(d)
    setBrand(b => b ?? d.brands[0] ?? null)
  }, [])
  const fetchAll = () => fetch('/api/marketing/subscriber-template').then(r => r.ok ? r.json() as Promise<LoadData> : null).catch(() => null)
  const load = () => fetchAll().then(apply)
  useEffect(() => { fetchAll().then(apply) }, [apply])

  // The editor's draft follows the picked brand and every reload (adjusted while rendering)
  const templates = data?.templates ?? []
  const draftKey = `${brand}|${templates.map(t => `${t.brand}:${t.id}:${t.enabled}:${t.subject.length}:${t.html.length}`).join(',')}`
  const [draftFor, setDraftFor] = useState('')
  if (data && draftFor !== draftKey) {
    setDraftFor(draftKey)
    const t = templates.find(x => x.brand === brand)
    setDraft(t ? { ...t } : null)
  }

  const preview = (() => {
    if (!draft || !brand) return { subject: '', html: '' }
    const vars = sampleSubscriberWelcomeVars(WHATSAPP_BRAND_LABELS[brand])
    Object.assign(vars, {
      brand_website: draft.websiteUrl || vars.brand_website, brand_instagram: draft.instagramUrl || vars.brand_instagram,
      brand_whatsapp: draft.whatsappUrl || vars.brand_whatsapp, company_address: draft.companyAddress || vars.company_address,
      sender_name: draft.senderName || vars.sender_name, sender_title: draft.senderTitle ?? '', sender_email: draft.senderEmail || draft.replyTo || vars.sender_email,
      reply_email: draft.replyTo || data?.replyAddress || vars.reply_email,
      sender_phone: draft.senderPhone || '', sender_whatsapp: (draft.senderPhone || '').replace(/\D/g, ''),
      hero_image: draft.heroImageUrl || vars.hero_image,
    })
    let html = renderLeadMagnetHtml(draft.html, vars)
    if (!/\{\{\s*unsubscribe_url\s*\}\}/i.test(draft.html)) {
      const footer = unsubscribeFooterHtml(vars.unsubscribe_url)
      html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${footer}</body>`) : html + footer
    }
    return { subject: renderLeadMagnetSubject(draft.subject, vars), html }
  })()

  const set = (patch: Partial<Template>) => setDraft(d => d ? { ...d, ...patch } : d)

  const save = async () => {
    if (!draft) return
    setSaving(true)
    try {
      const res = await fetch('/api/marketing/subscriber-template', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Failed to save'); return }
      toast.success(draft.enabled ? 'Saved — welcome email is ON for this brand' : 'Saved (welcome email is off)')
      await load()
    } finally { setSaving(false) }
  }

  const sendTest = async () => {
    if (!draft) return
    setTesting(true)
    try {
      const res = await fetch('/api/marketing/subscriber-template/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Test failed'); return }
      toast.success(`Test sent to ${body.to}`)
    } finally { setTesting(false) }
  }

  if (!data) return <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>

  const stats = data.stats
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="MARKETING"
        title="Subscriber Template"
        subtitle="The welcome email a new newsletter subscriber gets right after signing up on a brand site: one design and sender per brand. Lead-magnet sign-ups get their PDF email instead; repeat sign-ups, enquiry forms, manual adds and imports get nothing."
        action={(
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span><b className="text-foreground">{(stats.SENT ?? 0).toLocaleString()}</b> sent</span>
            {(stats.FAILED ?? 0) > 0 && <span className="text-destructive"><b>{stats.FAILED.toLocaleString()}</b> failed</span>}
            {(stats.SKIPPED ?? 0) > 0 && <span className="text-warning"><b>{stats.SKIPPED.toLocaleString()}</b> skipped</span>}
          </div>
        )}
      />

      <div className="flex flex-wrap gap-2">
        {data.brands.map(b => {
          const t = templates.find(x => x.brand === b)
          return (
            <button key={b} type="button" onClick={() => setBrand(b)}
              className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm transition-colors ${brand === b ? 'border-primary bg-primary/10 text-primary-strong font-medium' : 'bg-card hover:border-primary/50'}`}>
              {WHATSAPP_BRAND_LABELS[b]}
              <span className={`size-2 rounded-full ${t?.enabled ? 'bg-success' : 'bg-muted-foreground/40'}`} title={t?.enabled ? 'Welcome email on' : 'Welcome email off'} />
            </button>
          )
        })}
      </div>

      {draft && brand && (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle>{WHATSAPP_BRAND_LABELS[brand]} welcome email</CardTitle>
              <CardDescription>Sent once, right after someone subscribes on a {WHATSAPP_BRAND_LABELS[brand]} site. The unsubscribe link is filled in per subscriber.</CardDescription>
            </div>
            <label className="flex items-center gap-2 text-sm font-medium shrink-0">
              <Switch checked={draft.enabled} onCheckedChange={v => set({ enabled: v })} />
              Welcome email {draft.enabled ? 'on' : 'off'}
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
                  <div className="space-y-1.5"><Label>Title</Label><Input value={draft.senderTitle ?? ''} onChange={e => set({ senderTitle: e.target.value })} placeholder="Guest Relations" /></div>
                  <div className="space-y-1.5"><Label>From email</Label><Input value={draft.senderEmail ?? ''} onChange={e => set({ senderEmail: e.target.value })} placeholder={DEFAULT_LEAD_MAGNET_SENDER[brand] ?? 'info@yourbrand.com'} /></div>
                  <div className="space-y-1.5"><Label>Reply-To (optional)</Label><Input value={draft.replyTo ?? ''} onChange={e => set({ replyTo: e.target.value })} placeholder="Chat › Email inbox" /></div>
                  <div className="space-y-1.5 col-span-2"><Label>Phone / WhatsApp</Label><Input value={draft.senderPhone ?? ''} onChange={e => set({ senderPhone: e.target.value })} placeholder="+62 …" /></div>
                </div>
                <p className="text-[11px] text-muted-foreground">The From email must be on a domain verified in Resend{DEFAULT_LEAD_MAGNET_SENDER[brand] ? <>; empty = {DEFAULT_LEAD_MAGNET_SENDER[brand]}</> : '; empty = the company\'s Chat › Email address'}. Leave Reply-To empty so replies arrive in Chat › Email.</p>
              </div>
              <UploadField label="Hero image" value={draft.heroImageUrl ?? ''} onChange={v => set({ heroImageUrl: v })} accept="image/*" hint="Wide photo, 1200×700 px recommended. Empty = no hero image." />
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label>Website URL</Label><Input value={draft.websiteUrl ?? ''} onChange={e => set({ websiteUrl: e.target.value })} placeholder="https://" /></div>
                <div className="space-y-1.5"><Label>Instagram URL</Label><Input value={draft.instagramUrl ?? ''} onChange={e => set({ instagramUrl: e.target.value })} placeholder="https://instagram.com/…" /></div>
                <div className="space-y-1.5"><Label>WhatsApp URL</Label><Input value={draft.whatsappUrl ?? ''} onChange={e => set({ whatsappUrl: e.target.value })} placeholder="https://wa.me/…" /></div>
                <div className="space-y-1.5"><Label>Company address</Label><Input value={draft.companyAddress ?? ''} onChange={e => set({ companyAddress: e.target.value })} /></div>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>Email HTML</Label>
                  <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={async () => { if (await confirm({ title: 'Replace the HTML with the default design?', description: 'Your edits to this brand\'s HTML are lost unless you cancel.', confirmLabel: 'Replace' })) set({ html: data.defaultHtml }) }}>
                    <RotateCcw className="h-3.5 w-3.5 mr-1" />Default design
                  </Button>
                </div>
                <Textarea value={draft.html} onChange={e => set({ html: e.target.value })} rows={14} className="font-mono text-[11px] leading-relaxed" spellCheck={false} />
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">Variables you can use</summary>
                  <div className="mt-2 grid gap-1 sm:grid-cols-2">
                    {SUBSCRIBER_WELCOME_VARIABLES.map(v => (
                      <button key={v.key} type="button" title="Copy" onClick={() => { navigator.clipboard?.writeText(`{{${v.key}}}`); toast.success(`{{${v.key}}} copied`) }}
                        className="text-left rounded px-1.5 py-1 hover:bg-muted">
                        <code className="text-primary-strong">{`{{${v.key}}}`}</code> <span className="text-muted-foreground">— {v.label}</span>
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-muted-foreground">Sender variables come from the Sender box above. Point every <code>mailto:</code> link at <code>{'{{reply_email}}'}</code> — a reply there becomes a lead; a plain mailbox like inquiry@… never reaches Chat › Email.</p>
                </details>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button onClick={save} disabled={saving}>{saving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Save</Button>
                <Button variant="outline" onClick={sendTest} disabled={testing}>{testing ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Send className="h-4 w-4 mr-1.5" />}Send test to me</Button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Preview</Label>
              <p className="text-xs text-muted-foreground truncate">Subject: <span className="text-foreground">{preview.subject}</span></p>
              <iframe title="Email preview" srcDoc={preview.html} sandbox="" className="w-full h-[720px] rounded-lg border bg-white" />
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Sent log</CardTitle>
          <CardDescription>The latest 100 welcome emails, every brand. Failed ones show why (usually the From domain isn&apos;t verified in Resend).</CardDescription>
        </CardHeader>
        <CardContent>
          {data.sends.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No welcome emails yet — they start once a brand&apos;s welcome email is switched on.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow><TableHead>Subscriber</TableHead><TableHead>Brand</TableHead><TableHead>Status</TableHead><TableHead>When</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {data.sends.map(s => (
                  <TableRow key={s.id}>
                    <TableCell>
                      <p className="text-sm font-medium">{s.name || s.email}</p>
                      {s.name && <p className="text-[11px] text-muted-foreground">{s.email}</p>}
                    </TableCell>
                    <TableCell className="text-xs">{WHATSAPP_BRAND_LABELS[s.brand]}</TableCell>
                    <TableCell>
                      <StatusBadge tone={STATUS_TONE[s.status] ?? 'neutral'} size="sm">{s.status.charAt(0) + s.status.slice(1).toLowerCase()}</StatusBadge>
                      {s.error && <p className="text-[11px] text-muted-foreground max-w-[360px] break-words mt-0.5">{s.error}</p>}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{formatDate(s.sentAt ?? s.createdAt, 'datetime')}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
