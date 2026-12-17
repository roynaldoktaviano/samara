'use client'

import { CalendarCheck } from 'lucide-react'
import { formatDate } from '@/lib/format'
import { LeaveTypeBadge, type LeaveType } from './leave-shared'

export interface WhosOutLeave {
  id: string
  type: LeaveType
  status: string
  startDate: string
  endDate: string
  employee: { id: string; fullName: string; employeeNumber: string; location?: { name: string } | null }
}

const DAY = 86_400_000
const DAYS_AHEAD = 7
// Leave on top, then sick, then WFH — WFH people are still working.
const TYPE_ORDER: Record<LeaveType, number> = { LEAVE: 0, SICK: 1, WFH: 2 }

// Leave dates are stored at UTC midnight, so everything here compares YYYY-MM-DD keys.
const addDays = (key: string, n: number) => new Date(Date.parse(key) + n * DAY).toISOString().slice(0, 10)
const weekday = (key: string) => new Date(key).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })
const dayLabel = (key: string) => `${weekday(key)}, ${formatDate(key, 'short', { utc: true })}`

function peopleSummary(rows: WhosOutLeave[]): string {
  const count = (types: LeaveType[]) => new Set(rows.filter(r => types.includes(r.type)).map(r => r.employee.id)).size
  const leave = count(['LEAVE']), sick = count(['SICK']), wfh = count(['WFH'])
  return [leave && `${leave} on leave`, sick && `${sick} sick`, wfh && `${wfh} WFH`].filter(Boolean).join(' · ')
}

function WhosOutCard<T extends WhosOutLeave>({ title, period, rows, empty, note, onSelect }: {
  title: string; period: string; rows: T[]; empty: string; note: (r: T) => string; onSelect: (r: T) => void
}) {
  return (
    <section className="rounded-xl border bg-card overflow-hidden flex flex-col">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-4 py-3 border-b">
        <h3 className="text-sm font-semibold">{title} <span className="font-normal text-muted-foreground">· {period}</span></h3>
        {rows.length > 0 && <p className="text-xs font-medium text-muted-foreground">{peopleSummary(rows)}</p>}
      </div>
      {rows.length === 0 ? (
        <p className="flex flex-1 items-center justify-center gap-2 px-4 py-6 text-sm text-muted-foreground">
          <CalendarCheck className="size-4 opacity-50" /> {empty}
        </p>
      ) : (
        <ul className="divide-y max-h-72 overflow-y-auto">
          {rows.map(r => {
            const start = r.startDate.slice(0, 10), end = r.endDate.slice(0, 10)
            return (
              <li key={r.id}>
                <button type="button" onClick={() => onSelect(r)}
                  className="w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-muted/30 transition-colors outline-none focus-visible:bg-muted/50">
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate">{r.employee.fullName}</span>
                      <LeaveTypeBadge type={r.type} className="shrink-0" />
                    </span>
                    <span className="block text-xs text-muted-foreground truncate">{r.employee.location?.name ?? r.employee.employeeNumber}</span>
                  </span>
                  <span className="shrink-0 text-right text-xs">
                    <span className="block font-medium">{start === end ? dayLabel(start) : `${dayLabel(start)} – ${dayLabel(end)}`}</span>
                    <span className="block text-muted-foreground">{note(r)}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/**
 * Who's out today and in the next 7 days (tomorrow onwards), from APPROVED requests only.
 * Someone already off whose leave continues past today is listed in both, so each card is
 * complete on its own.
 */
export function LeaveWhosOut<T extends WhosOutLeave>({ requests, onSelect }: { requests: T[]; onSelect: (r: T) => void }) {
  const today = new Date().toLocaleDateString('en-CA')
  const from = addDays(today, 1), to = addDays(today, DAYS_AHEAD)

  const outBetween = (a: string, b: string) => requests.filter(r =>
    r.status === 'APPROVED' && r.startDate.slice(0, 10) <= b && r.endDate.slice(0, 10) >= a)

  const outToday = outBetween(today, today).sort((a, b) =>
    TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.employee.fullName.localeCompare(b.employee.fullName))
  const outNext = outBetween(from, to).sort((a, b) =>
    a.startDate.localeCompare(b.startDate) || TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.employee.fullName.localeCompare(b.employee.fullName))

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <WhosOutCard title="Out Today" period={dayLabel(today)} rows={outToday} empty="No approved leave today." onSelect={onSelect}
        note={r => {
          const end = r.endDate.slice(0, 10)
          if (end > today) return end === from ? 'Until tomorrow' : `Until ${dayLabel(end)}`
          return r.startDate.slice(0, 10) === today ? 'Today only' : 'Last day today'
        }} />
      <WhosOutCard title="Next 7 Days" period={`${dayLabel(from)} – ${dayLabel(to)}`} rows={outNext} empty="No approved leave in the next 7 days." onSelect={onSelect}
        note={r => {
          const start = r.startDate.slice(0, 10)
          if (start <= today) return 'Already out'
          const n = Math.round((Date.parse(start) - Date.parse(today)) / DAY)
          return n === 1 ? 'Starts tomorrow' : `Starts in ${n} days`
        }} />
    </div>
  )
}
