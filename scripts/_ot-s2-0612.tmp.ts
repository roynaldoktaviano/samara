import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import { renumberTripYear } from '../src/lib/openTripNumbering'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const S2 = 'cmpdgzbz5000goejjgpm8oib6'
;(async () => {
  const last = await db.openTrip.findFirst({ where: { yachtId: S2 }, orderBy: { startDate: 'desc' } })
  console.log('LAST S2 OT', last && JSON.stringify({ title: last.title, start: last.startDate, desc: last.description, dest: last.destination, region: last.region, dep: last.departurePort, arr: last.arrivalPort, price: last.pricePerCabin, max: last.maxCapacity, n: last.tripNumber }))
  const y = await db.yacht.findUnique({ where: { id: S2 }, select: { cabinCount: true, cabins: { select: { id: true } } } })
  const max = y?.cabins.length || y?.cabinCount || 0
  const clash = await db.openTrip.findFirst({ where: { yachtId: S2, startDate: new Date('2026-12-06'), status: { not: 'cancelled' } } })
  if (clash) { console.log('Already exists', clash.id, clash.title); return }
  const before = await db.booking.findMany({ where: { yachtId: S2, tripType: 'PRIVATE_CHARTER', endDate: { gte: new Date('2026-12-06') } }, select: { bookingCode: true, tripNumber: true } })
  console.log('S2 charters after, numbers before:', JSON.stringify(before))
  const data = {
    title: 'Open Trip Komodo 3D2N - 12/2026',
    description: 'Open trip Komodo National Park 3D2N aboard Samara II. Explore the stunning islands, Komodo dragons, and crystal clear waters of Komodo National Park.',
    yachtId: S2, startDate: new Date('2026-12-06T00:00:00Z'), endDate: new Date('2026-12-08T00:00:00Z'),
    destination: last?.destination ?? 'Komodo National Park', destinationId: last?.destinationId ?? null, region: last?.region ?? 'Nusa Tenggara',
    departurePort: last?.departurePort ?? 'Labuan Bajo', arrivalPort: last?.arrivalPort ?? 'Labuan Bajo',
    pricePerCabin: 0, maxCapacity: max, status: 'open',
  }
  console.log('CREATE', JSON.stringify(data))
  if (!APPLY) return console.log('DRY RUN')
  const ot = await db.$transaction(async tx => {
    const c = await tx.openTrip.create({ data })
    await renumberTripYear(tx, S2, 2026)
    return tx.openTrip.findUniqueOrThrow({ where: { id: c.id } })
  })
  console.log('OT created', ot.id, '#', ot.tripNumber)
  const pr = await db.purchaseRequest.update({ where: { prNumber: 'PR-202612-003' }, data: { openTripId: ot.id, notes: 'Order barang Samara 2 tgl 6–8 Des', updatedAt: new Date() }, select: { prNumber: true, openTripId: true, purpose: true } })
  console.log('PR linked', JSON.stringify(pr))
  const after = await db.booking.findMany({ where: { yachtId: S2, tripType: 'PRIVATE_CHARTER', endDate: { gte: new Date('2026-12-06') } }, select: { bookingCode: true, tripNumber: true } })
  console.log('S2 charters after, numbers now:', JSON.stringify(after))
})().finally(() => db.$disconnect())
