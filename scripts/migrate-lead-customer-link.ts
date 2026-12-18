/**
 * Lead.customerId + Lead.customerLinkSource — the Guest a lead is, so Leads, Guests, Subscribers and
 * the Sales Pipeline open one Contact profile (src/lib/customer-lead-link.ts), plus an index on
 * lower(CampaignRecipient.email) for the profile's Marketing tab. Additive DDL on every active
 * tenant (no `prisma db push`, other not-yet-pushed schema changes are left alone), then an AUTO
 * backfill, strongest evidence first:
 *   1. the lead's booking → its guest
 *   2. a deal of the lead tied to a guest (newest)
 *   3. exact email (case-insensitive) → newest guest with it
 *   4. exact E.164 phone → newest guest with it
 * Only fills leads with no decision yet (customerId and customerLinkSource both null). Raw SQL, so
 * Lead.updatedAt doesn't move. Soft-deleted leads / guests are skipped.
 *
 * Dry run: npx tsx scripts/migrate-lead-customer-link.ts            (counts only, no writes, no DDL)
 * Apply:   npx tsx scripts/migrate-lead-customer-link.ts --apply
 * One tenant: add --tenant=<slug>
 */
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const APPLY = process.argv.includes('--apply')
const ONLY = process.argv.find(a => a.startsWith('--tenant='))?.slice('--tenant='.length)

const DDL = [
  `ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "customerId" TEXT`,
  `ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "customerLinkSource" TEXT`,
  `CREATE INDEX IF NOT EXISTS "Lead_customerId_idx" ON "Lead"("customerId")`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Lead_customerId_fkey') THEN
       ALTER TABLE "Lead" ADD CONSTRAINT "Lead_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
     END IF;
   END $$`,
  // Contact profile › Marketing looks campaign emails up by address (/api/contacts/marketing)
  `CREATE INDEX IF NOT EXISTS "CampaignRecipient_email_lower_idx" ON "CampaignRecipient"(lower(email))`,
  `CREATE INDEX IF NOT EXISTS "NewsletterRecipient_email_lower_idx" ON "NewsletterRecipient"(lower(email))`,
]

// One candidate per lead per step; DISTINCT ON keeps the best (newest) guest.
const STEPS: { name: string; sql: (undecided: string) => string }[] = [
  {
    name: 'booking',
    sql: u => `SELECT l.id AS "leadId", b."customerId" AS "customerId"
      FROM "Lead" l JOIN "Booking" b ON b.id = l."bookingId" JOIN "Customer" c ON c.id = b."customerId" AND c."deletedAt" IS NULL
      WHERE l."deletedAt" IS NULL AND ${u}`,
  },
  {
    name: 'deal',
    sql: u => `SELECT DISTINCT ON (l.id) l.id AS "leadId", d."customerId" AS "customerId"
      FROM "Lead" l JOIN "Deal" d ON d."leadId" = l.id AND d."deletedAt" IS NULL AND d."customerId" IS NOT NULL
      JOIN "Customer" c ON c.id = d."customerId" AND c."deletedAt" IS NULL
      WHERE l."deletedAt" IS NULL AND ${u}
      ORDER BY l.id, d."createdAt" DESC`,
  },
  {
    name: 'email',
    sql: u => `SELECT DISTINCT ON (l.id) l.id AS "leadId", c.id AS "customerId"
      FROM "Lead" l JOIN "Customer" c ON c."deletedAt" IS NULL AND lower(trim(c.email)) = lower(trim(l.email))
      WHERE l."deletedAt" IS NULL AND trim(coalesce(l.email, '')) <> '' AND ${u}
      ORDER BY l.id, c."createdAt" DESC`,
  },
  {
    name: 'phone',
    sql: u => `SELECT DISTINCT ON (l.id) l.id AS "leadId", c.id AS "customerId"
      FROM "Lead" l JOIN "Customer" c ON c."deletedAt" IS NULL AND c."phoneE164" = l."phoneE164"
      WHERE l."deletedAt" IS NULL AND l."phoneE164" IS NOT NULL AND ${u}
      ORDER BY l.id, c."createdAt" DESC`,
  },
]

async function run(slug: string, db: PrismaClient) {
  const hasColumn = (await db.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'Lead' AND column_name = 'customerId'`,
  ))[0].n > BigInt(0)
  if (APPLY) for (const sql of DDL) await db.$executeRawUnsafe(sql)
  const canFilter = hasColumn || APPLY
  const undecided = canFilter ? `l."customerId" IS NULL AND l."customerLinkSource" IS NULL` : 'TRUE'

  const total = Number((await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "Lead" WHERE "deletedAt" IS NULL`))[0].n)
  console.log(`\n── ${slug}: ${total} lead(s)${hasColumn ? '' : ' — columns not there yet' + (APPLY ? ' (added now)' : ' (dry run counts every lead)')}`)

  const taken = new Set<string>()
  let linked = 0
  for (const step of STEPS) {
    const rows = (await db.$queryRawUnsafe<{ leadId: string; customerId: string }[]>(step.sql(undecided)))
      .filter(r => !taken.has(r.leadId))
    rows.forEach(r => taken.add(r.leadId))
    console.log(`  ${step.name.padEnd(8)} ${rows.length}`)
    if (!APPLY) continue
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500)
      linked += await db.$executeRawUnsafe(
        `UPDATE "Lead" l SET "customerId" = v.cid, "customerLinkSource" = 'AUTO'
         FROM (SELECT unnest($1::text[]) AS lid, unnest($2::text[]) AS cid) v
         WHERE l.id = v.lid AND l."customerId" IS NULL AND l."customerLinkSource" IS NULL`,
        chunk.map(r => r.leadId), chunk.map(r => r.customerId),
      )
    }
  }
  console.log(`  → ${taken.size} lead(s) ${APPLY ? `linked (${linked} written)` : 'would be linked'}, ${total - taken.size} stay without a guest`)
}

async function main() {
  const central = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await central.tenant.findMany({ where: { isActive: true, ...(ONLY && { slug: ONLY }) }, select: { slug: true, databaseUrl: true } })
  await central.$disconnect()
  console.log(APPLY ? 'APPLY' : 'DRY RUN (add --apply to write)')
  for (const t of tenants) {
    const db = new PrismaClient({ datasources: { db: { url: t.databaseUrl } } })
    try {
      await run(t.slug, db)
    } catch (e) {
      console.error(`✗ ${t.slug}:`, (e as Error).message)
    } finally {
      await db.$disconnect()
    }
  }
}

main().catch(e => { console.error(e); process.exit(1) })
