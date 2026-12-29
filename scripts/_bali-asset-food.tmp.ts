/** One-off 29 Des (Roy): Office Bali → HP/charger/stiker/selot jadi aset Inventory; makanan & minuman di Bali sudah kosong → stok 0.
 * Runs in one transaction; dry run (rolled back) unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
import { nextVal } from '../src/lib/counter'
const db = new PrismaClient({ transactionOptions: { timeout: 40_000, maxWait: 10_000 } })
const APPLY = process.argv.includes('--apply')
const ROY = 'cmpxhypio002qqqim054d47tq', OFFICE = '1ff2f3d6-f5db-4b99-ae8e-db361853111b'
const NOTE = 'Bali 29 Des 2026 (Roy)'
// lot, expected qty, room (= pemilik), category, price from its PO line
const ASSETS: [string, number, string, string, number][] = [
  ['99f57c22-056e-462e-babe-874441f5d52b', 1, 'Tim IT', 'Elektronik', 1954560],
  ['3aa8e849-58b9-4b81-918d-13c2dba302ae', 1, 'Tim IT', 'Elektronik', 2066900],
  ['51f06f8f-5a8b-4c6a-94e6-0bdb8ddef8bb', 1, 'Warehouse', 'Elektronik', 0],
  ['d298d544-7093-4d54-9e74-d6a9fbfbe7e3', 2, 'Bali Office', 'Perlengkapan', 50000],
  ['081896f1-dcfc-41a0-93a2-0e5dc76aae3b', 1, 'Bali Office', 'Perlengkapan', 149100],
]
const FOOD: [string, number][] = [
  ['56449a22-c1d8-4e59-9d53-6b80c0b676cc', 2], ['c6b2b21a-01c9-4665-acb2-70ee19b7d16f', 2], ['37a8d130-eaee-43c9-a8ac-6ca8a4d905fa', 12],
  ['2a60aca3-c3a3-46b6-a715-96defde74853', 1], ['59458e3c-3246-4d3c-a2fe-6c528f82b5a4', 1], ['c2d054da-59c3-4134-b133-6d8c8ef37339', 40],
  ['10e21672-8113-4cc3-8e48-e89845ea8939', 15], ['b35adc78-c01d-4034-b406-73d4aa8dff98', 8], ['4d58ac79-0451-49f4-b0ea-9b5db196d1e9', 4],
  ['7be54dcf-f246-4f6c-aeff-cfb45bd47a6c', 1],
]
;(async () => {
  const open = await db.stockTransfer.findMany({ where: { fromLocation: { name: { in: ['Office Bali', 'Bali Dry Storage', 'Bali Cold Storage'] } }, status: { in: ['PENDING', 'DISPATCHED'] } }, include: { items: true, toLocation: { select: { name: true } } } })
  for (const t of open) console.log('OPEN', t.transferNumber, t.status, '→', t.toLocation?.name, t.items.map(i => `${i.itemName} ${i.requestedQty}`))
  try {
    await db.$transaction(async tx => {
      const zero = async (id: string, qty: number, why: string) => {
        const lot = await tx.stockLot.findUniqueOrThrow({ where: { id }, include: { item: { select: { name: true } }, location: { select: { name: true } }, sourcePo: { select: { supplierName: true, orderedAt: true } } } })
        if (lot.quantity !== qty) throw new Error(`${id}: stok berubah ${lot.quantity} ≠ ${qty}`)
        const name = lot.item?.name ?? lot.itemName!
        await tx.stockLot.update({ where: { id }, data: { quantity: 0 } })
        await tx.stockMovement.create({ data: { id: crypto.randomUUID(), ...(lot.itemId ? { itemId: lot.itemId } : { itemName: name }), fromLocationId: lot.locationId, quantity: qty, type: 'ADJUSTMENT', referenceId: id, referenceType: 'StockLot', notes: `${NOTE}: ${why}`, createdById: ROY, unitCost: lot.costPerUnit, totalCost: 0 } })
        return { lot, name }
      }
      for (const [id, qty, roomName, catName, price] of ASSETS) {
        const { lot, name } = await zero(id, qty, `jadi aset ${roomName}`)
        const room = await tx.inventoryRoom.upsert({ where: { locationId_name: { locationId: OFFICE, name: roomName } }, update: {}, create: { name: roomName, locationId: OFFICE } })
        const cat = await tx.inventoryCategory.upsert({ where: { roomId_name: { roomId: room.id, name: catName } }, update: {}, create: { name: catName, roomId: room.id } })
        const itemNumber = 'INV-' + String(await nextVal('inventory-item', tx as never)).padStart(4, '0')
        await tx.inventoryItem.create({ data: { itemNumber, name, categoryId: cat.id, roomId: room.id, locationId: OFFICE, quantity: qty, unitPrice: price, vendorName: lot.sourcePo?.supplierName ?? null, purchaseDate: lot.sourcePo?.orderedAt ?? null, sourcePoId: lot.sourcePoId, ...(lot.itemId && { sourcePurchaseItemId: lot.itemId }), notes: `Aset ${roomName}`, createdById: ROY } })
        console.log('ASET', itemNumber, name, qty, '→', roomName, '/', catName, price)
      }
      for (const [id, qty] of FOOD) { const { lot, name } = await zero(id, qty, 'sudah kosong, dihapus dari stok'); await tx.stockLot.delete({ where: { id } }); console.log('HAPUS', lot.location.name, '|', name, qty) }
      if (!APPLY) throw new Error('DRY RUN — rolled back')
    })
    console.log('APPLIED')
  } catch (e: any) { if (/DRY RUN/.test(e.message)) console.log(e.message); else throw e }
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
