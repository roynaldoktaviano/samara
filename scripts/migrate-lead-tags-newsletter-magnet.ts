// Lead tags (Form Lead / Lead Magnet) + Lead.marketingStatus + Newsletter subscribers + Lead Magnet
// templates/destinations/sends, 2026-12-09. Raw, idempotent SQL instead of `prisma db push` (other
// schema changes are pending their own deploy). Everything is additive / nullable, so the deployed
// code keeps working before the new build goes out.
//   npx tsx scripts/migrate-lead-tags-newsletter-magnet.ts                  # dry run, every active tenant
//   npx tsx scripts/migrate-lead-tags-newsletter-magnet.ts --apply          # apply to every active tenant
//   npx tsx scripts/migrate-lead-tags-newsletter-magnet.ts samara --apply   # apply to one tenant
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const apply = process.argv.includes('--apply')
const slugs = process.argv.slice(2).filter(a => !a.startsWith('--'))

const STATEMENTS = [
  `ALTER TYPE "RecipientSourceType" ADD VALUE IF NOT EXISTS 'SUBSCRIBER'`,
  `ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "leadTag" TEXT`,
  `ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "marketingStatus" TEXT`,
  `ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "marketingStatusAt" TIMESTAMP(3)`,
  `CREATE INDEX IF NOT EXISTS "Lead_leadTag_idx" ON "Lead"("leadTag")`,
  `CREATE TABLE IF NOT EXISTS "NewsletterSubscriber" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "brand" TEXT,
    "source" TEXT NOT NULL DEFAULT 'NEWSLETTER',
    "subscribedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consent" BOOLEAN NOT NULL DEFAULT true,
    "consentText" TEXT,
    "website" TEXT,
    "pageUrl" TEXT,
    "formId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SUBSCRIBED',
    "unsubscribedAt" TIMESTAMP(3),
    "isJunk" BOOLEAN NOT NULL DEFAULT false,
    "junkReason" TEXT,
    "rawPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "NewsletterSubscriber_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "NewsletterSubscriber_email_key" ON "NewsletterSubscriber"("email")`,
  `CREATE INDEX IF NOT EXISTS "NewsletterSubscriber_status_idx" ON "NewsletterSubscriber"("status")`,
  `CREATE INDEX IF NOT EXISTS "NewsletterSubscriber_brand_idx" ON "NewsletterSubscriber"("brand")`,
  `CREATE INDEX IF NOT EXISTS "NewsletterSubscriber_subscribedAt_idx" ON "NewsletterSubscriber"("subscribedAt")`,
  `CREATE TABLE IF NOT EXISTS "LeadMagnetTemplate" (
    "id" TEXT NOT NULL,
    "brand" "WhatsappBrand" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "subject" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "heroImageUrl" TEXT,
    "websiteUrl" TEXT,
    "instagramUrl" TEXT,
    "whatsappUrl" TEXT,
    "companyAddress" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LeadMagnetTemplate_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "LeadMagnetTemplate_brand_key" ON "LeadMagnetTemplate"("brand")`,
  `CREATE TABLE IF NOT EXISTS "LeadMagnetDestination" (
    "id" TEXT NOT NULL,
    "brand" "WhatsappBrand" NOT NULL,
    "name" TEXT NOT NULL,
    "urlMatch" TEXT NOT NULL,
    "destinationId" TEXT,
    "pdfUrl" TEXT,
    "pdfTitle" TEXT,
    "pdfSizeBytes" INTEGER,
    "pdfPages" INTEGER,
    "heroImageUrl" TEXT,
    "subject" TEXT,
    "html" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LeadMagnetDestination_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "LeadMagnetDestination_brand_idx" ON "LeadMagnetDestination"("brand")`,
  `CREATE TABLE IF NOT EXISTS "LeadMagnetSend" (
    "id" TEXT NOT NULL,
    "leadId" TEXT,
    "customerId" TEXT,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "brand" "WhatsappBrand" NOT NULL,
    "destinationRuleId" TEXT,
    "destinationName" TEXT,
    "pageUrl" TEXT,
    "ownerId" TEXT,
    "conversationId" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "dealId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LeadMagnetSend_pkey" PRIMARY KEY ("id")
  )`,
  `ALTER TABLE "LeadMagnetTemplate" ADD COLUMN IF NOT EXISTS "senderName" TEXT`,
  `ALTER TABLE "LeadMagnetTemplate" ADD COLUMN IF NOT EXISTS "senderTitle" TEXT`,
  `ALTER TABLE "LeadMagnetTemplate" ADD COLUMN IF NOT EXISTS "senderEmail" TEXT`,
  `ALTER TABLE "LeadMagnetTemplate" ADD COLUMN IF NOT EXISTS "senderPhone" TEXT`,
  `ALTER TABLE "LeadMagnetTemplate" ADD COLUMN IF NOT EXISTS "replyTo" TEXT`,
  `ALTER TABLE "LeadMagnetSend" ADD COLUMN IF NOT EXISTS "subscriberId" TEXT`,
  `CREATE INDEX IF NOT EXISTS "LeadMagnetSend_email_idx" ON "LeadMagnetSend"("email")`,
  `CREATE INDEX IF NOT EXISTS "LeadMagnetSend_leadId_idx" ON "LeadMagnetSend"("leadId")`,
  `CREATE INDEX IF NOT EXISTS "LeadMagnetSend_status_idx" ON "LeadMagnetSend"("status")`,
  `CREATE INDEX IF NOT EXISTS "LeadMagnetSend_createdAt_idx" ON "LeadMagnetSend"("createdAt")`,
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LeadMagnetSend_leadId_fkey') THEN
      ALTER TABLE "LeadMagnetSend" ADD CONSTRAINT "LeadMagnetSend_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
  END $$`,
]

async function migrate(slug: string, url: string) {
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    const cols = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'Lead' AND column_name IN ('leadTag', 'marketingStatus', 'marketingStatusAt')`
    const tables = await db.$queryRaw<{ table_name: string }[]>`SELECT table_name FROM information_schema.tables WHERE table_name IN ('NewsletterSubscriber', 'LeadMagnetTemplate', 'LeadMagnetDestination', 'LeadMagnetSend')`
    const brandEnum = await db.$queryRaw<{ v: string }[]>`SELECT e.enumlabel AS v FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'WhatsappBrand'`
    console.log(`${slug}: Lead cols ${Number(cols[0].n)}/3, tables [${tables.map(t => t.table_name).join(', ') || 'none'}], WhatsappBrand = ${brandEnum.map(b => b.v).join('/')}`)
    if (!apply) return
    for (const sql of STATEMENTS) await db.$executeRawUnsafe(sql)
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
