import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { requirePayrollUnlock } from '@/lib/payroll-unlock'
import { computeTotals, countWeekdaysInRange, OtherIncomeItem, payrollPeriodRange } from '@/lib/payroll'
import { getVesselLocationIds } from '@/lib/hr/vessel-locations'

const ALLOWED = ['OWNER', 'HR', 'FINANCE']

// Every earning/deduction figure a PATCH may override — kept in one place so the route
// and the total-recompute step agree on exactly what's editable. otherIncomeSnap is
// handled separately below since it's an array, not a plain number.
const EDITABLE_FIELDS = [
  'basicSalary', 'functionAllowance', 'mealAllowance', 'uangLayar', 'commission', 'thr',
  'bpjsJkkCompany', 'bpjsJkmCompany', 'bpjsJhtCompany', 'bpjsJpCompany', 'bpjsKesehatanCompany',
  'bpjsJhtEmployee', 'bpjsJpEmployee', 'bpjsKesehatanEmployee', 'pph21', 'loanDeduction',
] as const

export async function GET(_: NextRequest, { params }: { params: Promise<{ entryId: string }> }) {
  const { entryId } = await params
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const locked = await requirePayrollUnlock(session)
  if (locked) return locked
  const db = await getDb(session)
  const entry = await db.payslipEntry.findUnique({
    where: { id: entryId },
    include: {
      payrollPeriod: {
        include: {
          submittedBy: { select: { name: true } },
          createdBy: { select: { name: true } },
        },
      },
      employee: { select: { id: true, fullName: true, locationId: true, uangMakan: true } },
    },
  })
  if (!entry) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Attendance & Leave Summary for the payslip — same window and working-day baseline
  // the payroll generator uses for Meal Allowance (see periods/[id]/route.ts): Mon–Fri in
  // the 20th–19th window, minus weekday national holidays applicable to the employee's
  // work location (none for vessel crew). WFO = baseline − every non-HADIR weekday record.
  const { start, end } = payrollPeriodRange(entry.payrollPeriod.year, entry.payrollPeriod.month)
  const [records, holidays, vesselLocationIds] = await Promise.all([
    db.attendanceRecord.findMany({
      where: { employeeId: entry.employeeId, status: { not: 'HADIR' }, date: { gte: start, lte: end } },
      select: { date: true, status: true },
    }),
    db.nationalHoliday.findMany({ where: { date: { gte: start, lte: end } }, select: { date: true, excludedLocationIds: true } }),
    getVesselLocationIds(db),
  ])
  const isWeekday = (d: Date) => { const dow = d.getDay(); return dow !== 0 && dow !== 6 }
  const locKey = entry.employee.locationId ?? ''
  const holidayDays = vesselLocationIds.has(locKey)
    ? 0
    : holidays.filter(h => isWeekday(h.date) && !h.excludedLocationIds.includes(locKey)).length
  const workingDays = countWeekdaysInRange(start, end) - holidayDays
  const weekdayRecords = records.filter(r => isWeekday(r.date))
  const countOf = (status: string) => weekdayRecords.filter(r => r.status === status).length
  const attendanceSummary = {
    workingDays,
    wfo: Math.max(0, workingDays - weekdayRecords.length),
    wfh: countOf('WFH'),
    annualLeave: countOf('CUTI'),
    sickLeave: countOf('SAKIT'),
  }

  const { submittedBy, createdBy, ...period } = entry.payrollPeriod
  return NextResponse.json({
    ...entry,
    payrollPeriod: period,
    attendanceSummary,
    mealRate: entry.employee.uangMakan ?? 0,
    preparedByName: submittedBy?.name ?? createdBy?.name ?? null,
  })
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ entryId: string }> }) {
  const { entryId } = await params
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const locked = await requirePayrollUnlock(session)
  if (locked) return locked
  const db = await getDb(session)

  const entry = await db.payslipEntry.findUnique({ where: { id: entryId }, include: { payrollPeriod: { select: { status: true } } } })
  if (!entry) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (entry.payrollPeriod.status !== 'OPEN') return NextResponse.json({ error: 'This payroll period is no longer open for editing' }, { status: 409 })

  const body = await req.json() as Record<string, unknown>
  const data: Record<string, number> = {}
  for (const field of EDITABLE_FIELDS) {
    if (body[field] !== undefined) {
      const num = Number(body[field])
      if (Number.isFinite(num)) data[field] = num
    }
  }

  let otherIncomeSnap: OtherIncomeItem[] | undefined
  let otherIncomeTotal: number | undefined
  if (Array.isArray(body.otherIncomeSnap)) {
    otherIncomeSnap = (body.otherIncomeSnap as OtherIncomeItem[]).map(i => ({
      id: String(i.id ?? crypto.randomUUID()),
      name: String(i.name ?? '').trim(),
      description: String(i.description ?? '').trim(),
      amount: Number(i.amount) || 0,
    }))
    otherIncomeTotal = otherIncomeSnap.reduce((s, i) => s + i.amount, 0)
  }

  if (Object.keys(data).length === 0 && otherIncomeSnap === undefined) {
    return NextResponse.json({ error: 'No editable fields provided' }, { status: 400 })
  }

  const merged = { ...entry, ...data, ...(otherIncomeTotal !== undefined && { otherIncomeTotal }) }
  const totals = computeTotals(merged)

  const updated = await db.payslipEntry.update({
    where: { id: entryId },
    data: {
      ...data,
      ...(otherIncomeSnap !== undefined && { otherIncomeSnap: otherIncomeSnap as unknown as Prisma.InputJsonValue, otherIncomeTotal }),
      ...totals,
      isManuallyEdited: true,
    },
  })
  return NextResponse.json(updated)
}

export async function DELETE(_: NextRequest, { params }: { params: Promise<{ entryId: string }> }) {
  const { entryId } = await params
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const locked = await requirePayrollUnlock(session)
  if (locked) return locked
  const db = await getDb(session)

  const entry = await db.payslipEntry.findUnique({ where: { id: entryId }, include: { payrollPeriod: { select: { status: true } } } })
  if (!entry) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (entry.payrollPeriod.status !== 'OPEN') return NextResponse.json({ error: 'This payroll period is no longer open for editing' }, { status: 409 })

  await db.payslipEntry.delete({ where: { id: entryId } })
  return NextResponse.json({ ok: true })
}
