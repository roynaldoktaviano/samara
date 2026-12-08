import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { sendPushToUsers } from '@/lib/push'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { LEAVE_TYPE_LABEL, leaveKind, parseLeaveType, usesLeaveBalance, approveLeaveRequest, type LeaveType, countLeaveDays, loadLeaveHolidayDates, resolveLeaveRouting, leaveRoutingFlags, notifyLeaveSubmitted, sanitizeFreelanceRecommendations, sanitizeLeaveAttachments } from '@/lib/leave-request'

const ALLOWED = ['OWNER', 'HR']

// Edit a request while nobody has approved it yet (PENDING / legacy PENDING_HR_APPROVAL) —
// by HR, or by the employee it belongs to. Same body + validation as create (type, dates,
// reason, sick letter, freelance). The edit is a re-submit: routing is re-resolved, any
// supervisor decision on the old version (a non-final reject, or a legacy stage-1 approve)
// is cleared, and everyone who approves is told it changed. The employee's own edit
// notifies the approvers; HR's edit notifies the employee instead.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const isHr = roleMatches(hrAccessRole(session.user), ALLOWED)

  const current = await db.leaveRequest.findUnique({
    where: { id },
    select: {
      status: true, type: true, attachments: true,
      employee: { select: { id: true, fullName: true, leaveBalance: true, userId: true, locationId: true, managerId: true, manager: { select: { userId: true } }, location: { select: { name: true } } } },
    },
  })
  if (!current) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const isOwner = !!current.employee.userId && current.employee.userId === session.user.id
  if (!isHr && !isOwner) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (current.status !== 'PENDING' && current.status !== 'PENDING_HR_APPROVAL') {
    return NextResponse.json({ error: 'This request has already been decided and can no longer be edited' }, { status: 409 })
  }

  const body = await req.json() as { type?: string; startDate?: string; endDate?: string; reason?: string; needsFreelance?: boolean; freelanceRecommendations?: unknown; attachments?: unknown }
  const type = parseLeaveType(body.type)
  if (!body.startDate || !body.endDate) return NextResponse.json({ error: 'Please select a start and end date' }, { status: 400 })
  const start = new Date(body.startDate)
  const end = new Date(body.endDate)
  if (end < start) return NextResponse.json({ error: 'End date cannot be before the start date' }, { status: 400 })

  const employee = current.employee
  const yachts = await db.yacht.findMany({ select: { id: true, name: true } })
  const routing = await resolveLeaveRouting(db, employee, yachts)
  const holidayDates = await loadLeaveHolidayDates(db, start, end, employee.locationId, !!routing.yachtId)
  const days = countLeaveDays(start, end, !!routing.yachtId, holidayDates)
  if (usesLeaveBalance(type) && employee.leaveBalance != null && days > employee.leaveBalance) {
    const who = isOwner ? 'You only have' : `${employee.fullName} only has`
    return NextResponse.json({ error: `${who} ${employee.leaveBalance} day${employee.leaveBalance !== 1 ? 's' : ''} of leave remaining` }, { status: 400 })
  }
  // Sick letter: the form sends the full list (it loads the existing files first); a body
  // without `attachments` keeps what's stored.
  const attachments = type !== 'SICK' ? [] : Array.isArray(body.attachments) ? sanitizeLeaveAttachments(body.attachments) : current.attachments
  const needsFreelance = type !== 'WFH' && !!body.needsFreelance

  const res = await db.leaveRequest.updateMany({
    where: { id, status: { in: ['PENDING', 'PENDING_HR_APPROVAL'] } },
    data: {
      type, startDate: start, endDate: end, days,
      reason: body.reason?.trim() || null,
      attachments,
      needsFreelance,
      freelanceRecommendations: (needsFreelance ? sanitizeFreelanceRecommendations(body.freelanceRecommendations) : []) as unknown as Prisma.InputJsonValue,
      ...leaveRoutingFlags(routing),
      status: 'PENDING',
      captainApprovedById: null, captainApprovedAt: null, captainDecisionNote: null, captainRejected: false,
      crewApprovedById: null, crewApprovedAt: null, crewDecisionNote: null, crewRejected: false,
      managerApprovedById: null, managerApprovedAt: null, managerDecisionNote: null, managerRejected: false,
    },
  })
  if (res.count === 0) return NextResponse.json({ error: 'This request was just decided — refresh and try again' }, { status: 409 })

  if (isOwner) {
    await notifyLeaveSubmitted(db, routing, { employeeName: employee.fullName, type, days, startDate: start, endDate: end, edited: true })
  } else if (employee.userId) {
    const title = `${LEAVE_TYPE_LABEL[type]} request updated by HR`
    const msg = `HR changed your request to ${days} day${days !== 1 ? 's' : ''} ${leaveKind(type)} (${start.toISOString().slice(0, 10)} to ${end.toISOString().slice(0, 10)}).`
    await db.notification.create({ data: { userId: employee.userId, type: 'LEAVE_DECIDED', title, body: msg } }).catch(() => {})
    sendPushToUsers(db, [employee.userId], { title, body: msg }).catch(() => {})
  }

  emitTenantEvent(session.user.tenantId, 'hr-leave-requests')
  emitTenantEvent(session.user.tenantId, 'my-approvals')
  return NextResponse.json({ ok: true })
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { action, decisionNote, type: rawNewType } = await req.json() as { action?: 'approve' | 'reject' | 'convert'; decisionNote?: string; type?: string }

  // HR re-classifies a still-undecided request (e.g. a "leave" whose reason is really
  // WFH). Nothing has touched leaveBalance or Attendance Recap yet while it's pending —
  // both only happen on final approve — so flipping the type is all that's needed; the
  // day count doesn't depend on type (countLeaveDays). Freelance fields are LEAVE-only,
  // same as on create.
  if (action === 'convert') {
    if (rawNewType !== 'LEAVE' && rawNewType !== 'WFH' && rawNewType !== 'SICK') return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
    const newType: LeaveType = parseLeaveType(rawNewType)
    const current = await db.leaveRequest.findUnique({ where: { id }, select: { status: true, type: true, employee: { select: { userId: true } } } })
    if (!current) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (current.status !== 'PENDING' && current.status !== 'PENDING_HR_APPROVAL') {
      return NextResponse.json({ error: 'Only pending requests can be converted' }, { status: 409 })
    }
    if (current.type === newType) return NextResponse.json({ ok: true })
    await db.leaveRequest.update({
      where: { id },
      data: { type: newType, ...(newType === 'WFH' ? { needsFreelance: false, freelanceRecommendations: [] } : {}) },
    })
    if (current.employee.userId) {
      const title = `${LEAVE_TYPE_LABEL[current.type]} request changed to ${LEAVE_TYPE_LABEL[newType]}`
      const body = usesLeaveBalance(newType)
        ? `HR changed your ${leaveKind(current.type)} request to annual leave — it will use your leave balance once approved.`
        : `HR changed your ${leaveKind(current.type)} request to ${newType === 'WFH' ? 'Work From Home' : 'sick leave'} — it will not use your leave balance.`
      await db.notification.create({ data: { userId: current.employee.userId, type: 'LEAVE_DECIDED', title, body } }).catch(() => {})
      sendPushToUsers(db, [current.employee.userId], { title, body }).catch(() => {})
    }
    emitTenantEvent(session.user.tenantId, 'hr-leave-requests')
    return NextResponse.json({ ok: true })
  }

  if (action !== 'approve' && action !== 'reject') return NextResponse.json({ error: 'Invalid action' }, { status: 400 })

  // Parallel approval (see src/lib/leave-request.ts): HR can decide at any point while the
  // request is pending — no waiting on the Captain/CD/manager, and HR's decision overrides
  // a supervisor's reject. Approve → APPROVED + balance + Attendance (approveLeaveRequest).
  const existing = await db.leaveRequest.findUnique({
    where: { id },
    omit: { attachments: true },
    include: { employee: { select: { userId: true } } },
  })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (existing.status !== 'PENDING' && existing.status !== 'PENDING_HR_APPROVAL') {
    return NextResponse.json({ error: 'This request has already been decided' }, { status: 409 })
  }
  const note = decisionNote?.trim() || null

  if (action === 'approve') {
    const ok = await approveLeaveRequest(db, { id, approverUserId: session.user.id, note, approvedByLabel: 'HR', byHr: true })
    if (!ok) return NextResponse.json({ error: 'This request was already decided — refresh and try again' }, { status: 409 })
  } else {
    const res = await db.leaveRequest.updateMany({
      where: { id, status: { in: ['PENDING', 'PENDING_HR_APPROVAL'] } },
      data: { status: 'REJECTED', decidedById: session.user.id, decidedAt: new Date(), decisionNote: note },
    })
    if (res.count === 0) return NextResponse.json({ error: 'This request was already decided — refresh and try again' }, { status: 409 })
    if (existing.employee.userId) {
      const title = `${LEAVE_TYPE_LABEL[existing.type]} request rejected`
      const body = `Your ${leaveKind(existing.type)} request (${existing.days} day${existing.days !== 1 ? 's' : ''}) was rejected by HR.`
      await db.notification.create({ data: { userId: existing.employee.userId, type: 'LEAVE_DECIDED', title, body } }).catch(() => {})
      sendPushToUsers(db, [existing.employee.userId], { title, body }).catch(() => {})
    }
  }

  const updated = await db.leaveRequest.findUnique({
    where: { id },
    omit: { attachments: true },
    include: {
      employee: { select: { id: true, fullName: true, employeeNumber: true, leaveBalance: true } },
      requestedBy: { select: { id: true, name: true } },
      decidedBy: { select: { id: true, name: true } },
    },
  })

  emitTenantEvent(session.user.tenantId, 'hr-leave-requests')
  emitTenantEvent(session.user.tenantId, 'my-approvals')

  return NextResponse.json(updated)
}
