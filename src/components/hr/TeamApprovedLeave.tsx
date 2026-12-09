'use client'

import { useCallback, useEffect, useState } from 'react'
import { CalendarCheck } from 'lucide-react'
import { formatDateRange } from '@/lib/format'
import { LeaveTypeBadge, type LeaveType } from './leave-shared'

interface TeamLeave {
  id: string
  type: LeaveType
  startDate: string
  endDate: string
  days: number
  reason: string | null
  employee: { id: string; fullName: string; employeeNumber: string; department: string | null; location: { name: string } | null }
}

const DAY = 86_400_000
const dayKey = (d: string | Date) => new Date(d).toISOString().slice(0, 10)

function whenLabel(r: TeamLeave, todayKey: string): { text: string; tone: string } {
  const start = dayKey(r.startDate), end = dayKey(r.endDate)
  if (start <= todayKey && end >= todayKey) {
    const left = Math.round((Date.parse(end) - Date.parse(todayKey)) / DAY)
    return { text: left === 0 ? 'Off today — back tomorrow' : `Off now — ${left + 1} day${left ? 's' : ''} left`, tone: 'text-warning' }
  }
  if (start > todayKey) {
    const inDays = Math.round((Date.parse(start) - Date.parse(todayKey)) / DAY)
    return { text: inDays === 1 ? 'Starts tomorrow' : `Starts in ${inDays} days`, tone: inDays <= 7 ? 'text-info' : 'text-muted-foreground' }
  }
  return { text: 'Finished', tone: 'text-muted-foreground' }
}

/**
 * "My Team — Approved Leave": approved leave / sick leave / WFH of the viewer's direct
 * reports (GET /api/hr/leave-requests/team), so supervisors know who's off. Renders
 * nothing for users with no reports.
 */
export function TeamApprovedLeave({ className = '' }: { className?: string }) {
  const [hasTeam, setHasTeam] = useState(false)
  const [rows, setRows] = useState<TeamLeave[]>([])
  const [showPast, setShowPast] = useState(false)

  const load = useCallback(async (past: boolean) => {
    const res = await fetch(`/api/hr/leave-requests/team${past ? '?past=1' : ''}`)
    if (!res.ok) return
    const data = await res.json()
    setHasTeam(!!data.hasTeam)
    setRows(data.requests ?? [])
  }, [])

  useEffect(() => { load(showPast) }, [load, showPast])

  if (!hasTeam) return null

  const todayKey = dayKey(new Date(new Date().toLocaleDateString('en-CA')))
  const current = rows.filter(r => dayKey(r.endDate) >= todayKey)
  const past = rows.filter(r => dayKey(r.endDate) < todayKey).reverse()
  const onLeaveNow = current.filter(r => dayKey(r.startDate) <= todayKey).length

  const card = (r: TeamLeave) => {
    const when = whenLabel(r, todayKey)
    const sub = [r.employee.department, r.employee.location?.name].filter(Boolean).join(' · ')
    return (
      <div key={r.id} className="rounded-lg border p-4 space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-sm truncate">{r.employee.fullName}</p>
            {sub && <p className="text-xs text-muted-foreground truncate">{sub}</p>}
          </div>
          <LeaveTypeBadge type={r.type} className="shrink-0" />
        </div>
        <p className="text-xs text-muted-foreground">
          {formatDateRange(r.startDate, r.endDate, { utc: true })} · {r.days} day{r.days !== 1 ? 's' : ''}
        </p>
        <p className={`text-xs font-medium ${when.tone}`}>{when.text}</p>
        {r.reason && <p className="text-xs text-muted-foreground truncate" title={r.reason}>{r.reason}</p>}
      </div>
    )
  }

  return (
    <div className={`space-y-3 ${className}`}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          My Team — Approved Leave
          {onLeaveNow > 0 && <span className="ml-2 normal-case tracking-normal font-medium text-warning">{onLeaveNow} off now</span>}
        </h3>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
          <input type="checkbox" className="h-3.5 w-3.5 accent-primary" checked={showPast} onChange={e => setShowPast(e.target.checked)} />
          Show last 90 days
        </label>
      </div>
      {current.length === 0 ? (
        <div className="rounded-lg border py-8 text-center text-sm text-muted-foreground">
          <CalendarCheck className="h-8 w-8 mx-auto mb-2 opacity-30" />
          No approved leave coming up for your team.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">{current.map(card)}</div>
      )}
      {showPast && past.length > 0 && (
        <>
          <p className="text-xs font-medium text-muted-foreground pt-1">Past</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 opacity-70">{past.map(card)}</div>
        </>
      )}
    </div>
  )
}
