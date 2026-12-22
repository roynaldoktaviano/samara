import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { requirePayrollUnlock } from '@/lib/payroll-unlock'
import { computeTotals, OtherIncomeItem } from '@/lib/payroll'
import { loadPayslipDetail } from '@/lib/hr/payslip-detail'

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
  const detail = await loadPayslipDetail(db, entryId)
  if (!detail) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(detail)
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
