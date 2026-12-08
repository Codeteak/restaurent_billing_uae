-- Product catalog keyset sync: (updatedAt ASC, id ASC)
CREATE INDEX IF NOT EXISTS "Product_updatedAt_id_idx"
  ON "Product" ("updatedAt" ASC, "id" ASC);

-- Hot path: /orders list excludes VOID — partial index avoids scanning voids
CREATE INDEX IF NOT EXISTS "Order_active_createdAt_id_idx"
  ON "Order" ("createdAt" DESC, "id" DESC)
  WHERE status <> 'VOID';
