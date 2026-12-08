-- Stable cursor / list sort
CREATE INDEX IF NOT EXISTS "Order_createdAt_id_idx" ON "Order" ("createdAt" DESC, "id" DESC);

-- Return qty aggregation by order line
CREATE INDEX IF NOT EXISTS "ReturnItem_orderItemId_idx" ON "ReturnItem" ("orderItemId");

-- POS incremental catalog sync (may already exist from init)
CREATE INDEX IF NOT EXISTS "Product_updatedAt_idx" ON "Product" ("updatedAt");

-- Redundant with @unique on orderNumber
DROP INDEX IF EXISTS "Order_orderNumber_idx";
