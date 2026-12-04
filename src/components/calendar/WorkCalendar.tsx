'use client'

// Work Calendar — the office working-day calendar (sidebar → Main, right under Trip Calendar).
// Mon–Fri are working days, Sat/Sun off (the same weekend rule Attendance Recap and
// countLeaveDays use), National Holidays come from People & HR → National Holidays, and
// every active employee's birthday is shown. Data: GET /api/work-calendar?year=YYYY.

import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Cake, CalendarOff, Briefcase, PartyPopper } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface Holiday { id: string; date: string; name: string; workingLocations: string[] }
interface Birthday { id: string; name: string; fullName: string; department: string | null; location: string | null; isMe: boolean; month: number; day: number }
interface CalendarData { year: number; holidays: Holiday[]; birthdays: Birthday[] }

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const pad = (n: number) => String(n).padStart(2, '0')
const keyOf = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}` // m is 0-based
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0

export default function WorkCalendar() {
  const now = new Date()
  const todayKey = keyOf(now.getFullYear(), now.getMonth(), now.getDate())

  const [cursor, setCursor] = useState({ year: now.getFullYear(), month: now.getMonth() })
  const [data, setData] = useState<CalendarData | null>(null)
  const [failed, setFailed] = useState<{ year: number; message: string } | null>(null)
  const [selected, setSelected] = useState<string | null>(null)

  // One fetch per year — month navigation inside the same year is client-side.
  useEffect(() => {
    let cancelled = false
    const y = cursor.year
    fetch(`/api/work-calendar?year=${y}`)
      .then(async r => { if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'Failed to load'); return r.json() })
      .then((d: CalendarData) => { if (!cancelled) { setData(d); setFailed(null) } })
      .catch(e => { if (!cancelled) setFailed({ year: y, message: e.message || 'Failed to load' }) })
    return () => { cancelled = true }
  }, [cursor.year])

  const { year, month } = cursor
  const error = failed?.year === year ? failed.message : ''
  const loading = !error && data?.year !== year
  const daysInMonth = new Date(year, month + 1, 0).getDate()

  const holidaysByDay = useMemo(() => {
    const map = new Map<string, Holiday>()
    if (data?.year === year) for (const h of data.holidays) map.set(h.date, h)
    return map
  }, [data, year])

  // Birthdays repeat every year, so they're keyed by day-of-month for the month on screen.
  // A 29 Feb birthday shows on 28 Feb in non-leap years.
  const birthdaysByDay = useMemo(() => {
    const map = new Map<number, Birthday[]>()
    for (const b of data?.birthdays ?? []) {
      if (b.month !== month + 1) continue
      const day = b.month === 2 && b.day === 29 && !isLeap(year) ? 28 : b.day
      map.set(day, [...(map.get(day) ?? []), b])
    }
    return map
  }, [data, month, year])

  // Monday-first grid: leading blanks from the previous month, trailing to fill the last week.
  const cells = useMemo(() => {
    const lead = (new Date(year, month, 1).getDay() + 6) % 7
    const out: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)]
    while (out.length % 7 !== 0) out.push(null)
    return out
  }, [year, month, daysInMonth])

  const monthHolidays = useMemo(() => {
    const prefix = `${year}-${pad(month + 1)}-`
    return [...holidaysByDay.values()].filter(h => h.date.startsWith(prefix))
  }, [holidaysByDay, year, month])

  const monthBirthdays = useMemo(
    () => [...birthdaysByDay.entries()].sort((a, b) => a[0] - b[0]).flatMap(([day, list]) => list.map(b => ({ ...b, shownDay: day }))),
    [birthdaysByDay],
  )

  // Office working days: Mon–Fri that aren't a holiday. Weekend holidays don't reduce the count.
  const workingDays = useMemo(() => {
    let n = 0
    for (let d = 1; d <= daysInMonth; d++) {
      const dow = new Date(year, month, d).getDay()
      if (dow !== 0 && dow !== 6 && !holidaysByDay.has(keyOf(year, month, d))) n++
    }
    return n
  }, [year, month, daysInMonth, holidaysByDay])

  const weekdayHolidays = monthHolidays.filter(h => { const dow = new Date(`${h.date}T00:00:00`).getDay(); return dow !== 0 && dow !== 6 }).length

  function shift(delta: number) {
    setSelected(null)
    setCursor(c => {
      const m = c.month + delta
      return { year: c.year + Math.floor(m / 12), month: ((m % 12) + 12) % 12 }
    })
  }
  function goToday() { setSelected(todayKey); setCursor({ year: now.getFullYear(), month: now.getMonth() }) }

  const selectedDay = selected && selected.startsWith(`${year}-${pad(month + 1)}-`) ? Number(selected.slice(8)) : null
  const ready = !loading && data?.year === year

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Work Calendar</h2>
          <p className="text-muted-foreground text-sm mt-1">Office working days, holidays set by HR, and team birthdays. Vessel crew follow the Trip Calendar instead.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft /></Button>
          <div className="min-w-[9.5rem] text-center font-semibold tabular-nums" aria-live="polite">{MONTHS[month]} {year}</div>
          <Button variant="outline" size="icon" onClick={() => shift(1)} aria-label="Next month"><ChevronRight /></Button>
          <Button variant="outline" onClick={goToday}>Today</Button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Stat icon={Briefcase} label="Working days" value={ready ? workingDays : '—'} tone="text-success" />
        <Stat icon={CalendarOff} label="Holidays" value={ready ? monthHolidays.length : '—'} hint={ready && weekdayHolidays !== monthHolidays.length ? `${weekdayHolidays} on weekdays` : undefined} tone="text-destructive" />
        <Stat icon={Cake} label="Birthdays" value={ready ? monthBirthdays.length : '—'} tone="text-primary-strong" />
      </div>

      {error && <p className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-lg px-3 py-2">{error}</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        {/* Month grid */}
        <div className="rounded-lg border overflow-hidden">
          <div className="grid grid-cols-7 border-b bg-muted/30">
            {WEEKDAYS.map((w, i) => (
              <div key={w} className={`px-2 py-2 text-xs font-medium text-center sm:text-left ${i >= 5 ? 'text-muted-foreground/60' : 'text-muted-foreground'}`}>{w}</div>
            ))}
          </div>
          <div className={`grid grid-cols-7 ${loading ? 'animate-pulse' : ''}`}>
            {cells.map((day, i) => {
              if (day === null) return <div key={`blank-${i}`} className="min-h-14 sm:min-h-24 border-b border-r bg-muted/10 [&:nth-child(7n)]:border-r-0" />
              const key = keyOf(year, month, day)
              const weekend = i % 7 >= 5
              const holiday = holidaysByDay.get(key)
              const bdays = birthdaysByDay.get(day) ?? []
              const isToday = key === todayKey
              const isSelected = selectedDay === day
              const status = holiday ? 'Holiday' : weekend ? 'Weekend' : 'Working day'
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSelected(isSelected ? null : key)}
                  aria-pressed={isSelected}
                  aria-label={`${day} ${MONTHS[month]}: ${status}${holiday ? ` — ${holiday.name}` : ''}${bdays.length ? `, ${bdays.length} birthday${bdays.length > 1 ? 's' : ''}` : ''}`}
                  className={`relative min-h-14 sm:min-h-24 border-b border-r [&:nth-child(7n)]:border-r-0 p-1.5 sm:p-2 text-left align-top transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset
                    ${holiday ? 'bg-destructive/10 hover:bg-destructive/15' : weekend ? 'bg-muted/40 hover:bg-muted/60' : 'hover:bg-muted/20'}
                    ${isSelected ? 'ring-2 ring-primary ring-inset' : ''}`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className={`inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums
                      ${isToday ? 'bg-primary text-primary-foreground font-semibold' : holiday ? 'text-destructive font-semibold' : weekend ? 'text-muted-foreground' : 'font-medium'}`}>
                      {day}
                    </span>
                    {bdays.length > 0 && <Cake className="size-3.5 text-primary-strong sm:hidden" aria-hidden />}
                  </div>
                  {/* Labels on sm+; on phones the side list / selected-day panel carries the detail. */}
                  <div className="hidden sm:block mt-1 space-y-1">
                    {holiday && <div className="truncate text-[11px] font-medium text-destructive" title={holiday.name}>{holiday.name}</div>}
                    {bdays.slice(0, 2).map(b => (
                      <div key={b.id} className="flex items-center gap-1 truncate text-[11px] text-primary-strong" title={`${b.fullName}'s birthday`}>
                        <Cake className="size-3 shrink-0" aria-hidden /> <span className="truncate">{b.name}</span>
                      </div>
                    ))}
                    {bdays.length > 2 && <div className="text-[11px] text-muted-foreground">+{bdays.length - 2} more</div>}
                  </div>
                  {holiday && <span className="sm:hidden absolute bottom-1.5 left-1.5 size-1.5 rounded-full bg-destructive" aria-hidden />}
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-3 py-2 text-[11px] text-muted-foreground">
            <Legend swatch="border bg-background" label="Working day" />
            <Legend swatch="bg-muted/60" label="Weekend" />
            <Legend swatch="bg-destructive/25" label="Holiday" />
            <span className="inline-flex items-center gap-1.5"><Cake className="size-3 text-primary-strong" /> Birthday</span>
          </div>
        </div>

        {/* Side panel: selected day, then this month's holidays & birthdays */}
        <div className="space-y-4">
          {selectedDay !== null && (
            <DayDetail
              label={new Date(year, month, selectedDay).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
              weekend={[0, 6].includes(new Date(year, month, selectedDay).getDay())}
              holiday={holidaysByDay.get(keyOf(year, month, selectedDay))}
              birthdays={birthdaysByDay.get(selectedDay) ?? []}
              onClose={() => setSelected(null)}
            />
          )}

          <section className="rounded-lg border">
            <h3 className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-semibold"><CalendarOff className="size-4 text-destructive" /> Holidays in {MONTHS[month]}</h3>
            {!ready ? <ListSkeleton /> : monthHolidays.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">No holidays this month.</p>
            ) : (
              <ul className="divide-y">
                {monthHolidays.map(h => (
                  <li key={h.id}>
                    <button type="button" onClick={() => setSelected(h.date)} className="w-full px-4 py-2.5 text-left hover:bg-muted/20 transition-colors">
                      <div className="flex items-baseline gap-3">
                        <span className="w-14 shrink-0 text-xs tabular-nums text-muted-foreground">{shortDate(h.date)}</span>
                        <span className="text-sm font-medium">{h.name}</span>
                      </div>
                      {h.workingLocations.length > 0 && (
                        <div className="ml-[4.25rem] mt-0.5 text-[11px] text-warning">Working as usual: {h.workingLocations.join(', ')}</div>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-lg border">
            <h3 className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-semibold"><Cake className="size-4 text-primary-strong" /> Birthdays in {MONTHS[month]}</h3>
            {!ready ? <ListSkeleton /> : monthBirthdays.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">No birthdays this month.</p>
            ) : (
              <ul className="divide-y">
                {monthBirthdays.map(b => {
                  const key = keyOf(year, month, b.shownDay)
                  return (
                    <li key={b.id}>
                      <button type="button" onClick={() => setSelected(key)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-muted/20 transition-colors">
                        <span className="w-14 shrink-0 text-xs tabular-nums text-muted-foreground">{shortDate(key)}</span>
                        <PersonLine b={b} today={key === todayKey} />
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

function shortDate(key: string) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' })
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0]!.toUpperCase()).join('')
}

function PersonLine({ b, today }: { b: Birthday; today: boolean }) {
  const sub = [b.department, b.location].filter(Boolean).join(' · ')
  return (
    <>
      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[10px] font-semibold text-primary-strong">{initials(b.fullName)}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <span className="truncate">{b.fullName}</span>
          {b.isMe && <span className="shrink-0 text-[10px] font-normal text-muted-foreground">(you)</span>}
        </span>
        {sub && <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>}
      </span>
      {today && <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary-strong"><PartyPopper className="size-3" /> Today</span>}
    </>
  )
}

function DayDetail({ label, weekend, holiday, birthdays, onClose }: { label: string; weekend: boolean; holiday?: Holiday; birthdays: Birthday[]; onClose: () => void }) {
  const status = holiday ? { text: 'Holiday — office closed', cls: 'bg-destructive/10 text-destructive border-destructive/30' }
    : weekend ? { text: 'Weekend — office closed', cls: 'bg-muted text-muted-foreground border-border' }
    : { text: 'Working day', cls: 'bg-success/10 text-success border-success/30' }
  return (
    <section className="rounded-lg border">
      <div className="flex items-start justify-between gap-2 border-b px-4 py-2.5">
        <h3 className="text-sm font-semibold">{label}</h3>
        <button type="button" onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground">Close</button>
      </div>
      <div className="space-y-3 px-4 py-3">
        <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${status.cls}`}>{status.text}</span>
        {holiday && (
          <div>
            <p className="text-sm font-medium">{holiday.name}</p>
            {holiday.workingLocations.length > 0 && <p className="mt-0.5 text-[11px] text-warning">Working as usual: {holiday.workingLocations.join(', ')}</p>}
          </div>
        )}
        {birthdays.length > 0 && (
          <ul className="space-y-2">
            {birthdays.map(b => <li key={b.id} className="flex items-center gap-3"><PersonLine b={b} today={false} /></li>)}
          </ul>
        )}
      </div>
    </section>
  )
}

function Stat({ icon: Icon, label, value, hint, tone }: { icon: React.ElementType; label: string; value: number | string; hint?: string; tone: string }) {
  return (
    <div className="rounded-lg border px-3 py-2.5 sm:px-4 sm:py-3">
      <div className="flex items-center gap-1.5 text-[11px] sm:text-xs text-muted-foreground"><Icon className={`size-3.5 ${tone}`} /> {label}</div>
      <div className="mt-1 text-xl sm:text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  )
}

function Legend({ swatch, label }: { swatch: string; label: string }) {
  return <span className="inline-flex items-center gap-1.5"><span className={`size-3 rounded-sm ${swatch}`} /> {label}</span>
}

function ListSkeleton() {
  return (
    <div className="space-y-3 px-4 py-3 animate-pulse">
      {[0, 1].map(i => <div key={i} className="h-4 rounded bg-muted" />)}
    </div>
  )
}
