/** One-off: Open Trip Samara I 18–21/12/26 + link PR-202612-006. Same data/renumbering as POST /api/open-trips. Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import { renumberTripYear } from '../src/lib/openTripNumbering'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const S1 = 'cmpcuwqzf0000gpuwfb46a476'
const start = new Date('2026-12-18T00:00:00Z'), end = new Date('2026-12-21T00:00:00Z')
class Rollback extends Error {}
const nums = async (d: any) => {
  const w = { yachtId: S1, endDate: { gte: new Date('2026-01-01'), lt: new Date('2027-01-01') } }
  const [o, b] = await Promise.all([
    d.openTrip.findMany({ where: w, select: { id: true, title: true, startDate: true, tripNumber: true } }),
    d.booking.findMany({ where: { ...w, tripType: 'PRIVATE_CHARTER' }, select: { id: true, bookingCode: true, startDate: true, tripNumber: true } })])
  return new Map<string, string>([...o, ...b].map((t: any) => [t.id, `${t.bookingCode ?? t.title} ${t.startDate.toISOString().slice(0, 10)} #${t.tripNumber}`]))
}
;(async () => {
  const clash = await db.openTrip.findFirst({ where: { yachtId: S1, startDate: start, status: { not: 'cancelled' } } })
  if (clash) throw new Error(`Already exists ${clash.id}`)
  const y = await db.yacht.findUniqueOrThrow({ where: { id: S1 }, select: { cabinCount: true, cabins: { select: { id: true } } } })
  try {
    await db.$transaction(async tx => {
      const before = await nums(tx)
      const c = await tx.openTrip.create({ data: {
        title: 'Open Trip Komodo 4D3N - 12/2026',
        description: 'Open trip Komodo National Park 4D3N aboard Samara I. Explore the stunning islands, Komodo dragons, and crystal clear waters of Komodo National Park.',
        yachtId: S1, startDate: start, endDate: end, destination: 'Komodo National Park', region: 'Nusa Tenggara',
        departurePort: 'Labuan Bajo', arrivalPort: 'Labuan Bajo', pricePerCabin: 0, maxCapacity: y.cabins.length || y.cabinCount || 0, status: 'open',
      } })
      await renumberTripYear(tx, S1, 2026)
      const pr = await tx.purchaseRequest.update({ where: { prNumber: 'PR-202612-006', openTripId: null, tripBookingId: null }, data: { openTripId: c.id, notes: 'Orderan trip 18–21 Des Samara 1' }, select: { prNumber: true, status: true, openTripId: true } })
      const after = await nums(tx)
      for (const [id, v] of after) if (before.get(id) !== v) console.log(`  ${before.get(id) ?? '(new)'}  →  ${v}`)
      console.log(c.id, 'capacity', c.maxCapacity, JSON.stringify(pr))
      if (!APPLY) throw new Rollback()
    }, { timeout: 60000, maxWait: 15000 })
    console.log('COMMITTED')
  } catch (e) { if (e instanceof Rollback) console.log('DRY RUN — rolled back'); else throw e }
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
