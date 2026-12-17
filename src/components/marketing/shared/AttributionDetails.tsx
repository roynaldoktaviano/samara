'use client'

import type { ReactNode } from 'react'
import { Download, Eye, MessageSquareReply, MousePointerClick } from 'lucide-react'
import { StatusBadge } from '@/components/ui/status-badge'
import { MetaName } from '@/components/shared/MetaName'
import { formatDate } from '@/lib/format'
import type { FormAttribution } from '@/lib/form-attribution'

// Shared by Marketing › Lead Magnet (Sent log detail) and Marketing › Subscribers (detail panel):
// a form submission's attribution, and the opened / downloaded / replied state of a lead-magnet email.

export function DetailSection({ title, children, hint }: { title: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <section className="space-y-2">
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
        {hint && <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

export function DetailRows({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, v]) => v != null && v !== '' && v !== false)
  if (!shown.length) return <p className="text-xs text-muted-foreground">—</p>
  return (
    <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5 text-xs">
      {shown.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

export function LinkValue({ href }: { href: string | null | undefined }) {
  if (!href) return null
  return /^https?:\/\//i.test(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground break-all">{href}</a>
    : <span className="break-all">{href}</span>
}

const hasUtm = (u: { source: string | null; medium: string | null; campaign: string | null; term: string | null; content: string | null }) =>
  !!(u.source || u.medium || u.campaign || u.term || u.content)

/** "Google / cpc" style one-liner of a touch, or null. */
export function touchLabel(a: FormAttribution | null): string | null {
  if (!a) return null
  const u = a.current
  if (u.source || u.medium) return [u.source, u.medium].filter(Boolean).join(' / ')
  if (u.gclid || u.gbraid || u.wbraid) return 'google / cpc (gclid)'
  if (u.fbclid) return 'facebook (fbclid)'
  if (a.referrer) { try { return `${new URL(a.referrer).hostname} (referral)` } catch { return 'referral' } }
  return null
}

export function AttributionView({ a, note }: { a: FormAttribution | null; note?: ReactNode }) {
  if (!a) return <p className="text-xs text-muted-foreground">The form sent no tracking data.</p>
  const c = a.current
  const clickIds = [c.gclid && `gclid ${c.gclid}`, c.gbraid && `gbraid ${c.gbraid}`, c.wbraid && `wbraid ${c.wbraid}`, c.fbclid && `fbclid ${c.fbclid}`, c.msclkid && `msclkid ${c.msclkid}`].filter(Boolean)
  const ft = a.firstTouch
  return (
    <div className="space-y-4">
      {note && <p className="text-[11px] text-muted-foreground">{note}</p>}
      <div className="space-y-1.5">
        <p className="text-xs font-medium">This request</p>
        <DetailRows rows={[
          ['UTM source', c.source], ['UTM medium', c.medium], ['UTM campaign', c.campaign && <MetaName key="c-campaign" value={c.campaign} />], ['UTM term', c.term && <MetaName key="c-term" value={c.term} />], ['UTM content', c.content && <MetaName key="c-content" value={c.content} />],
          ['Click IDs', clickIds.length ? <span className="font-mono text-[11px] break-all">{clickIds.join(' · ')}</span> : null],
          ['Form page', <LinkValue key="p" href={a.pageUrl} />],
          ['Landing page', a.landingUrl && a.landingUrl !== a.pageUrl ? <LinkValue key="l" href={a.landingUrl} /> : null],
          ['Referrer', <LinkValue key="r" href={a.referrer} />],
          ...(!hasUtm(c) && !clickIds.length && !a.referrer ? [['Source', 'Direct / no UTM'] as [string, ReactNode]] : []),
        ]} />
      </div>
      {ft && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium">First touch <span className="font-normal text-muted-foreground">(visitor’s first visit)</span></p>
          <DetailRows rows={[
            ['First visit', ft.at ? formatDate(ft.at, 'datetime') : null],
            ['UTM source', ft.source], ['UTM medium', ft.medium], ['UTM campaign', ft.campaign && <MetaName key="ft-campaign" value={ft.campaign} />], ['UTM term', ft.term && <MetaName key="ft-term" value={ft.term} />], ['UTM content', ft.content && <MetaName key="ft-content" value={ft.content} />],
            ['Click IDs', [ft.gclid && `gclid ${ft.gclid}`, ft.fbclid && `fbclid ${ft.fbclid}`].filter(Boolean).join(' · ') || null],
            ['Landing page', <LinkValue key="fl" href={ft.landingUrl} />],
            ['Referrer', <LinkValue key="fr" href={ft.referrer} />],
          ]} />
        </div>
      )}
      <div className="space-y-1.5">
        <p className="text-xs font-medium">Visitor</p>
        <DetailRows rows={[
          ['Country', a.country], ['IP address', a.ipAddress],
          ['Device', a.userAgent ? <span className="text-[11px] text-muted-foreground">{a.userAgent}</span> : null],
          ['Ad consent', a.adConsent],
        ]} />
      </div>
    </div>
  )
}

export interface SendEngagement {
  status: 'SENT' | 'FAILED' | 'SKIPPED' | string
  openedAt: string | null
  openCount: number
  downloadedAt: string | null
  downloadCount: number
  repliedAt: string | null
  /** Clicks on links in the email (not the View Document button — that's downloaded) */
  clickedAt?: string | null
  clickCount?: number
  lastClickUrl?: string | null
}

/** Compact Opened / Downloaded / Replied badges for a sent row. */
export function EngagementBadges({ s }: { s: SendEngagement }) {
  if (s.status !== 'SENT') return null
  return (
    <div className="flex flex-wrap gap-1">
      {s.openedAt
        ? <StatusBadge tone="info" size="sm" title={`First opened ${formatDate(s.openedAt, 'datetime')} · ${s.openCount}×`}><Eye />Opened{s.openCount > 1 ? ` ${s.openCount}×` : ''}</StatusBadge>
        : <StatusBadge tone="neutral" size="sm">Not opened</StatusBadge>}
      {s.downloadedAt
        ? <StatusBadge tone="success" size="sm" title={`First downloaded ${formatDate(s.downloadedAt, 'datetime')} · ${s.downloadCount}×`}><Download />Downloaded{s.downloadCount > 1 ? ` ${s.downloadCount}×` : ''}</StatusBadge>
        : null}
      {s.clickedAt && <StatusBadge tone="info" size="sm" title={`First clicked ${formatDate(s.clickedAt, 'datetime')}${s.lastClickUrl ? ` · last: ${s.lastClickUrl}` : ''}`}><MousePointerClick />Clicked{(s.clickCount ?? 0) > 1 ? ` ${s.clickCount}×` : ''}</StatusBadge>}
      {s.repliedAt && <StatusBadge tone="purple" size="sm"><MessageSquareReply />Replied</StatusBadge>}
    </div>
  )
}

/** Full engagement rows for a detail panel. */
export function EngagementRows({ s, pdfUrl, sentAt }: { s: SendEngagement & { lastDownloadedAt?: string | null }; pdfUrl?: string | null; sentAt?: string | null }) {
  return (
    <DetailRows rows={[
      ['Sent', sentAt ? formatDate(sentAt, 'datetime') : null],
      ['Opened', s.openedAt ? `${formatDate(s.openedAt, 'datetime')}${s.openCount > 1 ? ` · ${s.openCount} times` : ''}` : s.status === 'SENT' ? <span className="text-muted-foreground">Not yet</span> : null],
      ['PDF downloaded', s.downloadedAt
        ? `${formatDate(s.downloadedAt, 'datetime')}${s.downloadCount > 1 ? ` · ${s.downloadCount} times, last ${formatDate(s.lastDownloadedAt ?? s.downloadedAt, 'datetime')}` : ''}`
        : s.status === 'SENT' ? <span className="text-muted-foreground">Not via the button (the attached PDF can’t be tracked)</span> : null],
      ['Links clicked', s.clickedAt
        ? <>{formatDate(s.clickedAt, 'datetime')}{(s.clickCount ?? 0) > 1 ? ` · ${s.clickCount} clicks` : ''}{s.lastClickUrl && <span className="block text-muted-foreground break-all">Last: {s.lastClickUrl}</span>}</>
        : s.status === 'SENT' ? <span className="text-muted-foreground">None yet</span> : null],
      ['Replied', s.repliedAt ? formatDate(s.repliedAt, 'datetime') : s.status === 'SENT' ? <span className="text-muted-foreground">No</span> : null],
      ['PDF', <LinkValue key="pdf" href={pdfUrl} />],
    ]} />
  )
}
