-- Add-ons for specific items (e.g. chips choice only on Loaded Chips) and required choices
ALTER TABLE "Modifier" ADD COLUMN "productSkus" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Modifier" ADD COLUMN "required" BOOLEAN NOT NULL DEFAULT false;
