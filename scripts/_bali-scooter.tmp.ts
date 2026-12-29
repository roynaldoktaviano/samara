/** One-off 29 Des (Roy): underwater scooter (2) dari stok Bali Cold Storage → aset Inventory. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
import { nextVal } from '../src/lib/counter'
const db = new PrismaClient({ transactionOptions: { timeout: 40_000, maxWait: 10_000 } })
const ROY = 'cmpxhypio002qqqim054d47tq', LOT = '3762ac50-1ed6-4842-8896-960fbe461307'
;(async () => {
  await db.$transaction(async tx => {
    const lot = await tx.stockLot.findUniqueOrThrow({ where: { id: LOT }, include: { sourcePo: { select: { supplierName: true, orderedAt: true } } } })
    if (lot.quantity !== 2) throw new Error('stok berubah')
    const price = 13_499_000 * 0.85 // PO line price less the PO's 15% discount
    const room = await tx.inventoryRoom.upsert({ where: { locationId_name: { locationId: lot.locationId, name: 'General' } }, update: {}, create: { name: 'General', locationId: lot.locationId } })
    const cat = await tx.inventoryCategory.upsert({ where: { roomId_name: { roomId: room.id, name: 'Diving' } }, update: {}, create: { name: 'Diving', roomId: room.id } })
    const itemNumber = 'INV-' + String(await nextVal('inventory-item', tx as never)).padStart(4, '0')
    await tx.inventoryItem.create({ data: { itemNumber, name: lot.itemName!, categoryId: cat.id, roomId: room.id, locationId: lot.locationId, quantity: 2, unitPrice: Math.round(price), vendorName: lot.sourcePo?.supplierName, purchaseDate: lot.sourcePo?.orderedAt, sourcePoId: lot.sourcePoId, createdById: ROY } })
    await tx.stockMovement.create({ data: { id: crypto.randomUUID(), itemName: lot.itemName, fromLocationId: lot.locationId, quantity: 2, type: 'ADJUSTMENT', referenceId: LOT, referenceType: 'StockLot', notes: `Bali 29 Des 2026 (Roy): jadi aset ${itemNumber}`, createdById: ROY, unitCost: lot.costPerUnit, totalCost: 0 } })
    await tx.stockLot.delete({ where: { id: LOT } })
  })
  console.log(await db.inventoryItem.findMany({ where: { name: { contains: 'underwater scooter' } }, select: { itemNumber: true, name: true, quantity: true, unitPrice: true, vendorName: true, location: { select: { name: true } }, room: { select: { name: true } }, category: { select: { name: true } } } }))
  console.log('stok tersisa di Cold Storage:', await db.stockLot.count({ where: { location: { name: 'Bali Cold Storage' }, quantity: { gt: 0 } } }))
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
