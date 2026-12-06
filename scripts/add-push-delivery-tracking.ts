// Adds the columns the push delivery tracking + WhatsApp reaction code needs, to EVERY active tenant DB
// in the central registry:
//   PushSubscription.lastSentAt / lastDeliveredAt   (src/lib/push.ts, src/lib/push-health.ts)
//   WhatsappMessage.reactionIn                       (src/lib/whatsapp-webhook.ts — without it EVERY
//                                                     WhatsApp message read/write fails: Prisma selects all columns)
// Additive and nullable: no existing row or column is changed, and the code running now doesn't read
// them. Safe to run twice (IF NOT EXISTS). One failing tenant doesn't stop the others.
//
//   npx tsx scripts/add-push-delivery-tracking.ts
//
// Run it BEFORE deploying the code that reads these columns.
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })
import { PrismaClient } from '@prisma/client'
import { PrismaClient as CentralClient } from '@prisma/central-client'

const WANTED = ['PushSubscription.lastDeliveredAt', 'PushSubscription.lastSentAt', 'WhatsappMessage.reactionIn']

// Built inside main(): imports are hoisted above dotenv.config(), so a client created at import time
// could miss CENTRAL_DATABASE_URL from .env / .env.local.
let centralDb: CentralClient

async function main() {
  centralDb = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { slug: true, databaseUrl: true } })
  let failed = 0
  for (const t of tenants) {
    const db = new PrismaClient({ datasources: { db: { url: t.databaseUrl } } })
    try {
      await db.$executeRawUnsafe(
        'ALTER TABLE "PushSubscription" ADD COLUMN IF NOT EXISTS "lastSentAt" TIMESTAMP(3), ADD COLUMN IF NOT EXISTS "lastDeliveredAt" TIMESTAMP(3)',
      )
      await db.$executeRawUnsafe('ALTER TABLE "WhatsappMessage" ADD COLUMN IF NOT EXISTS "reactionIn" TEXT')
      const cols = await db.$queryRawUnsafe<{ t: string; c: string }[]>(
        `SELECT table_name AS t, column_name AS c FROM information_schema.columns
          WHERE (table_name = 'PushSubscription' AND column_name IN ('lastSentAt', 'lastDeliveredAt'))
             OR (table_name = 'WhatsappMessage' AND column_name = 'reactionIn')`,
      )
      const have = new Set(cols.map(r => `${r.t}.${r.c}`))
      const missing = WANTED.filter(w => !have.has(w))
      console.log(`${t.slug}: ${missing.length ? `STILL MISSING ${missing.join(', ')}` : 'all 3 columns present ✓'}`)
      if (missing.length) failed++
    } catch (e) {
      failed++
      console.error(`${t.slug}: FAILED ${(e as Error).message.split('\n')[0]}`)
    } finally {
      await db.$disconnect()
    }
  }
  if (failed) { console.error(`${failed} tenant(s) not done — do not deploy yet`); process.exitCode = 1 }
}

main().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => centralDb?.$disconnect())
