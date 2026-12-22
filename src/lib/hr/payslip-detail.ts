import type { PrismaClient } from '@prisma/client'
import { countAttendanceDays, payrollWindowDays, ymdUTC } from '@/lib/payroll'
import { getVesselLocationIds } from '@/lib/hr/vessel-locations'

// Everything one payslip shows: the PayslipEntry snapshot plus the attendance summary, meal
// rate and preparer name. Shared by the print page's API (entries/[entryId] GET) and the
// emailed PDF (periods/[id]/email-payslips) so both always show the same figures.
export async function loadPayslipDetail(db: PrismaClient, entryId: string) {
  const entry = await db.payslipEntry.findUnique({
    where: { id: entryId },
    include: {
      payrollPeriod: {
        include: {
          submittedBy: { select: { name: true } },
          createdBy: { select: { name: true } },
        },
      },
      employee: { select: { id: true, fullName: true, locationId: true, uangMakan: true, joinDate: true, birthDate: true } },
    },
  })
  if (!entry) return null

  // Attendance & Leave Summary for the payslip — the exact count the payroll generator
  // uses for Meal Allowance (see periods/[id]/route.ts and countAttendanceDays): Mon–Fri
  // in the 20th–19th window, minus holidays applicable to the employee's work location
  // (none for vessel crew), from their join date. WFO = days with no non-HADIR record.
  const windowDays = payrollWindowDays(entry.payrollPeriod.year, entry.payrollPeriod.month)
  const start = new Date(`${windowDays[0]}T00:00:00Z`)
  const end = new Date(`${windowDays[windowDays.length - 1]}T23:59:59.999Z`)
  const [records, holidays, vesselLocationIds] = await Promise.all([
    db.attendanceRecord.findMany({
      where: { employeeId: entry.employeeId, status: { not: 'HADIR' }, date: { gte: start, lte: end } },
      select: { date: true, status: true },
    }),
    db.nationalHoliday.findMany({ where: { date: { gte: start, lte: end } }, select: { date: true, excludedLocationIds: true } }),
    getVesselLocationIds(db),
  ])
  const locKey = entry.employee.locationId ?? ''
  const holidayDays = vesselLocationIds.has(locKey)
    ? new Set<string>()
    : new Set(holidays.filter(h => !h.excludedLocationIds.includes(locKey)).map(h => ymdUTC(h.date)))
  const att = countAttendanceDays({ windowDays, holidayDays, records, joinDate: entry.employee.joinDate })
  const attendanceSummary = {
    workingDays: att.workingDays,
    wfo: att.wfo,
    wfh: att.wfh,
    annualLeave: att.annualLeave,
    sickLeave: att.sickLeave,
  }

  const { submittedBy, createdBy, ...period } = entry.payrollPeriod
  return {
    ...entry,
    payrollPeriod: period,
    attendanceSummary,
    mealRate: entry.employee.uangMakan ?? 0,
    preparedByName: submittedBy?.name ?? createdBy?.name ?? null,
  }
}

export type PayslipDetail = NonNullable<Awaited<ReturnType<typeof loadPayslipDetail>>>
