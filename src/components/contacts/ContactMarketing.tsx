'use client'

import type React from 'react'
import { Download, Eye, FileDown, Mail, MailCheck, MailX, MousePointerClick, Reply, Send } from 'lucide-react'
import { formatDate } from '@/lib/format'
import { isHttpUrl } from '@/lib/url-safety'
import type { ContactMarketing as MarketingData } from './types'

const brandLabel = (b: string | null | undefined) => b ? b.charAt(0) + b.slice(1).toLowerCase().replace(/_/g, ' ') : null
const SUB_SOURCE_LABEL: Record<string, string> = {
  NEWSLETTER: 'Newsletter form', LEAD_MAGNET: 'Lead magnet form', FORM: 'Enquiry form (updates box)', IMPORT: 'Import', MANUAL: 'Added by hand',
}

function Section({ icon: Icon, title, count, children }: { icon: typeof Mail; title: string; count: number; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card px-5 py-4 space-y-3">
      <p className="text-sm font-semibold flex items-center gap-2">
        <Icon className="h-4 w-4 text-muted-foreground" /> {title}
        <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums">{count}</span>
      </p>
      {children}
    </section>
  )
}

function Metric({ icon: Icon, on, label }: { icon: typeof Mail; on: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${on ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground'}`}>
      <Icon className="h-3 w-3" /> {label}
    </span>
  )
}

/**
 * Contact profile › Marketing: what marketing knows of this person by email — subscriptions,
 * lead-magnet PDFs (opened / downloaded / clicked), welcome / campaign / newsletter emails, unsubscribes.
 */
export default function ContactMarketing({ data, onOpenLeadMagnet }: {
  data: MarketingData | null
  onOpenLeadMagnet?: (sendId: string) => void
}) {
  if (!data) return <p className="text-xs text-muted-foreground">Loading…</p>
  if (!data.emails.length) return <p className="text-sm text-muted-foreground">No email address on file — marketing data is matched by email.</p>

  const unsubscribed = new Map(data.unsubscribes.map(u => [u.email.toLowerCase(), u]))
  return (
    <div className="space-y-4 text-sm">
      {/* Email status per address */}
      <section className="rounded-xl border bg-card px-5 py-4 space-y-2">
        <p className="text-sm font-semibold flex items-center gap-2"><Mail className="h-4 w-4 text-muted-foreground" /> Email marketing status</p>
        {data.emails.map(e => {
          const u = unsubscribed.get(e)
          const sub = data.subscribers.find(s => s.email.toLowerCase() === e)
          const off = !!u || sub?.status === 'UNSUBSCRIBED'
          return (
            <div key={e} className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium [overflow-wrap:anywhere]">{e}</span>
              {off ? (
                <span className="inline-flex items-center gap-1 rounded bg-destructive/10 px-1.5 py-0.5 text-[11px] font-medium text-destructive"
                  title={u ? `Unsubscribed ${formatDate(u.createdAt)}${u.reason ? ` — ${u.reason}` : ''}` : undefined}>
                  <MailX className="h-3 w-3" /> Unsubscribed{u ? ` · ${formatDate(u.createdAt)}` : sub?.unsubscribedAt ? ` · ${formatDate(sub.unsubscribedAt)}` : ''}
                </span>
              ) : sub ? (
                <span className="inline-flex items-center gap-1 rounded bg-success/10 px-1.5 py-0.5 text-[11px] font-medium text-success"><MailCheck className="h-3 w-3" /> Subscribed</span>
              ) : (
                <span className="text-[11px] text-muted-foreground">Not on the subscriber list</span>
              )}
            </div>
          )
        })}
      </section>

      <Section icon={MailCheck} title="Subscriptions" count={data.subscribers.length}>
        {data.subscribers.length === 0 ? <p className="text-xs text-muted-foreground">Never signed up to a newsletter / lead magnet.</p> : (
          <div className="space-y-2">
            {data.subscribers.map(s => (
              <div key={s.id} className="rounded-lg border px-3 py-2 space-y-0.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{brandLabel(s.brand) ?? 'No brand'} · {SUB_SOURCE_LABEL[s.source] ?? s.source}</span>
                  <span className="text-[11px] text-muted-foreground">{formatDate(s.subscribedAt, 'datetime')}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {s.status === 'UNSUBSCRIBED' ? `Unsubscribed${s.unsubscribedAt ? ` ${formatDate(s.unsubscribedAt)}` : ''}` : 'Subscribed'}
                  {s.isJunk ? ' · flagged as junk address' : ''}
                  {s.email !== data.emails[0] ? ` · ${s.email}` : ''}
                </p>
                {(s.pageUrl || s.website) && (
                  <p className="text-xs text-muted-foreground truncate">
                    {isHttpUrl(s.pageUrl) ? <a href={s.pageUrl!} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">{s.pageUrl}</a> : s.website}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section icon={FileDown} title="Lead magnet requests" count={data.leadMagnets.length}>
        {data.leadMagnets.length === 0 ? <p className="text-xs text-muted-foreground">No PDF requested.</p> : (
          <div className="space-y-2">
            {data.leadMagnets.map(m => {
              const Row = onOpenLeadMagnet ? 'button' : 'div'
              return (
                <Row key={m.id} {...(onOpenLeadMagnet && { type: 'button' as const, onClick: () => onOpenLeadMagnet(m.id), title: 'Open in Lead Magnet' })}
                  className={`w-full text-left rounded-lg border px-3 py-2 space-y-1 ${onOpenLeadMagnet ? 'hover:bg-muted/40 transition-colors' : ''}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{m.destinationName ?? 'Lead magnet PDF'} <span className="text-muted-foreground font-normal">· {brandLabel(m.brand)}</span></span>
                    <span className="text-[11px] text-muted-foreground">{formatDate(m.sentAt ?? m.createdAt, 'datetime')}</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {m.status !== 'SENT' && <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[11px] text-warning">{m.status.toLowerCase()}</span>}
                    <Metric icon={Eye} on={!!m.openedAt} label={m.openCount ? `Opened ×${m.openCount}` : 'Not opened'} />
                    <Metric icon={Download} on={!!m.downloadedAt} label={m.downloadCount ? `Downloaded ×${m.downloadCount}` : 'Not downloaded'} />
                    <Metric icon={MousePointerClick} on={!!m.clickedAt} label={m.clickCount ? `Clicked ×${m.clickCount}` : 'No clicks'} />
                    {m.repliedAt && <Metric icon={Reply} on label={`Replied ${formatDate(m.repliedAt)}`} />}
                  </div>
                </Row>
              )
            })}
          </div>
        )}
      </Section>

      {(() => {
        const mails = [
          ...data.campaigns.map(c => ({ key: `c-${c.id}`, kind: 'Campaign', title: c.campaignName, subject: c.subject, at: c.sentAt, sent: c.status === 'SENT', status: c.status, openedAt: c.openedAt, openCount: c.openCount, clickedAt: c.clickedAt, clickCount: c.clickCount, unsubscribedAt: c.unsubscribedAt })),
          ...data.newsletters.map(n => ({ key: `n-${n.id}`, kind: 'Newsletter', title: n.subject, subject: null, at: n.createdAt, sent: n.status === 'SENT', status: n.status, openedAt: n.openedAt, openCount: n.openCount, clickedAt: n.clickedAt, clickCount: n.clickCount, unsubscribedAt: null })),
        ].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
        return (
          <Section icon={Send} title="Marketing emails" count={mails.length}>
            {mails.length === 0 ? <p className="text-xs text-muted-foreground">No campaign or newsletter sent to this address.</p> : (
              <div className="space-y-2">
                {mails.map(m => (
                  <div key={m.key} className="rounded-lg border px-3 py-2 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium min-w-0 [overflow-wrap:anywhere]">{m.title}</span>
                      <span className="text-[11px] text-muted-foreground">{m.at ? formatDate(m.at, 'datetime') : 'Not sent'}</span>
                    </div>
                    {m.subject && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{m.subject}</p>}
                    <div className="flex flex-wrap gap-1">
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{m.kind}</span>
                      {!m.sent && <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[11px] text-warning">{m.status.toLowerCase().replace(/_/g, ' ')}</span>}
                      {m.sent && <Metric icon={Eye} on={!!m.openedAt} label={m.openCount ? `Opened ×${m.openCount}` : 'Not opened'} />}
                      {m.sent && <Metric icon={MousePointerClick} on={!!m.clickedAt} label={m.clickCount ? `Clicked ×${m.clickCount}` : 'No clicks'} />}
                      {m.unsubscribedAt && <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[11px] text-destructive">Unsubscribed from this email</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Section>
        )
      })()}

      {data.welcomes.length > 0 && (
        <Section icon={Mail} title="Welcome emails" count={data.welcomes.length}>
          <div className="space-y-1.5">
            {data.welcomes.map(w => (
              <div key={w.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{brandLabel(w.brand)} welcome email <span className="text-muted-foreground">· {w.status.toLowerCase()}</span></span>
                <span className="text-muted-foreground">{formatDate(w.sentAt ?? w.createdAt, 'datetime')}</span>
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  )
}
