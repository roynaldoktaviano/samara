/**
 * One-off: align Samara I 2027 Open Trip schedule with the sales sheet
 * "OPEN TRIP & PRIVATE CHARTER SAMARA I - 2027" (checked 2026-12-02).
 * Only the non-conflicting changes (trips with 0 bookings / 0 waiting list).
 * Dry run by default; pass --apply to write.
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { renumberTripYear } from '../src/lib/openTripNumbering'

const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const d = (s: string) => new Date(`${s}T00:00:00.000Z`)

// [current start, current end] → [new start, new end, new title]
const MOVES: [string, string, string, string, string][] = [
  ['2026-12-31', '2027-01-03', '2027-01-01', '2027-01-04', 'Open Trip Komodo 4D3N - Jan 2027'],
  ['2027-03-11', '2027-03-13', '2027-03-10', '2027-03-12', 'Open Trip Komodo 3D2N - Mar 2027'],
  ['2027-08-20', '2027-08-23', '2027-08-18', '2027-08-22', 'Open Trip Komodo 5D4N - Aug 2027'],
  ['2027-08-30', '2027-09-03', '2027-08-29', '2027-08-31', 'Open Trip Komodo 3D2N - Aug 2027'],
  ['2027-10-16', '2027-10-18', '2027-10-16', '2027-10-19', 'Open Trip Komodo 4D3N - Oct 2027'],
]
const CREATES: [string, string, string][] = [
  ['2027-09-02', '2027-09-05', 'Open Trip Komodo 4D3N - Sep 2027'],
  ['2027-10-06', '2027-10-08', 'Open Trip Komodo 3D2N - Oct 2027'],
]

async function main() {
  const yacht = await db.yacht.findFirstOrThrow({ where: { name: 'Samara I' }, select: { id: true } })
  const plan: (() => Promise<unknown>)[] = []

  for (const [os, oe, ns, ne, title] of MOVES) {
    const t = await db.openTrip.findFirst({
      where: { yachtId: yacht.id, startDate: d(os), endDate: d(oe), status: 'open' },
      include: { _count: { select: { bookings: true, waitingListItems: true } } },
    })
    if (!t) throw new Error(`trip ${os}→${oe} not found`)
    if (t._count.bookings || t._count.waitingListItems) throw new Error(`trip ${os} has bookings/WL — skip`)
    const clash = await db.openTrip.findFirst({ where: { yachtId: yacht.id, id: { not: t.id }, status: { not: 'cancelled' }, startDate: { lte: d(ne) }, endDate: { gte: d(ns) } } })
    const pc = await db.booking.findFirst({ where: { yachtId: yacht.id, tripType: 'PRIVATE_CHARTER', status: { not: 'cancelled' }, startDate: { lte: d(ne) }, endDate: { gte: d(ns) } } })
    console.log(`MOVE ${os}→${oe} => ${ns}→${ne} "${title}"${clash ? ` ⚠ overlaps trip ${clash.startDate.toISOString().slice(0, 10)}` : ''}${pc ? ` ⚠ overlaps PC ${pc.bookingCode}` : ''}`)
    plan.push(() => db.openTrip.update({ where: { id: t.id }, data: { startDate: d(ns), endDate: d(ne), title } }))
  }

  const tmpl = await db.openTrip.findFirstOrThrow({ where: { yachtId: yacht.id, startDate: d('2027-10-02') } })
  for (const [s, e, title] of CREATES) {
    const exists = await db.openTrip.findFirst({ where: { yachtId: yacht.id, startDate: d(s) } })
    if (exists) { console.log(`CREATE ${s} skipped — already exists`); continue }
    const clash = await db.openTrip.findFirst({ where: { yachtId: yacht.id, status: { not: 'cancelled' }, startDate: { lte: d(e) }, endDate: { gte: d(s) } } })
    console.log(`CREATE ${s}→${e} "${title}"${clash ? ` ⚠ overlaps trip ${clash.startDate.toISOString().slice(0, 10)}` : ''}`)
    plan.push(() => db.openTrip.create({
      data: {
        title, yachtId: yacht.id, startDate: d(s), endDate: d(e), status: 'open',
        description: tmpl.description, destination: tmpl.destination, destinationId: tmpl.destinationId,
        region: tmpl.region, departurePort: tmpl.departurePort, arrivalPort: tmpl.arrivalPort,
        pricePerCabin: tmpl.pricePerCabin, maxCapacity: tmpl.maxCapacity,
      },
    }))
  }

  if (!APPLY) { console.log('\nDry run — pass --apply to write.'); return }
  for (const step of plan) await step()
  await renumberTripYear(db, yacht.id, 2026)
  await renumberTripYear(db, yacht.id, 2027)
  console.log('Applied + renumbered 2026/2027.')
}

main().finally(() => db.$disconnect())
