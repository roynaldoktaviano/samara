import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
;(async () => {
  const lots = await db.stockLot.findMany({ where: { itemId: null, quantity: { gt: 0 }, location: { type: 'WAREHOUSE' } } as any, select: { itemName: true, quantity: true, unit: true, location: { select: { name: true } }, createdAt: true } as any, orderBy: { createdAt: 'desc' } })
  console.log(lots.length); for (const l of lots as any[]) console.log(l.location.name, '|', l.itemName, '|', l.quantity, l.unit ?? '', l.createdAt.toISOString().slice(0, 10))
})().finally(() => db.$disconnect())
