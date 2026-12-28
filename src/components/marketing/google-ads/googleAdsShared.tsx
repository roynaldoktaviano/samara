import type { ReactNode } from 'react'

// Shared bits of Marketing › Google Ads (list + campaign page).

/** = GoogleTotals in src/lib/google-ads-insights.ts (not imported: that file is server-only) */
export interface GoogleTotals {
  impressions: number; clicks: number; interactions: number; cost: number
  conversions: number; conversionsValue: number; allConversions: number
  videoViews: number; p25: number; p50: number; p75: number; p100: number
}
export const SUM_KEYS = ['impressions', 'clicks', 'interactions', 'cost', 'conversions', 'conversionsValue', 'allConversions', 'videoViews', 'p25', 'p50', 'p75', 'p100'] as const
export const emptyTotals = (): GoogleTotals => Object.fromEntries(SUM_KEYS.map(k => [k, 0])) as unknown as GoogleTotals
export function sumRows(rows: GoogleTotals[]): GoogleTotals {
  const t = emptyTotals()
  for (const r of rows) for (const k of SUM_KEYS) t[k] += r[k]
  return t
}

export type Range = '7' | '30' | '90' | 'all'
export const RANGE_LABEL: Record<Range, string> = { '7': 'Last 7 days', '30': 'Last 30 days', '90': 'Last 90 days', all: 'All synced data' }
export function rangeSince(r: Range) {
  return r === 'all' ? null : new Date(Date.now() - (Number(r) - 1) * 86_400_000).toISOString().slice(0, 10)
}

// Conversions can be fractional (data-driven attribution) — shown with one decimal when they are
export const int = (v: number) => (Number.isInteger(Math.round(v * 10) / 10) ? Math.round(v).toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: 1 }))
export const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—')
export const costPer = (spend: number, count: number, money: (v: number) => string) => (count > 0 ? money(spend / count) : '—')

export const isEnabled = (s: string | null | undefined) => s === 'ENABLED'

export const CHANNEL_LABEL: Record<string, string> = {
  SEARCH: 'Search', PERFORMANCE_MAX: 'Performance Max', VIDEO: 'Video', DISPLAY: 'Display', DEMAND_GEN: 'Demand Gen',
  SHOPPING: 'Shopping', DISCOVERY: 'Discovery', HOTEL: 'Hotel', LOCAL: 'Local', LOCAL_SERVICES: 'Local services',
  SMART: 'Smart', MULTI_CHANNEL: 'App', TRAVEL: 'Travel',
}
const PRIMARY_LABEL: Record<string, string> = {
  ELIGIBLE: 'Eligible', LIMITED: 'Limited', LEARNING: 'Learning', PAUSED: 'Paused', NOT_ELIGIBLE: 'Not eligible',
  ENDED: 'Ended', PENDING: 'Pending', MISCONFIGURED: 'Misconfigured', REMOVED: 'Removed',
}

export const TAG = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap'
export const GREY = 'bg-muted text-muted-foreground'
export const BRAND_TONE: Record<string, string> = {
  Samara: 'bg-info/15 text-info', Otium: 'bg-warning/15 text-warning', Mischief: 'bg-purple-100 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300', Siloina: 'bg-success/15 text-success',
}

export function Tag({ children, tone, grey }: { children: ReactNode; tone: string; grey?: boolean }) {
  return <span className={`${TAG} ${grey ? GREY : tone}`}>{children}</span>
}

/** Status = what was set (Enabled / Paused); Google's primary status (Limited, Learning…) when it says more. */
export function StatusTag({ status, primaryStatus, grey }: { status: string | null; primaryStatus?: string | null; grey?: boolean }) {
  const on = isEnabled(status)
  const ps = primaryStatus && primaryStatus !== 'ELIGIBLE' && primaryStatus !== 'PAUSED' && primaryStatus !== 'UNSPECIFIED' && primaryStatus !== 'UNKNOWN' ? primaryStatus : null
  const tone = !on ? GREY : ps === 'NOT_ELIGIBLE' || ps === 'MISCONFIGURED' ? 'bg-destructive/15 text-destructive' : ps === 'LIMITED' || ps === 'LEARNING' || ps === 'PENDING' ? 'bg-warning/15 text-warning' : 'bg-success/15 text-success'
  const label = !on ? (status === 'PAUSED' ? 'Paused' : (status ?? 'unknown').toLowerCase()) : ps ? PRIMARY_LABEL[ps] ?? ps.toLowerCase() : 'Enabled'
  return <Tag tone={tone} grey={grey}>{label}</Tag>
}
