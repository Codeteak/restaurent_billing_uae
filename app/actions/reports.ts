"use server";

import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import {
  addDubaiDays,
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

function num(v: unknown): number {
  if (v == null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  return Number(v);
}

type PayAggRow = {
  paymentMethod: "CARD" | "CASH";
  order_count: number | bigint;
  gross: unknown;
  vat: unknown;
  pack_g: unknown;
  pack_v: unknown;
  extra_g: unknown;
  extra_v: unknown;
};

type RetAggRow = {
  paymentMethod: "CARD" | "CASH";
  returns_count: number | bigint;
  returns_total: unknown;
  returns_vat: unknown;
  pack_g: unknown;
  pack_v: unknown;
  extra_g: unknown;
  extra_v: unknown;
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

function buildSummary(orderRows: PayAggRow[], returnRows: RetAggRow[], start: Date, end: Date) {
  let grossSales = 0;
  let totalVat = 0;
  let packagingGross = 0;
  let packagingVat = 0;
  let extraChargeGross = 0;
  let extraChargeVat = 0;
  let orderCount = 0;
  let cardGross = 0;
  let cashGross = 0;
  let cardVat = 0;
  let cashVat = 0;
  let cardCount = 0;
  let cashCount = 0;

  for (const row of orderRows) {
    const g = num(row.gross);
    const v = num(row.vat);
    const c = num(row.order_count);
    grossSales += g;
    totalVat += v;
    packagingGross += num(row.pack_g);
    packagingVat += num(row.pack_v);
    extraChargeGross += num(row.extra_g);
    extraChargeVat += num(row.extra_v);
    orderCount += c;
    if (row.paymentMethod === "CARD") {
      cardGross += g;
      cardVat += v;
      cardCount += c;
    } else {
      cashGross += g;
      cashVat += v;
      cashCount += c;
    }
  }

  let returnsTotal = 0;
  let returnsVat = 0;
  let returnsCount = 0;
  let cardReturns = 0;
  let cashReturns = 0;
  let cardReturnsVat = 0;
  let cashReturnsVat = 0;

  for (const row of returnRows) {
    const rt = num(row.returns_total);
    const rv = num(row.returns_vat);
    const rc = num(row.returns_count);
    returnsTotal += rt;
    returnsVat += rv;
    returnsCount += rc;
    packagingGross += num(row.pack_g);
    packagingVat += num(row.pack_v);
    extraChargeGross += num(row.extra_g);
    extraChargeVat += num(row.extra_v);
    if (row.paymentMethod === "CARD") {
      cardReturns += rt;
      cardReturnsVat += rv;
    } else {
      cashReturns += rt;
      cashReturnsVat += rv;
    }
  }

  const netSales = grossSales - returnsTotal;
  const netVat = totalVat - returnsVat;
  const aov = orderCount ? netSales / orderCount : 0;
  const cardNet = cardGross - cardReturns;
  const cashNet = cashGross - cashReturns;

  return {
    range: { start: start.toISOString(), end: end.toISOString() },
    returnsPolicy: "return.createdAt" as const,
    kpis: {
      grossSales: grossSales.toFixed(2),
      netSales: netSales.toFixed(2),
      totalVat: netVat.toFixed(2),
      orderCount,
      aov: aov.toFixed(2),
      returnsTotal: returnsTotal.toFixed(2),
      returnsCount,
      packagingGross: packagingGross.toFixed(2),
      packagingVat: packagingVat.toFixed(2),
      extraChargeGross: extraChargeGross.toFixed(2),
      extraChargeVat: extraChargeVat.toFixed(2),
    },
    payments: {
      card: {
        count: cardCount,
        net: cardNet.toFixed(2),
        vat: (cardVat - cardReturnsVat).toFixed(2),
        total: cardGross.toFixed(2),
      },
      cash: {
        count: cashCount,
        net: cashNet.toFixed(2),
        vat: (cashVat - cashReturnsVat).toFixed(2),
        total: cashGross.toFixed(2),
      },
      returns: {
        count: returnsCount,
        net: (-returnsTotal).toFixed(2),
        vat: (-returnsVat).toFixed(2),
        total: (-returnsTotal).toFixed(2),
      },
    },
    reconcile: {
      cardPlusCashGross: (cardGross + cashGross).toFixed(2),
      equalsGross: Math.abs(cardGross + cashGross - grossSales) < 0.005,
      cardNetPlusCashNet: (cardNet + cashNet).toFixed(2),
      equalsNetSales: Math.abs(cardNet + cashNet - netSales) < 0.005,
    },
  };
}

/**
 * Fast core summary: KPIs + payment breakdown only (no product analytics).
 */
export async function getSalesSummaryAction(input: {
  preset: ReportPreset;
  from?: string;
  to?: string;
}) {
  await requireRole(["ADMIN"]);
  const { start, end } = resolveRange(input.preset, input.from, input.to);

  const [orderRows, returnRows] = await Promise.all([
    prisma.$queryRaw<PayAggRow[]>`
      SELECT o."paymentMethod",
             COUNT(*)::int AS order_count,
             COALESCE(SUM(o."grandTotal"), 0) AS gross,
             COALESCE(SUM(o."totalTax"), 0) AS vat,
             COALESCE(SUM(o."packagingGross"), 0) AS pack_g,
             COALESCE(SUM(o."packagingTax"), 0) AS pack_v,
             COALESCE(SUM(o."extraChargeGross"), 0) AS extra_g,
             COALESCE(SUM(o."extraChargeTax"), 0) AS extra_v
      FROM "Order" o
      WHERE o."createdAt" >= ${start}
        AND o."createdAt" <= ${end}
        AND o.status <> 'VOID'
      GROUP BY o."paymentMethod"
    `,
    prisma.$queryRaw<RetAggRow[]>`
      SELECT o."paymentMethod",
             COUNT(r.id)::int AS returns_count,
             COALESCE(SUM(ABS(r."grandTotal")), 0) AS returns_total,
             COALESCE(SUM(ABS(r."totalTax")), 0) AS returns_vat,
             COALESCE(SUM(r."packagingGross"), 0) AS pack_g,
             COALESCE(SUM(r."packagingTax"), 0) AS pack_v,
             COALESCE(SUM(r."extraChargeGross"), 0) AS extra_g,
             COALESCE(SUM(r."extraChargeTax"), 0) AS extra_v
      FROM "Return" r
      JOIN "Order" o ON o.id = r."orderId"
      WHERE r."createdAt" >= ${start}
        AND r."createdAt" <= ${end}
        AND o.status <> 'VOID'
      GROUP BY o."paymentMethod"
    `,
  ]);

  return buildSummary(orderRows, returnRows, start, end);
}

/**
 * Heavy product-level analytics — call only when the user opens Product Analytics.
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
