import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const D03 = '1c771f7c-307a-4b5e-947e-5a8254ff035b'
;(async () => {
  const locs = new Map((await db.stockLocation.findMany({ select: { id: true, name: true, yachtId: true } })).map(l => [l.id, l.name + (l.yachtId ? '@' + l.yachtId.slice(-4) : '')]))
  const po = await db.purchaseOrder.findUnique({ where: { poNumber: 'PO-202611-027' }, select: { id: true, status: true, deliveryLocationId: true, requestId: true, items: { select: { id: true, itemId: true, itemName: true, orderedQty: true, receivedQty: true, unit: true } as any } } as any }) as any
  console.log('PO', JSON.stringify({ ...po, deliveryLocation: locs.get(po.deliveryLocationId) }))
  const lots = await db.stockLot.findMany({ where: { OR: [{ itemId: D03 }, { itemName: { contains: 'almond', mode: 'insensitive' } }, { sourcePoId: po.id }] }, select: { itemId: true, itemName: true, locationId: true, quantity: true, sourcePoId: true, createdAt: true, updatedAt: true } })
  for (const l of lots) console.log('LOT', locs.get(l.locationId), JSON.stringify(l))
  const mv = await db.stockMovement.findMany({ where: { OR: [{ itemId: D03 }, { itemName: { contains: 'almond', mode: 'insensitive' } }] }, orderBy: { createdAt: 'asc' }, select: { createdAt: true, itemId: true, itemName: true, fromLocationId: true, toLocationId: true, quantity: true, type: true, referenceType: true, referenceId: true, notes: true } })
  for (const m of mv) console.log('MV', m.createdAt.toISOString().slice(0, 16), m.itemId === D03 ? 'D03' : m.itemId, m.itemName ?? '', `${locs.get(m.fromLocationId ?? '') ?? '-'} → ${locs.get(m.toLocationId ?? '') ?? '-'}`, m.quantity, m.type, m.referenceType, m.notes ?? '')
  const other = await db.purchaseItem.findMany({ where: { name: { contains: 'almond', mode: 'insensitive' } }, select: { id: true, sku: true, name: true, isActive: true } })
  console.log('ITEMS', JSON.stringify(other))
  const prl = await db.purchaseRequestItem.findMany({ where: { itemId: D03 }, select: { quantity: true, unit: true, viaWarehouse: true, restockLocationId: true, warehouseReserveQty: true, backorderQty: true, convertedAt: true, notes: true, request: { select: { prNumber: true, status: true } } } })
  for (const l of prl) console.log('PRL', JSON.stringify(l))
})().finally(() => db.$disconnect())
