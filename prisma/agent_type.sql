-- Agent type: Reseller vs Commission Based (each will get its own T&C).
-- Additive only: new enum + new column with a default. Existing agents become COMMISSION_BASED.
-- Run on BOTH tenant DBs (Samara + Siloina).
DO $$ BEGIN
  CREATE TYPE "AgentType" AS ENUM ('RESELLER', 'COMMISSION_BASED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "agentType" "AgentType" NOT NULL DEFAULT 'COMMISSION_BASED';
