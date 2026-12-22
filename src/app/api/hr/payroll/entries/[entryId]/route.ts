import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { requirePayrollUnlock } from '@/lib/payroll-unlock'
import { computeTotals, countAttendanceDays, OtherIncomeItem, payrollWindowDays, ymdUTC } from '@/lib/payroll'
import { getVesselLocationIds } from '@/lib/hr/vessel-locations'

const ALLOWED = ['OWNER', 'HR', 'FINANCE']

// Every earning/deduction figure a PATCH may override — kept in one place so the route
// and the total-recompute step agree on exactly what's editable. otherIncomeSnap/otherDeductionSnap are
// handled separately below since they're arrays, not plain numbers.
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
      employee: { select: { id: true, fullName: true, locationId: true, uangMakan: true, joinDate: true } },
    },
  })
  if (!entry) return NextResponse.json({ error: 'Not found' }, { status: 404 })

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

  // Other Income / Other Deductions: free-form { id, name, description, amount } rows.
  const parseItems = (raw: unknown): OtherIncomeItem[] | undefined => Array.isArray(raw)
    ? (raw as OtherIncomeItem[]).map(i => ({
        id: String(i.id ?? crypto.randomUUID()),
        name: String(i.name ?? '').trim(),
        description: String(i.description ?? '').trim(),
        amount: Number(i.amount) || 0,
      })).filter(i => i.name)
    : undefined
  const sum = (items: OtherIncomeItem[]) => items.reduce((s, i) => s + i.amount, 0)
  const otherIncomeSnap = parseItems(body.otherIncomeSnap)
  const otherIncomeTotal = otherIncomeSnap && sum(otherIncomeSnap)
  const otherDeductionSnap = parseItems(body.otherDeductionSnap)
  const otherDeductionTotal = otherDeductionSnap && sum(otherDeductionSnap)

  if (Object.keys(data).length === 0 && otherIncomeSnap === undefined && otherDeductionSnap === undefined) {
    return NextResponse.json({ error: 'No editable fields provided' }, { status: 400 })
  }

  const merged = {
    ...entry, ...data,
    ...(otherIncomeTotal !== undefined && { otherIncomeTotal }),
    ...(otherDeductionTotal !== undefined && { otherDeductionTotal }),
  }
  const totals = computeTotals(merged)

  const updated = await db.payslipEntry.update({
    where: { id: entryId },
    data: {
      ...data,
      ...(otherIncomeSnap !== undefined && { otherIncomeSnap: otherIncomeSnap as unknown as Prisma.InputJsonValue, otherIncomeTotal }),
      ...(otherDeductionSnap !== undefined && { otherDeductionSnap: otherDeductionSnap as unknown as Prisma.InputJsonValue, otherDeductionTotal }),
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
