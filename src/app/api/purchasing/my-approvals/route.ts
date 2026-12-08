import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { matchEmployeesToYachts } from '@/lib/payroll'
import { resolveYachtCrewApprovers, resolveCrewLeaveApprover, supervisorStageFor } from '@/lib/leave-request'
import { RECRUITMENT_REQUEST_INCLUDE } from '@/lib/hr/recruitment'
import { REPLY_SELECT } from '@/lib/purchasing/prReplies'

// Three independent things a logged-in user might be waiting to act on — despite the
// purchasing/ path (this page/endpoint predates HR's crew-approval addition and is the
// one generic "My Approvals" aggregator in the app, so the new item was added here
// rather than opening a second aggregator surface):
//  - PR intake approvals: resolved via Employee.userId → PurchaseRequest.approverEmployeeId
//    (a PR's manager can hold any Role).
//  - Quotation/supplier-selection approvals: resolved via PurchaseRequestItem.quotationApproverId,
//    set directly to a User.id by resolveQuotationApproverId at submission time.
//  - Crew leave requests: resolved via User.role BOAT_CAPTAIN / CRUISE_DIRECTOR (parallel,
//    either can decide) + assignedYachtId matching the requester's yacht
//    (Employee.location.name === Yacht.name) — see src/lib/leave-request.ts's supervisorStageFor.
//  - Recruitment requests: resolved via RecruitmentRequestApproval.approverId (the approver
//    chain set in HR › Recruitment › Approvers), still undecided while AWAITING_APPROVAL.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const employee = await db.employee.findUnique({ where: { userId: session.user.id }, select: { id: true } })
  const user = await db.user.findUnique({ where: { id: session.user.id }, select: { role: true, assignedYachtId: true } })

  // Business trips waiting on this user as the resolved manager (Employee.managerId of
  // the requester → this user's Employee.id) — any role can be a manager, so this is
  // identity-based like the PR approval check above, not role-gated.
  const businessTripApprovals = employee
    ? await db.businessTrip.findMany({
        where: { status: 'PENDING', requiresManagerApproval: true, employee: { managerId: employee.id } },
        orderBy: { requestedAt: 'asc' },
        include: { employee: { select: { id: true, fullName: true, employeeNumber: true } } },
      })
    : []

  const [prRequests, quotationItems] = await Promise.all([
    employee
      ? db.purchaseRequest.findMany({
          where: { approverEmployeeId: employee.id, status: 'PENDING_APPROVAL' },
          orderBy: [{ isUrgent: 'desc' }, { createdAt: 'asc' }],
          include: {
            items: { select: { id: true, quantity: true, estimatedCost: true } },
            deliveryLocation: { select: { id: true, name: true } },
            requestedByEmployee: { select: { id: true, fullName: true, employeeNumber: true, department: true } },
            requestedBy: { select: { id: true, name: true } },
          },
        })
      : Promise.resolve([]),
    db.purchaseRequestItem.findMany({
      where: { quotationApproverId: session.user.id, quotationSubmittedAt: { not: null }, quotationApprovedAt: null, quotationRejectedAt: null },
      orderBy: { quotationSubmittedAt: 'asc' },
      include: {
        request: { select: { id: true, prNumber: true } },
        quotationSubmittedBy: { select: { name: true } },
        quotations: { orderBy: { price: 'asc' } },
      },
    }),
  ])

  // Crew leave requests this user (the yacht's Captain or Cruise Director) can still
  // decide — parallel approval, so both see it at once until one of them or HR decides
  // (see supervisorStageFor). Only for their own assigned yacht.
  const crewLeaveRequests: Omit<Awaited<ReturnType<typeof db.leaveRequest.findMany>>[number], 'attachments'>[] = []
  if (user?.assignedYachtId && (user.role === 'CRUISE_DIRECTOR' || user.role === 'BOAT_CAPTAIN')) {
    const pending = await db.leaveRequest.findMany({
      where: { status: 'PENDING', requiresCrewApproval: true },
      orderBy: { requestedAt: 'asc' },
      omit: { attachments: true },
      include: {
        employee: { select: { id: true, fullName: true, employeeNumber: true, leaveBalance: true, location: { select: { name: true } } } },
        captainApprovedBy: { select: { id: true, name: true } },
      },
    })
    const yachts = await db.yacht.findMany({ select: { id: true, name: true } })
    const yachtIdByEmployeeId = matchEmployeesToYachts(
      pending.map(r => ({ id: r.employee.id, locationName: r.employee.location?.name ?? null })),
      yachts,
    )
    const mine = pending.filter(r => yachtIdByEmployeeId.get(r.employee.id) === user.assignedYachtId)
    if (mine.length) {
      const { captain, cd } = await resolveYachtCrewApprovers(db, user.assignedYachtId)
      const legacy = await resolveCrewLeaveApprover(db, user.assignedYachtId)
      for (const r of mine) {
        if (supervisorStageFor(r, session.user.id, { captainId: captain?.id, cdId: cd?.id, legacyCrewApproverId: legacy?.id })) crewLeaveRequests.push(r)
      }
    }
  }

  // Leave requests this user can still decide as the employee's manager (non-crew,
  // LeaveRequest.requiresManagerApproval) — parallel with HR, identity-based like business
  // trips above.
  const managerLeaveApprovals = employee
    ? await db.leaveRequest.findMany({
        where: { status: 'PENDING', requiresManagerApproval: true, managerApprovedAt: null, managerRejected: false, employee: { managerId: employee.id } },
        orderBy: { requestedAt: 'asc' },
        omit: { attachments: true },
        include: { employee: { select: { id: true, fullName: true, employeeNumber: true, leaveBalance: true } } },
      })
    : []

  const recruitmentApprovals = await db.recruitmentRequest.findMany({
    where: { status: 'AWAITING_APPROVAL', approvals: { some: { approverId: session.user.id, decision: null } } },
    orderBy: { createdAt: 'asc' },
    include: RECRUITMENT_REQUEST_INCLUDE,
  })

  // PRs this user rejected that the requester answered ([id]/replies) — the manager can reply
  // back or approve after all. Still-rejected ones only (approving moves them on).
  const rejectedWithReplies = employee
    ? await db.purchaseRequest.findMany({
        where: { approverEmployeeId: employee.id, status: 'REJECTED', approvedAt: null, replies: { some: { authorRole: 'REQUESTER' } } },
        orderBy: { updatedAt: 'desc' },
        take: 50,
        include: {
          items: { select: { id: true, quantity: true, estimatedCost: true } },
          deliveryLocation: { select: { id: true, name: true } },
          requestedByEmployee: { select: { id: true, fullName: true, employeeNumber: true, department: true } },
          requestedBy: { select: { id: true, name: true } },
          replies: { orderBy: { createdAt: 'asc' }, select: REPLY_SELECT },
        },
      })
    : []

  return NextResponse.json({
    prRejectedReplies: rejectedWithReplies
      .map(r => ({
        ...r,
        itemCount: r.items.length,
        totalBudget: r.items.reduce((s, i) => s + i.quantity * i.estimatedCost, 0),
        requestedByEmployee: r.requestedByEmployee ?? (r.requestedBy ? { id: r.requestedBy.id, fullName: r.requestedBy.name ?? 'Unknown', employeeNumber: '', department: null } : null),
        // The requester spoke last → it's the manager's turn.
        awaitingYou: r.replies[r.replies.length - 1]?.authorRole === 'REQUESTER',
        requestedBy: undefined,
        items: undefined,
      }))
      .sort((a, b) => Number(b.awaitingYou) - Number(a.awaitingYou)),
    prApprovals: prRequests.map(r => ({
      ...r,
      itemCount: r.items.length,
      totalBudget: r.items.reduce((s, i) => s + i.quantity * i.estimatedCost, 0),
      // requestedByEmployee is null for internal Purchasing/Admin self-requests where
      // nobody was picked in the "Requested By" dropdown — fall back to the ERP login
      // that submitted it so the approver never sees a blank requester.
      requestedByEmployee: r.requestedByEmployee ?? (r.requestedBy ? { id: r.requestedBy.id, fullName: r.requestedBy.name ?? 'Unknown', employeeNumber: '', department: null } : null),
      requestedBy: undefined,
      items: undefined,
    })),
    quotationApprovals: quotationItems,
    crewLeaveApprovals: crewLeaveRequests,
    managerLeaveApprovals,
    businessTripApprovals,
    recruitmentApprovals,
  })
}
