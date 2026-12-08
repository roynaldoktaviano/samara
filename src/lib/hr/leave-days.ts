// Leave day counting — pure, shared by the API routes (server) and the leave forms'
// live preview (client), so both always agree on the number.
//
// Rules:
//   - Crew (Work Location matches a Yacht name) work every day including weekends, and
//     national holidays are office-only (see lib/hr/vessel-locations.ts) — every calendar
//     day of their leave counts.
//   - Everyone else skips Sat/Sun and any National Holiday that applies to their work
//     location (NationalHoliday.excludedLocationIds lists locations still working that
//     day) — those were never working days, so they don't draw down the leave balance.

export interface LeaveHolidayLite {
  date: string // YYYY-MM-DD (UTC, same as NationalHoliday.date stored at midnight)
  excludedLocationIds: string[]
}

const ymd = (d: Date) => d.toISOString().slice(0, 10)

/** YYYY-MM-DD set of the holidays that are a day off for an employee at `locationId`. */
export function holidaySetFor(holidays: LeaveHolidayLite[], locationId: string | null | undefined): Set<string> {
  return new Set(holidays.filter(h => !h.excludedLocationIds.includes(locationId ?? '')).map(h => h.date))
}

/** True when `d` is a day the employee would have worked (i.e. leave on it costs a day). */
export function isLeaveWorkingDay(d: Date, isCrew: boolean, holidayDates?: Set<string>): boolean {
  if (isCrew) return true
  const dow = d.getUTCDay()
  if (dow === 0 || dow === 6) return false
  return !holidayDates?.has(ymd(d))
}

/** Inclusive count of leave days between two dates (see the rules above). */
export function countLeaveDays(start: Date, end: Date, isCrew: boolean, holidayDates?: Set<string>): number {
  let count = 0
  for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (isLeaveWorkingDay(d, isCrew, holidayDates)) count++
  }
  return count
}
