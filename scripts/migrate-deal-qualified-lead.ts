// Deal.qualifiedLeadAt / qualifiedLeadById — the chat lead panel's "Qualified lead" tick (2026-12-01),
// sent to Google (QL_PC / QL_OT) and Meta (QualifiedLead). Raw, idempotent SQL instead of
// `prisma db push` because siloina lags the schema by unrelated changes.
//   npx tsx scripts/migrate-deal-qualified-lead.ts                  # dry run, every active tenant
//   npx tsx scripts/migrate-deal-qualified-lead.ts samara --apply   # apply to one tenant
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const apply = process.argv.includes('--apply')
const slugs = process.argv.slice(2).filter(a => !a.startsWith('--'))

const DDL = [
  `ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "qualifiedLeadAt" TIMESTAMP(3)`,
  `ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "qualifiedLeadById" TEXT`,
]

async function migrate(slug: string, url: string) {
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    const [deal] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM information_schema.tables WHERE table_name = 'Deal'`
    if (!Number(deal.n)) { console.log(`- ${slug}: no Deal table, skipped`); return }
    const [col] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'Deal' AND column_name = 'qualifiedLeadAt'`
    console.log(`${slug}: Deal.qualifiedLeadAt ${Number(col.n) ? 'present' : 'MISSING'}`)
    if (!apply) return
    for (const sql of DDL) await db.$executeRawUnsafe(sql)
    console.log(`✓ ${slug}: applied`)
  } finally {
    await db.$disconnect()
  }
}

;(async () => {
  const central = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await central.tenant.findMany({
    where: { isActive: true, ...(slugs.length ? { slug: { in: slugs } } : {}) },
    select: { slug: true, databaseUrl: true },
  })
  await central.$disconnect()
  if (!tenants.length) throw new Error('No matching active tenant')
  let failed = 0
  for (const t of tenants) {
    try { await migrate(t.slug, t.databaseUrl) } catch (e) { failed++; console.error(`✗ ${t.slug}:`, e instanceof Error ? e.message : e) }
  }
  process.exit(failed ? 1 : 0)
})()
