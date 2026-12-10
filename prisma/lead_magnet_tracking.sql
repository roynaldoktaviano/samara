-- Lead Magnet › Sent log tracking (10 Dec 2026): opened / downloaded / per-request attribution.
-- Run on BOTH tenant DBs (Samara + Siloina) before deploying the code that uses these columns.

ALTER TABLE "LeadMagnetSend"
  ADD COLUMN IF NOT EXISTS "resendId" TEXT,
  ADD COLUMN IF NOT EXISTS "pdfUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "openedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "openCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "downloadedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastDownloadedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "downloadCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "tracking" JSONB;

CREATE INDEX IF NOT EXISTS "LeadMagnetSend_resendId_idx" ON "LeadMagnetSend"("resendId");

-- Backfill for sends made before this change (so their later "opened" events still match):
-- the Resend id was already kept on the Chat › Email copy of the auto email.
UPDATE "LeadMagnetSend" s
SET "resendId" = m."providerMessageId"
FROM "EmailInboxMessage" m
WHERE s."resendId" IS NULL
  AND s."status" = 'SENT'
  AND s."conversationId" = m."conversationId"
  AND m."direction" = 'OUT'
  AND m."providerMessageId" IS NOT NULL
  AND m."sentByName" LIKE '%lead magnet (auto email)'
  AND abs(extract(epoch FROM (m."createdAt" - s."sentAt"))) < 120;

-- Their PDF link (for the detail panel) from the destination they used.
UPDATE "LeadMagnetSend" s
SET "pdfUrl" = d."pdfUrl"
FROM "LeadMagnetDestination" d
WHERE s."pdfUrl" IS NULL AND s."destinationRuleId" = d."id" AND s."status" = 'SENT';
