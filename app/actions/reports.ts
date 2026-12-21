"use server";

import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { reportRangeSchema } from "@/lib/validation";
import {
  addDubaiDays,
  dubaiDateKey,
  dubaiDayRange,
  endOfDubaiDay,
  parseDubaiDateInput,
  startOfDubaiDay,
  startOfDubaiMonth,
} from "@/lib/timezone";
import { Prisma } from "@prisma/client";

export type ReportPreset = "today" | "yesterday" | "last7" | "month" | "custom";

const PRODUCT_UI_CAP = 100;
const MAX_RANGE_DAYS = 366;

function resolveRange(preset: ReportPreset, from?: string, to?: string) {
  const now = new Date();
  if (preset === "today") return { start: startOfDubaiDay(now), end: endOfDubaiDay(now) };
  if (preset === "yesterday") {
    const y = addDubaiDays(now, -1);
    return { start: startOfDubaiDay(y), end: endOfDubaiDay(y) };
  }
  if (preset === "last7") {
    return {
      start: startOfDubaiDay(addDubaiDays(now, -6)),
      end: endOfDubaiDay(now),
    };
  }
  if (preset === "month") {
    return { start: startOfDubaiMonth(now), end: endOfDubaiDay(now) };
  }
  const f = from ? parseDubaiDateInput(from) : now;
  const t = to ? parseDubaiDateInput(to) : now;
  return dubaiDayRange(f, t);
}

function parseReportInput(input: { preset: ReportPreset; from?: string; to?: string }) {
  const parsed = reportRangeSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || "Invalid report range");
  }
  const range = resolveRange(parsed.data.preset, parsed.data.from, parsed.data.to);
  const spanMs = range.end.getTime() - range.start.getTime();
  if (spanMs > MAX_RANGE_DAYS * 24 * 60 * 60 * 1000) {
    throw new Error(`Report range cannot exceed ${MAX_RANGE_DAYS} days`);
  }
  return range;
}

function filsToAedString(fils: number): string {
  return (fils / 100).toFixed(2);
}

function num(v: unknown): number {
  if (v == null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  return Number(v);
}

type RollupRow = {
  total_orders: number | bigint;
  card_orders: number | bigint;
  cash_orders: number | bigint;
  gross_fils: number | bigint;
  net_fils: number | bigint;
  vat_fils: number | bigint;
  card_fils: number | bigint;
  cash_fils: number | bigint;
  returns_count: number | bigint;
  returns_fils: number | bigint;
  returns_vat_fils: number | bigint;
  pack_g_fils: number | bigint;
  pack_v_fils: number | bigint;
  extra_g_fils: number | bigint;
  extra_v_fils: number | bigint;
  discount_fils: number | bigint;
  discount_orders: number | bigint;
};

type ModeVatRow = {
  card_vat_fils: number | bigint;
  cash_vat_fils: number | bigint;
  split_orders: number | bigint;
};

type SkuAggRow = {
  sku: string;
  name: string | null;
  nameAlt: string | null;
  category: string | null;
  units: number | bigint;
  gross: unknown;
  vat: unknown;
  net: unknown;
  gross_denom: unknown;
};

type AddonRow = {
  code: string;
  name: string;
  units: number | bigint;
  gross: unknown;
};

type SlowRow = {
  sku: string;
  name: string;
  nameAlt: string | null;
  category: string;
};

/**
 * Fast core summary from DailySalesSummary rollup (1 SUM query, <5ms typical).
 */
export async function getSalesSummaryAction(input: {
  preset: ReportPreset;
  from?: string;
  to?: string;
}) {
  await requireRole(["ADMIN"]);
  const { start, end } = parseReportInput(input);
  const fromKey = dubaiDateKey(start);
  const toKey = dubaiDateKey(end);

  const [rows, modeVat] = await Promise.all([
    prisma.$queryRaw<RollupRow[]>`
    SELECT
      COALESCE(SUM("totalOrders"), 0)::int AS total_orders,
      COALESCE(SUM("cardOrders"), 0)::int AS card_orders,
      COALESCE(SUM("cashOrders"), 0)::int AS cash_orders,
      COALESCE(SUM("grossSalesFils"), 0)::bigint AS gross_fils,
      COALESCE(SUM("netSalesFils"), 0)::bigint AS net_fils,
      COALESCE(SUM("totalVatFils"), 0)::bigint AS vat_fils,
      COALESCE(SUM("cardSalesFils"), 0)::bigint AS card_fils,
      COALESCE(SUM("cashSalesFils"), 0)::bigint AS cash_fils,
      COALESCE(SUM("returnsCount"), 0)::int AS returns_count,
      COALESCE(SUM("returnsTotalFils"), 0)::bigint AS returns_fils,
      COALESCE(SUM("returnsVatFils"), 0)::bigint AS returns_vat_fils,
      COALESCE(SUM("packagingGrossFils"), 0)::bigint AS pack_g_fils,
      COALESCE(SUM("packagingVatFils"), 0)::bigint AS pack_v_fils,
      COALESCE(SUM("extraGrossFils"), 0)::bigint AS extra_g_fils,
      COALESCE(SUM("extraVatFils"), 0)::bigint AS extra_v_fils,
      COALESCE(SUM("discountFils"), 0)::bigint AS discount_fils,
      COALESCE(SUM("discountOrders"), 0)::int AS discount_orders
    FROM "DailySalesSummary"
    WHERE "dateKey" >= ${fromKey}
      AND "dateKey" <= ${toKey}
  `,
    // Rollup has no per-mode VAT; same filter as the rollup's order pass (sale date, non-void)
    prisma.$queryRaw<ModeVatRow[]>`
      SELECT
        COALESCE(SUM(v.vat - v.cash_vat), 0)::bigint AS card_vat_fils,
        COALESCE(SUM(v.cash_vat), 0)::bigint AS cash_vat_fils,
        COUNT(*) FILTER (WHERE v.split)::int AS split_orders
      FROM (
        SELECT ROUND(o."totalTax" * 100) AS vat,
               -- split bill: VAT shared in proportion to the cash part
               CASE WHEN o."paymentMethod" = 'CASH' THEN ROUND(o."totalTax" * 100)
                    WHEN o."cashPaid" IS NOT NULL THEN ROUND(o."totalTax" * 100 * o."cashPaid" / o."grandTotal")
                    ELSE 0 END AS cash_vat,
               o."cashPaid" IS NOT NULL AS split
        FROM "Order" o
        WHERE o."createdAt" >= ${start}
          AND o."createdAt" <= ${end}
          AND o.status <> 'VOID'
      ) v
    `,
  ]);

  const r = rows[0];
  const cardVat = num(modeVat[0]?.card_vat_fils);
  const cashVat = num(modeVat[0]?.cash_vat_fils);
  // Rollup "grossSalesFils" = bill totals AFTER discount (what was charged).
  const billedTotal = num(r?.gross_fils);
  const netSales = num(r?.net_fils);
  const totalVat = num(r?.vat_fils);
  const returnsTotal = num(r?.returns_fils);
  const returnsVat = num(r?.returns_vat_fils);
  const orderCount = num(r?.total_orders);
  const returnsCount = num(r?.returns_count);
  const cardGross = num(r?.card_fils);
  const cashGross = num(r?.cash_fils);
  const cardCount = num(r?.card_orders);
  const cashCount = num(r?.cash_orders);
  const packagingGross = num(r?.pack_g_fils);
  const packagingVat = num(r?.pack_v_fils);
  const extraGross = num(r?.extra_g_fils);
  const extraVat = num(r?.extra_v_fils);
  const discountTotal = num(r?.discount_fils);
  const discountCount = num(r?.discount_orders);
  const aov = orderCount ? netSales / orderCount / 100 : 0;
  // Gross sales = menu price of everything sold (before discounts and returns);
  // Net sales = Gross − Discounts − Returns = money actually kept.
  const grossSales = billedTotal + discountTotal;

  return {
    range: { start: start.toISOString(), end: end.toISOString() },
    returnsPolicy: "return.createdAt" as const,
    source: "DailySalesSummary" as const,
    kpis: {
      /** Menu price of everything sold — before discounts and returns. */
      grossSales: filsToAedString(grossSales),
      /** Bill totals as charged (after discounts, before returns) = Card + Cash bills. */
      billedTotal: filsToAedString(billedTotal),
      /** Gross − Discounts − Returns (incl. VAT). */
      netSales: filsToAedString(netSales),
      /** Net sales without VAT. */
      netSalesExclVat: filsToAedString(netSales - totalVat),
      totalVat: filsToAedString(totalVat),
      orderCount,
      aov: aov.toFixed(2),
      returnsTotal: filsToAedString(returnsTotal),
      returnsCount,
      packagingGross: filsToAedString(packagingGross),
      packagingVat: filsToAedString(packagingVat),
      extraChargeGross: filsToAedString(extraGross),
      extraChargeVat: filsToAedString(extraVat),
      /** Discounts given on bills sold in the range. */
      discountTotal: filsToAedString(discountTotal),
      discountCount,
      /** Same as grossSales (kept for older clients). */
      salesBeforeDiscount: filsToAedString(grossSales),
    },
    /** Bills paid part cash, part card: in both the Card and the Cash count, once in the total. */
    splitCount: num(modeVat[0]?.split_orders),
    payments: {
      card: {
        count: cardCount,
        net: filsToAedString(cardGross - cardVat),
        vat: filsToAedString(cardVat),
        total: filsToAedString(cardGross),
      },
      cash: {
        count: cashCount,
        net: filsToAedString(cashGross - cashVat),
        vat: filsToAedString(cashVat),
        total: filsToAedString(cashGross),
      },
      returns: {
        count: returnsCount,
        net: filsToAedString(-(returnsTotal - returnsVat)),
        vat: filsToAedString(-returnsVat),
        total: filsToAedString(-returnsTotal),
      },
      /** Card + Cash − Returns; equals Net Sales when the rollup is in sync. */
      total: {
        count: orderCount,
        net: filsToAedString(cardGross + cashGross - returnsTotal - (cardVat + cashVat - returnsVat)),
        vat: filsToAedString(cardVat + cashVat - returnsVat),
        total: filsToAedString(cardGross + cashGross - returnsTotal),
      },
    },
    reconcile: {
      cardPlusCashGross: filsToAedString(cardGross + cashGross),
      equalsGross: Math.abs(cardGross + cashGross - billedTotal) < 1,
      cardNetPlusCashNet: filsToAedString(cardGross + cashGross - returnsTotal),
      equalsNetSales: Math.abs(cardGross + cashGross - returnsTotal - netSales) < 1,
      equalsVat: Math.abs(cardVat + cashVat - returnsVat - totalVat) < 1,
    },
  };
}

/**
 * Rebuild DailySalesSummary from Order + Return for a Dubai date range (admin verify).
 * One FILTER aggregate pass + upserts — use when rollup drifts.
 */
export async function recalculateSalesSummaryAction(input: {
  preset: ReportPreset;
  from?: string;
  to?: string;
}) {
  await requireRole(["ADMIN"]);
  const { start, end } = parseReportInput(input);
  const fromKey = dubaiDateKey(start);
  const toKey = dubaiDateKey(end);
  const days = await prisma.$transaction(
    (tx) => rebuildDailySummary(tx, start, end, fromKey, toKey),
    { timeout: 30_000 }
  );
  return { ok: true as const, days, fromKey, toKey };
}

async function rebuildDailySummary(
  tx: Prisma.TransactionClient,
  start: Date,
  end: Date,
  fromKey: string,
  toKey: string
): Promise<number> {
  type DayAgg = {
    date_key: string;
    total_orders: number | bigint;
    card_orders: number | bigint;
    cash_orders: number | bigint;
    gross_fils: number | bigint;
    vat_fils: number | bigint;
    card_fils: number | bigint;
    cash_fils: number | bigint;
    pack_g_fils: number | bigint;
    pack_v_fils: number | bigint;
    extra_g_fils: number | bigint;
    extra_v_fils: number | bigint;
    discount_fils: number | bigint;
    discount_orders: number | bigint;
  };

  type RetDayAgg = {
    date_key: string;
    returns_count: number | bigint;
    returns_fils: number | bigint;
    returns_vat_fils: number | bigint;
    pack_g_fils: number | bigint;
    pack_v_fils: number | bigint;
    extra_g_fils: number | bigint;
    extra_v_fils: number | bigint;
  };

  // Day key = business day (05:00 → 05:00 Dubai), same as dubaiDateKey (BUSINESS_DAY_START_HOUR = 5).
  // EXCLUSIVE lock: concurrent order/return deltas wait, so a sale can't land between
  // the aggregate read and the overwrite (it applies on top after commit instead).
  await tx.$executeRaw`LOCK TABLE "DailySalesSummary" IN EXCLUSIVE MODE`;
  const orderDays = await tx.$queryRaw<DayAgg[]>`
      SELECT to_char(((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dubai') - interval '5 hours', 'YYYYMMDD') AS date_key,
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
      WHERE o."createdAt" >= ${start}
        AND o."createdAt" <= ${end}
      GROUP BY 1
  `;
  const returnDays = await tx.$queryRaw<RetDayAgg[]>`
      SELECT to_char(((r."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dubai') - interval '5 hours', 'YYYYMMDD') AS date_key,
             COUNT(*)::int AS returns_count,
             COALESCE(SUM(ROUND(ABS(r."grandTotal") * 100)), 0)::bigint AS returns_fils,
             COALESCE(SUM(ROUND(ABS(r."totalTax") * 100)), 0)::bigint AS returns_vat_fils,
             COALESCE(SUM(ROUND(r."packagingGross" * 100)), 0)::bigint AS pack_g_fils,
             COALESCE(SUM(ROUND(r."packagingTax" * 100)), 0)::bigint AS pack_v_fils,
             COALESCE(SUM(ROUND(r."extraChargeGross" * 100)), 0)::bigint AS extra_g_fils,
             COALESCE(SUM(ROUND(r."extraChargeTax" * 100)), 0)::bigint AS extra_v_fils
      FROM "Return" r
      JOIN "Order" o ON o.id = r."orderId"
      WHERE r."createdAt" >= ${start}
        AND r."createdAt" <= ${end}
        AND o.status <> 'VOID'
      GROUP BY 1
  `;

  const byKey = new Map<
    string,
    {
      totalOrders: number;
      cardOrders: number;
      cashOrders: number;
      grossSalesFils: number;
      totalVatFils: number;
      cardSalesFils: number;
      cashSalesFils: number;
      returnsCount: number;
      returnsTotalFils: number;
      returnsVatFils: number;
      packagingGrossFils: number;
      packagingVatFils: number;
      extraGrossFils: number;
      extraVatFils: number;
      discountFils: number;
      discountOrders: number;
    }
  >();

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
    // Return fee columns are signed (negative on full return) — add into rollup net fees
    cur.packagingGrossFils += num(row.pack_g_fils);
    cur.packagingVatFils += num(row.pack_v_fils);
    cur.extraGrossFils += num(row.extra_g_fils);
    cur.extraVatFils += num(row.extra_v_fils);
    byKey.set(row.date_key, cur);
  }

  const rows = [...byKey.entries()];
  // Days with no remaining activity must not keep stale totals
  await tx.$executeRaw`
    DELETE FROM "DailySalesSummary"
    WHERE "dateKey" >= ${fromKey} AND "dateKey" <= ${toKey}
      AND NOT ("dateKey" = ANY(${rows.map(([k]) => k)}::text[]))
  `;
  if (rows.length > 0) {
    const values = rows.map(
      ([dateKey, v]) =>
        Prisma.sql`(
          ${dateKey},
          ${v.totalOrders}, ${v.cardOrders}, ${v.cashOrders},
          ${v.grossSalesFils}, ${v.grossSalesFils - v.returnsTotalFils}, ${v.totalVatFils - v.returnsVatFils},
          ${v.cardSalesFils}, ${v.cashSalesFils},
          ${v.returnsCount}, ${v.returnsTotalFils}, ${v.returnsVatFils},
          ${v.packagingGrossFils}, ${v.packagingVatFils},
          ${v.extraGrossFils}, ${v.extraVatFils},
          ${v.discountFils}, ${v.discountOrders},
          NOW()
        )`
    );
    await tx.$executeRaw`
      INSERT INTO "DailySalesSummary" (
        "dateKey",
        "totalOrders", "cardOrders", "cashOrders",
        "grossSalesFils", "netSalesFils", "totalVatFils",
        "cardSalesFils", "cashSalesFils",
        "returnsCount", "returnsTotalFils", "returnsVatFils",
        "packagingGrossFils", "packagingVatFils",
        "extraGrossFils", "extraVatFils",
        "discountFils", "discountOrders",
        "updatedAt"
      ) VALUES ${Prisma.join(values)}
      ON CONFLICT ("dateKey") DO UPDATE SET
        "totalOrders" = EXCLUDED."totalOrders",
        "cardOrders" = EXCLUDED."cardOrders",
        "cashOrders" = EXCLUDED."cashOrders",
        "grossSalesFils" = EXCLUDED."grossSalesFils",
        "netSalesFils" = EXCLUDED."netSalesFils",
        "totalVatFils" = EXCLUDED."totalVatFils",
        "cardSalesFils" = EXCLUDED."cardSalesFils",
        "cashSalesFils" = EXCLUDED."cashSalesFils",
        "returnsCount" = EXCLUDED."returnsCount",
        "returnsTotalFils" = EXCLUDED."returnsTotalFils",
        "returnsVatFils" = EXCLUDED."returnsVatFils",
        "packagingGrossFils" = EXCLUDED."packagingGrossFils",
        "packagingVatFils" = EXCLUDED."packagingVatFils",
        "extraGrossFils" = EXCLUDED."extraGrossFils",
        "extraVatFils" = EXCLUDED."extraVatFils",
        "discountFils" = EXCLUDED."discountFils",
        "discountOrders" = EXCLUDED."discountOrders",
        "updatedAt" = NOW()
    `;
  }
  return rows.length;
}

/**
 * Heavy product-level analytics — one GROUP BY SQL, call only on demand.
 */
export async function getProductAnalyticsAction(input: {
  preset: ReportPreset;
  from?: string;
  to?: string;
}) {
  await requireRole(["ADMIN"]);
  const { start, end } = parseReportInput(input);

  const [skuRows, slowRows, addonRows] = await Promise.all([
    prisma.$queryRaw<SkuAggRow[]>`
      WITH sold AS (
        SELECT oi.sku,
               MAX(oi.name) AS name,
               MAX(oi."nameAlt") AS "nameAlt",
               SUM(oi.qty)::int AS units,
               SUM(oi."lineTotal") AS gross,
               SUM(oi."lineTax") AS vat,
               SUM(oi."lineBaseExclTax") AS net
        FROM "OrderItem" oi
        JOIN "Order" o ON o.id = oi."orderId"
        WHERE o."createdAt" >= ${start}
          AND o."createdAt" <= ${end}
          AND o.status <> 'VOID'
        GROUP BY oi.sku
      ),
      ret AS (
        SELECT ri.sku,
               SUM(ri.qty)::int AS units,
               SUM(ri."lineTotal") AS gross,
               SUM(ri."lineTax") AS vat,
               SUM(ri."lineBaseExclTax") AS net
        FROM "ReturnItem" ri
        JOIN "Return" r ON r.id = ri."returnId"
        JOIN "Order" o ON o.id = r."orderId"
        WHERE r."createdAt" >= ${start}
          AND r."createdAt" <= ${end}
          AND o.status <> 'VOID'
        GROUP BY ri.sku
      )
      SELECT COALESCE(s.sku, t.sku) AS sku,
             COALESCE(s.name, p.name) AS name,
             COALESCE(s."nameAlt", p."nameAlt") AS "nameAlt",
             COALESCE(p.category, 'Uncategorized') AS category,
             (COALESCE(s.units, 0) - COALESCE(t.units, 0))::int AS units,
             (COALESCE(s.gross, 0) + COALESCE(t.gross, 0)) AS gross,
             (COALESCE(s.vat, 0) + COALESCE(t.vat, 0)) AS vat,
             (COALESCE(s.net, 0) + COALESCE(t.net, 0)) AS net,
             -- Window runs before LIMIT: share % is of all SKUs, not just the top page
             SUM(GREATEST(COALESCE(s.gross, 0) + COALESCE(t.gross, 0), 0)) OVER () AS gross_denom
      FROM sold s
      FULL OUTER JOIN ret t ON t.sku = s.sku
      LEFT JOIN "Product" p ON p.sku = COALESCE(s.sku, t.sku)
      ORDER BY units DESC
      LIMIT ${PRODUCT_UI_CAP}
    `,
    prisma.$queryRaw<SlowRow[]>`
      WITH sold AS (
        SELECT oi.sku
        FROM "OrderItem" oi
        JOIN "Order" o ON o.id = oi."orderId"
        WHERE o."createdAt" >= ${start}
          AND o."createdAt" <= ${end}
          AND o.status <> 'VOID'
        GROUP BY oi.sku
        HAVING SUM(oi.qty) > 0
      )
      SELECT p.sku, p.name, p."nameAlt", p.category
      FROM "Product" p
      WHERE p."isActive" = true
        AND NOT EXISTS (SELECT 1 FROM sold s WHERE s.sku = p.sku)
      ORDER BY p.category ASC, p.name ASC
      LIMIT ${PRODUCT_UI_CAP}
    `,
    // Add-ons: units = add-on qty × line qty (sold on sale date − returned on return date).
    // Gross is VAT-inclusive at the line's rate, like the item it was added to.
    prisma.$queryRaw<AddonRow[]>`
      WITH sold AS (
        SELECT COALESCE(m->>'code', m->>'name') AS code,
               MAX(m->>'name') AS name,
               SUM((m->>'qty')::int * oi.qty)::int AS units,
               SUM(ROUND((m->>'price')::numeric * (m->>'qty')::int * oi.qty, 2)) AS gross
        FROM "OrderItem" oi
        JOIN "Order" o ON o.id = oi."orderId"
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(oi.modifiers) = 'array' THEN oi.modifiers ELSE '[]'::jsonb END
        ) m
        WHERE o."createdAt" >= ${start}
          AND o."createdAt" <= ${end}
          AND o.status <> 'VOID'
        GROUP BY 1
      ),
      ret AS (
        SELECT COALESCE(m->>'code', m->>'name') AS code,
               MAX(m->>'name') AS name,
               SUM((m->>'qty')::int * ri.qty)::int AS units,
               SUM(ROUND((m->>'price')::numeric * (m->>'qty')::int * ri.qty, 2)) AS gross
        FROM "ReturnItem" ri
        JOIN "Return" r ON r.id = ri."returnId"
        JOIN "Order" o ON o.id = r."orderId"
        JOIN "OrderItem" oi ON oi.id = ri."orderItemId"
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(oi.modifiers) = 'array' THEN oi.modifiers ELSE '[]'::jsonb END
        ) m
        WHERE r."createdAt" >= ${start}
          AND r."createdAt" <= ${end}
          AND o.status <> 'VOID'
        GROUP BY 1
      )
      SELECT COALESCE(s.code, t.code) AS code,
             COALESCE(s.name, t.name) AS name,
             (COALESCE(s.units, 0) - COALESCE(t.units, 0))::int AS units,
             (COALESCE(s.gross, 0) - COALESCE(t.gross, 0)) AS gross
      FROM sold s
      FULL OUTER JOIN ret t ON t.code = s.code
      ORDER BY units DESC, name ASC
      LIMIT ${PRODUCT_UI_CAP}
    `,
  ]);

  const productRows = skuRows.map((p) => ({
    sku: p.sku,
    name: p.name || p.sku,
    nameAlt: p.nameAlt,
    category: p.category || "Uncategorized",
    units: num(p.units),
    gross: num(p.gross),
    vat: num(p.vat),
    net: num(p.net),
  }));

  const itemGrossDenom = num(skuRows[0]?.gross_denom);
  const products = productRows.map((p) => ({
    ...p,
    sharePct: itemGrossDenom > 0 ? (Math.max(0, p.gross) / itemGrossDenom) * 100 : 0,
  }));

  const slowMovers = slowRows.map((p) => ({
    sku: p.sku,
    name: p.name,
    nameAlt: p.nameAlt,
    category: p.category,
    units: 0,
    gross: 0,
    vat: 0,
    net: 0,
    sharePct: 0,
  }));

  const addons = addonRows.map((a) => ({
    code: a.code,
    name: a.name,
    units: num(a.units),
    gross: num(a.gross),
  }));

  return {
    range: { start: start.toISOString(), end: end.toISOString() },
    products,
    slowMovers,
    addons,
  };
}

/** @deprecated Prefer getSalesSummaryAction + getProductAnalyticsAction */
export async function getSalesReportAction(input: {
  preset: ReportPreset;
  from?: string;
  to?: string;
}) {
  const [summary, analytics] = await Promise.all([
    getSalesSummaryAction(input),
    getProductAnalyticsAction(input),
  ]);
  return { ...summary, ...analytics };
}
