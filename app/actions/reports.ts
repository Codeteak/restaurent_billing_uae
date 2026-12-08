"use server";

import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import {
  dubaiDayRange,
  endOfDubaiDay,
  startOfDubaiDay,
  startOfDubaiMonth,
} from "@/lib/timezone";
import { decimalToNumber } from "@/lib/money";

export type ReportPreset = "today" | "yesterday" | "last7" | "month" | "custom";

function resolveRange(preset: ReportPreset, from?: string, to?: string) {
  const now = new Date();
  if (preset === "today") return { start: startOfDubaiDay(now), end: endOfDubaiDay(now) };
  if (preset === "yesterday") {
    const y = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return { start: startOfDubaiDay(y), end: endOfDubaiDay(y) };
  }
  if (preset === "last7") {
    const start = startOfDubaiDay(new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000));
    return { start, end: endOfDubaiDay(now) };
  }
  if (preset === "month") {
    return { start: startOfDubaiMonth(now), end: endOfDubaiDay(now) };
  }
  const f = from ? new Date(from) : now;
  const t = to ? new Date(to) : now;
  return dubaiDayRange(f, t);
}

export async function getSalesReportAction(input: {
  preset: ReportPreset;
  from?: string;
  to?: string;
}) {
  await requireRole(["ADMIN"]);
  const { start, end } = resolveRange(input.preset, input.from, input.to);

  const orders = await prisma.order.findMany({
    where: {
      createdAt: { gte: start, lte: end },
      status: { not: "VOID" },
    },
    include: { items: true, returns: { include: { items: true } } },
  });

  let grossSales = 0;
  let totalVat = 0;
  let cardGross = 0;
  let cashGross = 0;
  let cardVat = 0;
  let cashVat = 0;
  let cardCount = 0;
  let cashCount = 0;
  let cardReturns = 0;
  let cashReturns = 0;
  let cardReturnsVat = 0;
  let cashReturnsVat = 0;
  let returnsTotal = 0;
  let returnsVat = 0;
  let returnsCount = 0;
  let packagingGross = 0;
  let packagingVat = 0;
  let extraChargeGross = 0;
  let extraChargeVat = 0;
  let itemGrossSales = 0;

  const productMap = new Map<
    string,
    {
      sku: string;
      name: string;
      nameAlt: string | null;
      category: string;
      units: number;
      gross: number;
      vat: number;
      net: number;
    }
  >();

  const products = await prisma.product.findMany({ select: { sku: true, category: true } });
  const categoryBySku = new Map(products.map((p) => [p.sku, p.category]));

  for (const order of orders) {
    const g = decimalToNumber(order.grandTotal);
    const v = decimalToNumber(order.totalTax);
    grossSales += g;
    totalVat += v;
    packagingGross += decimalToNumber(order.packagingGross);
    packagingVat += decimalToNumber(order.packagingTax);
    extraChargeGross += decimalToNumber(order.extraChargeGross);
    extraChargeVat += decimalToNumber(order.extraChargeTax);

    if (order.paymentMethod === "CARD") {
      cardGross += g;
      cardVat += v;
      cardCount += 1;
    } else {
      cashGross += g;
      cashVat += v;
      cashCount += 1;
    }

    for (const item of order.items) {
      const key = item.sku;
      const cur = productMap.get(key) || {
        sku: item.sku,
        name: item.name,
        nameAlt: item.nameAlt,
        category: categoryBySku.get(item.sku) || "Uncategorized",
        units: 0,
        gross: 0,
        vat: 0,
        net: 0,
      };
      cur.units += item.qty;
      cur.gross += decimalToNumber(item.lineTotal);
      cur.vat += decimalToNumber(item.lineTax);
      cur.net += decimalToNumber(item.lineBaseExclTax);
      itemGrossSales += decimalToNumber(item.lineTotal);
      productMap.set(key, cur);
    }

    for (const ret of order.returns) {
      returnsCount += 1;
      const retAbs = Math.abs(decimalToNumber(ret.grandTotal));
      const retVatAbs = Math.abs(decimalToNumber(ret.totalTax));
      returnsTotal += retAbs;
      returnsVat += retVatAbs;
      packagingGross += decimalToNumber(ret.packagingGross); // negative refund
      packagingVat += decimalToNumber(ret.packagingTax);
      extraChargeGross += decimalToNumber(ret.extraChargeGross);
      extraChargeVat += decimalToNumber(ret.extraChargeTax);
      if (order.paymentMethod === "CARD") {
        cardReturns += retAbs;
        cardReturnsVat += retVatAbs;
      } else {
        cashReturns += retAbs;
        cashReturnsVat += retVatAbs;
      }
      for (const ri of ret.items) {
        const cur = productMap.get(ri.sku);
        if (cur) {
          cur.units -= ri.qty;
          cur.gross += decimalToNumber(ri.lineTotal);
          cur.vat += decimalToNumber(ri.lineTax);
          cur.net += decimalToNumber(ri.lineBaseExclTax);
          itemGrossSales += decimalToNumber(ri.lineTotal); // negative
        }
      }
    }
  }

  const netSales = grossSales - returnsTotal;
  const netVat = totalVat - returnsVat;
  const orderCount = orders.length;
  const aov = orderCount ? netSales / orderCount : 0;

  const cardNet = cardGross - cardReturns;
  const cashNet = cashGross - cashReturns;

  const itemGrossDenom = Math.max(0, itemGrossSales);
  const productRows = Array.from(productMap.values())
    .map((p) => ({
      ...p,
      sharePct: itemGrossDenom > 0 ? (Math.max(0, p.gross) / itemGrossDenom) * 100 : 0,
    }))
    .sort((a, b) => b.units - a.units);

  const allSkus = await prisma.product.findMany({
    where: { isActive: true },
    select: { sku: true, name: true, nameAlt: true, category: true },
  });
  const soldSkus = new Set(productRows.filter((p) => p.units > 0).map((p) => p.sku));
  const slowMovers = allSkus
    .filter((p) => !soldSkus.has(p.sku))
    .map((p) => ({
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
    // Reconciliation helpers for audit
    reconcile: {
      cardPlusCashGross: (cardGross + cashGross).toFixed(2),
      equalsGross: Math.abs(cardGross + cashGross - grossSales) < 0.005,
      cardNetPlusCashNet: (cardNet + cashNet).toFixed(2),
      equalsNetSales: Math.abs(cardNet + cashNet - netSales) < 0.005,
    },
    products: productRows,
    slowMovers,
  };
}
