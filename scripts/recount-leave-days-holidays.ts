// Recounts LeaveRequest.days for still-PENDING requests now that National Holidays are
// excluded from the count (lib/hr/leave-days.ts). Approved/rejected rows are only
// reported — an approved one already deducted leaveBalance, so fixing it is HR's call.
// Dry run by default; --apply writes the PENDING fixes.
import { PrismaClient } from '@prisma/client'
import { countLeaveDays, holidaySetFor } from '../src/lib/hr/leave-days'
import { matchEmployeesToYachts } from '../src/lib/payroll'

const db = new PrismaClient()
const apply = process.argv.includes('--apply')

async function main() {
  const holidays = (await db.nationalHoliday.findMany({ select: { date: true, name: true, excludedLocationIds: true } }))
    .map(h => ({ date: h.date.toISOString().slice(0, 10), name: h.name, excludedLocationIds: h.excludedLocationIds }))
  const yachts = await db.yacht.findMany({ select: { id: true, name: true } })
  const reqs = await db.leaveRequest.findMany({
    where: { type: 'LEAVE' },
    omit: { attachments: true },
    include: { employee: { select: { id: true, fullName: true, locationId: true, leaveBalance: true, location: { select: { name: true } } } } },
    orderBy: { startDate: 'asc' },
  })
  for (const r of reqs) {
    const isCrew = matchEmployeesToYachts([{ id: r.employee.id, locationName: r.employee.location?.name ?? null }], yachts).has(r.employee.id)
    const set = holidaySetFor(holidays, r.employee.locationId)
    const days = countLeaveDays(r.startDate, r.endDate, isCrew, set)
    if (days === r.days) continue
    const hit = holidays.filter(h => set.has(h.date) && h.date >= r.startDate.toISOString().slice(0, 10) && h.date <= r.endDate.toISOString().slice(0, 10))
    console.log(`${r.status.padEnd(20)} ${r.employee.fullName} ${r.startDate.toISOString().slice(0, 10)}→${r.endDate.toISOString().slice(0, 10)} days ${r.days} → ${days}  (balance ${r.employee.leaveBalance})  holidays: ${hit.map(h => `${h.date} ${h.name}`).join('; ')}`)
    if (apply && (r.status === 'PENDING' || r.status === 'PENDING_HR_APPROVAL')) {
      await db.leaveRequest.update({ where: { id: r.id }, data: { days } })
      console.log('   ✔ updated')
    }
  }
}
main().finally(() => db.$disconnect())
