/**
 * Adds PayslipEntry.otherDeductionSnap / otherDeductionTotal (Other Deductions on a
 * payroll entry) to every active tenant DB. Additive + idempotent.
 * Run: npx tsx scripts/add-payslip-other-deductions.ts
 */
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

async function main() {
  const central = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await central.tenant.findMany({ where: { isActive: true }, select: { slug: true, databaseUrl: true, directUrl: true } })
  for (const t of tenants) {
    const db = new PrismaClient({ datasources: { db: { url: t.directUrl || t.databaseUrl } } })
    try {
      await db.$executeRawUnsafe(`ALTER TABLE "PayslipEntry" ADD COLUMN IF NOT EXISTS "otherDeductionSnap" JSONB NOT NULL DEFAULT '[]'`)
      await db.$executeRawUnsafe(`ALTER TABLE "PayslipEntry" ADD COLUMN IF NOT EXISTS "otherDeductionTotal" DOUBLE PRECISION NOT NULL DEFAULT 0`)
      const cols = await db.$queryRawUnsafe<{ column_name: string }[]>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'PayslipEntry' AND column_name LIKE 'otherDeduction%'`)
      console.log(`✓ ${t.slug}: ${cols.map(c => c.column_name).join(', ')}`)
    } catch (e) {
      console.error(`✗ ${t.slug}:`, (e as Error).message)
    } finally {
      await db.$disconnect()
    }
  }
  await central.$disconnect()
}
main()
