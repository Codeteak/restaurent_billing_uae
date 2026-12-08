import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const indexes = await prisma.$queryRaw`
  SELECT tablename, indexname
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename IN ('Order', 'ReturnItem', 'Product', 'OrderItem', 'Return')
  ORDER BY tablename, indexname
`;

console.log("--- Indexes ---");
for (const row of indexes) {
  console.log(`${row.tablename}\t${row.indexname}`);
}

const needed = [
  "Order_createdAt_id_idx",
  "ReturnItem_orderItemId_idx",
  "Product_updatedAt_idx",
];
const names = new Set(indexes.map((r) => r.indexname));
console.log("\n--- Perf migration check ---");
for (const n of needed) {
  console.log(`${n}: ${names.has(n) ? "OK" : "MISSING"}`);
}

await prisma.$disconnect();
