/**
 * LOCAL FULL WORKFLOW — bills, edit, void, return, session math, close, reopen, reports.
 *
 *   npx vitest run -c vitest.demo.config.ts tests/demo/full-workflow.demo.ts
 *
 * Independent BigInt recompute of every session cash figure. Refuses non-local DB.
 */
import { describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { renderCustomerReceipt, renderReturnReceipt } from "@/lib/print/templates";
import { renderShiftSlip } from "@/lib/shift/print";

const dbUrl = process.env.DATABASE_URL || "";
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(dbUrl)) {
  throw new Error("demo only runs against a local DATABASE_URL");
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

const { createOrderAction, editOrderAction, voidOrderAction, processReturnAction } = await import(
  "@/app/actions/orders"
);
const shifts = await import("@/app/actions/shifts");
const { recalculateSalesSummaryAction, getSalesSummaryAction } = await import("@/app/actions/reports");
const { dubaiYmd } = await import("@/lib/timezone");

const prisma = new PrismaClient();
const F = (n: number | string | { toString(): string }) => BigInt(Math.round(Number(String(n)) * 100));
const aed = (f: bigint) => (Number(f) / 100).toFixed(2);

describe("full workflow: orders + session + reports + reopen", () => {
  it("runs the complete scenario", async () => {
    const users = await prisma.user.findMany({
      where: { email: { in: ["admin@yaadro.ae", "cashier1@yaadro.ae"] } },
    });
    const a = users.find((u) => u.role === "ADMIN");
    const c = users.find((u) => u.role === "CASHIER");
    if (!a || !c) throw new Error("seed admin@yaadro.ae / cashier1@yaadro.ae first");
    const admin: Who = { id: a.id, name: a.name, email: a.email, role: "ADMIN" };
    const cashier: Who = { id: c.id, name: c.name, email: c.email, role: "CASHIER" };
    const products = await prisma.product.findMany({ where: { isActive: true } });
    const bySku = Object.fromEntries(products.map((p) => [p.sku, p]));
    const settings = await prisma.shopSettings.findUniqueOrThrow({ where: { id: "default" } });
    const shop = {
      id: settings.id,
      shopName: settings.shopName,
      shopNameAr: settings.shopNameAr,
      address: settings.address,
      phone: settings.phone,
      trn: settings.trn,
      defaultTaxRate: Number(settings.defaultTaxRate),
      currency: "AED" as const,
      paperWidth: settings.paperWidth as "MM_56" | "MM_58" | "MM_80",
      printMode: settings.printMode as "SYSTEM" | "BLUETOOTH" | "USB" | "NETWORK",
    };

    const pick = (...skus: string[]) => {
      for (const s of skus) if (bySku[s]) return bySku[s]!;
      return products[0]!;
    };
    const line = (skuOrProd: string | (typeof products)[0], qty: number) => {
      const p = typeof skuOrProd === "string" ? pick(skuOrProd) : skuOrProd;
      return {
        productId: p.id,
        sku: p.sku,
        name: p.name,
        unitPrice: Number(p.price),
        taxRate: Number(p.taxRate),
        taxInclusive: p.taxInclusive,
        qty,
        modifiers: [] as never[],
      };
    };
    const bill = (
      pay: "CASH" | "CARD",
      name: string,
      items: ReturnType<typeof line>[],
      extra?: { packaging?: number; extra?: number; extraLabel?: string; discountPct?: number }
    ) => ({
      customerName: name,
      paymentMethod: pay,
      packagingChargeAed: extra?.packaging ?? 0,
      extraChargeAed: extra?.extra ?? 0,
      extraChargeLabel: extra?.extraLabel,
      discount: extra?.discountPct != null ? { type: "PERCENT" as const, value: extra.discountPct } : null,
      items,
    });

    // ── 0. Reset: close any open session ───────────────────────────────────
    session.current = admin;
    const openNow = await prisma.shift.findFirst({ where: { status: "OPEN" } });
    if (openNow) {
      const close = await shifts.closeShiftAction({ countedCash: Number(openNow.openingCash) || 0, note: "Reset for full-workflow demo" });
      if (!close.ok) {
        // force-close if counted amount validation fails for weird state
        await prisma.shift.update({
          where: { id: openNow.id },
          data: { status: "CLOSED", closedAt: new Date(), closedById: admin.id, countedCash: 0, closingNote: "Forced reset" },
        });
      }
    }

    // ── 1. Open today's session ────────────────────────────────────────────
    session.current = cashier;
    const opened = await shifts.openShiftAction({ openingCash: 500, note: "Morning float" });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.error);
    const shiftId = opened.shiftId;

    // Block double-open
    expect((await shifts.openShiftAction({ openingCash: 1 })).ok).toBe(false);

    // ── 2. Create bills (edge mix) ─────────────────────────────────────────
    const burger = pick("BB-01", "CB-01");
    const fries = pick("FR-02", "FR-01", "FR-03");
    const drink = pick("DR-01", "DR-02");
    const zero = products.find((p) => Number(p.taxRate) === 0) ?? drink;

    const o1 = await createOrderAction(bill("CASH", "WF Cash A", [line(burger, 2), line(drink, 1)], { packaging: 2.5 }));
    expect(o1.ok).toBe(true);
    if (!o1.ok) throw new Error(o1.error);

    const o2 = await createOrderAction(bill("CARD", "WF Card B", [line(fries, 3), line(drink, 2)]));
    expect(o2.ok).toBe(true);
    if (!o2.ok) throw new Error(o2.error);

    const o3 = await createOrderAction(
      bill("CASH", "WF Void Me", [line(burger, 1)], { extra: 5, extraLabel: "Delivery" })
    );
    expect(o3.ok).toBe(true);
    if (!o3.ok) throw new Error(o3.error);

    const o4 = await createOrderAction(bill("CASH", "WF Return Me", [line(drink, 4), line(zero, 2)]));
    expect(o4.ok).toBe(true);
    if (!o4.ok) throw new Error(o4.error);

    const o5 = await createOrderAction(
      bill("CARD", "WF Discount", [line(burger, 2), line(fries, 1)], { discountPct: 10 })
    );
    // Discount may be admin-only on create — try as admin if cashier refused
    let discountOrder = o5;
    if (!o5.ok) {
      session.current = admin;
      discountOrder = await createOrderAction(
        bill("CARD", "WF Discount", [line(burger, 2), line(fries, 1)], { discountPct: 10 })
      );
      session.current = cashier;
    }
    expect(discountOrder.ok).toBe(true);
    if (!discountOrder.ok) throw new Error(discountOrder.error);

    // ── 3. Edit: reduce qty + switch payment cash→card on o1? Keep cash, cut qty ──
    const e1 = await editOrderAction({
      ...bill("CASH", "WF Cash A", [line(burger, 1), line(drink, 1)], { packaging: 2.5 }),
      orderId: o1.order.id,
    });
    expect(e1.ok).toBe(true);
    if (!e1.ok) throw new Error(e1.error);

    // Edit card→cash on o2
    const e2 = await editOrderAction({
      ...bill("CASH", "WF Card B", [line(fries, 3), line(drink, 2)]),
      orderId: o2.order.id,
    });
    expect(e2.ok).toBe(true);

    // ── 4. Void (admin only) ───────────────────────────────────────────────
    session.current = cashier;
    const voidAsCashier = await voidOrderAction({ orderId: o3.order.id, reason: "Customer cancelled" });
    expect(voidAsCashier.ok).toBe(false); // cashier blocked

    session.current = admin;
    const voided = await voidOrderAction({ orderId: o3.order.id, reason: "Customer cancelled" });
    expect(voided.ok).toBe(true);

    // ── 5. Partial then full return on o4 ──────────────────────────────────
    session.current = cashier;
    const drinkItem = o4.order.items.find((i) => i.sku === drink.sku) ?? o4.order.items[0]!;
    const partial = await processReturnAction({
      orderId: o4.order.id,
      items: [{ orderItemId: drinkItem.id, qty: 1 }],
      returnReason: "Spilled",
    });
    expect(partial.ok).toBe(true);
    if (!partial.ok) throw new Error(partial.error);

    // Reload remaining items for full return of rest
    const o4Fresh = await prisma.order.findUniqueOrThrow({
      where: { id: o4.order.id },
      include: { items: true, returns: { include: { items: true } } },
    });
    const returnedQty = new Map<string, number>();
    for (const r of o4Fresh.returns) for (const ri of r.items) {
      returnedQty.set(ri.orderItemId, (returnedQty.get(ri.orderItemId) ?? 0) + ri.qty);
    }
    const rest = o4Fresh.items
      .map((i) => ({ orderItemId: i.id, qty: i.qty - (returnedQty.get(i.id) ?? 0) }))
      .filter((x) => x.qty > 0);
    const fullRest = await processReturnAction({
      orderId: o4.order.id,
      items: rest,
      returnReason: "Customer changed mind",
    });
    expect(fullRest.ok).toBe(true);
    if (!fullRest.ok) throw new Error(fullRest.error);

    // ── 6. Cash in / out ───────────────────────────────────────────────────
    expect((await shifts.cashMoveAction({ type: "IN", amount: 100, reason: "Extra float" })).ok).toBe(true);
    expect((await shifts.cashMoveAction({ type: "OUT", amount: 40, reason: "Buy ice" })).ok).toBe(true);

    // ── 7. Independent recompute of session report ─────────────────────────
    session.current = admin;
    const reportRes = await shifts.getShiftReportAction(shiftId);
    expect(reportRes.ok).toBe(true);
    if (!reportRes.ok || !reportRes.report) throw new Error("no report");
    const rep = reportRes.report;

    const entries = await prisma.shiftEntry.findMany({ where: { shiftId }, orderBy: { createdAt: "asc" } });
    let cashSales = BigInt(0), cashEdits = BigInt(0), cashVoids = BigInt(0), cashRefunds = BigInt(0), cashIn = BigInt(0), cashOut = BigInt(0);
    let cardSales = BigInt(0), cardEdits = BigInt(0), cardVoids = BigInt(0), cardRefunds = BigInt(0);
    for (const e of entries) {
      const amt = F(e.amount);
      const cash = e.method === "CASH";
      if (e.kind === "SALE") { if (cash) cashSales += amt; else cardSales += amt; }
      else if (e.kind === "EDIT") { if (cash) cashEdits += amt; else cardEdits += amt; }
      else if (e.kind === "VOID") { if (cash) cashVoids += amt; else cardVoids += amt; }
      else if (e.kind === "REFUND") { if (cash) cashRefunds += amt; else cardRefunds += amt; }
      else if (e.kind === "CASH_IN") cashIn += amt;
      else if (e.kind === "CASH_OUT") cashOut += amt;
    }
    const opening = F(500);
    // cashOut from DB is negative; expected = opening + all cash ledger rows
    const expected = opening + cashSales + cashEdits + cashVoids + cashRefunds + cashIn + cashOut;
    const cardNet = cardSales + cardEdits + cardVoids + cardRefunds;

    expect(F(rep.openingCash)).toBe(opening);
    expect(F(rep.cash.sales)).toBe(cashSales);
    expect(F(rep.cash.edits)).toBe(cashEdits);
    expect(F(rep.cash.voids)).toBe(cashVoids);
    expect(F(rep.cash.refunds)).toBe(cashRefunds);
    expect(F(rep.cash.cashIn)).toBe(cashIn);
    expect(F(rep.cash.cashOut)).toBe(-cashOut); // DB rows negative; report shows magnitude
    expect(F(rep.cash.expected)).toBe(expected);
    expect(F(rep.card.net)).toBe(cardNet);

    // Bills on the shift: non-void linked orders
    const shiftOrders = await prisma.order.findMany({ where: { shiftId } });
    const live = shiftOrders.filter((o) => o.status !== "VOID");
    expect(rep.bills.count).toBe(live.length);
    expect(rep.bills.voided).toBe(shiftOrders.filter((o) => o.status === "VOID").length);
    const billsTotal = live.reduce((s, o) => s + F(o.grandTotal), BigInt(0));
    expect(F(rep.bills.total)).toBe(billsTotal);

    // ── 8. Print accuracy: customer bill, credit note, session slip ────────
    const o1dto = e1.ok ? e1.order : o1.order;
    const invoice = renderCustomerReceipt(o1dto, { ...shop, paperWidth: "MM_56" });
    expect(invoice).toContain("TAX INVOICE");
    expect(invoice).toContain(o1dto.orderNumber);
    expect(invoice).toMatch(/TOTAL AED/);
    for (const line of invoice.split("\n")) expect(line.length).toBeLessThanOrEqual(30);

    if (partial.ok && partial.returnTotals) {
      const cn = renderReturnReceipt(o4.order, { ...shop, paperWidth: "MM_56" }, {
        ...partial.returnTotals,
        reason: "Spilled",
        returnId: partial.returnId,
        returnedAt: new Date().toISOString(),
        lines: partial.returnTotals.lines,
      });
      expect(cn).toContain("TAX CREDIT NOTE");
      expect(cn).toContain("REFUND AED");
      expect(cn).not.toContain("…");
    }

    const slip = renderShiftSlip(rep, shop);
    expect(slip).toMatch(/Expected/);
    expect(slip).toContain(aed(expected).replace(/^-/, "")); // expected cash on slip

    // ── 9. Close session (exact count) ─────────────────────────────────────
    const counted = Number(aed(expected));
    const closed = await shifts.closeShiftAction({ countedCash: counted, note: "Exact count" });
    expect(closed.ok).toBe(true);
    if (!closed.ok) throw new Error(closed.error);
    expect(closed.report.variance).toBe(0);
    expect(closed.report.status).toBe("CLOSED");
    expect(F(closed.report.cash.expected)).toBe(expected);

    // Frozen: further get returns same expected
    const frozen = await shifts.getShiftReportAction(shiftId);
    expect(frozen.ok && frozen.report?.cash.expected).toBe(Number(aed(expected)));

    // No new bills without session
    session.current = cashier;
    const blocked = await createOrderAction(bill("CASH", "No session", [line(drink, 1)]));
    expect(blocked.ok).toBe(false);

    // ── 10. Open next session + one bill + close ───────────────────────────
    const reopen = await shifts.openShiftAction({ openingCash: 300, note: "Afternoon float" });
    expect(reopen.ok).toBe(true);
    if (!reopen.ok) throw new Error(reopen.error);

    const o6 = await createOrderAction(bill("CASH", "WF After Reopen", [line(drink, 2)]));
    expect(o6.ok).toBe(true);
    if (!o6.ok) throw new Error(o6.error);

    session.current = admin;
    const live2 = await shifts.getShiftReportAction(reopen.shiftId);
    expect(live2.ok && live2.report?.openingCash).toBe(300);
    const exp2 = 300 + Number(o6.order.grandTotal);
    expect(live2.ok && live2.report?.cash.expected).toBeCloseTo(exp2, 2);

    const close2 = await shifts.closeShiftAction({ countedCash: exp2 });
    expect(close2.ok).toBe(true);
    if (!close2.ok) throw new Error(close2.error);
    expect(close2.report.variance).toBe(0);

    // ── 11. Daily closing + sales report ───────────────────────────────────
    const day = await shifts.getDailyClosingAction({ date: dubaiYmd() });
    expect(day.sessions.some((s) => s.id === shiftId)).toBe(true);
    expect(day.sessions.some((s) => s.id === reopen.shiftId)).toBe(true);
    expect(day.totals.openSessions).toBe(0);
    if (day.check.applicable) expect(day.check.ok).toBe(true);

    await recalculateSalesSummaryAction({ preset: "today" });
    const sales = await getSalesSummaryAction({ preset: "today" });
    expect(sales.kpis.orderCount).toBeGreaterThanOrEqual(live.length); // at least first session's live bills (+ o6)

    // Cashier blind check on a fresh open
    session.current = cashier;
    const open3 = await shifts.openShiftAction({ openingCash: 50 });
    expect(open3.ok).toBe(true);
    const blind = await shifts.getShiftReportAction();
    expect(blind.ok && blind.report?.blind).toBe(true);
    // leave one open for browser: close this temp and leave first-day closed state
    session.current = admin;
    if (open3.ok) {
      await shifts.closeShiftAction({ countedCash: 50 });
    }

    // Leave a clean OPEN session for browser with known expected
    session.current = cashier;
    const browserShift = await shifts.openShiftAction({ openingCash: 200, note: "Browser check float" });
    expect(browserShift.ok).toBe(true);
    if (!browserShift.ok) throw new Error(browserShift.error);
    const bBill = await createOrderAction(bill("CASH", "BROWSER CHECK", [line(burger, 1), line(drink, 1)], { packaging: 1 }));
    expect(bBill.ok).toBe(true);
    if (!bBill.ok) throw new Error(bBill.error);
    const bCard = await createOrderAction(bill("CARD", "BROWSER CARD", [line(fries, 2)]));
    expect(bCard.ok).toBe(true);

    session.current = admin;
    const browserRep = await shifts.getShiftReportAction();
    if (!browserRep.ok || !browserRep.report) throw new Error("browser report");

    process.stdout.write(`
================ FULL WORKFLOW OK ================
Session 1 closed exact: opening 500 → expected ${aed(expected)} · variance 0
  cash sales ${aed(cashSales)} edits ${aed(cashEdits)} voids ${aed(cashVoids)} refunds ${aed(cashRefunds)} in ${aed(cashIn)} out ${aed(-cashOut === BigInt(0) ? BigInt(0) : -cashOut)}
  card net ${aed(cardNet)} · live bills ${live.length} total ${aed(billsTotal)}
Session 2 closed exact: opening 300 + bill ${o6.order.grandTotal} = ${exp2}
Daily closing: ${day.sessions.length} sessions today, openSessions=${day.totals.openSessions}, ledgerCheck=${day.check.applicable ? (day.check.ok ? "OK" : "MISMATCH") : "skipped(legacy)"}
Reports today orders≥${sales.kpis.orderCount}

BROWSER READY (session OPEN):
  opening 200 · expected ${browserRep.report.cash.expected.toFixed(2)} · card ${browserRep.report.card.net.toFixed(2)}
  bills: ${bBill.ok ? bBill.order.orderNumber : "?"} cash, ${bCard.ok ? bCard.order.orderNumber : "?"} card
  Open http://localhost:3000/session as admin@yaadro.ae / admin123
==================================================
`);
    await prisma.$disconnect();
  });
});
