-- Till sessions (shifts) with opening / closing cash and a drawer ledger. Additive.
DO $$ BEGIN CREATE TYPE "ShiftStatus" AS ENUM ('OPEN', 'CLOSED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "ShiftEntryKind" AS ENUM ('SALE', 'EDIT', 'VOID', 'REFUND', 'CASH_IN', 'CASH_OUT'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "Shift" (
  "id" TEXT NOT NULL,
  "businessDate" TEXT NOT NULL,
  "status" "ShiftStatus" NOT NULL DEFAULT 'OPEN',
  "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "openedById" TEXT NOT NULL,
  "openingCash" DECIMAL(12,2) NOT NULL,
  "openingNote" TEXT,
  "closedAt" TIMESTAMP(3),
  "closedById" TEXT,
  "countedCash" DECIMAL(12,2),
  "expectedCash" DECIMAL(12,2),
  "cashVariance" DECIMAL(12,2),
  "closingNote" TEXT,
  "closingReport" JSONB,
  CONSTRAINT "Shift_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Shift_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Shift_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "Shift_businessDate_idx" ON "Shift"("businessDate");
CREATE INDEX IF NOT EXISTS "Shift_status_idx" ON "Shift"("status");
CREATE INDEX IF NOT EXISTS "Shift_openedAt_idx" ON "Shift"("openedAt" DESC);
-- Only one session can be open at a time (one shared drawer)
CREATE UNIQUE INDEX IF NOT EXISTS "Shift_one_open" ON "Shift"("status") WHERE "status" = 'OPEN';

CREATE TABLE IF NOT EXISTS "ShiftEntry" (
  "id" TEXT NOT NULL,
  "shiftId" TEXT,
  "businessDate" TEXT NOT NULL,
  "kind" "ShiftEntryKind" NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "orderId" TEXT,
  "returnId" TEXT,
  "reason" TEXT,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShiftEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ShiftEntry_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ShiftEntry_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ShiftEntry_shiftId_idx" ON "ShiftEntry"("shiftId");
CREATE INDEX IF NOT EXISTS "ShiftEntry_businessDate_idx" ON "ShiftEntry"("businessDate");
CREATE INDEX IF NOT EXISTS "ShiftEntry_orderId_idx" ON "ShiftEntry"("orderId");

ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "shiftId" TEXT;
DO $$ BEGIN
  ALTER TABLE "Order" ADD CONSTRAINT "Order_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS "Order_shiftId_idx" ON "Order"("shiftId");

ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'SHIFT_OPEN';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'SHIFT_CLOSE';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'CASH_MOVE';
