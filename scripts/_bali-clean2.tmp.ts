/** One-off 29 Des (Roy): hapus Hand bouqet, Obat, Conato dari stok Bali. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient({ transactionOptions: { timeout: 40_000, maxWait: 10_000 } })
const ROY = 'cmpxhypio002qqqim054d47tq'
const IDS = ['7bcacf34-6298-4500-93e1-c669d6e8ddec', '6f7fc5cf-d390-4507-854c-b08359b4b3bc', '82781469-27a4-4ce2-bcee-fa1cb6240334']
const NAMES = ['Hand bouqet + Ongkir', 'Obat', 'Conato']
;(async () => {
  await db.$transaction(async tx => {
    const lots = await tx.stockLot.findMany({ where: { id: { in: IDS } } })
    if (lots.length !== 3 || lots.some(l => !NAMES.includes(l.itemName ?? '') || l.quantity !== 1)) throw new Error('data berubah')
    for (const l of lots) {
      await tx.stockMovement.create({ data: { id: crypto.randomUUID(), itemName: l.itemName, fromLocationId: l.locationId, quantity: l.quantity, type: 'ADJUSTMENT', referenceId: l.id, referenceType: 'StockLot', notes: 'Bali 29 Des 2026 (Roy): dihapus dari stok', createdById: ROY, unitCost: l.costPerUnit, totalCost: 0 } })
      await tx.stockLot.delete({ where: { id: l.id } })
      console.log('HAPUS', l.itemName, l.quantity)
    }
  })
  const left = await db.stockLot.findMany({ where: { location: { name: { in: ['Office Bali', 'Bali Dry Storage', 'Bali Cold Storage'] } }, quantity: { gt: 0 } }, include: { location: { select: { name: true } } } })
  console.log('sisa', left.length); for (const l of left) console.log(l.location.name, '|', l.itemName, l.quantity)
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
