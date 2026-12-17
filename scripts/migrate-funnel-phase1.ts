// Funnel dashboard, phase 1 (Jay's plan, Dec 2026): lost reasons FUTURE ("Future / next season") and JUNK.
// Additive enum values, idempotent. ORDER MATTERS:
//   1. this script --apply   (old code keeps working: no row uses the new values yet)
//   2. deploy the new code   (old code crashes reading a row with FUTURE / JUNK)
//   3. scripts/backfill-funnel-phase1.ts --apply
//
//   npx tsx scripts/migrate-funnel-phase1.ts                  # dry run, every active tenant
//   npx tsx scripts/migrate-funnel-phase1.ts samara --apply   # apply to one tenant
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const apply = process.argv.includes('--apply')
const slugs = process.argv.slice(2).filter(a => !a.startsWith('--'))
const VALUES = ['FUTURE', 'JUNK']

async function migrate(slug: string, url: string) {
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    const have = (await db.$queryRaw<{ v: string }[]>`
      SELECT e.enumlabel AS v FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'LeadLostReason'`).map(r => r.v)
    if (!have.length) { console.log(`- ${slug}: no LeadLostReason enum, skipped`); return }
    const missing = VALUES.filter(v => !have.includes(v))
    console.log(`${slug}: has ${have.join(', ')} · missing ${missing.join(', ') || 'nothing'}`)
    if (!apply) return
    for (const v of missing) await db.$executeRawUnsafe(`ALTER TYPE "LeadLostReason" ADD VALUE IF NOT EXISTS '${v}' BEFORE 'OTHER'`)
    console.log(`✓ ${slug}: applied`)
  } finally {
    await db.$disconnect()
  }
}

;(async () => {
  const central = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await central.tenant.findMany({ where: { isActive: true, ...(slugs.length ? { slug: { in: slugs } } : {}) }, select: { slug: true, databaseUrl: true } })
  await central.$disconnect()
  if (!tenants.length) throw new Error('No matching active tenant')
  let failed = 0
  for (const t of tenants) {
    try { await migrate(t.slug, t.databaseUrl) } catch (e) { failed++; console.error(`✗ ${t.slug}:`, e instanceof Error ? e.message : e) }
  }
  if (!apply) console.log('\nDry run — pass --apply to write.')
  process.exit(failed ? 1 : 0)
})()
