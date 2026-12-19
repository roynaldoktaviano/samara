'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { WebsiteJourney, type JourneyPageView } from '@/components/shared/WebsiteJourney'
import { ACCENT } from '@/components/marketing/shared/MarketingUI'

// Full-page record detail inside a marketing view (Subscribers, Lead Magnet — Roy, 10 Dec 2026:
// "not a side panel, a page"). Views aren't URL routes, so opening a record pushes a history
// entry tagged with `key`: the browser / phone Back button returns to the list. erpView from
// src/app/page.tsx is kept in the entry so its own popstate handler stays on this view.
export function useDetailHistory(key: string) {
  const [id, setId] = useState<string | null>(null)
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const v = (e.state as Record<string, unknown> | null)?.[key]
      setId(typeof v === 'string' ? v : null)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [key])
  const open = useCallback((next: string) => {
    window.history.pushState({ ...(window.history.state ?? {}), [key]: next }, '')
    setId(next)
  }, [key])
  const close = useCallback(() => {
    if ((window.history.state as Record<string, unknown> | null)?.[key]) window.history.back()
    else setId(null)
  }, [key])
  // Another record in place of the open one (prev / next), without a new Back step
  const swap = useCallback((next: string) => {
    window.history.replaceState({ ...(window.history.state ?? {}), [key]: next }, '')
    setId(next)
  }, [key])
  return [id, open, close, swap] as const
}

export function DetailPageHeader({ eyebrow, backLabel, onBack, title, subtitle, badges, action }: {
  eyebrow: string
  backLabel: string
  onBack: () => void
  title: string
  subtitle?: ReactNode
  badges?: ReactNode
  action?: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Opened from far down the list: start the page at its top.
  useEffect(() => { ref.current?.scrollIntoView({ block: 'start' }) }, [])
  return (
    <div ref={ref} className="space-y-3 scroll-mt-24">
      <Button variant="ghost" size="sm" className="-ml-2 h-8 gap-1.5 text-muted-foreground" onClick={onBack}>
        <ArrowLeft className="h-4 w-4" />{backLabel}
      </Button>
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <div className="text-[11px] font-bold tracking-wider" style={{ color: ACCENT }}>{eyebrow}</div>
          <h1 className="text-2xl font-bold tracking-tight mt-1 break-words">{title}</h1>
          {subtitle && <p className="text-muted-foreground text-sm mt-1">{subtitle}</p>}
          {badges && <div className="flex flex-wrap gap-1.5 mt-2">{badges}</div>}
        </div>
        {action}
      </div>
    </div>
  )
}

export function DetailCard({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

/** Website journey card: the visit(s) that ended in this guest's form, from arriving to submitting. */
export function JourneyCard({ pageViews, tracked }: { pageViews: JourneyPageView[]; tracked: boolean }) {
  return (
    <DetailCard
      title={`Website journey${pageViews.length ? ` (${pageViews.length} page view${pageViews.length > 1 ? 's' : ''})` : ''}`}
      description="From arriving on the site to submitting the form — earlier and later visits are left out. Matched by the site’s visitor cookie."
    >
      {pageViews.length === 0
        ? <p className="text-xs text-muted-foreground">{tracked
          ? 'No page views recorded in the visit before the form — the site’s page-view tracker may not be on this brand’s site.'
          : 'The form sent no visitor id (sign-up from before the tracker, an import, or a manual add), so their browsing can’t be matched.'}</p>
        : <WebsiteJourney pageViews={pageViews} className="max-h-[70vh] border-0 p-0" />}
    </DetailCard>
  )
}
