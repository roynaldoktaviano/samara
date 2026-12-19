'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { StatusBadge } from '@/components/ui/status-badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Download, Loader2, MailCheck, MoreHorizontal, Plus, Search, Settings2, Upload, ChevronLeft, ChevronRight, UserRound } from 'lucide-react'
import ContactProfile from '@/components/contacts/ContactProfile'
import { toast } from 'sonner'
import { PageHeader } from '@/components/marketing/shared/MarketingUI'
import { formatDate } from '@/lib/format'
import { DetailCard, DetailPageHeader, JourneyCard, useDetailHistory } from '@/components/marketing/shared/DetailPage'
import type { JourneyPageView } from '@/components/shared/WebsiteJourney'
import { AttributionView, DetailRows, EngagementBadges, EngagementRows, LinkValue, touchLabel } from '@/components/marketing/shared/AttributionDetails'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import type { FormAttribution } from '@/lib/form-attribution'
import type { WhatsappBrand } from '@prisma/client'
import { SUBSCRIBER_BRANDS, SUBSCRIBER_BRAND_LABEL, SUBSCRIBER_SOURCES, SUBSCRIBER_SOURCE_LABEL, type SubscriberBrand, type SubscriberSource } from '@/lib/subscribers'

// Marketing › Subscribers (Roy + marketing brief, 9 Dec 2026): one list per brand, New (< 6 months)
// / Old category worked out from the subscribe date every time the page loads, CSV export for
// email sequences and Customer Match / Meta audiences. Data model: src/lib/subscribers.ts.

interface Row {
  id: string
  email: string
  name: string | null
  brand: string | null
  source: string
  subscribedAt: string
  consent: boolean
  consentText: string | null
  website: string | null
  pageUrl: string | null
  status: string
  isJunk: boolean
  junkReason: string | null
  category: 'NEW' | 'OLD'
  unsubscribed: boolean
}

type Counts = Record<string, { NEW: number; OLD: number }>
const PAGE_SIZE = 50
const brandLabel = (b: string | null) => (b && SUBSCRIBER_BRAND_LABEL[b as SubscriberBrand]) || b || 'No brand'

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let cur: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') q = false
      else cell += c
    } else if (c === '"') q = true
    else if (c === ',' || c === ';' || c === '\t') { cur.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      cur.push(cell); rows.push(cur); cur = []; cell = ''
    } else cell += c
  }
  if (cell || cur.length) { cur.push(cell); rows.push(cur) }
  const nonEmpty = rows.filter(r => r.some(c => c.trim()))
  if (!nonEmpty.length) return []
  const header = nonEmpty[0].map(h => h.trim().toLowerCase().replace(/[\s-]+/g, '_'))
  const key = (h: string) => /e_?mail/.test(h) ? 'email' : /^(name|full_?name|first_?name)$/.test(h) ? 'name' : /brand/.test(h) ? 'brand' : /(subscribe|date|created)/.test(h) ? 'subscribe_date' : /consent/.test(h) ? 'consent' : h
  const keys = header.map(key)
  // No header row (first cell is an address) → email, name, brand, subscribe_date
  const hasHeader = keys.includes('email')
  const cols = hasHeader ? keys : ['email', 'name', 'brand', 'subscribe_date']
  return (hasHeader ? nonEmpty.slice(1) : nonEmpty).map(r => Object.fromEntries(cols.map((k, i) => [k, (r[i] ?? '').trim()])))
}

export default function SubscribersPage({ onOpenWhatsapp, onOpenMetaChat, onOpenEmail, onOpenLeadMagnet, onOpenBooking, onOpenDeal }: {
  // Contact profile hand-offs (same as on Leads / Guests)
  onOpenWhatsapp?: (conversationId: string) => void
  onOpenMetaChat?: (conversationId: string) => void
  onOpenEmail?: (conversationId: string) => void
  onOpenLeadMagnet?: (sendId: string) => void
  onOpenBooking?: (bookingId: string) => void
  /** A deal's page on Sales Pipeline (from the contact profile's Deals) */
  onOpenDeal?: (dealId: string) => void
} = {}) {
  const [rows, setRows] = useState<Row[]>([])
  const [total, setTotal] = useState(0)
  const [counts, setCounts] = useState<Counts>({})
  const [unsubscribedCount, setUnsubscribedCount] = useState(0)
  const [junkCount, setJunkCount] = useState(0)
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  // Click a row → the subscriber's own page (not a side panel); Back returns to this list as it was.
  const [detailId, setDetailId, closeDetail] = useDetailHistory('subscriber')
  // Subscriber detail › "Contact profile": the person across Leads / Guests / Marketing (src/components/contacts)
  const [profileId, openProfile, closeProfile] = useDetailHistory('contactSubscriber')
  const [brand, setBrand] = useState<string>('all')
  const [category, setCategory] = useState<'all' | 'NEW' | 'OLD'>('all')
  const [source, setSource] = useState<string>('all')
  const [status, setStatus] = useState<'SUBSCRIBED' | 'UNSUBSCRIBED' | 'ALL'>('SUBSCRIBED')
  const [showJunk, setShowJunk] = useState(false)
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')

  const [addOpen, setAddOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  useEffect(() => { const t = setTimeout(() => setDebounced(search), 300); return () => clearTimeout(t) }, [search])

  const filterParams = useCallback((): URLSearchParams => {
    const p = new URLSearchParams()
    if (brand !== 'all') p.set('brand', brand)
    if (category !== 'all') p.set('category', category)
    if (source !== 'all') p.set('source', source)
    p.set('status', status)
    if (showJunk) p.set('junk', '1')
    if (debounced) p.set('search', debounced)
    return p
  }, [brand, category, source, status, showJunk, debounced])

  // Filters changed → back to page 1 (adjusted while rendering, not in an effect)
  const query = filterParams().toString()
  const [lastQuery, setLastQuery] = useState(query)
  if (lastQuery !== query) { setLastQuery(query); setPage(1) }
  const fetchKey = `${query}|${page}|${reload}`
  const [loadedKey, setLoadedKey] = useState('')
  const loading = loadedKey !== fetchKey
  const load = () => setReload(n => n + 1)

  useEffect(() => {
    let alive = true
    const p = new URLSearchParams(query)
    p.set('page', String(page)); p.set('limit', String(PAGE_SIZE))
    fetch(`/api/marketing/subscribers?${p}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!alive) return
        if (!data) toast.error('Failed to load subscribers')
        else {
          setRows(data.rows); setTotal(data.total); setCounts(data.counts ?? {})
          setUnsubscribedCount(data.unsubscribedCount ?? 0); setJunkCount(data.junkCount ?? 0)
        }
        setLoadedKey(`${query}|${page}|${reload}`)
      })
      .catch(() => { if (alive) setLoadedKey(`${query}|${page}|${reload}`) })
    return () => { alive = false }
  }, [query, page, reload])

  const exportCsv = (format?: 'match') => {
    const p = filterParams()
    if (format) p.set('format', format)
    window.location.href = `/api/marketing/subscribers/export?${p}`
  }

  const patch = async (id: string, body: Record<string, unknown>, msg: string) => {
    const res = await fetch(`/api/marketing/subscribers/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) { toast.error((await res.json().catch(() => ({}))).error ?? 'Failed'); return }
    toast.success(msg); load()
  }

  const brandKeys = [...SUBSCRIBER_BRANDS, ...(counts.NONE ? ['NONE'] : [])]
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <>
    {profileId && (
      <ContactProfile subscriberId={profileId} backLabel="Subscriber" onBack={closeProfile}
        onOpenWhatsapp={onOpenWhatsapp} onOpenMetaChat={onOpenMetaChat} onOpenEmail={onOpenEmail}
        onOpenLeadMagnet={onOpenLeadMagnet} onOpenBooking={onOpenBooking} onOpenDeal={onOpenDeal} />
    )}
    {detailId && !profileId && <SubscriberDetailPage id={detailId} onBack={closeDetail} onOpenProfile={() => openProfile(detailId)} />}
    {/* The list stays mounted (hidden) under a detail page, so Back keeps filters and page. */}
    <div className={detailId ? 'hidden' : 'space-y-5'}>
      <PageHeader
        eyebrow="MARKETING"
        title="Subscribers"
        subtitle="Email subscribers per brand — New (subscribed < 6 months ago) / Old (6 months +), updated automatically. Unsubscribed and junk addresses are left out of exports and campaigns."
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}><Settings2 className="h-4 w-4 mr-1.5" />Forms</Button>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}><Upload className="h-4 w-4 mr-1.5" />Import CSV</Button>
            <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}><Plus className="h-4 w-4 mr-1.5" />Add</Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="sm"><Download className="h-4 w-4 mr-1.5" />Export CSV</Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => exportCsv()}>Full list (all fields)</DropdownMenuItem>
                <DropdownMenuItem onClick={() => exportCsv('match')}>Customer Match / Meta (email, first, last name)</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />

      {/* One list per brand: New / Old counts (subscribed, non-junk) — click to filter */}
      <div className="grid gap-3 grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
        {brandKeys.map(b => {
          const c = counts[b] ?? { NEW: 0, OLD: 0 }
          const active = brand === b
          return (
            <button key={b} type="button" onClick={() => { setBrand(active ? 'all' : b); setStatus('SUBSCRIBED') }}
              className={`text-left rounded-xl border p-3 transition-colors ${active ? 'border-primary bg-primary/5' : 'bg-card hover:border-primary/50'}`}>
              <p className="text-xs font-medium text-muted-foreground">{b === 'NONE' ? 'No brand' : brandLabel(b)}</p>
              <p className="text-2xl font-semibold mt-0.5">{(c.NEW + c.OLD).toLocaleString()}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                <span className="text-success font-medium">{c.NEW.toLocaleString()} new</span> · {c.OLD.toLocaleString()} old
              </p>
            </button>
          )
        })}
      </div>

      <Card>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full md:max-w-xs">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search email or name" className="pl-9" />
            </div>
            <Select value={brand} onValueChange={setBrand}>
              <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All brands</SelectItem>
                {SUBSCRIBER_BRANDS.map(b => <SelectItem key={b} value={b}>{SUBSCRIBER_BRAND_LABEL[b]}</SelectItem>)}
                <SelectItem value="NONE">No brand</SelectItem>
              </SelectContent>
            </Select>
            <Select value={category} onValueChange={v => setCategory(v as typeof category)}>
              <SelectTrigger className="w-[170px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">New + Old</SelectItem>
                <SelectItem value="NEW">New (&lt; 6 months)</SelectItem>
                <SelectItem value="OLD">Old (6 months +)</SelectItem>
              </SelectContent>
            </Select>
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger className="w-[170px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sources</SelectItem>
                {SUBSCRIBER_SOURCES.map(s => <SelectItem key={s} value={s}>{SUBSCRIBER_SOURCE_LABEL[s]}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={status} onValueChange={v => setStatus(v as typeof status)}>
              <SelectTrigger className="w-[180px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="SUBSCRIBED">Subscribed</SelectItem>
                <SelectItem value="UNSUBSCRIBED">Unsubscribed ({unsubscribedCount})</SelectItem>
                <SelectItem value="ALL">Everyone (incl. no consent)</SelectItem>
              </SelectContent>
            </Select>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
              <input type="checkbox" checked={showJunk} onChange={e => setShowJunk(e.target.checked)} />
              Show junk ({junkCount})
            </label>
            <span className="ml-auto text-xs text-muted-foreground">{total.toLocaleString()} subscriber{total === 1 ? '' : 's'}</span>
          </div>

          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Brand</TableHead>
                  <TableHead>Subscribed</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Consent</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow><TableCell colSpan={9} className="text-center py-10"><Loader2 className="h-5 w-5 animate-spin inline text-muted-foreground" /></TableCell></TableRow>
                ) : rows.length === 0 ? (
                  <TableRow><TableCell colSpan={9} className="text-center py-10 text-sm text-muted-foreground">No subscribers match these filters</TableCell></TableRow>
                ) : rows.map(r => (
                  <TableRow key={r.id} className={`cursor-pointer ${r.isJunk || r.unsubscribed ? 'opacity-60' : ''}`} onClick={() => setDetailId(r.id)}>
                    <TableCell className="font-medium text-sm">{r.email}</TableCell>
                    <TableCell className="text-sm">{r.name || <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="text-sm whitespace-nowrap">{brandLabel(r.brand)}</TableCell>
                    <TableCell className="text-xs whitespace-nowrap">{formatDate(r.subscribedAt)}</TableCell>
                    <TableCell>{r.category === 'NEW' ? <StatusBadge tone="success">New</StatusBadge> : <StatusBadge tone="neutral">Old</StatusBadge>}</TableCell>
                    <TableCell className="text-xs">
                      <p className="whitespace-nowrap">{SUBSCRIBER_SOURCE_LABEL[r.source as SubscriberSource] ?? r.source}</p>
                      {(r.pageUrl || r.website) && <p className="text-[11px] text-muted-foreground truncate max-w-[220px]" title={r.pageUrl ?? r.website ?? ''}>{r.pageUrl ?? r.website}</p>}
                    </TableCell>
                    <TableCell className="text-xs max-w-[200px]">
                      <p className="truncate" title={r.consentText ?? ''}>{r.consent ? (r.consentText || 'Yes') : 'No'}</p>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        {r.unsubscribed ? <StatusBadge tone="neutral">Unsubscribed</StatusBadge>
                          : !r.consent ? <StatusBadge tone="neutral" title="Asked for a PDF without ticking the updates box — never mailed">No consent</StatusBadge>
                          : <StatusBadge tone="success">Subscribed</StatusBadge>}
                        {r.isJunk && <StatusBadge tone="warning" size="sm" title={r.junkReason ?? ''}>Junk</StatusBadge>}
                      </div>
                    </TableCell>
                    <TableCell onClick={e => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Actions"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {SUBSCRIBER_BRANDS.filter(b => b !== r.brand).map(b => (
                            <DropdownMenuItem key={b} onClick={() => patch(r.id, { brand: b }, `Brand set to ${SUBSCRIBER_BRAND_LABEL[b]}`)}>Set brand: {SUBSCRIBER_BRAND_LABEL[b]}</DropdownMenuItem>
                          ))}
                          {r.unsubscribed
                            ? <DropdownMenuItem onClick={() => patch(r.id, { status: 'SUBSCRIBED' }, 'Subscribed again')}>Subscribe again</DropdownMenuItem>
                            : <DropdownMenuItem onClick={() => patch(r.id, { status: 'UNSUBSCRIBED' }, 'Unsubscribed')}>Unsubscribe</DropdownMenuItem>}
                          <DropdownMenuItem onClick={() => patch(r.id, { isJunk: !r.isJunk }, r.isJunk ? 'Marked as real' : 'Marked as junk')}>{r.isJunk ? 'Not junk' : 'Mark as junk'}</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
              <Button variant="outline" size="icon" className="h-8 w-8" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft className="h-4 w-4" /></Button>
              Page {page} of {pages}
              <Button variant="outline" size="icon" className="h-8 w-8" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight className="h-4 w-4" /></Button>
            </div>
          )}
        </CardContent>
      </Card>

      {addOpen && <AddDialog onOpenChange={setAddOpen} onDone={load} />}
      {importOpen && <ImportDialog onOpenChange={setImportOpen} onDone={load} />}
      <FormsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
    </>
  )
}

// Mounted only while open, so every open starts blank.
function AddDialog({ onOpenChange, onDone }: { onOpenChange: (v: boolean) => void; onDone: () => void }) {
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [brand, setBrand] = useState<string>('')
  const [date, setDate] = useState('')
  const [consent, setConsent] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const res = await fetch('/api/marketing/subscribers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name, brand: brand || null, subscribedAt: date || null, consentText: consent }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error ?? 'Failed'); return }
      toast.success(data.created ? 'Subscriber added' : 'Already a subscriber — details filled in')
      onOpenChange(false); onDone()
    } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add subscriber</DialogTitle><DialogDescription>Only add people who agreed to receive marketing email.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label>Email *</Label><Input value={email} onChange={e => setEmail(e.target.value)} type="email" /></div>
          <div className="space-y-1.5"><Label>Name</Label><Input value={name} onChange={e => setName(e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Brand</Label>
              <Select value={brand || 'none'} onValueChange={v => setBrand(v === 'none' ? '' : v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">—</SelectItem>
                  {SUBSCRIBER_BRANDS.map(b => <SelectItem key={b} value={b}>{SUBSCRIBER_BRAND_LABEL[b]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label>Subscribe date</Label><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
          </div>
          <div className="space-y-1.5"><Label>Consent (how they agreed)</Label><Input value={consent} onChange={e => setConsent(e.target.value)} placeholder="e.g. Signed up at the Bali boat show" /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={busy || !email.trim()}>{busy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Add</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ImportDialog({ onOpenChange, onDone }: { onOpenChange: (v: boolean) => void; onDone: () => void }) {
  const [rows, setRows] = useState<Record<string, string>[]>([])
  const [fileName, setFileName] = useState('')
  const [brand, setBrand] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const readFile = async (f: File) => { setFileName(f.name); setRows(parseCsv(await f.text())) }
  const run = async () => {
    setBusy(true)
    try {
      const res = await fetch('/api/marketing/subscribers/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows, brand: brand || null }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error ?? 'Import failed'); return }
      toast.success(`${data.created} added, ${data.updated} already there, ${data.skippedUnsubscribed} unsubscribed kept out${data.invalidCount ? `, ${data.invalidCount} invalid` : ''}`)
      onOpenChange(false); onDone()
    } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Import subscribers</DialogTitle>
          <DialogDescription>CSV with columns email, name, brand, subscribe_date (consent optional). Duplicates are merged by email; people who unsubscribed stay unsubscribed.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <input ref={inputRef} type="file" accept=".csv,text/csv,.txt" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) readFile(f); e.target.value = '' }} />
          <Button variant="outline" className="w-full" onClick={() => inputRef.current?.click()}><Upload className="h-4 w-4 mr-1.5" />{fileName || 'Choose CSV file'}</Button>
          {rows.length > 0 && <p className="text-xs text-muted-foreground">{rows.length.toLocaleString()} row(s) read{rows[0]?.email ? ` — first: ${rows[0].email}` : ''}</p>}
          <div className="space-y-1.5">
            <Label>Brand for rows without one</Label>
            <Select value={brand || 'none'} onValueChange={v => setBrand(v === 'none' ? '' : v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">— (leave empty)</SelectItem>
                {SUBSCRIBER_BRANDS.map(b => <SelectItem key={b} value={b}>{SUBSCRIBER_BRAND_LABEL[b]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={run} disabled={busy || rows.length === 0}>{busy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Import</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Which website forms are newsletter forms (and lead-magnet forms) when they can't say so themselves. */
export function FormsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [newsletter, setNewsletter] = useState('')
  const [magnet, setMagnet] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    fetch('/api/marketing/subscribers/settings').then(r => r.ok ? r.json() : null).then(d => { if (d) { setNewsletter(d.newsletterFormIds ?? ''); setMagnet(d.leadMagnetFormIds ?? '') } }).catch(() => {})
  }, [open])
  const save = async () => {
    setBusy(true)
    try {
      const res = await fetch('/api/marketing/subscribers/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletterFormIds: newsletter, leadMagnetFormIds: magnet }) })
      if (!res.ok) { toast.error('Failed to save'); return }
      toast.success('Saved'); onOpenChange(false)
    } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><MailCheck className="h-4 w-4" />Website forms</DialogTitle>
          <DialogDescription>
            Best: add hidden fields to the form itself — <code>lead_type</code> = <code>newsletter</code> / <code>lead_magnet</code> / <code>form</code>,
            plus <code>brand</code> (e.g. <code>otium</code>). For forms you can&apos;t edit, list their form IDs here.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Newsletter form IDs</Label>
            <Input value={newsletter} onChange={e => setNewsletter(e.target.value)} placeholder="samaraliveaboard.com:90693, 1234" />
          </div>
          <div className="space-y-1.5">
            <Label>Lead magnet form IDs</Label>
            <Input value={magnet} onChange={e => setMagnet(e.target.value)} placeholder="otiumyacht.com:5514" />
          </div>
          <p className="text-[11px] text-muted-foreground">Format: the CF7 form ID, or <code>site:ID</code> when the same ID exists on several sites. Separate with commas.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={busy}>{busy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Detail panel (click a row) ───────────────────────────────────────────────────────────────
interface DetailSend {
  id: string
  brand: WhatsappBrand
  destinationName: string | null
  pageUrl: string | null
  status: 'SENT' | 'FAILED' | 'SKIPPED'
  error: string | null
  sentAt: string | null
  repliedAt: string | null
  createdAt: string
  openedAt: string | null
  openCount: number
  downloadedAt: string | null
  lastDownloadedAt: string | null
  downloadCount: number
  pdfUrl: string | null
  tracking: FormAttribution | null
}
interface DetailMail {
  id: string
  name?: string
  subject: string
  status: string
  sentAt?: string | null
  createdAt: string
  openedAt: string | null
  openCount: number
  clickedAt: string | null
  clickCount: number
  lastClickUrl: string | null
}
interface SubscriberDetail {
  subscriber: Row & { formId: string | null; unsubscribedAt: string | null; unsubscribeReason: string | null; createdAt: string }
  attribution: FormAttribution | null
  sends: DetailSend[]
  campaigns: DetailMail[]
  newsletters: DetailMail[]
  leads: { id: string; name: string; createdAt: string }[]
  pageViews: JourneyPageView[]
  journeyTracked: boolean
}

function SubscriberDetailPage({ id, onBack, onOpenProfile }: { id: string; onBack: () => void; onOpenProfile: () => void }) {
  const [loaded, setLoaded] = useState<{ id: string; data: SubscriberDetail | null } | null>(null)
  // Send ids are unique, so an expanded row of the previous subscriber never matches here.
  const [openSend, setOpenSend] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    fetch(`/api/marketing/subscribers/${id}`)
      .then(r => r.ok ? r.json() : null).catch(() => null)
      .then(d => { if (alive) setLoaded({ id, data: d }) })
    return () => { alive = false }
  }, [id])
  const ready = loaded?.id === id ? loaded : null
  const data = ready?.data ?? null

  const sub = data?.subscriber
  const mails = data ? [...data.campaigns.map(c => ({ ...c, kind: 'Campaign' })), ...data.newsletters.map(n => ({ ...n, kind: 'Newsletter' }))]
    .sort((a, b) => +new Date(b.sentAt ?? b.createdAt) - +new Date(a.sentAt ?? a.createdAt)) : []

  return (
    <div className="space-y-5">
      <DetailPageHeader
        eyebrow="MARKETING › SUBSCRIBERS"
        backLabel="Back to Subscribers"
        onBack={onBack}
        title={sub ? sub.name || sub.email : ready ? 'Subscriber not found' : 'Loading…'}
        subtitle={sub?.email}
        action={sub && (
          <Button variant="outline" size="sm" onClick={onOpenProfile} title="Everything about this person — lead, guest, deals, trips and marketing — on one page">
            <UserRound className="h-4 w-4 mr-1.5" /> Contact profile
          </Button>
        )}
        badges={data && sub && (
          <>
            {sub.unsubscribed ? <StatusBadge tone="neutral">Unsubscribed</StatusBadge>
              : !sub.consent ? <StatusBadge tone="neutral">No consent</StatusBadge>
              : <StatusBadge tone="success">Subscribed</StatusBadge>}
            {sub.category === 'NEW' ? <StatusBadge tone="success">New</StatusBadge> : <StatusBadge tone="neutral">Old</StatusBadge>}
            {sub.isJunk && <StatusBadge tone="warning" title={sub.junkReason ?? ''}>Junk</StatusBadge>}
            {data.leads.length > 0 && <StatusBadge tone="info" title={data.leads.map(l => l.name).join(', ')}>Also a lead</StatusBadge>}
          </>
        )}
      />
      {!ready ? <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : !data || !sub ? <p className="text-sm text-muted-foreground">This subscriber could not be loaded — they may have been deleted.</p>
        : (
          <>
            <div className="grid gap-5 lg:grid-cols-2 items-start">
              <div className="space-y-5 min-w-0">
                <DetailCard title="Subscriber">
                  <DetailRows rows={[
                    ['Brand', brandLabel(sub.brand)],
                    ['Source', SUBSCRIBER_SOURCE_LABEL[sub.source as SubscriberSource] ?? sub.source],
                    ['Subscribed', formatDate(sub.subscribedAt, 'datetime')],
                    ['Consent', sub.consent ? (sub.consentText || 'Yes') : 'No — never mailed'],
                    ['Unsubscribed', sub.unsubscribed ? [sub.unsubscribedAt && formatDate(sub.unsubscribedAt, 'datetime'), sub.unsubscribeReason].filter(Boolean).join(' · ') || 'Yes' : null],
                    ['Website', sub.website],
                    ['Form page', <LinkValue key="p" href={sub.pageUrl} />],
                    ['Form ID', sub.formId],
                    ['Lead', data.leads.length ? data.leads.map(l => `${l.name} (${formatDate(l.createdAt)})`).join(', ') : null],
                  ]} />
                </DetailCard>
                <DetailCard title="Attribution" description="From the first form they signed up with.">
                  <AttributionView a={data.attribution} />
                </DetailCard>
              </div>
              <div className="min-w-0">
                <JourneyCard pageViews={data.pageViews} tracked={data.journeyTracked} />
              </div>
            </div>

            <div className="grid gap-5 lg:grid-cols-2 items-start">
              <DetailCard title={`Lead magnet requests (${data.sends.length})`}>
                {data.sends.length === 0 ? <p className="text-xs text-muted-foreground">None</p> : (
                  <div className="divide-y rounded-md border">
                    {data.sends.map(s => (
                      <div key={s.id} className="p-3 space-y-2">
                        <button type="button" className="w-full text-left space-y-1" onClick={() => setOpenSend(openSend === s.id ? null : s.id)}>
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-medium">{WHATSAPP_BRAND_LABELS[s.brand]}{s.destinationName ? ` · ${s.destinationName}` : ''}</p>
                            <span className="text-[11px] text-muted-foreground whitespace-nowrap">{formatDate(s.createdAt, 'datetime')}</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            {s.status === 'SENT' ? <StatusBadge tone="success" size="sm">Sent</StatusBadge> : s.status === 'FAILED' ? <StatusBadge tone="destructive" size="sm">Failed</StatusBadge> : <StatusBadge tone="warning" size="sm">Skipped</StatusBadge>}
                            <EngagementBadges s={s} />
                            {touchLabel(s.tracking) && <span className="text-[11px] text-muted-foreground ml-1">{touchLabel(s.tracking)}</span>}
                          </div>
                          {s.error && <p className="text-[11px] text-muted-foreground">{s.error}</p>}
                        </button>
                        {openSend === s.id && (
                          <div className="space-y-4 pt-2 border-t">
                            <EngagementRows s={s} pdfUrl={s.pdfUrl} sentAt={s.sentAt} />
                            {s.tracking
                              ? <AttributionView a={s.tracking} />
                              : <p className="text-[11px] text-muted-foreground">No per-request tracking (requested before 10 Dec 2026) — see Attribution above.</p>}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </DetailCard>
              <DetailCard title={`Marketing emails (${mails.length})`}>
                {mails.length === 0 ? <p className="text-xs text-muted-foreground">None sent yet</p> : (
                  <div className="divide-y rounded-md border">
                    {mails.map(m => (
                      <div key={`${m.kind}-${m.id}`} className="p-3 space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-sm font-medium">{m.name || m.subject}</p>
                          <span className="text-[11px] text-muted-foreground whitespace-nowrap">{formatDate(m.sentAt ?? m.createdAt, 'datetime')}</span>
                        </div>
                        {m.name && m.subject && <p className="text-[11px] text-muted-foreground">{m.subject}</p>}
                        <div className="flex flex-wrap items-center gap-1">
                          <StatusBadge tone="neutral" size="sm">{m.kind}</StatusBadge>
                          <StatusBadge tone="neutral" size="sm">{m.status.replace(/_/g, ' ').toLowerCase()}</StatusBadge>
                          {m.openedAt ? <StatusBadge tone="info" size="sm" title={formatDate(m.openedAt, 'datetime')}>Opened{m.openCount > 1 ? ` ${m.openCount}×` : ''}</StatusBadge> : <StatusBadge tone="neutral" size="sm">Not opened</StatusBadge>}
                          {m.clickedAt && <StatusBadge tone="success" size="sm" title={m.lastClickUrl ?? ''}>Clicked{m.clickCount > 1 ? ` ${m.clickCount}×` : ''}</StatusBadge>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </DetailCard>
            </div>
          </>
        )}
    </div>
  )
}
