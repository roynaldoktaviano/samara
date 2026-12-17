// Marketing › Workflows: creates the tables Workflow, WorkflowEnrollment, WorkflowLog (17 Dec 2026).
// Only adds new tables, idempotent. Run it BEFORE deploying the code.
//
//   npx tsx scripts/migrate-workflows.ts                  # dry run, every active tenant
//   npx tsx scripts/migrate-workflows.ts samara --apply   # apply to one tenant
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const apply = process.argv.includes('--apply')
const slugs = process.argv.slice(2).filter(a => !a.startsWith('--'))

const fk = (table: string, col: string, ref: string) => `DO $$ BEGIN
  ALTER TABLE "${table}" ADD CONSTRAINT "${table}_${col}_fkey" FOREIGN KEY ("${col}") REFERENCES "${ref}"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$`

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "Workflow" (
    "id" TEXT NOT NULL, "name" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "trigger" JSONB, "steps" JSONB NOT NULL DEFAULT '[]', "settings" JSONB NOT NULL DEFAULT '{}',
    "activatedAt" TIMESTAMP(3), "createdById" TEXT, "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Workflow_pkey" PRIMARY KEY ("id"))`,
  `CREATE TABLE IF NOT EXISTS "WorkflowEnrollment" (
    "id" TEXT NOT NULL, "workflowId" TEXT NOT NULL, "eventKey" TEXT NOT NULL, "personKey" TEXT NOT NULL,
    "email" TEXT, "name" TEXT, "leadId" TEXT, "customerId" TEXT, "dealId" TEXT, "bookingId" TEXT,
    "isTest" BOOLEAN NOT NULL DEFAULT false, "status" TEXT NOT NULL DEFAULT 'ACTIVE', "stopReason" TEXT,
    "currentStepId" TEXT, "waitingStepId" TEXT, "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "wakeOnReply" BOOLEAN NOT NULL DEFAULT false, "attempts" INTEGER NOT NULL DEFAULT 0, "lockedUntil" TIMESTAMP(3),
    "unsubscribeToken" TEXT NOT NULL, "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "finishedAt" TIMESTAMP(3),
    CONSTRAINT "WorkflowEnrollment_pkey" PRIMARY KEY ("id"))`,
  `CREATE TABLE IF NOT EXISTS "WorkflowLog" (
    "id" TEXT NOT NULL, "workflowId" TEXT NOT NULL, "enrollmentId" TEXT NOT NULL, "stepId" TEXT NOT NULL,
    "stepType" TEXT NOT NULL, "status" TEXT NOT NULL, "message" TEXT, "resendId" TEXT,
    "openedAt" TIMESTAMP(3), "openCount" INTEGER NOT NULL DEFAULT 0, "clickedAt" TIMESTAMP(3), "clickCount" INTEGER NOT NULL DEFAULT 0,
    "bouncedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkflowLog_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "Workflow_status_idx" ON "Workflow"("status")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowEnrollment_unsubscribeToken_key" ON "WorkflowEnrollment"("unsubscribeToken")`,
  `CREATE INDEX IF NOT EXISTS "WorkflowEnrollment_workflowId_personKey_idx" ON "WorkflowEnrollment"("workflowId", "personKey")`,
  `CREATE INDEX IF NOT EXISTS "WorkflowEnrollment_status_nextRunAt_idx" ON "WorkflowEnrollment"("status", "nextRunAt")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowEnrollment_workflowId_eventKey_key" ON "WorkflowEnrollment"("workflowId", "eventKey")`,
  `CREATE INDEX IF NOT EXISTS "WorkflowLog_workflowId_createdAt_idx" ON "WorkflowLog"("workflowId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "WorkflowLog_resendId_idx" ON "WorkflowLog"("resendId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowLog_enrollmentId_stepId_key" ON "WorkflowLog"("enrollmentId", "stepId")`,
  fk('WorkflowEnrollment', 'workflowId', 'Workflow'),
  fk('WorkflowLog', 'workflowId', 'Workflow'),
  fk('WorkflowLog', 'enrollmentId', 'WorkflowEnrollment'),
]

async function migrate(slug: string, url: string) {
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    const have = (await db.$queryRaw<{ t: string }[]>`
      SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN ('Workflow', 'WorkflowEnrollment', 'WorkflowLog')`).map(r => r.t)
    console.log(`${slug}: ${have.length ? `already has ${have.join(', ')}` : 'none of the 3 workflow tables exist yet'}`)
    if (!apply) return
    await db.$transaction(STATEMENTS.map(s => db.$executeRawUnsafe(s)))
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
