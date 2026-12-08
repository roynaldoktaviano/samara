/**
 * Sales Pipeline tasks (Freshsales-style "Add task" on a deal → My Works): Todo.dueAt /
 * reminderSentAt / taskType / outcome / freshsalesTaskId / freshsalesUpdatedAt. Additive DDL only,
 * on every active tenant — no `prisma db push`, so other not-yet-pushed schema changes are left alone.
 *
 * Run: npx tsx scripts/migrate-deal-tasks.ts
 */
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const DDL = [
  `ALTER TABLE "Todo" ADD COLUMN IF NOT EXISTS "dueAt" TIMESTAMP(3)`,
  `ALTER TABLE "Todo" ADD COLUMN IF NOT EXISTS "reminderSentAt" TIMESTAMP(3)`,
  `ALTER TABLE "Todo" ADD COLUMN IF NOT EXISTS "taskType" TEXT`,
  `ALTER TABLE "Todo" ADD COLUMN IF NOT EXISTS "outcome" TEXT`,
  `ALTER TABLE "Todo" ADD COLUMN IF NOT EXISTS "freshsalesTaskId" TEXT`,
  `ALTER TABLE "Todo" ADD COLUMN IF NOT EXISTS "freshsalesUpdatedAt" TIMESTAMP(3)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Todo_freshsalesTaskId_key" ON "Todo"("freshsalesTaskId")`,
  `CREATE INDEX IF NOT EXISTS "Todo_dueAt_idx" ON "Todo"("dueAt")`,
]

async function main() {
  const central = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await central.tenant.findMany({ where: { isActive: true }, select: { slug: true, databaseUrl: true } })
  await central.$disconnect()
  for (const t of tenants) {
    const db = new PrismaClient({ datasources: { db: { url: t.databaseUrl } } })
    try {
      for (const sql of DDL) await db.$executeRawUnsafe(sql)
      console.log(`✓ ${t.slug}`)
    } catch (e) {
      console.error(`✗ ${t.slug}:`, (e as Error).message)
    } finally {
      await db.$disconnect()
    }
  }
}

main().catch(e => { console.error(e); process.exit(1) })
