-- Track packaging / extra charge VAT breakdown on daily rollup
ALTER TABLE "DailySalesSummary"
  ADD COLUMN IF NOT EXISTS "packagingGrossFils" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "packagingVatFils" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "extraGrossFils" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "extraVatFils" INTEGER NOT NULL DEFAULT 0;
