// Adds what the PR rejection-reply feature needs, to EVERY active tenant DB in the central registry:
//   PurchaseRequest.rejectionReason        (manager's reason, [id]/approval)
//   PurchaseRequestReply table             (requester ↔ manager conversation + photos, [id]/replies)
// Additive only: no existing row or column changes. Safe to run twice (IF NOT EXISTS).
//
//   npx tsx scripts/add-pr-rejection-replies.ts
//
// Run it BEFORE deploying the code — Prisma selects every PurchaseRequest column.
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })
import { PrismaClient } from '@prisma/client'
import { PrismaClient as CentralClient } from '@prisma/central-client'

const DDL = [
  'ALTER TABLE "PurchaseRequest" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT',
  `CREATE TABLE IF NOT EXISTS "PurchaseRequestReply" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "authorRole" TEXT NOT NULL,
    "message" TEXT,
    "imageKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseRequestReply_pkey" PRIMARY KEY ("id")
  )`,
  'CREATE INDEX IF NOT EXISTS "PurchaseRequestReply_requestId_idx" ON "PurchaseRequestReply"("requestId")',
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PurchaseRequestReply_requestId_fkey') THEN
      ALTER TABLE "PurchaseRequestReply" ADD CONSTRAINT "PurchaseRequestReply_requestId_fkey"
        FOREIGN KEY ("requestId") REFERENCES "PurchaseRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PurchaseRequestReply_authorId_fkey') THEN
      ALTER TABLE "PurchaseRequestReply" ADD CONSTRAINT "PurchaseRequestReply_authorId_fkey"
        FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
  END $$`,
]

async function main() {
  const centralDb = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { slug: true, databaseUrl: true } })
  let failed = 0
  for (const t of tenants) {
    const db = new PrismaClient({ datasources: { db: { url: t.databaseUrl } } })
    try {
      for (const sql of DDL) await db.$executeRawUnsafe(sql)
      const col = await db.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'PurchaseRequest' AND column_name = 'rejectionReason'`,
      )
      const tbl = await db.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM information_schema.tables WHERE table_name = 'PurchaseRequestReply'`,
      )
      const ok = Number(col[0].n) === 1 && Number(tbl[0].n) === 1
      console.log(`${t.slug}: ${ok ? 'rejectionReason + PurchaseRequestReply present ✓' : 'STILL MISSING'}`)
      if (!ok) failed++
    } catch (e) {
      failed++
      console.error(`${t.slug}: FAILED ${(e as Error).message.split('\n')[0]}`)
    } finally {
      await db.$disconnect()
    }
  }
  await centralDb.$disconnect()
  if (failed) process.exit(1)
}

main()
