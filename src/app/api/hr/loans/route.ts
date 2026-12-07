import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { sendPushToUsers } from '@/lib/push'
import { resolveLoanStakeholderUserIds } from '@/lib/loan-notify'
import { isValidLoanTerm, LOAN_TERM_ERROR } from '@/lib/loan-rules'

const ALLOWED = ['OWNER', 'HR', 'FINANCE']

export async function GET() {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const [loans, openPeriod] = await Promise.all([
    db.loanRequest.findMany({
      orderBy: { requestedAt: 'desc' },
      include: {
        employee: { select: { id: true, fullName: true, employeeNumber: true } },
        requestedBy: { select: { id: true, name: true } },
        installments: { select: { amount: true, status: true, dueYear: true, dueMonth: true } },
      },
    }),
    // "Due this payroll run" uses the earliest OPEN period — the one Generate Entries
    // would actually pull installments into next.
    db.payrollPeriod.findFirst({ where: { status: 'OPEN' }, orderBy: [{ year: 'asc' }, { month: 'asc' }], select: { year: true, month: true } }),
  ])

  const totalOutstanding = loans.reduce((sum, l) => sum + l.installments.filter(i => i.status === 'PENDING').reduce((s, i) => s + i.amount, 0), 0)
  const pendingRequestsCount = loans.filter(l => l.status !== 'APPROVED' && l.status !== 'REJECTED').length
  const dueThisPayrollRun = openPeriod
    ? loans.reduce((sum, l) => sum + l.installments
        .filter(i => i.status === 'PENDING' && i.dueYear === openPeriod.year && i.dueMonth === openPeriod.month)
        .reduce((s, i) => s + i.amount, 0), 0)
    : 0

  return NextResponse.json({
    loans: loans.map(({ installments: _installments, ...l }) => l),
    stats: { totalOutstanding, pendingRequestsCount, dueThisPayrollRun },
  })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { employeeId, amount, termMonths, reason } = await req.json()
  if (!employeeId) return NextResponse.json({ error: 'Please select an employee' }, { status: 400 })
  const principal = Number(amount)
  const term = Number(termMonths)
  if (!Number.isFinite(principal) || principal <= 0) return NextResponse.json({ error: 'Amount must be greater than 0' }, { status: 400 })
  if (!isValidLoanTerm(term)) return NextResponse.json({ error: LOAN_TERM_ERROR }, { status: 400 })
  const why = typeof reason === 'string' ? reason.trim() : ''
  if (!why) return NextResponse.json({ error: 'Please give a reason for the loan' }, { status: 400 })

  const employee = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, fullName: true } })
  if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 })

  // No Supervisor stage — every loan request starts at HR regardless of the employee's
  // manager (dropped per the user; see LoanRequestStatus in schema.prisma).
  const loan = await db.loanRequest.create({
    data: {
      id: crypto.randomUUID(),
      employeeId,
      amount: principal,
      termMonths: term,
      reason: why,
      status: 'PENDING_HR',
      requestedById: session.user.id,
    },
    include: { employee: { select: { id: true, fullName: true, employeeNumber: true } } },
  })

  // Fanned out immediately to Finance, HR, and whoever holds the General Manager /
  // Creative Director job title (see resolveLoanStakeholderUserIds) — everyone hears
  // about a new request right away, not just whoever's turn it is to decide.
  const stakeholderIds = await resolveLoanStakeholderUserIds(db, session.user.id)
  if (stakeholderIds.length) {
    const title = 'New loan request submitted'
    const body = `${employee.fullName} requested a loan of Rp ${new Intl.NumberFormat('id-ID').format(principal)} over ${term} month${term !== 1 ? 's' : ''}.`
    await db.notification.createMany({ data: stakeholderIds.map(id => ({ userId: id, type: 'LOAN_SUBMITTED', title, body })) }).catch(() => {})
    sendPushToUsers(db, stakeholderIds, { title, body }).catch(() => {})
  }

  return NextResponse.json(loan, { status: 201 })
}
