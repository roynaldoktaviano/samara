// When a National Holiday is added, edited or removed, leave requests already filed over that
// date are recounted with the current holidays (user's call, 2026-12-22):
//   - start/end are trimmed to the first/last day that still costs leave (a holiday at the
//     edge of the range drops off it; one in the middle only lowers the day count)
//   - days is recounted; for approved annual leave the difference goes back to (or, when a
//     holiday is removed, comes off) Employee.leaveBalance
//   - Attendance Recap rows the request created are moved to the new working days
//   - a request left with no working day at all is voided (REJECTED with a note), its days refunded
//   - the employee gets a notification saying what changed
// Crew are untouched: holidays never apply to them (lib/hr/leave-days.ts).
import type { PrismaClient } from '@prisma/client'
import { matchEmployeesToYachts } from '@/lib/payroll'
import { isLeaveWorkingDay } from '@/lib/hr/leave-days'
import { loadLeaveHolidayDates, usesLeaveBalance, leaveKind, LEAVE_TYPE_LABEL, type LeaveType } from '@/lib/leave-request'
import { sendPushToUsers } from '@/lib/push'

const ymd = (d: Date) => d.toISOString().slice(0, 10)
const dayLabel = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

export type LeaveResyncChange = { employee: string; type: string; from: string; to: string; daysBefore: number; daysAfter: number; voided: boolean; balanceDelta: number }

export async function resyncLeaveForHolidayDates(db: PrismaClient, dates: Date[], actorUserId: string | null): Promise<LeaveResyncChange[]> {
  if (!dates.length) return []
  const requests = await db.leaveRequest.findMany({
    where: {
      status: { in: ['PENDING', 'PENDING_HR_APPROVAL', 'APPROVED'] },
      OR: dates.map(d => ({ startDate: { lte: d }, endDate: { gte: d } })),
    },
    select: {
      id: true, type: true, status: true, startDate: true, endDate: true, days: true,
      employee: { select: { id: true, fullName: true, userId: true, locationId: true, location: { select: { name: true } } } },
    },
  })
  if (!requests.length) return []

  const yachts = await db.yacht.findMany({ select: { id: true, name: true } })
  const crew = matchEmployeesToYachts(requests.map(r => ({ id: r.employee.id, locationName: r.employee.location?.name ?? null })), yachts)
  const changes: LeaveResyncChange[] = []

  for (const r of requests) {
    if (crew.has(r.employee.id)) continue
    const holidays = await loadLeaveHolidayDates(db, r.startDate, r.endDate, r.employee.locationId, false)
    const working: Date[] = []
    for (const d = new Date(r.startDate); d <= r.endDate; d.setUTCDate(d.getUTCDate() + 1)) {
      if (isLeaveWorkingDay(d, false, holidays)) working.push(new Date(d))
    }
    const newDays = working.length
    const newStart = working[0] ?? r.startDate
    const newEnd = working[working.length - 1] ?? r.endDate
    const voided = newDays === 0
    if (!voided && newDays === r.days && ymd(newStart) === ymd(r.startDate) && ymd(newEnd) === ymd(r.endDate)) continue

    const type = r.type as LeaveType
    const approved = r.status === 'APPROVED'
    // Positive = days given back to the employee.
    const balanceDelta = approved && usesLeaveBalance(type) ? r.days - newDays : 0
    const note = `Adjusted ${ymd(new Date())}: national holiday change`

    await db.$transaction(async tx => {
      await tx.leaveRequest.update({
        where: { id: r.id },
        data: voided
          ? { status: 'REJECTED', days: 0, decidedById: actorUserId, decidedAt: new Date(), decisionNote: 'Voided — every day of this request is now a national holiday' }
          : { startDate: newStart, endDate: newEnd, days: newDays },
      })
      if (balanceDelta) {
        await tx.employee.update({ where: { id: r.employee.id }, data: { leaveBalance: { increment: balanceDelta } } })
      }
      if (approved) {
        const keep = new Set(voided ? [] : working.map(ymd))
        const existing = await tx.attendanceRecord.findMany({ where: { leaveRequestId: r.id }, select: { id: true, date: true } })
        const drop = existing.filter(a => !keep.has(ymd(a.date))).map(a => a.id)
        if (drop.length) await tx.attendanceRecord.deleteMany({ where: { id: { in: drop } } })
        const have = new Set(existing.map(a => ymd(a.date)))
        const status = type === 'WFH' ? 'WFH' : type === 'SICK' ? 'SAKIT' : 'CUTI'
        for (const date of working.filter(d => keep.has(ymd(d)) && !have.has(ymd(d)))) {
          await tx.attendanceRecord.upsert({
            where: { employeeId_date: { employeeId: r.employee.id, date } },
            create: { employeeId: r.employee.id, date, status, leaveRequestId: r.id, setById: actorUserId, note },
            update: { status, leaveRequestId: r.id, setById: actorUserId },
          })
        }
      }
    })

    const before = `${dayLabel(r.startDate)}–${dayLabel(r.endDate)} (${r.days} day${r.days !== 1 ? 's' : ''})`
    const after = voided ? 'voided' : `${dayLabel(newStart)}–${dayLabel(newEnd)} (${newDays} day${newDays !== 1 ? 's' : ''})`
    changes.push({ employee: r.employee.fullName, type, from: before, to: after, daysBefore: r.days, daysAfter: newDays, voided, balanceDelta })

    if (r.employee.userId) {
      const title = `${LEAVE_TYPE_LABEL[type]} request ${voided ? 'voided' : 'adjusted'} — national holiday`
      const bal = balanceDelta > 0 ? ` ${balanceDelta} day${balanceDelta !== 1 ? 's' : ''} returned to your leave balance.`
        : balanceDelta < 0 ? ` ${-balanceDelta} day${balanceDelta !== -1 ? 's' : ''} taken from your leave balance.` : ''
      const body = voided
        ? `Your ${leaveKind(type)} request ${before} falls entirely on national holidays, so it was voided.${bal}`
        : `Your ${leaveKind(type)} request changed from ${before} to ${after} because of a national holiday change.${bal}`
      await db.notification.create({ data: { userId: r.employee.userId, type: 'LEAVE_DECIDED', title, body } }).catch(() => {})
      sendPushToUsers(db, [r.employee.userId], { title, body }).catch(() => {})
    }
  }
  return changes
}
