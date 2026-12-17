'use client'

import { Fragment, useEffect, useState } from 'react'
import type { WhatsappBrand } from '@prisma/client'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusBadge } from '@/components/ui/status-badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ChevronDown, ChevronRight, Globe, Loader2, MapPin } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/marketing/shared/MarketingUI'
import { DetailCard, DetailPageHeader, JourneyCard, useDetailHistory } from '@/components/marketing/shared/DetailPage'
import type { JourneyPageView } from '@/components/shared/WebsiteJourney'
import { AttributionView, DetailRows, EngagementBadges, EngagementRows, LinkValue, touchLabel } from '@/components/marketing/shared/AttributionDetails'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { formatDate } from '@/lib/format'
import { MetaName } from '@/components/shared/MetaName'
import type { FormAttribution } from '@/lib/form-attribution'

// Marketing › Lead Magnet (Roy, 9 Dec 2026; split on 10 Dec): every lead-magnet request — sent /
// failed / skipped, opened / downloaded / replied; click a row for its detail page (where the guest
// came from + their website journey).
// The email design, sender and destination PDFs are Marketing › Lead Magnet Template
// (LeadMagnetTemplatePage.tsx). Server: src/lib/lead-magnet.ts.

type Stats = { sent: number; replied: number; opened?: number; downloaded?: number; clicked?: number; byStatus: Record<string, number> }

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
  clickedAt: string | null
  clickCount: number
  lastClickUrl: string | null
  pdfUrl: string | null
  conversationId: string | null
  tracking: FormAttribution | null
  /** 'request' = this request's own form data; 'signup' = the subscriber's first sign-up (sends before 10 Dec 2026) */
  trackingFrom: 'request' | 'signup' | null
  /** DESTINATION = a destination page's PDF (Komodo, Raja Ampat…); GENERAL = the brand's catch-all */
  scope: 'DESTINATION' | 'GENERAL'
}

interface SendGroup { email: string; sends: SendRow[] }

export default function LeadMagnetPage({ deepLinkId, onDeepLinkHandled, onOpenLead, onOpenEmail }: {
  /** Opens this request's detail page (e.g. from a lead's Submissions) */
  deepLinkId?: string | null
  onDeepLinkHandled?: () => void
  /** Each only passed when the user can open that menu */
  onOpenLead?: (leadId: string) => void
  onOpenEmail?: (conversationId: string) => void
} = {}) {
  const [stats, setStats] = useState<Stats | null>(null)
  const [openId, openSend, closeSend] = useDetailHistory('leadMagnetSend')
  useEffect(() => {
    if (!deepLinkId) return
    openSend(deepLinkId)
    onDeepLinkHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkId])
  useEffect(() => {
    let alive = true
    fetch('/api/marketing/lead-magnet').then(r => r.ok ? r.json() : null).catch(() => null)
      .then(d => { if (alive && d?.stats) setStats(d.stats) })
    return () => { alive = false }
  }, [])
  const notSent = stats ? (stats.byStatus.FAILED ?? 0) + (stats.byStatus.SKIPPED ?? 0) : 0
  return (
    <>
    {openId && <SendDetailPage id={openId} onBack={closeSend} onOpenLead={onOpenLead} onOpenEmail={onOpenEmail} />}
    {/* The list stays mounted (hidden) under a detail page, so Back keeps its filter. */}
    <div className={openId ? 'hidden' : 'space-y-5'}>
      <PageHeader
        eyebrow="MARKETING"
        title="Lead Magnet"
        subtitle="When a guest asks for a PDF on a brand site, it's emailed automatically from the brand. They go into Subscribers tagged Lead Magnet — no sales owner, no lead. Replies land in Chat › Email; once a guest becomes a lead, their request moves to the lead (Submissions + attribution). Click a row for the details."
        action={stats && (
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span><b className="text-foreground">{stats.sent.toLocaleString()}</b> sent</span>
            <span><b className="text-foreground">{(stats.opened ?? 0).toLocaleString()}</b> opened</span>
            <span><b className="text-foreground">{(stats.downloaded ?? 0).toLocaleString()}</b> downloaded</span>
            <span><b className="text-foreground">{(stats.clicked ?? 0).toLocaleString()}</b> clicked</span>
            <span><b className="text-foreground">{stats.replied.toLocaleString()}</b> replied</span>
            {notSent ? <span className="text-warning"><b>{notSent.toLocaleString()}</b> not sent</span> : null}
          </div>
        )}
      />
      <SentLog onOpen={openSend} />
    </div>
    </>
  )
}

function SentLog({ onOpen }: { onOpen: (id: string) => void }) {
  const [groups, setGroups] = useState<SendGroup[]>([])
  const [total, setTotal] = useState(0)
  const [requests, setRequests] = useState(0)
  const [status, setStatus] = useState('all')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const loading = loadedFor !== status
  useEffect(() => {
    let alive = true
    fetch(`/api/marketing/lead-magnet/sends${status !== 'all' ? `?status=${status}` : ''}`)
      .then(r => r.ok ? r.json() : { groups: [], total: 0, requests: 0 })
      .catch(() => ({ groups: [], total: 0, requests: 0 }))
      .then(d => { if (alive) { setGroups(d.groups ?? []); setTotal(d.total ?? 0); setRequests(d.requests ?? 0); setLoadedFor(status) } })
    return () => { alive = false }
  }, [status])
  const toggle = (email: string) => setOpen(prev => { const next = new Set(prev); if (next.has(email)) next.delete(email); else next.add(email); return next })
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>Sent log</CardTitle>
          <CardDescription>
            One row per guest email{requests > total ? <> — <b>{total}</b> guests, <b>{requests}</b> requests</> : ''}. Click a guest with more than one request to see each form they sent and on which page.
            Failed / skipped ones also notify Admin &amp; Marketing so the PDF can be sent by hand.
          </CardDescription>
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All ({total})</SelectItem>
            <SelectItem value="SENT">Sent</SelectItem>
            <SelectItem value="OPENED">Opened</SelectItem>
            <SelectItem value="DOWNLOADED">Downloaded</SelectItem>
            <SelectItem value="CLICKED">Clicked a link</SelectItem>
            <SelectItem value="REPLIED">Replied</SelectItem>
            <SelectItem value="FAILED">Failed</SelectItem>
            <SelectItem value="SKIPPED">Skipped</SelectItem>
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {loading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : groups.length === 0 ? <p className="text-sm text-muted-foreground text-center py-8">Nothing yet</p>
          : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow><TableHead className="w-6" /><TableHead>Last request</TableHead><TableHead>Guest</TableHead><TableHead>Brand / destination</TableHead><TableHead>Type</TableHead><TableHead>Status</TableHead><TableHead>Engagement</TableHead><TableHead>Source</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {groups.map(g => {
                    const r = g.sends[0]
                    const many = g.sends.length > 1
                    const isOpen = open.has(g.email)
                    const destinations = [...new Set(g.sends.map(s => s.destinationName).filter(Boolean))] as string[]
                    const scopes = [...new Set(g.sends.map(s => s.scope))]
                    const pages = new Set(g.sends.map(s => s.pageUrl).filter(Boolean)).size
                    return (
                      <Fragment key={g.email}>
                        <TableRow className={cn('cursor-pointer', isOpen && 'bg-muted/40')} onClick={() => many ? toggle(g.email) : onOpen(r.id)}>
                          <TableCell className="pr-0 text-muted-foreground">{many ? (isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />) : null}</TableCell>
                          <TableCell className="text-xs whitespace-nowrap">{formatDate(r.createdAt, 'datetime')}</TableCell>
                          <TableCell className="text-sm">
                            <p className="flex items-center gap-1.5">{r.name || '—'}{many && <StatusBadge tone="info" size="sm" title={`${g.sends.length} form submissions`}>{g.sends.length}× submitted</StatusBadge>}</p>
                            <p className="text-[11px] text-muted-foreground">{r.email}</p>
                          </TableCell>
                          <TableCell className="text-xs">
                            <p>{WHATSAPP_BRAND_LABELS[r.brand]}{destinations.length ? ` · ${destinations.join(', ')}` : ''}</p>
                            {r.pageUrl && <p className="text-[11px] text-muted-foreground truncate max-w-[240px]" title={r.pageUrl}>{r.pageUrl}</p>}
                            {pages > 1 && <p className="text-[11px] text-muted-foreground">+{pages - 1} other page{pages > 2 ? 's' : ''}</p>}
                          </TableCell>
                          <TableCell><div className="flex flex-wrap gap-1">{scopes.map(sc => <ScopeBadge key={sc} scope={sc} />)}</div></TableCell>
                          <TableCell>
                            <SendStatusBadge status={r.status} />
                            {r.error && <p className="text-[11px] text-muted-foreground mt-0.5 max-w-[260px]">{r.error}</p>}
                          </TableCell>
                          <TableCell><EngagementBadges s={r} />{r.status !== 'SENT' && <span className="text-xs text-muted-foreground">—</span>}</TableCell>
                          <TableCell className="text-xs"><SourceCell r={r} /></TableCell>
                        </TableRow>
                        {isOpen && (
                          <TableRow className="hover:bg-transparent bg-muted/20">
                            <TableCell />
                            <TableCell colSpan={7} className="py-3">
                              <p className="text-xs font-medium mb-2">Form history — {g.sends.length} requests from {r.email}</p>
                              <div className="rounded-md border bg-background divide-y">
                                {g.sends.map((s, i) => (
                                  <button key={s.id} type="button" onClick={() => onOpen(s.id)} className="w-full text-left grid grid-cols-[28px_150px_minmax(0,1.6fr)_110px_90px_minmax(0,1.2fr)_minmax(0,1fr)] items-center gap-3 px-3 py-2 text-xs hover:bg-muted/50">
                                    <span className="text-muted-foreground">#{g.sends.length - i}</span>
                                    <span className="whitespace-nowrap">{formatDate(s.createdAt, 'datetime')}</span>
                                    <span className="min-w-0">
                                      <p className="truncate">{WHATSAPP_BRAND_LABELS[s.brand]}{s.destinationName ? ` · ${s.destinationName}` : ''}</p>
                                      {s.pageUrl && <p className="text-[11px] text-muted-foreground truncate" title={s.pageUrl}>{s.pageUrl}</p>}
                                    </span>
                                    <span><ScopeBadge scope={s.scope} /></span>
                                    <span><SendStatusBadge status={s.status} /></span>
                                    <span className="min-w-0">{s.status === 'SENT' ? <EngagementBadges s={s} /> : <span className="text-muted-foreground truncate block" title={s.error ?? ''}>{s.error ?? '—'}</span>}</span>
                                    <span className="min-w-0 flex items-center justify-between gap-2"><span className="min-w-0"><SourceCell r={s} /></span><ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /></span>
                                  </button>
                                ))}
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
      </CardContent>
    </Card>
  )
}

function SendStatusBadge({ status }: { status: SendRow['status'] }) {
  return status === 'SENT' ? <StatusBadge tone="success">Sent</StatusBadge> : status === 'FAILED' ? <StatusBadge tone="destructive">Failed</StatusBadge> : <StatusBadge tone="warning">Skipped</StatusBadge>
}

/** Destination = PDF picked by a destination page (Komodo, Raja Ampat…); General = the brand's catch-all. */
function ScopeBadge({ scope }: { scope: SendRow['scope'] }) {
  return scope === 'DESTINATION'
    ? <StatusBadge tone="purple" size="sm" title="Requested on a destination page — got that destination's PDF"><MapPin />Destination</StatusBadge>
    : <StatusBadge tone="neutral" size="sm" title="Requested on a general page — got the brand's general PDF (or no destination matched)"><Globe />General</StatusBadge>
}

function SourceCell({ r }: { r: SendRow }) {
  return (
    <>
      <p className="truncate max-w-[180px]" title={touchLabel(r.tracking) ?? ''}>{touchLabel(r.tracking) ?? <span className="text-muted-foreground">{r.tracking ? 'Direct' : '—'}</span>}</p>
      {r.tracking?.current.campaign && <p className="text-[11px] text-muted-foreground truncate max-w-[180px]" title={r.tracking.current.campaign}><MetaName value={r.tracking.current.campaign} compact /></p>}
    </>
  )
}

type DetailLead = { id: string; name: string; ownerName: string | null; linked: boolean }
type DetailThread = { id: string; assignedToName: string | null }

function SendDetailPage({ id, onBack, onOpenLead, onOpenEmail }: {
  id: string; onBack: () => void; onOpenLead?: (leadId: string) => void; onOpenEmail?: (conversationId: string) => void
}) {
  const [data, setData] = useState<{ id: string; send: SendRow | null; lead: DetailLead | null; thread: DetailThread | null; clicks: { id: string; url: string; clickedAt: string }[]; pageViews: JourneyPageView[]; journeyTracked: boolean } | null>(null)
  useEffect(() => {
    let alive = true
    fetch(`/api/marketing/lead-magnet/sends/${id}`)
      .then(r => r.ok ? r.json() : null).catch(() => null)
      .then(d => { if (alive) setData({ id, send: d?.send ?? null, lead: d?.lead ?? null, thread: d?.thread ?? null, clicks: d?.clicks ?? [], pageViews: d?.pageViews ?? [], journeyTracked: !!d?.journeyTracked }) })
    return () => { alive = false }
  }, [id])
  const loaded = data?.id === id ? data : null
  const send = loaded?.send

  return (
    <div className="space-y-5">
      <DetailPageHeader
        eyebrow="MARKETING › LEAD MAGNET"
        backLabel="Back to Lead Magnet"
        onBack={onBack}
        title={send ? send.name || send.email : loaded ? 'Request not found' : 'Loading…'}
        subtitle={send && <>{send.email} · {WHATSAPP_BRAND_LABELS[send.brand]}{send.destinationName ? ` · ${send.destinationName}` : ''}</>}
        badges={send && (
          <>
            <SendStatusBadge status={send.status} />
            {send.scope && <ScopeBadge scope={send.scope} />}
            <EngagementBadges s={send} />
          </>
        )}
      />
      {!loaded ? <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : !send ? <p className="text-sm text-muted-foreground">This request could not be loaded — it may have been removed.</p>
        : (
          <div className="grid gap-5 lg:grid-cols-2 items-start">
            <div className="space-y-5 min-w-0">
              <DetailCard title="Email">
                <div className="space-y-3">
                  {send.error && <p className="text-xs text-destructive">{send.error}</p>}
                  <DetailRows rows={[
                    ['Requested', formatDate(send.createdAt, 'datetime')],
                    ['Form page', <LinkValue key="p" href={send.pageUrl} />],
                    ['Lead', loaded.lead ? (
                      <span key="l" className="inline-flex flex-wrap items-center gap-x-2">
                        {onOpenLead
                          ? <button type="button" onClick={() => onOpenLead(loaded.lead!.id)} className="underline hover:text-foreground">{loaded.lead.name}</button>
                          : loaded.lead.name}
                        <span className="text-muted-foreground">{loaded.lead.ownerName ? `· ${loaded.lead.ownerName}` : '· no owner yet'}</span>
                      </span>
                    ) : <span key="l" className="text-muted-foreground">Not a lead</span>],
                    ['Chat › Email', loaded.thread ? (
                      <span key="t" className="inline-flex flex-wrap items-center gap-x-2">
                        {onOpenEmail
                          ? <button type="button" onClick={() => onOpenEmail(loaded.thread!.id)} className="underline hover:text-foreground">Open thread</button>
                          : 'Filed as an email thread'}
                        <span className="text-muted-foreground">{loaded.thread.assignedToName ? `· ${loaded.thread.assignedToName}` : '· unassigned'}</span>
                      </span>
                    ) : null],
                  ]} />
                  <EngagementRows s={send} pdfUrl={send.pdfUrl} sentAt={send.sentAt} />
                  {loaded.clicks.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs font-medium">Link clicks ({loaded.clicks.length})</p>
                      <ul className="divide-y rounded-md border text-xs">
                        {loaded.clicks.map(c => (
                          <li key={c.id} className="flex items-start justify-between gap-3 px-3 py-2">
                            <LinkValue href={c.url} />
                            <span className="shrink-0 text-[11px] text-muted-foreground">{formatDate(c.clickedAt, 'datetime')}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {send.status === 'SENT' && (
                    <p className="text-[11px] text-muted-foreground">
                      “Opened” comes from a tracking pixel in the email: Apple Mail can load it on its own and some mail apps block images, so it’s a signal, not proof.
                      “Downloaded” counts the View Document button; “Links clicked” counts the other links in the email. The attached PDF can’t be tracked.
                      Emails sent before 10 Dec 2026, 16:00 have no pixel or tracked links.
                    </p>
                  )}
                </div>
              </DetailCard>
              <DetailCard title="Attribution">
                <AttributionView
                  a={send.tracking}
                  note={send.trackingFrom === 'signup' ? 'Requested before tracking was kept per request — shown from this guest’s first sign-up.' : undefined}
                />
              </DetailCard>
            </div>
            <div className="min-w-0">
              <JourneyCard pageViews={loaded.pageViews} tracked={loaded.journeyTracked} />
            </div>
          </div>
        )}
    </div>
  )
}
