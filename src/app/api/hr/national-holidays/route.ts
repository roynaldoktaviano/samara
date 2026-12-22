import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { resyncLeaveForHolidayDates } from '@/lib/hr/leave-holiday-resync'

const ALLOWED = ['OWNER', 'HR']

export async function GET() {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const holidays = await db.nationalHoliday.findMany({
    orderBy: { date: 'desc' },
    include: { createdBy: { select: { id: true, name: true } } },
  })
  return NextResponse.json(holidays)
}

// Accepts a range — startDate/endDate (inclusive), so a multi-day holiday like Idul Fitri
// can be added in one go instead of one date at a time. A single day is just startDate
// === endDate. Dates that already have a holiday are skipped rather than failing the
// whole batch (createMany + skipDuplicates, backed by the @unique date constraint).
// excludedLocationIds (optional) applies the same exclusion set to every date in the
// range — locations still working through this holiday (e.g. a yacht mid-trip).
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { startDate, endDate, name, excludedLocationIds } = await req.json()
  if (!startDate || !endDate || !name?.trim()) return NextResponse.json({ error: 'Start date, end date, and name are required' }, { status: 400 })

  const start = new Date(startDate)
  const end = new Date(endDate)
  if (end < start) return NextResponse.json({ error: 'End date must be on or after the start date' }, { status: 400 })

  const excluded = Array.isArray(excludedLocationIds) ? [...new Set(excludedLocationIds.filter((v: unknown) => typeof v === 'string' && v))] : []

  const rows: { id: string; date: Date; name: string; excludedLocationIds: string[]; createdById: string }[] = []
  for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    rows.push({ id: crypto.randomUUID(), date: new Date(d), name: name.trim(), excludedLocationIds: excluded, createdById: session.user.id })
  }

  const result = await db.nationalHoliday.createMany({ data: rows, skipDuplicates: true })
  const skipped = rows.length - result.count
  // Leave already filed over these dates no longer costs them (lib/hr/leave-holiday-resync).
  const leaveChanges = result.count ? await resyncLeaveForHolidayDates(db, rows.map(r => r.date), session.user.id) : []
  return NextResponse.json({ created: result.count, skipped, leaveChanges }, { status: 201 })
}
