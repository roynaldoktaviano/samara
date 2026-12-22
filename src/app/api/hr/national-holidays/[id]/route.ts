import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { resyncLeaveForHolidayDates } from '@/lib/hr/leave-holiday-resync'

const ALLOWED = ['OWNER', 'HR']

async function guard() {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  return { session, db: await getDb(session) }
}

// Edit one holiday: date, name, and the office locations still working that day. Leave
// requests over the old and the new date are recounted (lib/hr/leave-holiday-resync).
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const g = await guard()
  if ('error' in g) return g.error
  const { session, db } = g
  const existing = await db.nationalHoliday.findUnique({ where: { id } })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const body = await req.json().catch(() => ({})) as { date?: string; name?: string; excludedLocationIds?: unknown }
  const name = typeof body.name === 'string' ? body.name.trim() : existing.name
  if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  let date = existing.date
  if (body.date !== undefined) {
    if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date) || isNaN(new Date(body.date).getTime())) {
      return NextResponse.json({ error: 'Invalid date' }, { status: 400 })
    }
    date = new Date(body.date) // UTC midnight, like the create route
  }
  const excluded = Array.isArray(body.excludedLocationIds)
    ? [...new Set(body.excludedLocationIds.filter((v): v is string => typeof v === 'string' && !!v))]
    : existing.excludedLocationIds

  try {
    await db.nationalHoliday.update({ where: { id }, data: { date, name, excludedLocationIds: excluded } })
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return NextResponse.json({ error: 'Another holiday is already set on that date' }, { status: 409 })
    }
    throw e
  }
  const dates = existing.date.getTime() === date.getTime() ? [date] : [existing.date, date]
  const leaveChanges = await resyncLeaveForHolidayDates(db, dates, session.user.id)
  return NextResponse.json({ ok: true, leaveChanges })
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const g = await guard()
  if ('error' in g) return g.error
  const { session, db } = g
  const existing = await db.nationalHoliday.findUnique({ where: { id } })
  if (!existing) return NextResponse.json({ ok: true, leaveChanges: [] })
  await db.nationalHoliday.delete({ where: { id } })
  // The date is a working day again — leave over it costs that day again.
  const leaveChanges = await resyncLeaveForHolidayDates(db, [existing.date], session.user.id)
  return NextResponse.json({ ok: true, leaveChanges })
}
