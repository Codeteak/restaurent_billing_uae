-- Bill paid part in cash, part by card. Additive: NULL (every existing bill) = one payment type.
-- A split bill keeps "paymentMethod" = 'CARD'; its card part = "grandTotal" - "cashPaid".
SET lock_timeout = '5s';
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "cashPaid" DECIMAL(12,2);
DO $$ BEGIN
  ALTER TABLE "Order" ADD CONSTRAINT "Order_cashPaid_check"
    CHECK ("cashPaid" IS NULL OR ("paymentMethod" = 'CARD' AND "cashPaid" > 0 AND "cashPaid" < "grandTotal"));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
