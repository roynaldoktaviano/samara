import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

// National Holiday dates for the leave forms' live day-count preview (lib/hr/leave-days.ts).
// Any logged-in user — every employee files their own leave — and only dates + excluded
// work locations are returned, nothing sensitive. The server recounts on submit anyway.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const from = new Date()
  from.setUTCFullYear(from.getUTCFullYear() - 1)
  const rows = await db.nationalHoliday.findMany({
    where: { date: { gte: from } },
    select: { date: true, excludedLocationIds: true },
    orderBy: { date: 'asc' },
  })
  return NextResponse.json(rows.map(h => ({ date: h.date.toISOString().slice(0, 10), excludedLocationIds: h.excludedLocationIds })))
}
