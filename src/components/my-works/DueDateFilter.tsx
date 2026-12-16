'use client'

import { useState } from 'react'
import { CalendarDays, Check, ChevronDown } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatDate } from '@/lib/format'
import { dayKey, type Todo } from './shared'

// "Due date" filter for My Works, with the same periods as the Freshsales task list.
// Works on YYYY-MM-DD keys like the rest of the board, so no timezone can shift a day.

type Preset = 'today' | 'tomorrow' | 'next7' | 'next30' | 'yesterday' | 'last7' | 'last30'
export type DueFilter = { kind: 'all' } | { kind: Preset } | { kind: 'custom'; from: string; to: string }
export const ALL_DATES: DueFilter = { kind: 'all' }

// First and last day of each period, in days from today ("Next" includes today, "Last" doesn't).
const PRESETS: { key: Preset; label: string; from: number; to: number }[] = [
  { key: 'today', label: 'Today', from: 0, to: 0 },
  { key: 'tomorrow', label: 'Tomorrow', from: 1, to: 1 },
  { key: 'next7', label: 'Next 7 days', from: 0, to: 6 },
  { key: 'next30', label: 'Next 30 days', from: 0, to: 29 },
  { key: 'yesterday', label: 'Yesterday', from: -1, to: -1 },
  { key: 'last7', label: 'Last 7 days', from: -7, to: -1 },
  { key: 'last30', label: 'Last 30 days', from: -30, to: -1 },
]

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const short = (day: string) => formatDate(`${day}T00:00:00Z`, 'short', { utc: true })
const rangeText = (from: string, to: string) =>
  !from ? `until ${short(to)}` : !to ? `from ${short(from)}` : from === to ? short(from) : `${short(from)} - ${short(to)}`

/** The days a filter covers (an empty end = open-ended), or null for "All dates". */
function dueRange(f: DueFilter, today: string): { from: string; to: string } | null {
  if (f.kind === 'all') return null
  if (f.kind === 'custom') return { from: f.from, to: f.to }
  const p = PRESETS.find(x => x.key === f.kind)!
  return { from: addDays(today, p.from), to: addDays(today, p.to) }
}

/** Matches on the due date; a task with only a start date goes by that, an undated one never matches. */
export function matchesDue(t: Pick<Todo, 'startDate' | 'dueDate'>, f: DueFilter, today: string): boolean {
  const range = dueRange(f, today)
  if (!range) return true
  const day = t.dueDate ?? t.startDate
  if (!day) return false
  const key = dayKey(day)
  return (!range.from || key >= range.from) && (!range.to || key <= range.to)
}

/** A filter read back from storage; anything unknown → all dates. */
export function parseDueFilter(raw: string | null): DueFilter {
  try {
    const v = JSON.parse(raw ?? 'null')
    if (PRESETS.some(p => p.key === v?.kind)) return { kind: v.kind }
    const isDay = (s: unknown) => s === '' || (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s))
    if (v?.kind === 'custom' && isDay(v.from) && isDay(v.to) && (v.from || v.to)) return { kind: 'custom', from: v.from, to: v.to }
  } catch { /* not ours */ }
  return ALL_DATES
}

export default function DueDateFilter({ value, onChange, today }: { value: DueFilter; onChange: (f: DueFilter) => void; today: string }) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const active = value.kind !== 'all'
  const range = dueRange(value, today)
  const preset = PRESETS.find(p => p.key === value.kind)
  const invalid = !!from && !!to && to < from

  function onOpenChange(o: boolean) {
    if (o) {
      setCustom(value.kind === 'custom')
      setFrom(value.kind === 'custom' ? value.from : '')
      setTo(value.kind === 'custom' ? value.to : '')
    }
    setOpen(o)
  }
  const pick = (f: DueFilter) => { onChange(f); setOpen(false) }
  const row = 'w-full flex items-center justify-between gap-4 rounded-md px-2.5 py-1.5 text-sm text-left hover:bg-muted'

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button variant="outline" className={active ? 'border-primary text-primary-strong' : ''}>
          <CalendarDays />
          <span>Due date{range && <>: {preset ? `${preset.label} (${rangeText(range.from, range.to)})` : rangeText(range.from, range.to)}</>}</span>
          <ChevronDown className="opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-1.5">
        <button type="button" onClick={() => pick(ALL_DATES)} aria-pressed={!active} className={`${row} ${!active ? 'font-semibold text-primary-strong' : ''}`}>
          All dates{!active && <Check className="h-4 w-4" />}
        </button>
        {PRESETS.map(p => (
          <button key={p.key} type="button" onClick={() => pick({ kind: p.key })} aria-pressed={value.kind === p.key}
            className={`${row} ${value.kind === p.key ? 'font-semibold text-primary-strong' : ''}`}>
            {p.label}
            <span className="text-xs font-normal text-muted-foreground whitespace-nowrap">{rangeText(addDays(today, p.from), addDays(today, p.to))}</span>
          </button>
        ))}
        <button type="button" onClick={() => setCustom(c => !c)} aria-expanded={custom}
          className={`${row} ${value.kind === 'custom' ? 'font-semibold text-primary-strong' : ''}`}>
          Custom period<ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${custom ? 'rotate-180' : ''}`} />
        </button>
        {custom && (
          <form className="space-y-2 border-t mt-1 px-2.5 pt-2.5 pb-1.5" onSubmit={e => { e.preventDefault(); if ((from || to) && !invalid) pick({ kind: 'custom', from, to }) }}>
            <div className="space-y-1">
              <Label htmlFor="works-due-from" className="text-xs text-muted-foreground">From</Label>
              <Input id="works-due-from" type="date" value={from} onChange={e => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="works-due-to" className="text-xs text-muted-foreground">To</Label>
              <Input id="works-due-to" type="date" value={to} onChange={e => setTo(e.target.value)} />
            </div>
            {invalid && <p className="text-xs text-destructive">The end must be on or after the start</p>}
            <Button type="submit" size="sm" className="w-full font-semibold" disabled={(!from && !to) || invalid}>Apply</Button>
          </form>
        )}
      </PopoverContent>
    </Popover>
  )
}
