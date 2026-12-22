// Pure calculation helpers for the Payroll feature. No DB access here — the bulk
// "generate entries" API route calls these to build a starting draft per employee, and
// every figure they return stays manually overridable on PayslipEntry afterwards.

export interface OtherIncomeItem {
  id: string
  name: string
  description: string
  amount: number
}

export interface EmployeeForPayroll {
  basicSalary: number | null
  allowance: number | null
  uangLayar: number | null
  uangMakan: number | null
  thr: number | null
  otherIncome: unknown // Prisma Json column — cast to OtherIncomeItem[] below
  employmentStatus: string | null
}

// Work week is Monday–Friday (confirmed by the business) — counts working days in a
// given month for the Meal Allowance baseline (see AttendanceInput below).
export function countWeekdaysInMonth(year: number, month: number): number {
  const daysInMonth = new Date(year, month, 0).getDate()
  let count = 0
  for (let day = 1; day <= daysInMonth; day++) {
    const dow = new Date(year, month - 1, day).getDay() // 0 = Sunday, 6 = Saturday
    if (dow !== 0 && dow !== 6) count++
  }
  return count
}

export interface DateRange {
  start: Date
  end: Date
}

// Payroll for month M covers the 20th of the previous month through the 19th of M
// (company rule) — e.g. November 2026 = 20 Oct 2026 – 19 Nov 2026. Attendance (Meal
// Allowance), national holidays and crew trip days (Uang Layar) all use this window.
export const PAYROLL_PERIOD_START_DAY = 20

export function payrollPeriodRange(year: number, month: number): DateRange {
  return {
    start: new Date(year, month - 2, PAYROLL_PERIOD_START_DAY),
    end: new Date(year, month - 1, PAYROLL_PERIOD_START_DAY - 1, 23, 59, 59, 999),
  }
}

// Mon–Fri days between start and end (inclusive) — the Meal Allowance baseline for a
// payroll period window.
export function countWeekdaysInRange(start: Date, end: Date): number {
  let count = 0
  const d = new Date(start.getFullYear(), start.getMonth(), start.getDate())
  while (d <= end) {
    const dow = d.getDay()
    if (dow !== 0 && dow !== 6) count++
    d.setDate(d.getDate() + 1)
  }
  return count
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// "20 Oct – 19 Nov 2026" (or "20 Dec 2026 – 19 Jan 2027" across a year boundary).
export function payrollPeriodLabel(year: number, month: number): string {
  const { start, end } = payrollPeriodRange(year, month)
  const s = `${start.getDate()} ${SHORT_MONTHS[start.getMonth()]}${start.getFullYear() !== end.getFullYear() ? ` ${start.getFullYear()}` : ''}`
  return `${s} – ${end.getDate()} ${SHORT_MONTHS[end.getMonth()]} ${end.getFullYear()}`
}

// Bookings in these statuses represent a trip that's actually happening/happened —
// excludes not-yet-confirmed (pending/on_hold) and cancelled bookings. Shared by crew
// Uang Layar (payroll generation) and Leave Request trip-coverage lookup.
export const TRIP_BOOKING_STATUSES = ['confirmed', 'partially_paid', 'fully_paid', 'completed', 'pending_refund'] as const

// An employee's work location name doubles as the name of the yacht they're stationed
// on (e.g. "Bali"/"Bajo" are shore locations, anything else is usually a boat name) — no
// separate crew-assignment data needed, just match the two name lists case-insensitively.
export function matchEmployeesToYachts(
  employees: { id: string; locationName: string | null }[],
  yachts: { id: string; name: string }[],
): Map<string, string> {
  const yachtIdByLocationName = new Map(yachts.map(y => [y.name.trim().toLowerCase(), y.id]))
  const result = new Map<string, string>()
  for (const emp of employees) {
    const locName = emp.locationName?.trim().toLowerCase()
    const yachtId = locName ? yachtIdByLocationName.get(locName) : undefined
    if (yachtId) result.set(emp.id, yachtId)
  }
  return result
}

// Merges overlapping date ranges (e.g. multiple Bookings for the same yacht) and counts
// the total number of calendar days covered, clipped to [periodStart, periodEnd]
// inclusive on both ends. Used to turn a yacht's trip schedule into "days sailed this
// payroll period" for crew Uang Layar.
export function countTripDaysInPeriod(ranges: DateRange[], periodStart: Date, periodEnd: Date): number {
  const clipped = ranges
    .map(r => ({
      start: r.start > periodStart ? r.start : periodStart,
      end: r.end < periodEnd ? r.end : periodEnd,
    }))
    .filter(r => r.start <= r.end)
    .sort((a, b) => a.start.getTime() - b.start.getTime())

  const msPerDay = 24 * 60 * 60 * 1000
  let totalDays = 0
  let curStart: Date | null = null
  let curEnd: Date | null = null
  for (const r of clipped) {
    if (curEnd && r.start.getTime() <= curEnd.getTime() + msPerDay) {
      if (r.end > curEnd) curEnd = r.end
    } else {
      if (curStart && curEnd) totalDays += Math.floor((curEnd.getTime() - curStart.getTime()) / msPerDay) + 1
      curStart = r.start
      curEnd = r.end
    }
  }
  if (curStart && curEnd) totalDays += Math.floor((curEnd.getTime() - curStart.getTime()) / msPerDay) + 1
  return totalDays
}

// "YYYY-MM-DD" of a DB date column. AttendanceRecord.date, NationalHoliday.date and
// Employee.joinDate are stored at UTC midnight (new Date('YYYY-MM-DD')), so their UTC
// calendar day is the real one, whatever timezone the server runs in.
export const ymdUTC = (d: Date) => d.toISOString().slice(0, 10)

const isWeekendYmd = (ymd: string) => {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay()
  return dow === 0 || dow === 6
}

// Every calendar day of the payroll window (20th of the previous month – 19th of this
// month), as "YYYY-MM-DD".
export function payrollWindowDays(year: number, month: number): string[] {
  const out: string[] = []
  const end = Date.UTC(year, month - 1, PAYROLL_PERIOD_START_DAY - 1)
  for (const d = new Date(Date.UTC(year, month - 2, PAYROLL_PERIOD_START_DAY)); d.getTime() <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(ymdUTC(d))
  }
  return out
}

export interface AttendanceDayCount {
  workingDays: number // Mon–Fri, not a holiday for this employee, on/after join date
  wfo: number         // working days actually in the office — the Meal Allowance days
  wfh: number
  annualLeave: number // CUTI
  sickLeave: number   // SAKIT
  otherAbsence: number // IZIN / ALPHA / LIBUR
}

// Meal Allowance days ("hari masuk") for one employee in one payroll window:
// Mon–Fri only, minus national holidays that apply to them (pass an empty set for vessel
// crew), minus days before their join date, minus every day with a non-HADIR Attendance
// record — WFH, Cuti, Sakit, Izin, Alpha, Libur all lose the meal allowance. A day that
// is both a holiday and has a record (e.g. LIBUR set on a tanggal merah, or leave
// spanning one) is only removed once.
export function countAttendanceDays(opts: {
  windowDays: string[]
  holidayDays: Set<string>
  records: { date: Date; status: string }[]
  joinDate?: Date | null
}): AttendanceDayCount {
  const joinYmd = opts.joinDate ? ymdUTC(opts.joinDate) : null
  const statusByDay = new Map(opts.records.map(r => [ymdUTC(r.date), r.status]))
  const res: AttendanceDayCount = { workingDays: 0, wfo: 0, wfh: 0, annualLeave: 0, sickLeave: 0, otherAbsence: 0 }
  for (const ymd of opts.windowDays) {
    if (isWeekendYmd(ymd) || opts.holidayDays.has(ymd)) continue
    if (joinYmd && ymd < joinYmd) continue
    res.workingDays++
    const status = statusByDay.get(ymd) ?? 'HADIR'
    if (status === 'HADIR') res.wfo++
    else if (status === 'WFH') res.wfh++
    else if (status === 'CUTI') res.annualLeave++
    else if (status === 'SAKIT') res.sickLeave++
    else res.otherAbsence++
  }
  return res
}

export interface AttendanceInput {
  mealDays: number // see countAttendanceDays().wfo
}

export interface PayslipEntryDraft {
  basicSalary: number
  functionAllowance: number
  mealAllowance: number
  uangLayar: number
  uangLayarTripDays: number | null
  commission: number
  thr: number
  otherIncomeSnap: OtherIncomeItem[]
  otherIncomeTotal: number
  otherDeductionSnap: OtherIncomeItem[]
  otherDeductionTotal: number
  bpjsJkkCompany: number
  bpjsJkmCompany: number
  bpjsJhtCompany: number
  bpjsJpCompany: number
  bpjsKesehatanCompany: number
  bpjsJhtEmployee: number
  bpjsJpEmployee: number
  bpjsKesehatanEmployee: number
  pph21: number
  loanDeduction: number
}

// Combines the above into one draft. Basic Salary, Function Allowance, Meal Allowance,
// Uang Layar, THR, and Other Income are pre-filled from the employee's profile — every
// BPJS figure, PPh21, Commission, and Loan default to 0 and must be entered by hand each
// period (HR/Finance decided against auto-calculating these — too much room for a wrong
// government-rate assumption to silently misstate a real paycheck).
// Meal Allowance = Employee.uangMakan (a per-day rate) × days actually in the office
// (WFO) — weekends, national holidays and every non-HADIR Attendance day
// (WFH/Izin/Sakit/Cuti/Alpha/Libur) don't count; see countAttendanceDays.
// Uang Layar = Employee.uangLayar (a base daily rate). If tripDays is not null (the
// employee's work location matched a Yacht), it's rate × tripDays; otherwise it's paid
// flat, unchanged, for shore-based staff.
export function buildPayslipEntryDraft(employee: EmployeeForPayroll, attendance: AttendanceInput, tripDays: number | null): PayslipEntryDraft {
  const basicSalary = employee.basicSalary ?? 0
  const functionAllowance = employee.allowance ?? 0
  const mealAllowance = (employee.uangMakan ?? 0) * Math.max(0, attendance.mealDays)
  const uangLayarRate = employee.uangLayar ?? 0
  const uangLayar = tripDays != null ? uangLayarRate * tripDays : uangLayarRate
  const otherIncomeSnap = (employee.otherIncome as OtherIncomeItem[] | null) ?? []
  const otherIncomeTotal = otherIncomeSnap.reduce((s, i) => s + (Number(i.amount) || 0), 0)

  // Freelance staff aren't entitled to THR (Tunjangan Hari Raya is a statutory benefit
  // for employees, not contractors) — zeroed here regardless of what's saved on the
  // profile, so a stray Employee.thr value left over from a status change never leaks in.
  const thr = employee.employmentStatus === 'Freelance' ? 0 : (employee.thr ?? 0)

  return {
    basicSalary, functionAllowance, mealAllowance, uangLayar, uangLayarTripDays: tripDays,
    commission: 0, thr,
    otherIncomeSnap, otherIncomeTotal,
    otherDeductionSnap: [], otherDeductionTotal: 0,
    bpjsJkkCompany: 0,
    bpjsJkmCompany: 0,
    bpjsJhtCompany: 0,
    bpjsJpCompany: 0,
    bpjsKesehatanCompany: 0,
    bpjsJhtEmployee: 0,
    bpjsJpEmployee: 0,
    bpjsKesehatanEmployee: 0,
    pph21: 0,
    loanDeduction: 0,
  }
}

export interface TotalsInput {
  basicSalary: number
  functionAllowance: number
  mealAllowance: number
  uangLayar: number
  commission: number
  thr: number
  otherIncomeTotal: number
  bpjsJhtEmployee: number
  bpjsJpEmployee: number
  bpjsKesehatanEmployee: number
  pph21: number
  loanDeduction: number
  otherDeductionTotal: number
}

export interface Totals {
  grossEarnings: number
  totalDeductions: number
  takeHomePay: number
}

// Called on every write (generate + manual edit) so totals never drift out of sync.
export function computeTotals(entry: TotalsInput): Totals {
  const grossEarnings = entry.basicSalary + entry.functionAllowance + entry.mealAllowance + entry.uangLayar
    + entry.commission + entry.thr + entry.otherIncomeTotal
  const totalDeductions = entry.bpjsJhtEmployee + entry.bpjsJpEmployee + entry.bpjsKesehatanEmployee + entry.pph21 + entry.loanDeduction
    + entry.otherDeductionTotal
  const takeHomePay = grossEarnings - totalDeductions
  return { grossEarnings, totalDeductions, takeHomePay }
}
