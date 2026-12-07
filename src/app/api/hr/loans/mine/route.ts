import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { sendPushToUsers } from '@/lib/push'
import { resolveLoanStakeholderUserIds } from '@/lib/loan-notify'
import { isValidLoanTerm, LOAN_TERM_ERROR } from '@/lib/loan-rules'

// Self-service loan requests: any logged-in user files/views loan requests for their own
// Employee record only (resolved via Employee.userId), mirroring
// src/app/api/hr/overtime/mine/route.ts. The HR/Finance queue (approvals, installments)
// stays in src/app/api/hr/loans/route.ts.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const employee = await db.employee.findUnique({
    where: { userId: session.user.id },
    select: { id: true, fullName: true },
  })
  if (!employee) return NextResponse.json({ linked: false, employee: null, loans: [] })

  const loans = await db.loanRequest.findMany({
    where: { employeeId: employee.id },
    orderBy: { requestedAt: 'desc' },
    select: {
      id: true, amount: true, termMonths: true, reason: true, status: true, requestedAt: true,
      approvedAmount: true, approvedTermMonths: true,
      hrNote: true, financeNote: true, specialNote: true,
      installments: { select: { amount: true, status: true } },
    },
  })

  return NextResponse.json({
    linked: true,
    employee,
    loans: loans.map(({ installments, ...l }) => ({
      ...l,
      outstanding: installments.filter(i => i.status === 'PENDING').reduce((s, i) => s + i.amount, 0),
    })),
  })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { amount, termMonths, reason } = await req.json() as { amount?: unknown; termMonths?: unknown; reason?: unknown }

  const employee = await db.employee.findUnique({
    where: { userId: session.user.id },
    select: { id: true, fullName: true },
  })
  if (!employee) return NextResponse.json({ error: "Your account isn't linked to an HR employee profile yet. Ask an Admin to link it under Team." }, { status: 400 })

  const principal = Number(amount)
  const term = Number(termMonths)
  const why = typeof reason === 'string' ? reason.trim() : ''
  if (!Number.isFinite(principal) || principal <= 0) return NextResponse.json({ error: 'Loan amount must be greater than 0' }, { status: 400 })
  if (!isValidLoanTerm(term)) return NextResponse.json({ error: LOAN_TERM_ERROR }, { status: 400 })
  if (!why) return NextResponse.json({ error: 'Please give a reason for the loan' }, { status: 400 })

  // Same starting stage as an HR-filed request (src/app/api/hr/loans/route.ts): every
  // loan starts at HR, then Finance, then the final (Special) approval.
  const loan = await db.loanRequest.create({
    data: {
      id: crypto.randomUUID(),
      employeeId: employee.id,
      amount: principal,
      termMonths: term,
      reason: why,
      status: 'PENDING_HR',
      requestedById: session.user.id,
    },
  })

  const stakeholderIds = await resolveLoanStakeholderUserIds(db, session.user.id)
  if (stakeholderIds.length) {
    const title = 'New loan request submitted'
    const body = `${employee.fullName} requested a loan of Rp ${new Intl.NumberFormat('id-ID').format(principal)} over ${term} month${term !== 1 ? 's' : ''}.`
    await db.notification.createMany({ data: stakeholderIds.map(id => ({ userId: id, type: 'LOAN_SUBMITTED', title, body })) }).catch(() => {})
    sendPushToUsers(db, stakeholderIds, { title, body }).catch(() => {})
  }

  return NextResponse.json(loan, { status: 201 })
}
