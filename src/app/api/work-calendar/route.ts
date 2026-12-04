import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

// Work Calendar (sidebar → Main → Work Calendar): the office working-day calendar every
// login account can see — Sat/Sun off (same weekend rule as Attendance Recap / countLeaveDays),
// plus the National Holidays HR sets in People & HR, plus everyone's birthday.
//
// Deliberately not role-gated beyond being logged in: holidays are company-wide info, and
// birthdays are sent as month/day only — never the birth year, and never any other HR field.
//
// GET ?year=2026 → { holidays: [...], birthdays: [...] } for that whole year (one fetch,
// month navigation is client-side; only re-fetches when the year changes).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const yearParam = Number(req.nextUrl.searchParams.get('year'))
  const year = Number.isInteger(yearParam) && yearParam >= 2000 && yearParam <= 2100 ? yearParam : new Date().getUTCFullYear()

  const [holidays, employees, locations] = await Promise.all([
    db.nationalHoliday.findMany({
      where: { date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } },
      orderBy: { date: 'asc' },
      select: { id: true, date: true, name: true, excludedLocationIds: true },
    }),
    db.employee.findMany({
      // Active, non-freelance staff only — freelancers are per-engagement and come and go.
      where: { isActive: true, birthDate: { not: null }, NOT: { employmentStatus: 'Freelance' } },
      select: { id: true, fullName: true, nickName: true, department: true, birthDate: true, userId: true, location: { select: { name: true } } },
    }),
    db.employeeWorkLocation.findMany({ select: { id: true, name: true } }),
  ])

  const locationName = new Map(locations.map(l => [l.id, l.name.trim()]))

  return NextResponse.json({
    year,
    // Holidays are stored at UTC midnight of the calendar day (see NationalHoliday.date),
    // so the YYYY-MM-DD slice is the exact day regardless of the viewer's timezone.
    holidays: holidays.map(h => ({
      id: h.id,
      date: h.date.toISOString().slice(0, 10),
      name: h.name,
      workingLocations: h.excludedLocationIds.map(id => locationName.get(id)).filter((n): n is string => !!n),
    })),
    // birthDate is saved from a date input (`new Date('YYYY-MM-DD')` → UTC midnight), so
    // UTC month/day is the real birthday.
    birthdays: employees
      .map(e => ({
        id: e.id,
        name: e.nickName?.trim() || e.fullName,
        fullName: e.fullName,
        department: e.department,
        location: e.location?.name?.trim() ?? null,
        isMe: e.userId === session.user.id,
        month: e.birthDate!.getUTCMonth() + 1,
        day: e.birthDate!.getUTCDate(),
      }))
      .sort((a, b) => a.month - b.month || a.day - b.day || a.name.localeCompare(b.name)),
  })
}
