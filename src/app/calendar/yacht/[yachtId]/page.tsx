'use client'

import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'next/navigation'
import { ChevronLeft, ChevronRight, Ship, ArrowLeft } from 'lucide-react'

const MISCHIEF_YACHT_ID = 'cmpdh6a430012oejj0cvknldm'
const MISCHIEF_LOGO_URL = 'https://mischiefvoyage.com/wp-content/uploads/2023/11/cropped-logo-mischief-2.png'

const MONTH_FULL  = ['January','February','March','April','May','June','July','August','September','October','November','December']
const DAY_NAMES   = ['SUN','MON','TUE','WED','THU','FRI','SAT']

// What a taken day is used for, as /api/public/yacht-calendar returns it. A day missing
// from the map is available and renders as a plain, uncolored day.
type DayKind = 'booked' | 'crossing' | 'docking' | 'unavailable'
type DayMap = Record<string, DayKind>

// Same blues as the ERP calendar's Crossing (dark) and Docking (light) bars.
const KIND_STYLE: Record<DayKind, { cell: string; dot: string; label: string }> = {
  booked:      { cell: 'bg-destructive text-destructive-foreground', dot: 'bg-destructive', label: 'Booked' },
  crossing:    { cell: 'bg-blue-900 text-white',                     dot: 'bg-blue-900',    label: 'Crossing' },
  docking:     { cell: 'bg-sky-300 text-sky-950',                    dot: 'bg-sky-300',     label: 'Docking' },
  unavailable: { cell: 'bg-slate-700 text-white',                    dot: 'bg-slate-700',   label: 'Unavailable' },
}
const KIND_ORDER: DayKind[] = ['booked', 'crossing', 'docking', 'unavailable']

// A day's pill key: its kind, plus whether it has passed. Neighbouring days with the same
// key merge into one bar, so a past and an upcoming stretch of one trip stay visibly apart.
type DayStatus = { kind: DayKind; past: boolean } | null
const statusKey = (s: DayStatus) => (s ? `${s.kind}:${s.past}` : '')

function buildWeeks(year: number, month: number) {
  const firstDay = new Date(year, month, 1).getDay()
  const total    = new Date(year, month + 1, 0).getDate()
  const cells: number[] = []
  for (let i = 0; i < firstDay; i++) cells.push(0)
  for (let d = 1; d <= total; d++) cells.push(d)
  while (cells.length % 7 !== 0) cells.push(0)
  const rows: number[][] = []
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7))
  return rows
}

function dateStr(year: number, month: number, day: number) {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

// Only taken days get a pill, colored by kind; once the date has passed the same color is
// faded, so the history still shows what each day was used for.
function dayStatus(ds: string, days: DayMap, todayStr: string): DayStatus {
  const kind = days[ds]
  return kind ? { kind, past: ds < todayStr } : null
}

// Booked nights whose date starts with prefix ('2026' for a year, '2026-07' for a month).
function countNights(nights: string[], prefix: string) {
  return nights.reduce((n, d) => (d.startsWith(prefix) ? n + 1 : n), 0)
}

function nightsLabel(n: number) {
  return `${n} ${n === 1 ? 'night' : 'nights'}`
}

/* ── Week rows with same-status days merged into one continuous pill (booking ranges
   read as a single bar, not a chain of separate dots) — shared by the year overview's
   mini months and the single-month drill-in, just at two different sizes. ── */
function WeekRows({ year, month, weeks, days, todayStr, size }: {
  year: number; month: number; weeks: number[][]; days: DayMap; todayStr: string; size: 'mini' | 'full'
}) {
  const mini = size === 'mini'
  return (
    <div className={mini ? 'flex flex-col gap-0.5' : 'p-2 flex flex-col gap-1'}>
      {weeks.map((week, wi) => (
        <div key={wi} className={`grid grid-cols-7 ${mini ? 'h-4' : 'h-10'}`}>
          {week.map((day, col) => {
            if (day === 0) return <div key={col} />
            const ds = dateStr(year, month, day)
            const status = dayStatus(ds, days, todayStr)
            const key = statusKey(status)
            const prevDay = week[col - 1]
            const nextDay = week[col + 1]
            const prevSame = col > 0 && prevDay > 0 && statusKey(dayStatus(dateStr(year, month, prevDay), days, todayStr)) === key
            const nextSame = col < 6 && nextDay > 0 && statusKey(dayStatus(dateStr(year, month, nextDay), days, todayStr)) === key
            const isToday = ds === todayStr
            return (
              <div
                key={col}
                className={[
                  'flex items-center justify-center font-semibold',
                  mini ? 'text-[9px]' : 'text-sm',
                  status ? KIND_STYLE[status.kind].cell : 'text-slate-700',
                  status?.past ? 'opacity-40' : '',
                  status && !prevSame ? 'rounded-l-full' : '',
                  status && !nextSame ? 'rounded-r-full' : '',
                  isToday ? (mini ? 'ring-1 ring-ring' : 'ring-2 ring-inset ring-ring') : '',
                ].join(' ')}
              >
                {day}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

/* ── Mini month grid — used in the year overview, click anywhere on it to drill in ── */
function MiniMonth({ year, month, days, nights, todayStr, onSelect }: {
  year: number; month: number; days: DayMap; nights: number; todayStr: string
  onSelect: (month: number) => void
}) {
  const weeks = useMemo(() => buildWeeks(year, month), [year, month])
  return (
    <button
      type="button"
      onClick={() => onSelect(month)}
      aria-label={`View ${MONTH_FULL[month]} ${year}`}
      className="w-full text-left bg-white rounded-xl border shadow-sm p-2.5 hover:border-primary transition-colors"
    >
      <p className="text-center text-xs font-bold text-slate-700">{MONTH_FULL[month]}</p>
      <p className={`text-center text-[9px] font-medium mb-1.5 ${nights > 0 ? 'text-slate-500' : 'text-slate-300'}`}>
        {nights > 0 ? `${nightsLabel(nights)} booked` : 'No nights booked'}
      </p>
      <div className="grid grid-cols-7">
        {DAY_NAMES.map(d => (
          <div key={d} className="text-center text-[8px] font-semibold text-slate-400">{d[0]}</div>
        ))}
      </div>
      <WeekRows year={year} month={month} weeks={weeks} days={days} todayStr={todayStr} size="mini" />
    </button>
  )
}

function Legend() {
  return (
    <div className="flex items-center gap-4 justify-center mt-5 flex-wrap">
      {KIND_ORDER.map(kind => (
        <div key={kind} className="flex items-center gap-1.5">
          <span className={`w-3 h-3 rounded-full shrink-0 ${KIND_STYLE[kind].dot}`} />
          <span className="text-xs text-slate-500">{KIND_STYLE[kind].label}</span>
        </div>
      ))}
      <div className="flex items-center gap-1.5">
        <span className="w-3 h-3 rounded-full shrink-0 bg-destructive opacity-40" />
        <span className="text-xs text-slate-500">Faded = past dates</span>
      </div>
    </div>
  )
}

/* ── Booked-nights counter: total for the period, plus how many are still to come ── */
function NightsCounter({ total, upcoming, period }: { total: number; upcoming: number; period: string }) {
  return (
    <div className="flex items-center justify-center gap-1.5 mb-4 text-sm text-slate-600">
      <span className="font-bold text-slate-800 tabular-nums">{total}</span>
      <span>{total === 1 ? 'night' : 'nights'} booked in {period}</span>
      {total > 0 && (
        <span className="text-xs text-slate-400">· {upcoming} upcoming</span>
      )}
    </div>
  )
}

export default function KapalCalendarPage() {
  const { yachtId } = useParams<{ yachtId: string }>()
  const [yachtName, setYachtName] = useState<string | null>(null)
  const [days, setDays] = useState<DayMap>({})
  const [bookedNights, setBookedNights] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [current, setCurrent] = useState(new Date())
  const [viewMode, setViewMode] = useState<'year' | 'month'>('year')

  useEffect(() => {
    fetch(`/api/public/yacht-calendar/${yachtId}`)
      .then(async r => {
        if (!r.ok) { setNotFound(true); return null }
        return r.json()
      })
      .then(d => {
        if (!d) return
        setYachtName(d.yachtName)
        setDays(d.days ?? {})
        setBookedNights(d.bookedNights ?? [])
      })
      .catch(() => setNotFound(true))
      .finally(() => setLoading(false))
  }, [yachtId])

  const today = new Date()
  const todayStr = dateStr(today.getFullYear(), today.getMonth(), today.getDate())
  const year  = current.getFullYear()
  const month = current.getMonth()
  const weeks = useMemo(() => buildWeeks(year, month), [year, month])
  const yearKey  = String(year)
  const monthKey = dateStr(year, month, 1).slice(0, 7)
  const upcomingNights = bookedNights.filter(d => d >= todayStr)

  const navigateMonth = (dir: 'prev' | 'next') =>
    setCurrent(d => { const n = new Date(d); n.setMonth(n.getMonth() + (dir === 'next' ? 1 : -1)); return n })

  const navigateYear = (dir: 'prev' | 'next') =>
    setCurrent(d => { const n = new Date(d); n.setFullYear(n.getFullYear() + (dir === 'next' ? 1 : -1)); return n })

  const selectMonth = (m: number) => {
    setCurrent(d => { const n = new Date(d); n.setMonth(m); return n })
    setViewMode('month')
  }

  if (notFound) {
    return (
      <div className="h-screen flex items-center justify-center bg-slate-50">
        <p className="text-slate-400 text-sm">Calendar not found</p>
      </div>
    )
  }

  const isMischief = yachtId === MISCHIEF_YACHT_ID

  return (
    <div className="min-h-screen flex flex-col bg-slate-50" onContextMenu={e => e.preventDefault()}>
      <header className="bg-white border-b px-4 py-3 flex items-center justify-center shrink-0">
        {isMischief ? (
          <img src={MISCHIEF_LOGO_URL} alt="Mischief" className="h-9 w-auto object-contain" />
        ) : (
          <div className="flex items-center gap-2">
            <Ship className="w-4 h-4 text-primary shrink-0" />
            <span className="font-bold text-sm text-slate-700 tracking-wide">
              {yachtName ?? 'Loading…'}
            </span>
          </div>
        )}
      </header>

      {loading ? (
        <div className="flex-1 flex items-center justify-center gap-2 text-slate-400 text-sm">
          <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
          </svg>
          Loading...
        </div>
      ) : viewMode === 'year' ? (
        /* ── Year overview ── */
        <div className="flex-1 px-4 py-4 max-w-5xl w-full mx-auto">
          <div className="flex items-center justify-center gap-2 mb-2">
            <button onClick={() => navigateYear('prev')} aria-label="Previous year" className="p-1.5 rounded-full hover:bg-slate-100 text-slate-400 transition-colors">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="bg-primary text-primary-foreground text-sm font-bold px-4 py-1 rounded-full select-none">{year}</span>
            <button onClick={() => navigateYear('next')} aria-label="Next year" className="p-1.5 rounded-full hover:bg-slate-100 text-slate-400 transition-colors">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <NightsCounter
            total={countNights(bookedNights, yearKey)}
            upcoming={countNights(upcomingNights, yearKey)}
            period={yearKey}
          />

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {MONTH_FULL.map((_, m) => (
              <MiniMonth
                key={m} year={year} month={m} days={days} todayStr={todayStr} onSelect={selectMonth}
                nights={countNights(bookedNights, dateStr(year, m, 1).slice(0, 7))}
              />
            ))}
          </div>

          <Legend />
        </div>
      ) : (
        /* ── Single month detail ── */
        <div className="flex-1 flex flex-col px-4 py-4 max-w-md w-full mx-auto">
          <button onClick={() => setViewMode('year')} aria-label={`Back to ${year} overview`} className="flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-primary transition-colors mb-3 self-start">
            <ArrowLeft className="w-3.5 h-3.5" /> {year}
          </button>

          <NightsCounter
            total={countNights(bookedNights, monthKey)}
            upcoming={countNights(upcomingNights, monthKey)}
            period={`${MONTH_FULL[month]} ${year}`}
          />

          <div className="bg-white rounded-xl border shadow-sm flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2.5 border-b">
              <button onClick={() => navigateMonth('prev')} aria-label="Previous month" className="p-1.5 rounded-full hover:bg-slate-100 text-slate-400 transition-colors">
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-sm font-semibold text-slate-700">{MONTH_FULL[month]} {year}</span>
              <button onClick={() => navigateMonth('next')} aria-label="Next month" className="p-1.5 rounded-full hover:bg-slate-100 text-slate-400 transition-colors">
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-7 border-b bg-slate-50">
              {DAY_NAMES.map(d => (
                <div key={d} className="text-center text-[10px] font-semibold text-slate-400 py-1.5">{d[0]}</div>
              ))}
            </div>

            <WeekRows year={year} month={month} weeks={weeks} days={days} todayStr={todayStr} size="full" />
          </div>

          <Legend />
        </div>
      )}
    </div>
  )
}
