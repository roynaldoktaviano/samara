import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { matchEmployeesToYachts } from '@/lib/payroll'

// "My Team — Approved Leave": APPROVED leave / sick leave / WFH of the caller's direct
// reports only, so supervisors know (and remember) who is off. Same supervisor rule as
// the approval routing (resolveLeaveRouting in src/lib/leave-request.ts):
//   - shore staff: employees whose Employee.manager is the caller's Employee record
//     (includes notify-only managers like Marc, and a Cruise Director's own leave → Marc)
//   - crew: a BOAT_CAPTAIN / CRUISE_DIRECTOR sees the crew of their assigned yacht
//     (User.assignedYachtId ↔ Employee Work Location = yacht name), never themselves.
// ?past=1 also returns leave that ended in the last 90 days; default = ongoing + upcoming.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const userId = session.user.id
  const includePast = req.nextUrl.searchParams.get('past') === '1'

  const [me, user] = await Promise.all([
    db.employee.findUnique({ where: { userId }, select: { id: true } }),
    db.user.findUnique({ where: { id: userId }, select: { role: true, assignedYachtId: true } }),
  ])

  const or: Prisma.EmployeeWhereInput[] = []
  if (me) or.push({ managerId: me.id })

  let crewEmployeeIds: string[] = []
  const isOnboardSupervisor = user?.assignedYachtId && (user.role === 'BOAT_CAPTAIN' || user.role === 'CRUISE_DIRECTOR')
  if (isOnboardSupervisor) {
    const yacht = await db.yacht.findUnique({ where: { id: user.assignedYachtId! }, select: { id: true, name: true } })
    if (yacht) {
      const yachtKey = yacht.name.trim().toLowerCase()
      const locationIds = (await db.employeeWorkLocation.findMany({ select: { id: true, name: true } }))
        .filter(l => l.name?.trim().toLowerCase() === yachtKey).map(l => l.id)
      const located = locationIds.length ? await db.employee.findMany({
        where: { locationId: { in: locationIds } },
        select: { id: true, userId: true, location: { select: { name: true } } },
      }) : []
      const match = matchEmployeesToYachts(located.map(e => ({ id: e.id, locationName: e.location?.name ?? null })), [yacht])
      crewEmployeeIds = located.filter(e => match.has(e.id) && e.userId !== userId).map(e => e.id)
      // A Captain doesn't supervise the Cruise Director (the CD's leave goes to Marc).
      if (user!.role === 'BOAT_CAPTAIN' && crewEmployeeIds.length) {
        const cdUserIds = (await db.user.findMany({ where: { role: 'CRUISE_DIRECTOR' as never, assignedYachtId: yacht.id }, select: { id: true } })).map(u => u.id)
        const cdEmpIds = new Set(located.filter(e => e.userId && cdUserIds.includes(e.userId)).map(e => e.id))
        crewEmployeeIds = crewEmployeeIds.filter(id => !cdEmpIds.has(id))
      }
      if (crewEmployeeIds.length) or.push({ id: { in: crewEmployeeIds } })
    }
  }

  if (!or.length) return NextResponse.json({ hasTeam: false, requests: [] })

  const team = await db.employee.findMany({
    where: { OR: or, ...(me ? { NOT: { id: me.id } } : {}) },
    select: { id: true },
  })
  if (!team.length) return NextResponse.json({ hasTeam: false, requests: [] })

  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const from = new Date(today)
  if (includePast) from.setUTCDate(from.getUTCDate() - 90)

  const requests = await db.leaveRequest.findMany({
    where: { employeeId: { in: team.map(e => e.id) }, status: 'APPROVED', endDate: { gte: from } },
    orderBy: [{ startDate: 'asc' }],
    take: 300,
    select: {
      id: true, type: true, startDate: true, endDate: true, days: true, reason: true, decidedAt: true,
      employee: { select: { id: true, fullName: true, employeeNumber: true, department: true, location: { select: { name: true } } } },
    },
  })

  return NextResponse.json({ hasTeam: true, requests })
}
