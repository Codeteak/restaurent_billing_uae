/**
 * End-to-end calculation audit: real Server Actions → Postgres → rollup → reports → receipt.
 * Only the session / rate limiter / Next cache are stubbed. Local database only.
 *
 *   npm run verify:calc
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { cleanupLedger, ensureTestShift } from "./shift-helper";

const dbUrl = process.env.DATABASE_URL || "";
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(dbUrl)) {
  throw new Error("verify:calc only runs against a local DATABASE_URL (refusing to touch a remote DB)");
}

const admin = vi.hoisted(() => ({ id: "", name: "Calc Audit", role: "ADMIN" as const }));

vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => admin,
  requireRole: async () => admin,
  getSession: async () => admin,
}));
vi.mock("@/lib/auth/rate-limit", () => ({ rateLimit: () => ({ ok: true }) }));
vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...a: never[]) => unknown>(fn: T) => fn,
  revalidateTag: () => {},
  revalidatePath: () => {},
  updateTag: () => {},
}));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <T,>(fn: T) => fn,
}));

const { upsertProductAction, bulkUpsertProductsAction } = await import("@/app/actions/products");
const { createOrderAction, editOrderAction, voidOrderAction, processReturnAction } = await import(
  "@/app/actions/orders"
);
const { getSalesSummaryAction, recalculateSalesSummaryAction, getProductAnalyticsAction } =
  await import("@/app/actions/reports");
const { calcLineTax, sumOrderTaxWithCharges, toFils, previewUnitPrice } = await import("@/lib/tax/vat");
const { dubaiDateKey, dubaiYmd } = await import("@/lib/timezone");
const { renderCustomerReceipt } = await import("@/lib/print/templates");

const prisma = new PrismaClient();
const RUN = `CALC${Date.now().toString(36).toUpperCase()}`;
const sku = (s: string) => `${RUN}-${s}`;
const orderIds: string[] = [];
const fils = (v: string | number | { toString(): string }) => toFils(Number(v));

type Product = { id: string; sku: string; name: string; price: number; taxRate: number; taxInclusive: boolean };
const P: Record<string, Product> = {};

type SummaryRow = Record<string, number>;
async function rollup(dateKey: string): Promise<SummaryRow> {
  const row = await prisma.dailySalesSummary.findUnique({ where: { dateKey } });
  const { dateKey: _k, updatedAt: _u, ...rest } = (row ?? {}) as Record<string, unknown>;
  void _k;
  void _u;
  const out: SummaryRow = {};
  for (const key of [
    "totalOrders", "cardOrders", "cashOrders", "grossSalesFils", "netSalesFils", "totalVatFils",
    "cardSalesFils", "cashSalesFils", "returnsCount", "returnsTotalFils", "returnsVatFils",
    "packagingGrossFils", "packagingVatFils", "extraGrossFils", "extraVatFils",
  ]) {
    out[key] = Number(rest[key] ?? 0);
  }
  return out;
}
function diff(a: SummaryRow, b: SummaryRow): SummaryRow {
  const out: SummaryRow = {};
  for (const k of Object.keys(b)) if (b[k] - a[k] !== 0) out[k] = b[k] - a[k];
  return out;
}

function cartLine(p: Product, qty: number) {
  return { productId: p.id, sku: p.sku, name: p.name, unitPrice: p.price, taxRate: p.taxRate, taxInclusive: p.taxInclusive, qty };
}

async function createOrder(lines: ReturnType<typeof cartLine>[], extra: Record<string, unknown> = {}) {
  const res = await createOrderAction({ paymentMethod: "CARD", customerName: "Audit", items: lines, ...extra });
  if (!res.ok) throw new Error(res.error);
  orderIds.push(res.order.id);
  return res.order;
}

async function returnItems(orderId: string, items: { orderItemId: string; qty: number }[], reason?: string) {
  return processReturnAction({ orderId, items, ...(reason === undefined ? {} : { returnReason: reason }) });
}

const today = dubaiDateKey();

beforeAll(async () => {
  await ensureTestShift(prisma);
  const user = await prisma.user.findFirst({ where: { role: "ADMIN", isActive: true } });
  if (!user) throw new Error("Seed an ADMIN user in the local DB first");
  admin.id = user.id;
  // Purge leftovers from an interrupted earlier run
  const stale = await prisma.order.findMany({
    where: { customerName: "Audit", items: { some: { sku: { startsWith: "CALC" } } } },
    select: { id: true },
  });
  const staleIds = stale.map((o) => o.id);
  await prisma.return.deleteMany({ where: { orderId: { in: staleIds } } });
  await prisma.order.deleteMany({ where: { id: { in: staleIds } } });
  await prisma.product.deleteMany({ where: { category: "Audit", sku: { startsWith: "CALC" } } });
  await recalculateSalesSummaryAction({ preset: "custom", from: "2019-12-31", to: "2020-01-01" });
  await prisma.shopSettings.upsert({ where: { id: "default" }, create: { id: "default" }, update: {} });
  // Baseline: make today's rollup equal to raw data so every later delta is attributable
  await recalculateSalesSummaryAction({ preset: "today" });
});

afterAll(async () => {
  await cleanupLedger(prisma, { orderIds });
  await prisma.return.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.product.deleteMany({ where: { sku: { startsWith: RUN } } });
  await recalculateSalesSummaryAction({ preset: "today" });
  await recalculateSalesSummaryAction({ preset: "custom", from: "2019-12-31", to: "2020-01-01" });
  await prisma.$disconnect();
});

describe("1. Product VAT & catalog", () => {
  it("single create: inclusive / exclusive / zero / custom / default rate", async () => {
    const defs = [
      { key: "INC10", price: 10, taxRate: 5, taxInclusive: true },
      { key: "EXC1933", price: 19.33, taxRate: 5, taxInclusive: false },
      { key: "ZERO", price: 12.5, taxRate: 0, taxInclusive: true },
      { key: "CUST10", price: 110, taxRate: 10, taxInclusive: true },
      { key: "DEFEXC", price: 100, taxRate: "", taxInclusive: false },
      { key: "INC105", price: 105, taxRate: 5, taxInclusive: true },
    ];
    const shopRate = Number((await prisma.shopSettings.findUnique({ where: { id: "default" } }))!.defaultTaxRate);
    for (const d of defs) {
      const res = await upsertProductAction({
        sku: sku(d.key), name: `Audit ${d.key}`, category: "Audit", price: d.price,
        taxRate: d.taxRate, taxInclusive: d.taxInclusive, isActive: true,
      });
      expect(res.ok, JSON.stringify(res)).toBe(true);
      if (!res.ok) return;
      P[d.key] = { ...res.product, price: Number(res.product.price), taxRate: Number(res.product.taxRate) };
    }
    expect(P.DEFEXC.taxRate).toBe(shopRate);
    expect(P.CUST10.taxRate).toBe(10);
    expect(P.ZERO.taxRate).toBe(0);

    const inc = previewUnitPrice(10, 5, true);
    expect([inc.baseAed, inc.vatAed, inc.shelfOrReceiptAed]).toEqual([9.52, 0.48, 10]);
    const exc = previewUnitPrice(19.33, 5, false);
    expect([exc.baseAed, exc.vatAed, exc.shelfOrReceiptAed]).toEqual([19.33, 0.97, 20.3]);
    const a = previewUnitPrice(105, 5, true);
    expect([a.baseAed, a.vatAed, a.shelfOrReceiptAed]).toEqual([100, 5, 105]);
    const b = previewUnitPrice(100, 5, false);
    expect([b.baseAed, b.vatAed, b.shelfOrReceiptAed]).toEqual([100, 5, 105]);
    const z = previewUnitPrice(12.5, 0, true);
    expect([z.baseAed, z.vatAed]).toEqual([12.5, 0]);
  });

  it("bulk upsert: float-unsafe price stored to the fil, blank rate → shop default, Excel booleans", async () => {
    const res = await bulkUpsertProductsAction([
      { sku: sku("BULK1005"), name: "Bulk 1.005", category: "Audit", price: "1.005", taxRate: "", taxInclusive: "FALSE" },
      { sku: sku("BULKBAD"), name: "Bulk zero", category: "Audit", price: "0.004" },
    ]);
    expect(res.ok).toBe(true);
    const row = await prisma.product.findUnique({ where: { sku: sku("BULK1005") } });
    expect(Number(row!.price)).toBe(1.01);
    expect(row!.taxInclusive).toBe(false);
    // Preview of the stored price equals what billing will charge
    const line = calcLineTax({ unitPriceAed: Number(row!.price), qty: 1, taxRate: Number(row!.taxRate), taxInclusive: false });
    expect(toFils(previewUnitPrice(1.005, Number(row!.taxRate), false).shelfOrReceiptAed)).toBe(line.lineTotalFils);
    expect(await prisma.product.findUnique({ where: { sku: sku("BULKBAD") } })).toBeNull();
  });
});

describe("2. Checkout: cart ↔ server ↔ DB ↔ receipt", () => {
  it("mixed incl/excl/zero cart with qty 3 + charges reconciles to the fil everywhere", async () => {
    const before = await rollup(today);
    const lines = [cartLine(P.INC10, 3), cartLine(P.EXC1933, 3), cartLine(P.ZERO, 1)];
    // Tampered client price must be ignored
    const tampered = lines.map((l, i) => (i === 0 ? { ...l, unitPrice: 0.01, taxRate: 0 } : l));
    const order = await createOrder(tampered, { packagingChargeAed: 2.1, extraChargeAed: 5.25, extraChargeLabel: "Delivery" });

    const expected = sumOrderTaxWithCharges(
      lines.map((l) => calcLineTax({ unitPriceAed: l.unitPrice, qty: l.qty, taxRate: l.taxRate, taxInclusive: l.taxInclusive })),
      { packagingGrossAed: 2.1, extraChargeGrossAed: 5.25, taxRate: 5 }
    );
    expect(fils(order.subtotalExclTax)).toBe(expected.subtotalExclTaxFils);
    expect(fils(order.totalTax)).toBe(expected.totalTaxFils);
    expect(fils(order.grandTotal)).toBe(expected.grandTotalFils);
    expect(fils(order.subtotalExclTax) + fils(order.totalTax)).toBe(fils(order.grandTotal));

    const db = await prisma.order.findUnique({ where: { id: order.id }, include: { items: true } });
    expect(fils(db!.grandTotal)).toBe(expected.grandTotalFils);
    for (const it of db!.items) {
      expect(fils(it.lineBaseExclTax) + fils(it.lineTax)).toBe(fils(it.lineTotal));
    }
    const inc = db!.items.find((i) => i.sku === P.INC10.sku)!;
    expect([fils(inc.unitPrice), fils(inc.lineTax), fils(inc.lineTotal)]).toEqual([1000, 144, 3000]);
    const exc = db!.items.find((i) => i.sku === P.EXC1933.sku)!;
    expect([fils(exc.lineBaseExclTax), fils(exc.lineTax), fils(exc.lineTotal)]).toEqual([5799, 291, 6090]);

    const receipt = renderCustomerReceipt(order, {
      shopName: "Audit", shopNameAr: "", address: "", phone: "", trn: "", defaultTaxRate: 5,
      currency: "AED", paperWidth: "MM_80", printMode: "SYSTEM",
    } as never);
    expect(receipt).toContain(order.subtotalExclTax);
    expect(receipt).toContain(order.totalTax);
    expect(receipt).toContain(order.grandTotal);

    const d = diff(before, await rollup(today));
    expect(d).toEqual({
      totalOrders: 1, cardOrders: 1,
      grossSalesFils: expected.grandTotalFils, netSalesFils: expected.grandTotalFils,
      totalVatFils: expected.totalTaxFils, cardSalesFils: expected.grandTotalFils,
      packagingGrossFils: 210, packagingVatFils: 10, extraGrossFils: 525, extraVatFils: 25,
    });
  });
});

describe("3. Order edit", () => {
  it("keeps line snapshots, prices new lines from catalog, rollup moves by exact delta", async () => {
    const order = await createOrder([cartLine(P.INC10, 3), cartLine(P.EXC1933, 2), cartLine(P.ZERO, 1)]);
    // Catalog price change after sale must not reprice existing lines
    await prisma.product.update({ where: { id: P.EXC1933.id }, data: { price: 25 } });
    await prisma.product.update({ where: { id: P.CUST10.id }, data: { price: 121 } });
    const before = await rollup(today);

    const res = await editOrderAction({
      orderId: order.id, paymentMethod: "CASH", customerName: "Audit",
      items: [cartLine(P.INC10, 2), { ...cartLine(P.EXC1933, 3), unitPrice: 25 }, cartLine(P.CUST10, 1)],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    const edited = res.order;
    const exc = edited.items.find((i) => i.sku === P.EXC1933.sku)!;
    expect(Number(exc.unitPrice)).toBe(19.33);
    expect(fils(exc.lineTotal)).toBe(2030 * 3);
    const cust = edited.items.find((i) => i.sku === P.CUST10.sku)!;
    expect(Number(cust.unitPrice)).toBe(121);
    expect(edited.items.some((i) => i.sku === P.ZERO.sku)).toBe(false);
    expect(fils(edited.subtotalExclTax) + fils(edited.totalTax)).toBe(fils(edited.grandTotal));

    const d = diff(before, await rollup(today));
    const oldG = fils(order.grandTotal);
    const newG = fils(edited.grandTotal);
    const vatDelta = fils(edited.totalTax) - fils(order.totalTax);
    expect(d).toEqual({
      cardOrders: -1, cashOrders: 1,
      ...(newG - oldG ? { grossSalesFils: newG - oldG, netSalesFils: newG - oldG } : {}),
      ...(vatDelta ? { totalVatFils: vatDelta } : {}),
      cardSalesFils: -oldG, cashSalesFils: newG,
    });
    await prisma.product.update({ where: { id: P.EXC1933.id }, data: { price: 19.33 } });
    await prisma.product.update({ where: { id: P.CUST10.id }, data: { price: 110 } });
  });

  it("void reverses the order exactly", async () => {
    const order = await createOrder([cartLine(P.INC105, 1)], { paymentMethod: "CASH", packagingChargeAed: 1 });
    const before = await rollup(today);
    const res = await voidOrderAction({ orderId: order.id, reason: "audit void" });
    expect(res.ok).toBe(true);
    const d = diff(before, await rollup(today));
    expect(d).toEqual({
      totalOrders: -1, cashOrders: -1,
      grossSalesFils: -fils(order.grandTotal), netSalesFils: -fils(order.grandTotal),
      totalVatFils: -fils(order.totalTax), cashSalesFils: -fils(order.grandTotal),
      packagingGrossFils: -100, packagingVatFils: -5,
    });
  });
});

describe("4. Returns", () => {
  it("1 + 2 of 3 returns equal the original line exactly; order ends RETURNED and nets to zero", async () => {
    const order = await createOrder([cartLine(P.INC10, 3)], { packagingChargeAed: 2.1 });
    const line = order.items[0];
    const before = await rollup(today);

    const r1 = await returnItems(order.id, [{ orderItemId: line.id, qty: 1 }], "");
    expect(r1.ok, JSON.stringify(r1)).toBe(true);
    if (!r1.ok) return;
    expect(r1.order.status).toBe("PARTIALLY_RETURNED");
    expect(Number(r1.returnTotals.packagingGross)).toBe(0);

    const r2 = await returnItems(order.id, [{ orderItemId: line.id, qty: 2 }]);
    expect(r2.ok, JSON.stringify(r2)).toBe(true);
    if (!r2.ok) return;
    expect(r2.order.status).toBe("RETURNED");

    const rets = await prisma.returnItem.findMany({ where: { orderItemId: line.id } });
    const sum = (k: "lineBaseExclTax" | "lineTax" | "lineTotal") => rets.reduce((s, r) => s + fils(r[k]), 0);
    expect(-sum("lineTotal")).toBe(fils(line.lineTotal));
    expect(-sum("lineTax")).toBe(fils(line.lineTax));
    expect(-sum("lineBaseExclTax")).toBe(fils(line.lineBaseExclTax));
    for (const r of rets) expect(fils(r.lineBaseExclTax) + fils(r.lineTax)).toBe(fils(r.lineTotal));

    const headers = await prisma.return.findMany({ where: { orderId: order.id } });
    for (const h of headers) expect(fils(h.subtotalExclTax) + fils(h.totalTax)).toBe(fils(h.grandTotal));
    expect(-headers.reduce((s, h) => s + fils(h.grandTotal), 0)).toBe(fils(order.grandTotal));
    expect(-headers.reduce((s, h) => s + fils(h.totalTax), 0)).toBe(fils(order.totalTax));

    const d = diff(before, await rollup(today));
    expect(d).toEqual({
      returnsCount: 2,
      returnsTotalFils: fils(order.grandTotal), returnsVatFils: fils(order.totalTax),
      netSalesFils: -fils(order.grandTotal), totalVatFils: -fils(order.totalTax),
      packagingGrossFils: -210, packagingVatFils: -10,
    });

    const over = await returnItems(order.id, [{ orderItemId: line.id, qty: 1 }]);
    expect(over.ok).toBe(false);
  });

  it("qty = 1 full return: RETURNED, 100% reversal, optional reason omitted", async () => {
    const order = await createOrder([cartLine(P.EXC1933, 1)], { paymentMethod: "CASH", extraChargeAed: 5.25 });
    const res = await returnItems(order.id, [{ orderItemId: order.items[0].id, qty: 1 }]);
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.order.status).toBe("RETURNED");
    expect(-fils(res.returnTotals.grandTotal)).toBe(fils(order.grandTotal));
    expect(-fils(res.returnTotals.totalTax)).toBe(fils(order.totalTax));
    const ret = await prisma.return.findFirst({ where: { orderId: order.id } });
    expect(ret!.returnReason).toBe("No reason provided");
  });

  it("over-return blocked, including the same line repeated in one request", async () => {
    const order = await createOrder([cartLine(P.INC10, 1)]);
    const id = order.items[0].id;
    const dup = await returnItems(order.id, [{ orderItemId: id, qty: 1 }, { orderItemId: id, qty: 1 }]);
    expect(dup.ok).toBe(false);
    const big = await returnItems(order.id, [{ orderItemId: id, qty: 2 }]);
    expect(big.ok).toBe(false);
    expect(await prisma.return.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("concurrent returns of the last unit: exactly one succeeds", async () => {
    const order = await createOrder([cartLine(P.INC10, 1)]);
    const id = order.items[0].id;
    const results = await Promise.all([
      returnItems(order.id, [{ orderItemId: id, qty: 1 }]),
      returnItems(order.id, [{ orderItemId: id, qty: 1 }]),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await prisma.returnItem.count({ where: { orderItemId: id } })).toBe(1);
  });
});

describe("5. Reports", () => {
  it("rollup equals fresh raw recalculation, and payments reconcile", async () => {
    const live = await getSalesSummaryAction({ preset: "today" });
    await recalculateSalesSummaryAction({ preset: "today" });
    const fresh = await getSalesSummaryAction({ preset: "today" });
    expect(live.kpis).toEqual(fresh.kpis);
    expect(live.payments).toEqual(fresh.payments);

    const k = fresh.kpis;
    const p = fresh.payments;
    // Gross = menu price; Net = Gross − discounts − returns; Card + Cash = what the bills charged
    expect(fils(k.netSales)).toBe(fils(k.grossSales) - fils(k.discountTotal) - fils(k.returnsTotal));
    expect(fils(k.billedTotal)).toBe(fils(k.grossSales) - fils(k.discountTotal));
    expect(fils(p.card.total) + fils(p.cash.total)).toBe(fils(k.billedTotal));
    expect(fils(k.netSalesExclVat)).toBe(fils(k.netSales) - fils(k.totalVat));
    expect(fils(p.total.total)).toBe(fils(k.netSales));
    expect(fils(p.total.vat)).toBe(fils(k.totalVat));
    expect(p.card.count + p.cash.count).toBe(k.orderCount);
    for (const m of [p.card, p.cash, p.returns, p.total]) {
      expect(fils(m.net) + fils(m.vat)).toBe(fils(m.total));
    }
    expect(fresh.reconcile).toMatchObject({ equalsGross: true, equalsNetSales: true, equalsVat: true });
  });

  it("product analytics (net of returns) + charges equal Net Sales", async () => {
    const summary = await getSalesSummaryAction({ preset: "today" });
    const analytics = await getProductAnalyticsAction({ preset: "today" });
    const ours = analytics.products.filter((r) => r.sku.startsWith(RUN));
    expect(ours.length).toBeGreaterThan(0);
    for (const r of analytics.products) expect(toFils(r.net) + toFils(r.vat)).toBe(toFils(r.gross));
    const share = analytics.products.reduce((s, r) => s + r.sharePct, 0);
    expect(share).toBeLessThanOrEqual(100.0001);

    if (analytics.products.length < 100) {
      const itemsNet = analytics.products.reduce((s, r) => s + toFils(r.gross), 0);
      const charges = fils(summary.kpis.packagingGross) + fils(summary.kpis.extraChargeGross);
      expect(itemsNet + charges).toBe(fils(summary.kpis.netSales));
    }
    // Fully returned INC10 orders must not be overstated: units sold − returned
    const inc = analytics.products.find((r) => r.sku === P.INC10.sku)!;
    const soldUnits = await prisma.orderItem.aggregate({
      where: { sku: P.INC10.sku, order: { status: { not: "VOID" } } }, _sum: { qty: true },
    });
    const retUnits = await prisma.returnItem.aggregate({ where: { sku: P.INC10.sku }, _sum: { qty: true } });
    expect(inc.units).toBe((soldUnits._sum.qty || 0) - (retUnits._sum.qty || 0));
  });

  it("recalculate on an empty range is a clean no-op (fresh database)", async () => {
    const res = await recalculateSalesSummaryAction({ preset: "custom", from: "2031-03-01", to: "2031-03-07" });
    expect(res).toMatchObject({ ok: true, days: 0, fromKey: "20310301", toKey: "20310307" });
    const s = await getSalesSummaryAction({ preset: "custom", from: "2031-03-01", to: "2031-03-07" });
    expect(s.kpis).toMatchObject({ grossSales: "0.00", netSales: "0.00", totalVat: "0.00", orderCount: 0 });
    expect(s.payments.total).toEqual({ count: 0, net: "0.00", vat: "0.00", total: "0.00" });
    expect(s.reconcile).toMatchObject({ equalsGross: true, equalsNetSales: true, equalsVat: true });
  });

  it("business day 05:00→05:00 Dubai: a 00:30 bill belongs to the evening before", async () => {
    expect(dubaiDateKey(new Date("2019-12-31T20:30:00Z"))).toBe("20191231"); // 00:30 Dubai, 1 Jan
    expect(dubaiDateKey(new Date("2020-01-01T00:59:59.999Z"))).toBe("20191231"); // 04:59 Dubai
    expect(dubaiDateKey(new Date("2020-01-01T01:00:00Z"))).toBe("20200101"); // 05:00 Dubai
    expect(dubaiYmd(new Date("2019-12-31T20:30:00Z"))).toBe("2019-12-31");

    const order = await createOrder([cartLine(P.INC105, 1)]);
    await prisma.order.update({ where: { id: order.id }, data: { createdAt: new Date("2019-12-31T20:30:00Z") } });
    await recalculateSalesSummaryAction({ preset: "custom", from: "2019-12-31", to: "2020-01-01" });
    expect((await rollup("20191231")).grossSalesFils).toBe(10500);
    expect((await rollup("20200101")).grossSalesFils).toBe(0);
    const s = await getSalesSummaryAction({ preset: "custom", from: "2019-12-31", to: "2019-12-31" });
    expect(s.kpis.orderCount).toBe(1);
    expect(s.payments.card.vat).toBe("5.00");
  });
});
