/**
 * Backfill DailySalesSummary from Order + Return history.
 * Usage: node scripts/backfill-daily-summary.mjs
 *
 * Business day = 05:00 → 05:00 Dubai (same as the app). The in-app Reports → Recalculate
 * does the same for a chosen range; this rebuilds every day and removes days with no sales.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

function num(v) {
  if (v == null) return 0;
  if (typeof v === "bigint") return Number(v);
  return Number(v);
}

async function main() {
  const [orderDays, returnDays] = await Promise.all([
    prisma.$queryRaw`
      SELECT to_char(((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dubai') - INTERVAL '5 hours', 'YYYYMMDD') AS date_key,
             COUNT(*) FILTER (WHERE o.status <> 'VOID')::int AS total_orders,
             COUNT(*) FILTER (WHERE o.status <> 'VOID' AND o."paymentMethod" = 'CARD')::int AS card_orders,
             COUNT(*) FILTER (WHERE o.status <> 'VOID' AND (o."paymentMethod" = 'CASH' OR o."cashPaid" IS NOT NULL))::int AS cash_orders,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."grandTotal" * 100) ELSE 0 END), 0)::bigint AS gross_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."totalTax" * 100) ELSE 0 END), 0)::bigint AS vat_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' AND o."paymentMethod" = 'CARD' THEN ROUND((o."grandTotal" - COALESCE(o."cashPaid", 0)) * 100) ELSE 0 END), 0)::bigint AS card_fils,
             COALESCE(SUM(CASE WHEN o.status = 'VOID' THEN 0 WHEN o."paymentMethod" = 'CASH' THEN ROUND(o."grandTotal" * 100) ELSE ROUND(COALESCE(o."cashPaid", 0) * 100) END), 0)::bigint AS cash_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."packagingGross" * 100) ELSE 0 END), 0)::bigint AS pack_g_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."packagingTax" * 100) ELSE 0 END), 0)::bigint AS pack_v_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."extraChargeGross" * 100) ELSE 0 END), 0)::bigint AS extra_g_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."extraChargeTax" * 100) ELSE 0 END), 0)::bigint AS extra_v_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."discountGross" * 100) ELSE 0 END), 0)::bigint AS discount_fils,
             COUNT(*) FILTER (WHERE o.status <> 'VOID' AND o."discountGross" > 0)::int AS discount_orders
      FROM "Order" o
      GROUP BY 1
    `,
    prisma.$queryRaw`
      SELECT to_char(((r."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dubai') - INTERVAL '5 hours', 'YYYYMMDD') AS date_key,
             COUNT(*)::int AS returns_count,
             COALESCE(SUM(ROUND(ABS(r."grandTotal") * 100)), 0)::bigint AS returns_fils,
             COALESCE(SUM(ROUND(ABS(r."totalTax") * 100)), 0)::bigint AS returns_vat_fils,
             COALESCE(SUM(ROUND(r."packagingGross" * 100)), 0)::bigint AS pack_g_fils,
             COALESCE(SUM(ROUND(r."packagingTax" * 100)), 0)::bigint AS pack_v_fils,
             COALESCE(SUM(ROUND(r."extraChargeGross" * 100)), 0)::bigint AS extra_g_fils,
             COALESCE(SUM(ROUND(r."extraChargeTax" * 100)), 0)::bigint AS extra_v_fils
      FROM "Return" r
      JOIN "Order" o ON o.id = r."orderId"
      WHERE o.status <> 'VOID'
      GROUP BY 1
    `,
  ]);

  const byKey = new Map();
  for (const row of orderDays) {
    byKey.set(row.date_key, {
      totalOrders: num(row.total_orders),
      cardOrders: num(row.card_orders),
      cashOrders: num(row.cash_orders),
      grossSalesFils: num(row.gross_fils),
      totalVatFils: num(row.vat_fils),
      cardSalesFils: num(row.card_fils),
      cashSalesFils: num(row.cash_fils),
      returnsCount: 0,
      returnsTotalFils: 0,
      returnsVatFils: 0,
      packagingGrossFils: num(row.pack_g_fils),
      packagingVatFils: num(row.pack_v_fils),
      extraGrossFils: num(row.extra_g_fils),
      extraVatFils: num(row.extra_v_fils),
      discountFils: num(row.discount_fils),
      discountOrders: num(row.discount_orders),
    });
  }
  for (const row of returnDays) {
    const cur = byKey.get(row.date_key) ?? {
      totalOrders: 0,
      cardOrders: 0,
      cashOrders: 0,
      grossSalesFils: 0,
      totalVatFils: 0,
      cardSalesFils: 0,
      cashSalesFils: 0,
      returnsCount: 0,
      returnsTotalFils: 0,
      returnsVatFils: 0,
      packagingGrossFils: 0,
      packagingVatFils: 0,
      extraGrossFils: 0,
      extraVatFils: 0,
      discountFils: 0,
      discountOrders: 0,
    };
    cur.returnsCount = num(row.returns_count);
    cur.returnsTotalFils = num(row.returns_fils);
    cur.returnsVatFils = num(row.returns_vat_fils);
    cur.packagingGrossFils += num(row.pack_g_fils);
    cur.packagingVatFils += num(row.pack_v_fils);
    cur.extraGrossFils += num(row.extra_g_fils);
    cur.extraVatFils += num(row.extra_v_fils);
    byKey.set(row.date_key, cur);
  }

  // Days that no longer have any sale (e.g. moved by the 5 AM business day) must not linger
  const removed = await prisma.dailySalesSummary.deleteMany({ where: { dateKey: { notIn: [...byKey.keys()] } } });
  if (removed.count) console.log("removed", removed.count, "empty day(s)");

  let n = 0;
  for (const [dateKey, v] of byKey) {
    await prisma.dailySalesSummary.upsert({
      where: { dateKey },
      create: {
        dateKey,
        ...v,
        netSalesFils: v.grossSalesFils - v.returnsTotalFils,
        totalVatFils: v.totalVatFils - v.returnsVatFils,
      },
      update: {
        ...v,
        netSalesFils: v.grossSalesFils - v.returnsTotalFils,
        totalVatFils: v.totalVatFils - v.returnsVatFils,
      },
    });
    n += 1;
  }
  console.log(`Backfilled ${n} DailySalesSummary day(s)`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
