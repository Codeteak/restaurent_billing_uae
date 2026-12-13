-- Add-ons / modifiers catalog
CREATE TABLE "Modifier" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAlt" TEXT,
    "groupName" TEXT NOT NULL DEFAULT 'Add-ons',
    "price" DECIMAL(10,2) NOT NULL,
    "categories" TEXT[],
    "maxQty" INTEGER NOT NULL DEFAULT 1,
    "exclusive" BOOLEAN NOT NULL DEFAULT false,
    "requiresCode" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Modifier_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Modifier_code_key" ON "Modifier"("code");
CREATE INDEX "Modifier_isActive_sortOrder_idx" ON "Modifier"("isActive", "sortOrder");

-- Per-line add-on snapshot
ALTER TABLE "OrderItem" ADD COLUMN "modifiers" JSONB;

-- Idempotent checkout (retry after a lost response returns the same bill)
ALTER TABLE "Order" ADD COLUMN "clientRequestId" TEXT;
CREATE UNIQUE INDEX "Order_clientRequestId_key" ON "Order"("clientRequestId");

-- Supabase exposes the public schema over its Data API. The app connects as the
-- table owner (bypasses RLS), so enabling RLS with no policies only shuts that API out.
ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ShopSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Product" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Modifier" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Order" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OrderItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Return" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ReturnItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OrderCounter" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DailySalesSummary" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "_prisma_migrations" ENABLE ROW LEVEL SECURITY;
