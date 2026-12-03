-- Additive, backward-compatible migration for BUG-004 (OAuth hasPassword/googleId)
-- and BUG-007 (independent price vs stock notification enablement).

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "hasPassword" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "googleId" TEXT;

ALTER TABLE "Alert"
  ADD COLUMN IF NOT EXISTS "notifyPrice" BOOLEAN NOT NULL DEFAULT true;
