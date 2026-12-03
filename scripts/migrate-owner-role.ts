// OWNER role (2026-12-02): ADMIN sees every menu except People & HR; OWNER = ADMIN + HR.
// Raw, idempotent SQL instead of `prisma db push` (tenants lag the schema by unrelated changes).
//
//   npx tsx scripts/migrate-owner-role.ts                           # dry run: enum state + who would become OWNER
//   npx tsx scripts/migrate-owner-role.ts samara --enum             # add the OWNER enum value (safe any time)
//   npx tsx scripts/migrate-owner-role.ts samara --assign           # set the owner accounts' role to OWNER
//
// Run --assign only AFTER the code that knows OWNER is deployed: the old code treats an OWNER
// session as an unknown role, so those people would lose admin access until the deploy.
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const doEnum = process.argv.includes('--enum')
const doAssign = process.argv.includes('--assign')
const slugs = process.argv.slice(2).filter(a => !a.startsWith('--'))

// Owners: Marc, Fresa, Roy (developer). Jay stays ADMIN. Matched by login email.
const OWNER_EMAILS = (process.env.OWNER_EMAILS ?? 'marc@samarayachting.com,fresa@samarayachting.com,roy@samarayachting.com')
  .split(',').map(e => e.trim().toLowerCase()).filter(Boolean)

async function migrate(slug: string, url: string) {
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    const [e] = await db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'Role' AND e.enumlabel = 'OWNER'`
    const hasEnum = Number(e.n) > 0
    console.log(`${slug}: Role.OWNER ${hasEnum ? 'present' : 'MISSING'}`)
    if (doEnum && !hasEnum) {
      await db.$executeRawUnsafe(`ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'OWNER' AFTER 'ADMIN'`)
      console.log(`✓ ${slug}: OWNER enum value added`)
    }

    const users = await db.$queryRaw<{ id: string; email: string; name: string | null; role: string }[]>`
      SELECT id, email, name, role::text AS role FROM "User" WHERE lower(email) = ANY(${OWNER_EMAILS}) ORDER BY email`
    const missing = OWNER_EMAILS.filter(m => !users.some(u => u.email.toLowerCase() === m))
    for (const u of users) console.log(`  ${u.email} (${u.name ?? '—'}): ${u.role}${u.role === 'OWNER' ? '' : ' → OWNER'}`)
    if (missing.length) console.log(`  not found in ${slug}: ${missing.join(', ')}`)

    if (doAssign) {
      if (!hasEnum && !doEnum) throw new Error('OWNER enum missing — run with --enum first')
      const ids = users.filter(u => u.role !== 'OWNER').map(u => u.id)
      if (ids.length) {
        const n = await db.$executeRaw`UPDATE "User" SET role = 'OWNER'::"Role" WHERE id = ANY(${ids})`
        console.log(`✓ ${slug}: ${n} user(s) set to OWNER`)
      }
    }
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
    try { await migrate(t.slug, t.databaseUrl) } catch (err) { failed++; console.error(`✗ ${t.slug}:`, err instanceof Error ? err.message : err) }
  }
  process.exit(failed ? 1 : 0)
})()
