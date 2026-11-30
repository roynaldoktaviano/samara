-- Marketing › Sheet Sync Log (models SheetSyncRun / SheetSyncRow). Additive only — new tables, nothing dropped.
-- Run on every tenant DB (Samara + Siloina), or `npx prisma db push --skip-generate` per tenant.
CREATE TABLE IF NOT EXISTS "SheetSyncRun" (
    "id" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "brand" TEXT,
    "status" TEXT NOT NULL,
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rowsWritten" INTEGER NOT NULL DEFAULT 0,
    "rowsAlreadyThere" INTEGER NOT NULL DEFAULT 0,
    "rowsSkipped" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,
    "detail" JSONB,
    CONSTRAINT "SheetSyncRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SheetSyncRow" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "tab" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "conversionName" TEXT,
    "stage" TEXT,
    "conversionTime" TEXT,
    "value" DOUBLE PRECISION,
    "currency" TEXT,
    "row" JSONB NOT NULL,
    CONSTRAINT "SheetSyncRow_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SheetSyncRun_startedAt_idx" ON "SheetSyncRun"("startedAt");
CREATE INDEX IF NOT EXISTS "SheetSyncRun_job_startedAt_idx" ON "SheetSyncRun"("job", "startedAt");
CREATE INDEX IF NOT EXISTS "SheetSyncRow_runId_idx" ON "SheetSyncRow"("runId");
CREATE INDEX IF NOT EXISTS "SheetSyncRow_orderId_idx" ON "SheetSyncRow"("orderId");
ALTER TABLE "SheetSyncRow" ADD CONSTRAINT "SheetSyncRow_runId_fkey" FOREIGN KEY ("runId") REFERENCES "SheetSyncRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
