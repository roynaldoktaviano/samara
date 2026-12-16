/** One-off: orderan bar trip 19–21/12/26 Samara II → PR, captain approval bypassed (approved by Roy). Dry run unless --apply.
 *  --requester="SYM 02 - 05" sets Requested By; --requester-note="Santos" names them in the notes instead. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import crypto from 'crypto'
import { generatePrNumber } from '../src/lib/purchasing/docNumber'
import { routePrLines, initialPrStatus, notifyPrRouted } from '../src/lib/purchasing/requestItems'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const arg = (k: string) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const APPLY = process.argv.includes('--apply')
const ROY = 'cmpxhypio002qqqim054d47tq'
const S2_LOC = 'de4e8c93-9051-47cc-a65f-6ae82e68a1f5'
const TRIP = 'cmrj7vm7900foq0jkrez1wt6h' // SL2-PC-0002, 19–21 Dec
const LINES = [
  { sku: 'CAN 03', quantity: 24, unit: 'can', notes: 'Soda water 1 dos (24 can)' },
  { sku: 'CAN 04', quantity: 24, unit: 'can', notes: 'Tonic water 1 dos (24 can)' },
  { sku: 'CAN 02', quantity: 24, unit: 'can', notes: 'Sprite 1 dos (24 can)' },
  { sku: 'AL 06', quantity: 1, unit: 'bottle', notes: null },
  { sku: 'WH 05', quantity: 1, unit: 'bottle', notes: null },
  { sku: 'WH 13', quantity: 2, unit: 'bottle', notes: null },
]
;(async () => {
  const trip = await db.booking.findUniqueOrThrow({ where: { id: TRIP }, select: { bookingCode: true, status: true, yacht: { select: { name: true } } } })
  const dup = await db.purchaseRequest.findFirst({ where: { tripBookingId: TRIP, status: { notIn: ['REJECTED', 'CANCELLED'] } }, select: { prNumber: true } })
  if (dup) throw new Error(`Trip already has ${dup.prNumber}`)
  const reqNo = arg('requester'), reqNote = arg('requester-note')
  const emp = reqNo ? await db.employee.findUniqueOrThrow({ where: { employeeNumber: reqNo }, select: { id: true, fullName: true } }) : null
  if (APPLY && !emp && !reqNote) throw new Error('requester missing')
  const items = await Promise.all(LINES.map(async l => {
    const it = await db.purchaseItem.findUniqueOrThrow({ where: { sku: l.sku }, select: { id: true, name: true } })
    return { itemId: it.id, itemName: it.name, quantity: l.quantity, unit: l.unit, notes: l.notes }
  }))
  const via = await routePrLines(db as any, S2_LOC, items)
  const status = initialPrStatus(via)
  const prNumber = await generatePrNumber(db as any)
  const notes = `Orderan trip 19–21 Des Samara 2${reqNote ? ` — diminta oleh ${reqNote}` : ''}`
  console.log(`${prNumber} → Samara II, ${status}, trip ${trip.bookingCode} (${trip.yacht?.name}, ${trip.status}), requested by ${emp?.fullName ?? '—'}, notes "${notes}"`)
  items.forEach((i, n) => console.log(`  ${i.itemName} × ${i.quantity} ${i.unit} viaWarehouse=${via[n]}`))
  if (!APPLY) return console.log('DRY RUN')
  const now = new Date()
  const pr = await db.purchaseRequest.create({ data: {
    id: crypto.randomUUID(), prNumber, requestedById: ROY, requestedByEmployeeId: emp?.id ?? null, deliveryLocationId: S2_LOC,
    purpose: 'TRIP', tripBookingId: TRIP, notes, status, approvedById: ROY, approvedAt: now, updatedAt: now,
    items: { create: items.map((i, n) => ({ id: crypto.randomUUID(), viaWarehouse: via[n], ...i })) },
  } })
  await notifyPrRouted(db as any, { id: pr.id, prNumber, division: null }, via, { type: 'REQUEST_ORDER_SUBMITTED' })
  console.log('CREATED', JSON.stringify(await db.purchaseRequest.findUnique({ where: { id: pr.id }, select: { prNumber: true, status: true, approvedAt: true, requestedByEmployee: { select: { fullName: true } }, _count: { select: { items: true, notifications: true } } } })))
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
