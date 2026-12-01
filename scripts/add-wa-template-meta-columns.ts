/**
 * Adds the WhatsappTemplate columns used by "create template on Meta from the ERP"
 * (status, category, metaTemplateId, rejectedReason, headerText, footerText, bodyExamples,
 * createdById) to every active tenant DB. Additive only (ADD COLUMN IF NOT EXISTS) — existing
 * rows become status APPROVED, so templates sales use today keep working.
 *
 * Used instead of push-schema-all-tenants.ts so other un-pushed schema changes aren't swept in.
 *
 * Run BEFORE deploying the code: npx tsx scripts/add-wa-template-meta-columns.ts
 */
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const DDL = `ALTER TABLE "WhatsappTemplate"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN IF NOT EXISTS "category" TEXT,
  ADD COLUMN IF NOT EXISTS "metaTemplateId" TEXT,
  ADD COLUMN IF NOT EXISTS "rejectedReason" TEXT,
  ADD COLUMN IF NOT EXISTS "headerText" TEXT,
  ADD COLUMN IF NOT EXISTS "footerText" TEXT,
  ADD COLUMN IF NOT EXISTS "bodyExamples" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "createdById" TEXT`

async function main() {
  const central = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await central.tenant.findMany({ where: { isActive: true }, select: { slug: true, databaseUrl: true } })
  for (const t of tenants) {
    const db = new PrismaClient({ datasources: { db: { url: t.databaseUrl } } })
    try {
      await db.$executeRawUnsafe(DDL)
      const byStatus = await db.whatsappTemplate.groupBy({ by: ['status'], _count: true })
      console.log(`${t.slug}: OK`, JSON.stringify(byStatus.map(s => [s.status, s._count])))
    } catch (e) {
      console.log(`${t.slug}: FAILED —`, (e as Error).message)
    } finally {
      await db.$disconnect()
    }
  }
  await central.$disconnect()
}

main()
