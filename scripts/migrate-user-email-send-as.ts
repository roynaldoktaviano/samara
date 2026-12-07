// User.emailSendAs — Chat › Email "Send emails as" address per rep (e.g. Efrinda logs in as
// efrinda@ but emails as inda@), 2026-12-07. Raw, idempotent SQL instead of `prisma db push`
// (other schema changes are pending their own deploy). Nullable, so old deployed code keeps working.
//   npx tsx scripts/migrate-user-email-send-as.ts                  # dry run, every active tenant
//   npx tsx scripts/migrate-user-email-send-as.ts --apply          # apply to every active tenant
//   npx tsx scripts/migrate-user-email-send-as.ts samara --apply   # apply to one tenant
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const apply = process.argv.includes('--apply')
const slugs = process.argv.slice(2).filter(a => !a.startsWith('--'))

async function migrate(slug: string, url: string) {
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    const cols = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'User' AND column_name = 'emailSendAs'`
    console.log(`${slug}: emailSendAs ${Number(cols[0].n) ? 'present' : 'missing'}`)
    if (!apply) return
    await db.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailSendAs" TEXT`)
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
