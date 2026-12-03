// EmailInboxConversation.archivedAt / trashedAt — Gmail-style Archive + Delete (Trash) in Chat › Email
// (2026-12-03). Raw, idempotent SQL instead of `prisma db push`: the pending
// @@unique([fromEmail, assignedToId]) change must only go out together with its deploy.
// Both columns are nullable, so old deployed code keeps working after this runs.
//   npx tsx scripts/migrate-email-archive-trash.ts                  # dry run, every active tenant
//   npx tsx scripts/migrate-email-archive-trash.ts samara --apply   # apply to one tenant
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const apply = process.argv.includes('--apply')
const slugs = process.argv.slice(2).filter(a => !a.startsWith('--'))

const DDL = [
  `ALTER TABLE "EmailInboxConversation" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3)`,
  `ALTER TABLE "EmailInboxConversation" ADD COLUMN IF NOT EXISTS "trashedAt" TIMESTAMP(3)`,
]

async function migrate(slug: string, url: string) {
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    const [tbl] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM information_schema.tables WHERE table_name = 'EmailInboxConversation'`
    if (!Number(tbl.n)) { console.log(`- ${slug}: no EmailInboxConversation table, skipped`); return }
    const cols = await db.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = 'EmailInboxConversation' AND column_name IN ('archivedAt', 'trashedAt')`
    console.log(`${slug}: present = [${cols.map(c => c.column_name).join(', ')}]`)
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
