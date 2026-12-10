'use client'

import { useEffect, useState } from 'react'
import type { WhatsappBrand } from '@prisma/client'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusBadge } from '@/components/ui/status-badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Loader2 } from 'lucide-react'
import { PageHeader } from '@/components/marketing/shared/MarketingUI'
import { DetailCard, DetailPageHeader, JourneyCard, useDetailHistory } from '@/components/marketing/shared/DetailPage'
import type { JourneyPageView } from '@/components/shared/WebsiteJourney'
import { AttributionView, DetailRows, EngagementBadges, EngagementRows, LinkValue, touchLabel } from '@/components/marketing/shared/AttributionDetails'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { formatDate } from '@/lib/format'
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
}

export default function LeadMagnetPage() {
  const [stats, setStats] = useState<Stats | null>(null)
  const [openId, openSend, closeSend] = useDetailHistory('leadMagnetSend')
  useEffect(() => {
    let alive = true
    fetch('/api/marketing/lead-magnet').then(r => r.ok ? r.json() : null).catch(() => null)
      .then(d => { if (alive && d?.stats) setStats(d.stats) })
    return () => { alive = false }
  }, [])
  const notSent = stats ? (stats.byStatus.FAILED ?? 0) + (stats.byStatus.SKIPPED ?? 0) : 0
  return (
    <>
    {openId && <SendDetailPage id={openId} onBack={closeSend} />}
    {/* The list stays mounted (hidden) under a detail page, so Back keeps its filter. */}
    <div className={openId ? 'hidden' : 'space-y-5'}>
      <PageHeader
        eyebrow="MARKETING"
        title="Lead Magnet"
        subtitle="When a guest asks for a PDF on a brand site, it's emailed automatically from the brand. They go into Subscribers tagged Lead Magnet — no sales owner, no lead. Replies land in Chat › Email. Click a row for the details."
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
  const [rows, setRows] = useState<SendRow[]>([])
  const [total, setTotal] = useState(0)
  const [status, setStatus] = useState('all')
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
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
            <SelectItem value="CLICKED">Clicked a link</SelectItem>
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
                    <TableRow key={r.id} className="cursor-pointer" onClick={() => onOpen(r.id)}>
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
    </Card>
  )
}

function SendDetailPage({ id, onBack }: { id: string; onBack: () => void }) {
  const [data, setData] = useState<{ id: string; send: SendRow | null; clicks: { id: string; url: string; clickedAt: string }[]; pageViews: JourneyPageView[]; journeyTracked: boolean } | null>(null)
  useEffect(() => {
    let alive = true
    fetch(`/api/marketing/lead-magnet/sends/${id}`)
      .then(r => r.ok ? r.json() : null).catch(() => null)
      .then(d => { if (alive) setData({ id, send: d?.send ?? null, clicks: d?.clicks ?? [], pageViews: d?.pageViews ?? [], journeyTracked: !!d?.journeyTracked }) })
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
            {send.status === 'SENT' ? <StatusBadge tone="success">Sent</StatusBadge> : send.status === 'FAILED' ? <StatusBadge tone="destructive">Failed</StatusBadge> : <StatusBadge tone="warning">Skipped</StatusBadge>}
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
                    ['Chat › Email', send.conversationId ? 'Filed as an unassigned email thread' : null],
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
