'use client'

import type React from 'react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronLeft, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DETAIL_TAB, TabCount } from '@/components/leads/lead-ui'

/**
 * One frame for every CRM record page (Roy, 19 Dec 2026: "deal detail sama contact tampilannya
 * sama, cuma beda tab"). Contact (src/components/contacts/ContactProfile.tsx) and Deal
 * (src/components/leads/DealProfile.tsx) both render: a Back row, the record column on the left
 * (360px, sticky on desktop: who / what it is, pipeline controls, linked records) and the record's
 * tabs on the right. Only the cards and the tabs differ.
 * On a phone the column stacks above the tabs, so only `aside` (who it is + how to reach them) shows
 * there; `asideMore` folds behind "More details" — the Overview is one short scroll away, not five
 * cards down (Roy, 19 Dec 2026: "mobilenya jangan lupa buat bagus").
 */
export const RECORD_SECTION = 'text-xs font-semibold text-muted-foreground uppercase tracking-wide'

export interface RecordTab {
  value: string
  icon: LucideIcon
  label: string
  /** Shown as a count pill once known. */
  count?: number | null
  /** false = not offered for this record. */
  show?: boolean
}

export function RecordPage({ id, backLabel, onBack, nav, loading, aside, asideMore, asideMoreLabel = 'More details', tabs, tab, onTabChange, children }: {
  /** Anchor at the top of the page (scrolled to when another record opens). */
  id?: string
  backLabel: string
  onBack: () => void
  /** Right side of the Back row (prev / next, record links). */
  nav?: ReactNode
  loading?: boolean
  aside: ReactNode
  /** Rest of the record column: always shown on desktop, folded behind a toggle on a phone. */
  asideMore?: ReactNode
  /** Text of that toggle, e.g. "Details, pipeline & linked records". */
  asideMoreLabel?: string
  tabs: RecordTab[]
  tab: string
  onTabChange: (tab: string) => void
  /** The <TabsContent> of each tab. */
  children: ReactNode
}) {
  const [moreOpen, setMoreOpen] = useState(false)
  // Phone / tablet: the tabs sit below the record column, so a tab picked from a tile or the dropdown
  // would change off-screen — bring the section into view (Roy, 19 Dec 2026: "gatau kalau ganti").
  const tabsRef = useRef<HTMLDivElement>(null)
  const lastTab = useRef(tab)
  useEffect(() => {
    if (lastTab.current === tab) return
    lastTab.current = tab
    if (!window.matchMedia('(max-width: 1023px)').matches) return
    tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [tab])
  const visibleTabs = tabs.filter(t => t.show !== false)
  return (
    <div className="space-y-4 sm:space-y-6 scroll-mt-24 max-md:pb-10" id={id}>
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" onClick={onBack} aria-label={`Back to ${backLabel}`} className="max-md:rounded-full">
          <ChevronLeft className="h-4 w-4 mr-1" /> {backLabel}
        </Button>
        {nav}
      </div>

      {loading ? (
        <div className="grid gap-6 lg:grid-cols-[380px_minmax(0,1fr)] xl:gap-8">
          <Skeleton className="h-96 rounded-xl" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
      ) : (
        <div className="grid gap-4 sm:gap-6 lg:grid-cols-[380px_minmax(0,1fr)] xl:gap-8 items-start">
          <div className="space-y-4 sm:space-y-5 min-w-0 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
            {aside}
            {asideMore && (
              <>
                <Button type="button" variant="outline" className="w-full justify-between lg:hidden bg-card" aria-expanded={moreOpen}
                  onClick={() => setMoreOpen(o => !o)}>
                  <span className="truncate">{moreOpen ? 'Hide details' : asideMoreLabel}</span>
                  <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
                </Button>
                <div className={`space-y-4 sm:space-y-5 ${moreOpen ? '' : 'max-lg:hidden'}`}>{asideMore}</div>
              </>
            )}
          </div>
          <Tabs ref={tabsRef} value={tab} onValueChange={onTabChange} className="gap-6 min-w-0 scroll-mt-20">
            {/* Phone: one dropdown instead of a long row of tabs to swipe through */}
            <div className="md:hidden">
              <Select value={tab} onValueChange={onTabChange}>
                <SelectTrigger className="w-full data-[size=default]:h-11 bg-card font-medium" aria-label="Section">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {visibleTabs.map(({ value, icon: Icon, label, count }) => (
                    <SelectItem key={value} value={value}>
                      <Icon className="h-4 w-4 text-primary-strong" /> {label}{count != null && <TabCount n={count} />}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <TabsList className="max-md:hidden w-full h-auto justify-start overflow-x-auto bg-transparent p-0 rounded-none border-b gap-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {visibleTabs.map(({ value, icon: Icon, label, count }) => (
                <TabsTrigger key={value} value={value} className={DETAIL_TAB}>
                  <Icon /> {label}{count != null && <TabCount n={count} />}
                </TabsTrigger>
              ))}
            </TabsList>
            {children}
          </Tabs>
        </div>
      )}
    </div>
  )
}

// ── Colour ────────────────────────────────────────────────────────────────
// Brand palette only (globals.css): deep teal + gold carry the page, the semantic colours appear as
// soft icon chips. Every class is a theme token, so dark mode follows.
export type Tone = 'gold' | 'teal' | 'mist' | 'success' | 'info' | 'warning' | 'muted'
const TONE_CHIP: Record<Tone, string> = {
  gold: 'bg-primary/15 text-primary-strong',
  teal: 'bg-brand/10 text-brand',
  mist: 'bg-chart-3/15 text-chart-3',
  success: 'bg-success/10 text-success',
  info: 'bg-info/10 text-info',
  warning: 'bg-warning/10 text-warning',
  muted: 'bg-muted text-muted-foreground',
}
const TONE_HOVER: Record<Tone, string> = {
  gold: 'hover:border-primary/50', teal: 'hover:border-brand/40', mist: 'hover:border-chart-3/50',
  success: 'hover:border-success/40', info: 'hover:border-info/40', warning: 'hover:border-warning/40', muted: 'hover:border-foreground/20',
}

/** A small tinted square holding an icon — the colour cue of a section, tile or linked record. */
export function ToneIcon({ icon: Icon, tone = 'gold', size = 'sm' }: { icon: LucideIcon; tone?: Tone; size?: 'sm' | 'md' }) {
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-lg ${size === 'md' ? 'size-9' : 'size-7'} ${TONE_CHIP[tone]}`} aria-hidden>
      <Icon className={size === 'md' ? 'size-4.5' : 'size-3.5'} />
    </span>
  )
}

/**
 * Top of the record card: a deep-teal band with a gold hairline and the record kind, the gold
 * avatar sitting on its edge, then name, badges and the action buttons.
 */
export function RecordHero({ kind, initials, title, subtitle, badges, actions }: {
  /** "Deal", "Contact" — small caps in the band. */
  kind?: string
  initials: string
  title: ReactNode
  subtitle?: ReactNode
  badges?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div>
      <div className="relative h-20 overflow-hidden bg-gradient-to-br from-brand via-brand to-chart-3">
        <div className="absolute -right-10 -top-12 size-40 rounded-full bg-primary/20 blur-2xl" aria-hidden />
        {kind && <p className="absolute left-4 sm:left-6 top-4 text-[10px] font-semibold uppercase tracking-[0.25em] text-primary">{kind}</p>}
        <div className="absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-primary to-transparent" aria-hidden />
      </div>
      <div className="px-4 pb-5 sm:px-6 sm:pb-6 space-y-5">
        <div className="-mt-8 relative">
          <div className="size-16 rounded-full bg-gradient-to-br from-primary to-primary-hover text-primary-foreground flex items-center justify-center text-xl font-semibold tracking-wide shadow-md ring-4 ring-card" aria-hidden>
            {initials}
          </div>
        </div>
        <div className="min-w-0 -mt-1">
          {title}
          {subtitle}
          {badges && <div className="flex flex-wrap gap-1.5 mt-3">{badges}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  )
}

/** Card / section heading: tinted icon + small-caps title. */
export function RecordHeading({ icon, tone = 'gold', children, action }: { icon?: LucideIcon; tone?: Tone; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <p className="flex items-center gap-2.5 min-w-0">
        {icon && <ToneIcon icon={icon} tone={tone} />}
        <span className={RECORD_SECTION}>{children}</span>
      </p>
      {action}
    </div>
  )
}

/** A titled block inside a record card (a border-t row). */
export function RecordSection({ title, icon, tone, action, className, children }: {
  title?: ReactNode; icon?: LucideIcon; tone?: Tone; action?: ReactNode; className?: string; children: ReactNode
}) {
  return (
    <div className={`border-t px-4 py-4 sm:px-6 sm:py-5 ${className ?? ''}`}>
      {(title || action) && <div className="mb-4"><RecordHeading icon={icon} tone={tone} action={action}>{title}</RecordHeading></div>}
      {children}
    </div>
  )
}

/** A card in a record's left column. */
export function RecordCard({ children, className }: { children: ReactNode; className?: string }) {
  return <Card className={`py-0 gap-0 overflow-hidden ${className ?? ''}`}>{children}</Card>
}

/** A linked record (contact, guest, booking, another deal): tinted icon, name, meta, call to action. */
export function LinkedRow({ icon, tone = 'gold', title, meta, cta, right, onClick, disabled }: {
  icon: LucideIcon; tone?: Tone; title: ReactNode; meta?: ReactNode; cta?: string; right?: ReactNode
  onClick?: () => void; disabled?: boolean
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled || !onClick}
      className={`w-full text-left rounded-xl border bg-card px-3 py-2.5 flex items-center gap-3 transition-colors enabled:hover:bg-muted/30 ${TONE_HOVER[tone]}`}>
      <ToneIcon icon={icon} tone={tone} size="md" />
      <span className="min-w-0 flex-1">
        <span className="block font-medium truncate">{title}</span>
        {meta && <span className="block text-[11px] text-muted-foreground truncate">{meta}</span>}
      </span>
      {right}
      {cta && onClick && !disabled && <span className="shrink-0 text-[11px] font-medium text-primary-strong">{cta} →</span>}
    </button>
  )
}

/**
 * Where a deal is in the pipeline — one segment per open stage, gold up to the current one.
 * Won fills green, Lost stops grey with a red end.
 */
export function StageProgress({ stage, stages, label }: { stage: string; stages: readonly string[]; label?: string }) {
  const open = stages.filter(s => s !== 'CLOSED_WON' && s !== 'CLOSED_LOST')
  const won = stage === 'CLOSED_WON'
  const lost = stage === 'CLOSED_LOST'
  const at = won || lost ? open.length - 1 : Math.max(0, open.indexOf(stage))
  return (
    <div className="space-y-1.5">
      <div className="flex gap-1" aria-hidden>
        {open.map((s, i) => (
          <span key={s} className={`h-1.5 flex-1 rounded-full ${
            won ? 'bg-success'
              : lost ? (i === open.length - 1 ? 'bg-destructive/70' : 'bg-muted-foreground/25')
                : i < at ? 'bg-primary' : i === at ? 'bg-brand' : 'bg-muted'
          }`} />
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {won ? 'Won — deal closed' : lost ? 'Lost — deal closed' : `Step ${at + 1} of ${open.length}`}{label ? ` · ${label}` : ''}
      </p>
    </div>
  )
}

/** [icon, label, value, wide] — wide rows (email, long text) take the full width. The icon is kept
 *  for callers but not drawn: label-over-value in two columns reads calmer than an icon per row. */
export type DetailRow = [LucideIcon, string, ReactNode | string | number | null | undefined, boolean?]
export function DetailList({ rows, empty = 'Nothing recorded yet' }: { rows: DetailRow[]; empty?: string }) {
  const shown = rows.filter(([, , v]) => v !== null && v !== undefined && v !== '')
  if (!shown.length) return <p className="text-xs text-muted-foreground">{empty}</p>
  return (
    <dl className="grid grid-cols-2 gap-x-4 sm:gap-x-6 gap-y-4 text-sm">
      {shown.map(([, label, value, wide]) => (
        <div key={label} className={wide ? 'col-span-2 min-w-0' : 'min-w-0'}>
          <dt className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{label}</dt>
          <dd className="mt-1 font-medium leading-snug [overflow-wrap:anywhere] whitespace-pre-wrap">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Overview highlight tile; clickable ones jump to their tab. */
export function Tile({ icon, tone = 'gold', label, onClick, children }: { icon: LucideIcon; tone?: Tone; label: string; onClick?: () => void; children: React.ReactNode }) {
  const C = onClick ? 'button' : 'div'
  return (
    <C {...(onClick && { type: 'button' as const, onClick })}
      className={`text-left rounded-xl border bg-card p-3.5 sm:p-5 min-w-0 transition-colors ${onClick ? `hover:bg-muted/30 ${TONE_HOVER[tone]}` : ''}`}>
      <p className="flex items-center gap-2 sm:gap-2.5 text-xs font-medium text-muted-foreground min-w-0"><ToneIcon icon={icon} tone={tone} /> <span className="truncate">{label}</span></p>
      <div className="mt-1">{children}</div>
    </C>
  )
}
