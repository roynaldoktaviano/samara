import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
;(async () => {
  const gr = await db.goodsReceipt.findFirst({ where: { orderId: 'db0743e3-33c4-4346-b375-b49845c9b852' }, include: { items: true } as any }) as any
  console.log('GR', JSON.stringify({ id: gr?.id, orderId: gr?.orderId, locationId: gr?.locationId, items: gr?.items }))
  const pr = await db.purchaseRequest.findUnique({ where: { prNumber: 'PR-202612-003' }, select: { id: true, status: true, warehouseDoneAt: true, items: { select: { id: true, itemName: true, quantity: true, viaWarehouse: true, restockLocationId: true, convertedAt: true, backorderQty: true } }, orders: { select: { poNumber: true } }, transfers: { select: { transferNumber: true, status: true } } } as any }) as any
  console.log('PR', pr.status, pr.warehouseDoneAt, JSON.stringify(pr.orders), JSON.stringify(pr.transfers))
  for (const i of pr.items) if (!i.convertedAt || i.backorderQty) console.log('  open', JSON.stringify(i))
  const mv = await db.stockMovement.findMany({ where: { referenceId: gr?.id } })
  console.log('MV', JSON.stringify(mv))
})().finally(() => db.$disconnect())
