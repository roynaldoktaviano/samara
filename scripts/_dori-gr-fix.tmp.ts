/** One-off: Dori Fillet (FR 06) had conversionFactor 1000 although purchase unit = base unit = pcs, so GR-202612-003's
 * 11 pcs landed in the gudang as 11.000. Fix the RECEIPT movement + gudang lot (−10.989) and set the factor to 1.
 * Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const ITEM = 'f04443bd-2486-4cea-8a92-95e022c8733e'
const MOVEMENT = '3e76dfff-8573-4268-84bc-6a90649dc101'
const LOT = 'c2c11bb3-4bc3-4e21-a047-9bc17a91dcb6'
const RIGHT = 11
;(async () => {
  const [item, mv, lot] = await Promise.all([
    db.purchaseItem.findUniqueOrThrow({ where: { id: ITEM }, select: { name: true, conversionFactor: true, baseUnit: true, purchaseUnit: true } }),
    db.stockMovement.findUniqueOrThrow({ where: { id: MOVEMENT }, select: { quantity: true, unitCost: true, totalCost: true } }),
    db.stockLot.findUniqueOrThrow({ where: { id: LOT }, select: { quantity: true, costPerUnit: true } }),
  ])
  if (mv.quantity !== 11000 || item.conversionFactor !== 1000) throw new Error('already fixed or changed — stop')
  const diff = mv.quantity - RIGHT
  console.log(`${item.name}: factor ${item.conversionFactor}→1 | movement ${mv.quantity}→${RIGHT} (total ${mv.totalCost}→${RIGHT * (mv.unitCost ?? 0)}) | gudang lot ${lot.quantity}→${lot.quantity - diff}`)
  if (!APPLY) { console.log('DRY RUN'); return }
  await db.$transaction([
    db.purchaseItem.update({ where: { id: ITEM }, data: { conversionFactor: 1 } }),
    db.stockMovement.update({ where: { id: MOVEMENT }, data: { quantity: RIGHT, totalCost: RIGHT * (mv.unitCost ?? 0) } }),
    db.stockLot.update({ where: { id: LOT }, data: { quantity: { decrement: diff }, updatedAt: new Date() } }),
  ])
  console.log('Applied. lot now', (await db.stockLot.findUnique({ where: { id: LOT }, select: { quantity: true } }))?.quantity)
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
