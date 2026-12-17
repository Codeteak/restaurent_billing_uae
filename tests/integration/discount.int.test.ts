/**
 * Bill discount (admin and cashier), end to end on the local DB: real Server Actions → Postgres →
 * daily rollup → reports → receipts. Every amount below is worked out by hand.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/discount.int.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { cleanupLedger, ensureTestShift } from "./shift-helper";
import type { OrderDTO, ShopSettingsDTO } from "@/lib/types";

const dbUrl = process.env.DATABASE_URL || "";
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(dbUrl)) {
  throw new Error("integration test only runs against a local DATABASE_URL");
}

type Who = { id: string; name: string; email: string; role: "ADMIN" | "CASHIER" };
const session = vi.hoisted(() => ({ current: { id: "", name: "", email: "", role: "ADMIN" } as Who }));
vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => session.current,
  getSession: async () => session.current,
  requireRole: async (roles: string[]) => {
    if (!roles.includes(session.current.role)) throw new Error("FORBIDDEN");
    return session.current;
  },
}));
vi.mock("@/lib/auth/rate-limit", () => ({ rateLimit: () => ({ ok: true }) }));
vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...a: never[]) => unknown>(fn: T) => fn,
  revalidateTag: () => {},
  revalidatePath: () => {},
  updateTag: () => {},
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

const { createOrderAction, editOrderAction, voidOrderAction, processReturnAction, getOrderAction } =
  await import("@/app/actions/orders");
const { getSalesSummaryAction, recalculateSalesSummaryAction, getProductAnalyticsAction } = await import(
  "@/app/actions/reports"
);
const { listActivityAction } = await import("@/app/actions/activity");
const { renderCustomerReceipt, renderPrintJob } = await import("@/lib/print/templates");

const prisma = new PrismaClient();
const TAG = `DSC${Date.now().toString(36).toUpperCase()}`;
let admin: Who;
let cashier: Who;
const orderIds: string[] = [];
const P: Record<string, string> = {};

const settings = {
  id: "d", shopName: "CAFE MIZA", shopNameAr: "", address: "", phone: "", trn: "100250370200003",
  defaultTaxRate: 5, currency: "AED", paperWidth: "MM_56", printMode: "BLUETOOTH",
} as ShopSettingsDTO;

const line = (sku: string, qty: number) => ({
  productId: P[sku]!, sku, name: "x", unitPrice: 0, taxRate: 5, taxInclusive: true, qty, modifiers: [],
});
const base = { customerName: "Ali", paymentMethod: "CASH" as const, packagingChargeAed: 2, extraChargeAed: 0 };
const as = (who: Who) => (session.current = who);
const show = (title: string, text: string) => process.stdout.write(`\n----- ${title} -----\n${text}\n`);

const today = { preset: "today" as const };
const kpis = async () => (await getSalesSummaryAction(today)).kpis;
const sku = async (s: string) => {
  const a = await getProductAnalyticsAction(today);
  const p = a.products.find((x) => x.sku === s);
  return { units: p?.units ?? 0, gross: Math.round((p?.gross ?? 0) * 100) };
};
const f = (v: string | number) => Math.round(Number(v) * 100);

beforeAll(async () => {
  await ensureTestShift(prisma);
  const a = await prisma.user.create({ data: { email: `${TAG}a@test.local`, name: `${TAG} Admin`, role: "ADMIN" } });
  const c = await prisma.user.create({ data: { email: `${TAG}c@test.local`, name: `${TAG} Cashier`, role: "CASHIER" } });
  admin = { id: a.id, name: a.name, email: a.email, role: "ADMIN" };
  cashier = { id: c.id, name: c.name, email: c.email, role: "CASHIER" };
  for (const p of await prisma.product.findMany({ select: { id: true, sku: true } })) P[p.sku] = p.id;
  if (!P["BB-01"] || !P["FR-02"]) throw new Error("load the Cafe Miza menu locally first");
  as(admin);
  await recalculateSalesSummaryAction(today); // start from a rollup that matches the bills
});

afterAll(async () => {
  await cleanupLedger(prisma, { orderIds, userIds: [admin.id, cashier.id] });
  await prisma.returnItem.deleteMany({ where: { return: { orderId: { in: orderIds } } } });
  await prisma.return.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.auditLog.deleteMany({ where: { actorId: { in: [admin.id, cashier.id] } } });
  as(admin);
  await recalculateSalesSummaryAction(today);
  await prisma.user.deleteMany({ where: { id: { in: [admin.id, cashier.id] } } });
  await prisma.$disconnect();
});

describe("bill discount", () => {
  let k0: Awaited<ReturnType<typeof kpis>>;
  let burger0: { units: number; gross: number };
  let fries0: { units: number; gross: number };
  let order: OrderDTO;

  it("a cashier can give, change and remove a discount", async () => {
    k0 = await kpis();
    burger0 = await sku("BB-01");
    fries0 = await sku("FR-02");
    as(cashier);
    const res = await createOrderAction({
      ...base, items: [line("BB-01", 1)], discount: { type: "PERCENT", value: 10 },
    });
    if (!res.ok) throw new Error(res.error);
    orderIds.push(res.order.id);
    // 39.00 − 3.90 = 35.10 + packaging 2.00
    expect(res.order).toMatchObject({ discountType: "PERCENT", discountGross: "3.90", grandTotal: "37.10" });

    const changed = await editOrderAction({
      ...base, orderId: res.order.id, items: [line("BB-01", 1)], discount: { type: "AMOUNT", value: 4 },
    });
    if (!changed.ok) throw new Error(changed.error);
    expect(changed.order).toMatchObject({ discountType: "AMOUNT", discountGross: "4.00", grandTotal: "37.00" });

    const tooBig = await editOrderAction({
      ...base, orderId: res.order.id, items: [line("BB-01", 1)], discount: { type: "AMOUNT", value: 50 },
    });
    expect(tooBig).toMatchObject({ ok: false, error: "Discount AED 50.00 is more than the items total AED 39.00" });

    const removed = await editOrderAction({
      ...base, orderId: res.order.id, items: [line("BB-01", 1)], discount: null,
    });
    if (!removed.ok) throw new Error(removed.error);
    expect(removed.order).toMatchObject({ discountType: null, grandTotal: "41.00" });

    as(admin);
    const v = await voidOrderAction({ orderId: res.order.id, reason: "Test bill cancelled" });
    expect(v.ok).toBe(true);
  });

  it("admin: 2 × Smash Burg 39 + Classic Fries 16, 10% off, packaging 2.00", async () => {
    as(admin);
    const res = await createOrderAction({
      ...base, items: [line("BB-01", 2), line("FR-02", 1)], discount: { type: "PERCENT", value: 10 },
    });
    if (!res.ok) throw new Error(res.error);
    order = res.order;
    orderIds.push(order.id);
    // items 94.00 − 9.40 = 84.60, + packaging 2.00 (never discounted) = 86.60
    expect(order).toMatchObject({
      discountType: "PERCENT", discountValue: "10.00",
      discountGross: "9.40", discountTax: "0.45", discountBaseExclTax: "8.95",
      grandTotal: "86.60", totalTax: "4.13", subtotalExclTax: "82.47",
      packagingGross: "2.00", packagingTax: "0.10",
    });
    const [b, fr] = order.items;
    expect(b).toMatchObject({ lineTotal: "70.20", lineTax: "3.35", lineBaseExclTax: "66.85", discount: "7.80", discountTax: "0.37" });
    expect(fr).toMatchObject({ lineTotal: "14.40", lineTax: "0.68", lineBaseExclTax: "13.72", discount: "1.60", discountTax: "0.08" });

    const text = renderCustomerReceipt(order, settings);
    show("customer receipt, 10% discount", text);
    expect(text).toMatch(/2 x 39\.00\s+78\.00/);
    expect(text).toMatch(/1 x 16\.00\s+16\.00/);
    expect(text).toMatch(/Discount 10%\s+-9\.40/);
    expect(text).toMatch(/VAT incl\.\s+-0\.45/);
    expect(text).toMatch(/TOTAL AED\s+86\.60/);
    // every amount printed adds up: 78 + 16 − 9.40 + 2 = 86.60; VAT 3.72 + 0.76 − 0.45 + 0.10 = 4.13
    expect(text).toMatch(/VAT 5% on net 74\.28\s+3\.72|VAT 5%\s+3\.72/);
  });

  it("an AED discount bigger than the items is refused", async () => {
    const res = await createOrderAction({
      ...base, items: [line("FR-02", 1)], discount: { type: "AMOUNT", value: 20 },
    });
    expect(res).toMatchObject({ ok: false, error: "Discount AED 20.00 is more than the items total AED 16.00" });
  });

  it("cashier edit adds items under the admin's discount", async () => {
    as(cashier);
    const res = await editOrderAction({
      ...base, orderId: order.id, items: [line("BB-01", 2), line("FR-02", 2)],
      discount: { type: "PERCENT", value: 10 },
    });
    if (!res.ok) throw new Error(res.error);
    // items 110.00 − 11.00 = 99.00 + 2.00
    expect(res.order).toMatchObject({ discountGross: "11.00", grandTotal: "101.00", totalTax: "4.82" });
  });

  it("admin changes it to AED 5.00 off", async () => {
    as(admin);
    const res = await editOrderAction({
      ...base, orderId: order.id, items: [line("BB-01", 2), line("FR-02", 2)],
      discount: { type: "AMOUNT", value: 5 },
    });
    if (!res.ok) throw new Error(res.error);
    order = res.order;
    // 5.00 split 78:32 → 3.55 + 1.45 (largest remainder)
    expect(order).toMatchObject({ discountType: "AMOUNT", discountGross: "5.00", grandTotal: "107.00", totalTax: "5.10" });
    expect(order.items.map((i) => [i.lineTotal, i.discount])).toEqual([["74.45", "3.55"], ["30.55", "1.45"]]);
    show("customer receipt, AED 5 off", renderCustomerReceipt(order, settings));
  });

  it("returning 1 burger refunds what was paid for it, credit note shows the menu price", async () => {
    const res = await processReturnAction({
      orderId: order.id,
      items: [{ orderItemId: order.items[0]!.id, qty: 1 }],
      returnReason: "Customer cancelled",
    });
    if (!res.ok) throw new Error(res.error);
    expect(res.returnTotals.grandTotal).toBe("-37.23"); // half of 74.45, rounded half-up
    expect(res.returnTotals.discountGross).toBe("-1.77"); // 39.00 − 37.23
    const text = renderPrintJob({
      kind: "RETURN", order: res.order, settings,
      returnTotals: { ...res.returnTotals, reason: "Customer cancelled", returnId: res.returnId },
    });
    show("credit note, discounted bill", text);
    expect(text).toMatch(/1 x 39\.00\s+-39\.00/);
    expect(text).toMatch(/Less discount\s+1\.77/);
    expect(text).toMatch(/REFUND AED\s+-37\.23/);

    // Return the other burger: the two refunds add up to the burger line exactly
    const second = await processReturnAction({
      orderId: order.id, items: [{ orderItemId: order.items[0]!.id, qty: 1 }], returnReason: "x",
    });
    if (!second.ok) throw new Error(second.error);
    expect(second.returnTotals.grandTotal).toBe("-37.22");
    expect(second.returnTotals.discountGross).toBe("-1.78");
  });

  it("a voided discounted bill takes its discount back out of the day", async () => {
    const res = await createOrderAction({
      ...base, items: [line("FR-02", 1)], discount: { type: "AMOUNT", value: 3 },
    });
    if (!res.ok) throw new Error(res.error);
    orderIds.push(res.order.id);
    const v = await voidOrderAction({ orderId: res.order.id, reason: "Test bill cancelled" });
    expect(v.ok).toBe(true);
  });

  it("100% off: only packaging is paid", async () => {
    const res = await createOrderAction({
      ...base, items: [line("BB-01", 1)], discount: { type: "PERCENT", value: 100 },
    });
    if (!res.ok) throw new Error(res.error);
    orderIds.push(res.order.id);
    expect(res.order).toMatchObject({ grandTotal: "2.00", totalTax: "0.10", discountGross: "39.00" });
    expect(res.order.items[0]).toMatchObject({ lineTotal: "0.00", lineTax: "0.00", lineBaseExclTax: "0.00" });
  });

  it("reports: day totals, discounts, products and the rollup all agree", async () => {
    const k1 = await kpis();
    // Sold today by this test: 107.00 (AED 5 off) + 2.00 (100% off) = 109.00; the void is gone
    // Gross = menu price (109.00 charged + 44.00 discounts); billed = what was charged
    expect(f(k1.grossSales) - f(k0.grossSales)).toBe(10900 + 4400);
    expect(f(k1.billedTotal) - f(k0.billedTotal)).toBe(10900);
    expect(f(k1.discountTotal) - f(k0.discountTotal)).toBe(500 + 3900);
    expect(k1.discountCount - k0.discountCount).toBe(2);
    expect(f(k1.salesBeforeDiscount) - f(k0.salesBeforeDiscount)).toBe(10900 + 4400);
    expect(f(k1.returnsTotal) - f(k0.returnsTotal)).toBe(3723 + 3722);
    expect(f(k1.netSales) - f(k0.netSales)).toBe(10900 - 7445);
    // VAT: 5.10 + 0.10 − returned burger VAT (1.78 + 1.77)
    expect(f(k1.totalVat) - f(k0.totalVat)).toBe(510 + 10 - 178 - 177);

    // Products are after the discount; burger fully returned, fries 30.55, 100%-off burger 0.00
    const b = await sku("BB-01");
    const fr = await sku("FR-02");
    expect(b.units - burger0.units).toBe(2 + 1 - 2);
    expect(b.gross - burger0.gross).toBe(0);
    expect(fr.units - fries0.units).toBe(2);
    expect(fr.gross - fries0.gross).toBe(3055);

    // Live rollup == rebuilt-from-bills rollup (edits, void and returns applied correctly)
    const live = await getSalesSummaryAction(today);
    await recalculateSalesSummaryAction(today);
    const rebuilt = await getSalesSummaryAction(today);
    expect(rebuilt.kpis).toEqual(live.kpis);
    expect(rebuilt.payments).toEqual(live.payments);
    expect(live.reconcile).toMatchObject({ equalsGross: true, equalsNetSales: true, equalsVat: true });
  });

  it("the bill reads back the same, and Activity lists every discount", async () => {
    const back = await getOrderAction(order.id);
    expect(back).toMatchObject({ discountType: "AMOUNT", discountGross: "5.00", grandTotal: "107.00" });

    const log = await listActivityAction({ type: "discounts", userId: admin.id });
    const lines = log.entries.map((e) => `${e.title}: ${e.summary}`);
    show("activity — discounts", lines.join("\n"));
    expect(lines.some((l) => /Discount given: .* gave a discount of 10% \(AED 9\.40 off\)/.test(l))).toBe(true);
    expect(lines.some((l) => /Discount changed: .* to AED 5\.00 off/.test(l))).toBe(true);
    expect(lines.some((l) => /gave a discount of 100% \(AED 39\.00 off\)/.test(l))).toBe(true);

    // The cashier's own discounts are logged under the cashier's name
    const byCashier = await listActivityAction({ type: "discounts", userId: cashier.id });
    expect(byCashier.entries.length).toBeGreaterThan(0);
    expect(byCashier.entries.some((e) => /gave a discount of 10% \(AED 3\.90 off\)/.test(e.summary))).toBe(true);
    const cashierEdit = await listActivityAction({ type: "edits", userId: cashier.id });
    expect(cashierEdit.entries[0]!.details.join("\n")).toMatch(/Discount: 10% \(AED 9\.40 off\) → 10% \(AED 11\.00 off\)/);

    const edits = await listActivityAction({ type: "edits", userId: admin.id });
    expect(edits.entries[0]!.details.join("\n")).toMatch(/Discount: 10% \(AED 11\.00 off\) → AED 5\.00 off/);
    const returns = await listActivityAction({ type: "returns", userId: admin.id });
    expect(returns.entries.some((e) => e.details.some((d) => /AED 1\.77 of it was on these items/.test(d)))).toBe(true);
  });

  it("closing PDF: same totals as Reports, every bill / void / return listed, admin-only day report", async () => {
    const { loadFullReport } = await import("@/lib/reports/full-report");
    const { renderClosingReportPdf } = await import("@/lib/reports/pdf");
    const { getDailyClosingAction } = await import("@/app/actions/shifts");
    const { GET } = await import("@/app/api/reports/pdf/route");
    const { NextRequest } = await import("next/server");
    const { dubaiDateKey, dubaiYmd } = await import("@/lib/timezone");
    as(admin);
    const k = await kpis();
    const closing = await getDailyClosingAction({ date: dubaiYmd() });
    const r = (await loadFullReport(prisma, { kind: "DAY", businessDate: dubaiDateKey(new Date()) }, { generatedBy: admin.name, sessions: closing.sessions }))!;
    // Same numbers as the Reports screen (whole local day)
    expect(f(r.sales.gross)).toBe(f(k.grossSales));
    expect(f(r.sales.discounts)).toBe(f(k.discountTotal));
    expect(r.sales.discountBills).toBe(k.discountCount);
    expect(f(r.sales.billed)).toBe(f(k.billedTotal));
    expect(f(r.sales.returns)).toBe(f(k.returnsTotal));
    expect(f(r.sales.net)).toBe(f(k.netSales));
    expect(f(r.sales.vat)).toBe(f(k.totalVat));
    expect(r.sales.bills).toBe(k.orderCount);
    expect(f(r.sales.gross) - f(r.sales.discounts) - f(r.sales.returns)).toBe(f(r.sales.net));
    // Lists: this test's discounted bill, the void and the returns are all in it
    const mine = r.bills.find((b) => b.number === order.orderNumber)!;
    expect(mine).toMatchObject({ discount: 5, total: 107, discountLabel: "AED 5.00 off" });
    expect(f(mine.itemsTotal) - f(mine.discount) + f(mine.packaging) + f(mine.extra)).toBe(f(mine.total));
    expect(r.bills.reduce((s, b) => s + f(b.total), 0)).toBe(f(r.sales.billed));
    expect(r.voids.length).toBe(r.sales.voidCount);
    expect(r.returns.reduce((s, x) => s + f(x.amount), 0)).toBe(f(r.sales.returns));
    expect(r.edits.some((e) => e.number === order.orderNumber)).toBe(true);
    // PDF renders
    const pdf = await renderClosingReportPdf(r);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    // HTTP: admin gets the file, cashier is refused the day report
    const res = await GET(new NextRequest(`http://local/api/reports/pdf?date=${dubaiYmd()}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toMatch(/attachment; filename=".*daily-closing-\d{8}\.pdf"/);
    as(cashier);
    expect((await GET(new NextRequest(`http://local/api/reports/pdf?date=${dubaiYmd()}`))).status).toBe(403);
    // cashier may not download the open session (blind count)
    const open = await prisma.shift.findFirst({ where: { status: "OPEN" } });
    if (open) expect((await GET(new NextRequest(`http://local/api/reports/pdf?session=${open.id}`))).status).toBe(403);
    as(admin);
    if (open) expect((await GET(new NextRequest(`http://local/api/reports/pdf?session=${open.id}`))).status).toBe(200);
  }, 60_000);

  it("Overview PDF for a range (last 7 days): same totals as Reports, day rows add up, limits enforced", async () => {
    const { loadFullReport } = await import("@/lib/reports/full-report");
    const { GET } = await import("@/app/api/reports/pdf/route");
    const { NextRequest } = await import("next/server");
    const { dubaiDateKey, dubaiYmd, addDubaiDays } = await import("@/lib/timezone");
    as(admin);
    const from = dubaiYmd(addDubaiDays(new Date(), -6));
    const to = dubaiYmd();
    const k = (await getSalesSummaryAction({ preset: "last7" })).kpis;
    const r = (await loadFullReport(
      prisma,
      { kind: "RANGE", from: from.replace(/-/g, ""), to: dubaiDateKey(new Date()) },
      { generatedBy: admin.name, sessions: [] }
    ))!;
    expect(r.kind).toBe("RANGE");
    expect(f(r.sales.gross)).toBe(f(k.grossSales));
    expect(f(r.sales.discounts)).toBe(f(k.discountTotal));
    expect(f(r.sales.returns)).toBe(f(k.returnsTotal));
    expect(f(r.sales.net)).toBe(f(k.netSales));
    expect(r.sales.bills).toBe(k.orderCount);
    // day rows add up to the totals
    expect(r.days.reduce((t, d) => t + f(d.net), 0)).toBe(f(r.sales.net));
    expect(r.days.reduce((t, d) => t + d.bills, 0)).toBe(r.sales.bills);
    expect(r.days.reduce((t, d) => t + f(d.cash) + f(d.card), 0)).toBe(f(r.payments.cash.net) + f(r.payments.card.net));

    const res = await GET(new NextRequest(`http://local/api/reports/pdf?from=${from}&to=${to}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toMatch(/filename=".*-sales-\d{8}-to-\d{8}\.pdf"/);
    const long = dubaiYmd(addDubaiDays(new Date(), -40));
    expect((await GET(new NextRequest(`http://local/api/reports/pdf?from=${long}&to=${to}`))).status).toBe(400);
    expect((await GET(new NextRequest(`http://local/api/reports/pdf?from=${to}&to=${from}`))).status).toBe(400);
    as(cashier);
    expect((await GET(new NextRequest(`http://local/api/reports/pdf?from=${from}&to=${to}`))).status).toBe(403);
    as(admin);
  }, 60_000);
});
