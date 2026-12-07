// User.emailSmtpUser / emailSmtpPassword / emailSmtpVerifiedAt — Chat › Email "Send via Zoho"
// (rep's own Zoho mailbox over SMTP instead of Resend, src/lib/zoho-smtp.ts), 2026-12-07.
// Raw, idempotent SQL instead of `prisma db push` (other schema changes are pending their own
// deploy). Nullable, so old deployed code keeps working.
//   npx tsx scripts/migrate-user-email-smtp.ts                  # dry run, every active tenant
//   npx tsx scripts/migrate-user-email-smtp.ts --apply          # apply to every active tenant
//   npx tsx scripts/migrate-user-email-smtp.ts samara --apply   # apply to one tenant
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const apply = process.argv.includes('--apply')
const slugs = process.argv.slice(2).filter(a => !a.startsWith('--'))
const COLUMNS: [string, string][] = [['emailSmtpUser', 'TEXT'], ['emailSmtpPassword', 'TEXT'], ['emailSmtpVerifiedAt', 'TIMESTAMP(3)']]

async function migrate(slug: string, url: string) {
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    const present = await db.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = 'User' AND column_name IN ('emailSmtpUser', 'emailSmtpPassword', 'emailSmtpVerifiedAt')`
    const have = new Set(present.map(p => p.column_name))
    console.log(`${slug}: ${COLUMNS.map(([c]) => `${c} ${have.has(c) ? 'present' : 'missing'}`).join(', ')}`)
    if (!apply) return
    for (const [col, type] of COLUMNS) await db.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "${col}" ${type}`)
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
