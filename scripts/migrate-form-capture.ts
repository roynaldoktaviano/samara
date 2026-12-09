/**
 * FormCapture table (browser copy of website form submits, src/lib/form-capture.ts). Additive DDL
 * only, on every active tenant — no `prisma db push`, so other not-yet-pushed schema changes are
 * left alone. Run BEFORE deploying the code that uses it.
 *
 * Run: npx tsx scripts/migrate-form-capture.ts
 */
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const DDL = [
  `CREATE TABLE IF NOT EXISTS "FormCapture" (
    "id" TEXT NOT NULL,
    "captureId" TEXT NOT NULL,
    "formKind" TEXT,
    "formId" TEXT,
    "website" TEXT,
    "pageUrl" TEXT,
    "payload" JSONB,
    "clientStatus" TEXT,
    "visitorIp" TEXT,
    "hasContact" BOOLEAN NOT NULL DEFAULT false,
    "serverAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "outcome" TEXT,
    "leadId" TEXT,
    "customerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FormCapture_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "FormCapture_captureId_key" ON "FormCapture"("captureId")`,
  `CREATE INDEX IF NOT EXISTS "FormCapture_createdAt_idx" ON "FormCapture"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "FormCapture_processedAt_idx" ON "FormCapture"("processedAt")`,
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
