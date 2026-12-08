"use server";

import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import {
  addDubaiDays,
  dubaiDateKey,
  dubaiDayRange,
  endOfDubaiDay,
  parseDubaiDateInput,
  startOfDubaiDay,
  startOfDubaiMonth,
} from "@/lib/timezone";

export type ReportPreset = "today" | "yesterday" | "last7" | "month" | "custom";

const PRODUCT_UI_CAP = 100;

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
  const { start, end } = resolveRange(input.preset, input.from, input.to);
  const fromKey = dubaiDateKey(start);
  const toKey = dubaiDateKey(end);

  const rows = await prisma.$queryRaw<RollupRow[]>`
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
      COALESCE(SUM("returnsVatFils"), 0)::bigint AS returns_vat_fils
    FROM "DailySalesSummary"
    WHERE "dateKey" >= ${fromKey}
      AND "dateKey" <= ${toKey}
  `;

  const r = rows[0];
  const grossSales = num(r?.gross_fils);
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
  const aov = orderCount ? netSales / orderCount / 100 : 0;

  return {
    range: { start: start.toISOString(), end: end.toISOString() },
    returnsPolicy: "return.createdAt" as const,
    source: "DailySalesSummary" as const,
    kpis: {
      grossSales: filsToAedString(grossSales),
      netSales: filsToAedString(netSales),
      totalVat: filsToAedString(totalVat),
      orderCount,
      aov: aov.toFixed(2),
      returnsTotal: filsToAedString(returnsTotal),
      returnsCount,
      packagingGross: "0.00",
      packagingVat: "0.00",
      extraChargeGross: "0.00",
      extraChargeVat: "0.00",
    },
    payments: {
      card: {
        count: cardCount,
        net: filsToAedString(cardGross),
        vat: filsToAedString(0),
        total: filsToAedString(cardGross),
      },
      cash: {
        count: cashCount,
        net: filsToAedString(cashGross),
        vat: filsToAedString(0),
        total: filsToAedString(cashGross),
      },
      returns: {
        count: returnsCount,
        net: filsToAedString(-returnsTotal),
        vat: filsToAedString(-returnsVat),
        total: filsToAedString(-returnsTotal),
      },
    },
    reconcile: {
      cardPlusCashGross: filsToAedString(cardGross + cashGross),
      equalsGross: Math.abs(cardGross + cashGross - grossSales) < 1,
      cardNetPlusCashNet: filsToAedString(cardGross + cashGross - returnsTotal),
      equalsNetSales: Math.abs(cardGross + cashGross - returnsTotal - netSales) < 1,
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
  const { start, end } = resolveRange(input.preset, input.from, input.to);

  type DayAgg = {
    date_key: string;
    total_orders: number | bigint;
    card_orders: number | bigint;
    cash_orders: number | bigint;
    gross_fils: number | bigint;
    vat_fils: number | bigint;
    card_fils: number | bigint;
    cash_fils: number | bigint;
  };

  type RetDayAgg = {
    date_key: string;
    returns_count: number | bigint;
    returns_fils: number | bigint;
    returns_vat_fils: number | bigint;
  };

  const [orderDays, returnDays] = await Promise.all([
    prisma.$queryRaw<DayAgg[]>`
      SELECT to_char((o."createdAt" AT TIME ZONE 'UTC') + INTERVAL '4 hours', 'YYYYMMDD') AS date_key,
             COUNT(*) FILTER (WHERE o.status <> 'VOID')::int AS total_orders,
             COUNT(*) FILTER (WHERE o.status <> 'VOID' AND o."paymentMethod" = 'CARD')::int AS card_orders,
             COUNT(*) FILTER (WHERE o.status <> 'VOID' AND o."paymentMethod" = 'CASH')::int AS cash_orders,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."grandTotal" * 100) ELSE 0 END), 0)::bigint AS gross_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."totalTax" * 100) ELSE 0 END), 0)::bigint AS vat_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' AND o."paymentMethod" = 'CARD' THEN ROUND(o."grandTotal" * 100) ELSE 0 END), 0)::bigint AS card_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' AND o."paymentMethod" = 'CASH' THEN ROUND(o."grandTotal" * 100) ELSE 0 END), 0)::bigint AS cash_fils
      FROM "Order" o
      WHERE o."createdAt" >= ${start}
        AND o."createdAt" <= ${end}
      GROUP BY 1
    `,
    prisma.$queryRaw<RetDayAgg[]>`
      SELECT to_char((r."createdAt" AT TIME ZONE 'UTC') + INTERVAL '4 hours', 'YYYYMMDD') AS date_key,
             COUNT(*)::int AS returns_count,
             COALESCE(SUM(ROUND(ABS(r."grandTotal") * 100)), 0)::bigint AS returns_fils,
             COALESCE(SUM(ROUND(ABS(r."totalTax") * 100)), 0)::bigint AS returns_vat_fils
      FROM "Return" r
      JOIN "Order" o ON o.id = r."orderId"
      WHERE r."createdAt" >= ${start}
        AND r."createdAt" <= ${end}
        AND o.status <> 'VOID'
      GROUP BY 1
    `,
  ]);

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
    };
    cur.returnsCount = num(row.returns_count);
    cur.returnsTotalFils = num(row.returns_fils);
    cur.returnsVatFils = num(row.returns_vat_fils);
    byKey.set(row.date_key, cur);
  }

  let upserts = 0;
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
    upserts += 1;
  }

  return { ok: true as const, days: upserts, fromKey: dubaiDateKey(start), toKey: dubaiDateKey(end) };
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
  const { start, end } = resolveRange(input.preset, input.from, input.to);

  const [skuRows, slowRows] = await Promise.all([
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
             (COALESCE(s.net, 0) + COALESCE(t.net, 0)) AS net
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

  const itemGrossDenom = productRows.reduce((s, p) => s + Math.max(0, p.gross), 0);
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

  return {
    range: { start: start.toISOString(), end: end.toISOString() },
    products,
    slowMovers,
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
