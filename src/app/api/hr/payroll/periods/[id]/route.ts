import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { requirePayrollUnlock } from '@/lib/payroll-unlock'
import { isPeriodClosed, reopenPayrollPeriod } from '@/lib/hr/payroll-close'
import { buildPayslipEntryDraft, computeTotals, countAttendanceDays, countTripDaysInPeriod, matchEmployeesToYachts, type OtherIncomeItem, payrollPeriodRange, payrollWindowDays, TRIP_BOOKING_STATUSES, ymdUTC } from '@/lib/payroll'
import { getVesselLocationIds } from '@/lib/hr/vessel-locations'

const ALLOWED = ['OWNER', 'HR', 'FINANCE']
const REOPEN_ROLES = ['OWNER', 'HR']

export async function GET(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const locked = await requirePayrollUnlock(session)
  if (locked) return locked
  const db = await getDb(session)
  const period = await db.payrollPeriod.findUnique({
    where: { id },
    include: {
      entries: { orderBy: { fullNameSnap: 'asc' } },
      paidBy: { select: { id: true, name: true } },
    },
  })
  if (!period) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(period)
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const locked = await requirePayrollUnlock(session)
  if (locked) return locked
  const db = await getDb(session)
  const body = await req.json() as { action?: string; payDate?: string | null }

  const period = await db.payrollPeriod.findUnique({ where: { id } })
  if (!period) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (body.action === 'generate-entries') {
    if (period.status !== 'OPEN') return NextResponse.json({ error: 'Entries can only be generated while the period is Open' }, { status: 409 })

    // Re-runnable: adds an entry for every active employee who doesn't have one yet AND
    // refreshes every existing entry from current data (profile salary/allowances,
    // attendance, national holidays, trip days, snapshot fields). Figures HR/Finance enter
    // by hand — Commission, all BPJS, PPh21, Loan, Other Deductions — are kept as they are on existing
    // entries, so regenerating never wipes manual input.
    const existingEntries = await db.payslipEntry.findMany({
      where: { payrollPeriodId: id },
      select: {
        id: true, employeeId: true, commission: true, pph21: true, loanDeduction: true,
        bpjsJkkCompany: true, bpjsJkmCompany: true, bpjsJhtCompany: true, bpjsJpCompany: true, bpjsKesehatanCompany: true,
        bpjsJhtEmployee: true, bpjsJpEmployee: true, bpjsKesehatanEmployee: true,
        otherDeductionSnap: true, otherDeductionTotal: true,
      },
    })
    const existingByEmployeeId = new Map(existingEntries.map(e => [e.employeeId, e]))
    const employees = await db.employee.findMany({
      where: { OR: [{ isActive: true }, { id: { in: [...existingByEmployeeId.keys()] } }] },
      include: { role: { select: { title: true } }, legalEntity: { select: { name: true } }, location: { select: { name: true } } },
    })
    if (employees.length === 0) return NextResponse.json({ error: 'No active employees to generate entries for' }, { status: 409 })

    // Meal Allowance = days in the office (WFO) in this payroll window (20th of the
    // previous month – 19th of this month): Mon–Fri, minus national holidays applicable
    // to the employee's location, minus days before their join date, minus every
    // non-HADIR Attendance day — WFH included (see countAttendanceDays in lib/payroll.ts).
    const { start: monthStart, end: monthEnd } = payrollPeriodRange(period.year, period.month)
    const windowDays = payrollWindowDays(period.year, period.month)
    const [nonHadirRecords, holidays] = await Promise.all([
      db.attendanceRecord.findMany({
        where: { employeeId: { in: employees.map(e => e.id) }, status: { not: 'HADIR' }, date: { gte: new Date(`${windowDays[0]}T00:00:00Z`), lte: new Date(`${windowDays[windowDays.length - 1]}T23:59:59.999Z`) } },
        select: { employeeId: true, date: true, status: true },
      }),
      db.nationalHoliday.findMany({ where: { date: { gte: monthStart, lte: monthEnd } }, select: { date: true, excludedLocationIds: true } }),
    ])

    // Crew Uang Layar: an employee's work location name doubles as the name of the yacht
    // they're stationed on (e.g. "Bali"/"Bajo" are shore locations, anything else is
    // usually a boat name) — match it against the fleet to find that yacht's trips this
    // period, no separate crew-assignment data needed.
    const yachts = await db.yacht.findMany({ select: { id: true, name: true } })
    const yachtIdByEmployeeId = matchEmployeesToYachts(
      employees.map(emp => ({ id: emp.id, locationName: emp.location?.name ?? null })),
      yachts,
    )
    const neededYachtIds = [...new Set(yachtIdByEmployeeId.values())]
    const tripBookings = neededYachtIds.length
      ? await db.booking.findMany({
          where: {
            yachtId: { in: neededYachtIds },
            status: { in: [...TRIP_BOOKING_STATUSES] },
            startDate: { lte: monthEnd },
            endDate: { gte: monthStart },
          },
          select: { yachtId: true, startDate: true, endDate: true },
        })
      : []
    const bookingRangesByYachtId = new Map<string, { start: Date; end: Date }[]>()
    for (const b of tripBookings) {
      if (!b.yachtId) continue
      const list = bookingRangesByYachtId.get(b.yachtId) ?? []
      list.push({ start: b.startDate, end: b.endDate })
      bookingRangesByYachtId.set(b.yachtId, list)
    }
    const tripDaysByYachtId = new Map<string, number>()
    for (const yachtId of neededYachtIds) {
      tripDaysByYachtId.set(yachtId, countTripDaysInPeriod(bookingRangesByYachtId.get(yachtId) ?? [], monthStart, monthEnd))
    }
    // Holidays are per work-location: office-only, so they never apply to vessel crew
    // (see lib/hr/vessel-locations.ts), and a holiday that excludes an office location is
    // a normal working day there (see NationalHoliday.excludedLocationIds).
    const vesselLocationIds = await getVesselLocationIds(db)
    const holidayDaysByLocationId = new Map<string, Set<string>>()
    function holidayDaysFor(locationId: string | null): Set<string> {
      const key = locationId ?? ''
      let set = holidayDaysByLocationId.get(key)
      if (!set) {
        set = vesselLocationIds.has(key) ? new Set() : new Set(holidays.filter(h => !h.excludedLocationIds.includes(key)).map(h => ymdUTC(h.date)))
        holidayDaysByLocationId.set(key, set)
      }
      return set
    }
    const recordsByEmployee = new Map<string, { date: Date; status: string }[]>()
    for (const rec of nonHadirRecords) {
      const list = recordsByEmployee.get(rec.employeeId) ?? []
      list.push(rec)
      recordsByEmployee.set(rec.employeeId, list)
    }

    // Loan deduction: prefill from each employee's earliest still-unlinked PENDING
    // installment due this period or earlier, and tentatively link it to the new entry
    // so Mark Paid can flip it to PAID later (see LoanInstallment.payslipEntryId).
    const duePendingInstallments = await db.loanInstallment.findMany({
      where: { employeeId: { in: employees.map(e => e.id) }, status: 'PENDING', payslipEntryId: null },
      orderBy: [{ dueYear: 'asc' }, { dueMonth: 'asc' }, { installmentNumber: 'asc' }],
    })
    const nextInstallmentByEmployee = new Map<string, (typeof duePendingInstallments)[number]>()
    for (const inst of duePendingInstallments) {
      if (existingByEmployeeId.has(inst.employeeId)) continue // existing entries keep their Loan figure
      if (inst.dueYear > period.year || (inst.dueYear === period.year && inst.dueMonth > period.month)) continue
      if (!nextInstallmentByEmployee.has(inst.employeeId)) nextInstallmentByEmployee.set(inst.employeeId, inst)
    }

    const installmentLinks: { installmentId: string; payslipEntryId: string }[] = []
    const rows = employees.map(emp => {
      const yachtId = yachtIdByEmployeeId.get(emp.id)
      const tripDays = yachtId ? (tripDaysByYachtId.get(yachtId) ?? 0) : null
      const { wfo } = countAttendanceDays({
        windowDays,
        holidayDays: holidayDaysFor(emp.locationId),
        records: recordsByEmployee.get(emp.id) ?? [],
        joinDate: emp.joinDate,
      })
      const draft = buildPayslipEntryDraft(emp, { mealDays: wfo }, tripDays)
      const existing = existingByEmployeeId.get(emp.id)
      if (existing) {
        const { id: _entryId, employeeId: _employeeId, otherDeductionSnap, ...manual } = existing
        Object.assign(draft, manual, { otherDeductionSnap: (otherDeductionSnap as unknown as OtherIncomeItem[] | null) ?? [] })
      }
      const nextInstallment = existing ? undefined : nextInstallmentByEmployee.get(emp.id)
      const entryId = existing?.id ?? crypto.randomUUID()
      if (nextInstallment) {
        draft.loanDeduction = nextInstallment.amount
        installmentLinks.push({ installmentId: nextInstallment.id, payslipEntryId: entryId })
      }
      const totals = computeTotals(draft)
      return {
        id: entryId,
        payrollPeriodId: id,
        employeeId: emp.id,
        employeeNumberSnap: emp.employeeNumber,
        fullNameSnap: emp.fullName,
        positionSnap: emp.role?.title ?? null,
        companyNameSnap: emp.legalEntity?.name ?? null,
        npwpSnap: emp.npwp,
        nikSnap: emp.nikPassport,
        bankNameSnap: emp.bankName,
        bankAccountNumberSnap: emp.bankAccountNumber,
        bankAccountNameSnap: emp.bankAccountName,
        leaveBalanceSnap: emp.leaveBalance,
        joinDateSnap: emp.joinDate,
        workLocationSnap: emp.location?.name ?? null,
        ...draft,
        otherIncomeSnap: draft.otherIncomeSnap as unknown as Prisma.InputJsonValue,
        otherDeductionSnap: draft.otherDeductionSnap as unknown as Prisma.InputJsonValue,
        ...totals,
      }
    })
    const newRows = rows.filter(r => !existingByEmployeeId.has(r.employeeId))
    const refreshRows = rows.filter(r => existingByEmployeeId.has(r.employeeId))
    if (newRows.length) await db.payslipEntry.createMany({ data: newRows })
    if (refreshRows.length) {
      await db.$transaction(refreshRows.map(({ id: entryId, payrollPeriodId: _p, employeeId: _e, ...data }) =>
        db.payslipEntry.update({ where: { id: entryId }, data }),
      ))
    }
    if (installmentLinks.length) {
      await db.$transaction(installmentLinks.map(l =>
        db.loanInstallment.update({ where: { id: l.installmentId }, data: { payslipEntryId: l.payslipEntryId } }),
      ))
    }
    const updated = await db.payrollPeriod.findUnique({ where: { id }, include: { entries: { orderBy: { fullNameSnap: 'asc' } } } })
    return NextResponse.json(updated)
  }

  // Pay date is only the label printed on payslips ("Pay Date: …"), so HR/Finance may
  // correct it at any status. Body: { payDate: 'YYYY-MM-DD' } (stored at UTC midnight,
  // like the create route), or null to fall back to the default 25th.
  if (body.action === 'set-pay-date') {
    const raw = body.payDate
    if (raw !== null && (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || isNaN(new Date(raw).getTime()))) {
      return NextResponse.json({ error: 'Invalid pay date' }, { status: 400 })
    }
    const updated = await db.payrollPeriod.update({ where: { id }, data: { payDate: raw ? new Date(raw) : null } })
    return NextResponse.json(updated)
  }

  // Periods close themselves when payslips are emailed (see email-payslips + lib/hr/payroll-close).
  // Reopen lets HR/Owner fix figures afterwards; it re-locks on the next send.
  if (body.action === 'reopen') {
    if (!roleMatches(role, REOPEN_ROLES)) return NextResponse.json({ error: 'Only HR or an Owner can reopen a closed period' }, { status: 403 })
    if (!isPeriodClosed(period.status)) return NextResponse.json({ error: 'This period is already open' }, { status: 409 })
    await reopenPayrollPeriod(db, id)
    return NextResponse.json(await db.payrollPeriod.findUnique({ where: { id } }))
  }

  return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
}
