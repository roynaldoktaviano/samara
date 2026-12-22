// Payroll periods are just Open → Closed (user's call, 2026-12-22; the Submit → Head of
// Finance approval → Mark Paid flow was dropped). "Closed" means the payslips have been
// emailed: the period closes itself on the first successful send and its figures lock.
//
// Stored as the existing PayrollPeriodStatus.PAID value (paidAt / paidById = closed at / by)
// so no enum migration was needed on the tenant DBs. Anything that isn't OPEN shows as Closed.
import type { PrismaClient } from '@prisma/client'

export const isPeriodClosed = (status: string) => status !== 'OPEN'

/** Open → Closed. Loan installments pulled into this period's payslips count as repaid. */
export async function closePayrollPeriod(db: PrismaClient, periodId: string, userId: string) {
  const now = new Date()
  const { count } = await db.payrollPeriod.updateMany({
    where: { id: periodId, status: 'OPEN' },
    data: { status: 'PAID', paidById: userId, paidAt: now },
  })
  if (!count) return false
  const entries = await db.payslipEntry.findMany({ where: { payrollPeriodId: periodId }, select: { id: true, loanDeduction: true } })
  const linked = await db.loanInstallment.findMany({ where: { payslipEntryId: { in: entries.map(e => e.id) }, status: 'PENDING' } })
  if (linked.length) {
    const deduction = new Map(entries.map(e => [e.id, e.loanDeduction]))
    await db.$transaction(linked.map(inst => db.loanInstallment.update({
      where: { id: inst.id },
      data: { status: 'PAID', paidAt: now, paidAmount: deduction.get(inst.payslipEntryId!) ?? inst.amount },
    })))
  }
  return true
}

/** Closed → Open, so HR can correct figures. The loan installments go back to unpaid (still linked). */
export async function reopenPayrollPeriod(db: PrismaClient, periodId: string) {
  const { count } = await db.payrollPeriod.updateMany({
    where: { id: periodId, status: { not: 'OPEN' } },
    data: {
      status: 'OPEN', paidById: null, paidAt: null,
      submittedById: null, submittedAt: null, approvedById: null, approvedAt: null, approvalNote: null,
      rejectedById: null, rejectedAt: null, rejectionNote: null,
    },
  })
  if (!count) return false
  const entryIds = (await db.payslipEntry.findMany({ where: { payrollPeriodId: periodId }, select: { id: true } })).map(e => e.id)
  if (entryIds.length) {
    await db.loanInstallment.updateMany({
      where: { payslipEntryId: { in: entryIds }, status: 'PAID' },
      data: { status: 'PENDING', paidAt: null, paidAmount: null },
    })
  }
  return true
}
