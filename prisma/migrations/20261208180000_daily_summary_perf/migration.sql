-- Drop superseded Order indexes (replaced by sorted composites below)
DROP INDEX IF EXISTS "Order_createdAt_status_idx";
DROP INDEX IF EXISTS "Order_createdAt_id_idx";
DROP INDEX IF EXISTS "Order_paymentMethod_createdAt_idx";

-- Keyset pagination
CREATE INDEX IF NOT EXISTS "Order_createdAt_id_idx"
  ON "Order" ("createdAt" DESC, "id" DESC);

-- Status / payment filters
CREATE INDEX IF NOT EXISTS "Order_status_createdAt_idx"
  ON "Order" ("status", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "Order_paymentMethod_createdAt_idx"
  ON "Order" ("paymentMethod", "createdAt" DESC);

-- Phone search
CREATE INDEX IF NOT EXISTS "Order_customerPhone_idx"
  ON "Order" ("customerPhone");

-- Product catalog
DROP INDEX IF EXISTS "Product_isActive_category_idx";
CREATE INDEX IF NOT EXISTS "Product_isActive_category_name_idx"
  ON "Product" ("isActive", "category", "name");

-- OrderItem FK / product analytics helper
CREATE INDEX IF NOT EXISTS "OrderItem_orderId_idx" ON "OrderItem" ("orderId");
CREATE INDEX IF NOT EXISTS "OrderItem_productId_idx" ON "OrderItem" ("productId");

-- Pre-aggregated daily sales (Asia/Dubai dateKey)
CREATE TABLE IF NOT EXISTS "DailySalesSummary" (
  "dateKey"          TEXT NOT NULL,
  "totalOrders"      INTEGER NOT NULL DEFAULT 0,
  "cardOrders"       INTEGER NOT NULL DEFAULT 0,
  "cashOrders"       INTEGER NOT NULL DEFAULT 0,
  "grossSalesFils"   INTEGER NOT NULL DEFAULT 0,
  "netSalesFils"     INTEGER NOT NULL DEFAULT 0,
  "totalVatFils"     INTEGER NOT NULL DEFAULT 0,
  "cardSalesFils"    INTEGER NOT NULL DEFAULT 0,
  "cashSalesFils"    INTEGER NOT NULL DEFAULT 0,
  "returnsCount"     INTEGER NOT NULL DEFAULT 0,
  "returnsTotalFils" INTEGER NOT NULL DEFAULT 0,
  "returnsVatFils"   INTEGER NOT NULL DEFAULT 0,
  "updatedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DailySalesSummary_pkey" PRIMARY KEY ("dateKey")
);
