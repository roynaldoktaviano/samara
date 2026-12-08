/**
 * Deal.guestName + Deal.agentId (agent chatting for their client — the deal carries the guest's
 * name, src/lib/deal-name.ts). Additive DDL only, on every active tenant — no `prisma db push`, so
 * other not-yet-pushed schema changes are left alone.
 *
 * Run: npx tsx scripts/migrate-deal-guest-name.ts
 */
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const DDL = [
  `ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "guestName" TEXT`,
  `ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "agentId" TEXT`,
  `CREATE INDEX IF NOT EXISTS "Deal_agentId_idx" ON "Deal"("agentId")`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Deal_agentId_fkey') THEN
       ALTER TABLE "Deal" ADD CONSTRAINT "Deal_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
     END IF;
   END $$`,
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
