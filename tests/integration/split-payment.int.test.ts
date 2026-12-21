/**
 * Bills paid part in cash, part by card — real Server Actions on the local DB: till, drawer,
 * Reports, PDF data, receipt and Activity. Every figure is worked out by hand in the comments.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/split-payment.int.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { cleanupLedger } from "./shift-helper";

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

const { createOrderAction, editOrderAction, voidOrderAction, processReturnAction, listOrdersAction, getOrderAction } = await import("@/app/actions/orders");
const shifts = await import("@/app/actions/shifts");
const { getSalesSummaryAction, recalculateSalesSummaryAction } = await import("@/app/actions/reports");
const { listActivityAction } = await import("@/app/actions/activity");
const { loadFullReport } = await import("@/lib/reports/full-report");
const { renderPrintJob, renderPrintJobHtml } = await import("@/lib/print/templates");
const { dubaiDateKey } = await import("@/lib/timezone");
const { NextRequest } = await import("next/server");

const prisma = new PrismaClient();
const TAG = `SPL${Date.now().toString(36).toUpperCase()}`;
let admin: Who;
let cashier: Who;
const orderIds: string[] = [];
const P: Record<string, string> = {};
let shiftId = "";
type Pay = { paymentMethod: "CASH" | "CARD"; cashPaid?: number | null };
const line = (sku: string, qty = 1) => ({
  productId: P[sku]!, sku, name: "x", unitPrice: 0, taxRate: 5, taxInclusive: true, qty, modifiers: [],
});
const SPLIT = (cash: number): Pay => ({ paymentMethod: "CARD", cashPaid: cash });
const bill = (pay: Pay, items: ReturnType<typeof line>[], extra: object = {}) => ({
  customerName: "Split test", ...pay, packagingChargeAed: 0, extraChargeAed: 0, items, ...extra,
});
const as = (w: Who) => (session.current = w);
async function mk(pay: Pay, items: ReturnType<typeof line>[], extra: object = {}) {
  const r = await createOrderAction(bill(pay, items, extra));
  if (!r.ok) throw new Error(r.error);
  if (!orderIds.includes(r.order.id)) orderIds.push(r.order.id);
  return r.order;
}
const ledger = async (orderId: string) =>
  (await prisma.shiftEntry.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } })).map((e) => `${e.kind} ${e.method} ${Number(e.amount)}`);
const drawer = async () => {
  as(admin);
  const d = await shifts.getDailyClosingAction({});
  return { d, s: d.sessions.find((x) => x.id === shiftId)! };
};
const ymd = () => { const k = dubaiDateKey(); return `${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}`; };
const day = () => { as(admin); return getSalesSummaryAction({ preset: "today" }); };
let start: Awaited<ReturnType<typeof day>>;
const settings = {
  shopName: "CAFE MIZA", shopNameAr: "", address: "", phone: "", trn: "", defaultTaxRate: 5, currency: "AED", paperWidth: "MM_56", printMode: "BLUETOOTH",
} as never;

beforeAll(async () => {
  const a = await prisma.user.create({ data: { email: `${TAG}a@test.local`, name: `${TAG} Admin`, role: "ADMIN" } });
  const c = await prisma.user.create({ data: { email: `${TAG}c@test.local`, name: `${TAG} Cashier`, role: "CASHIER" } });
  admin = { id: a.id, name: a.name, email: a.email, role: "ADMIN" };
  cashier = { id: c.id, name: c.name, email: c.email, role: "CASHIER" };
  for (const p of await prisma.product.findMany({ select: { id: true, sku: true } })) P[p.sku] = p.id;
  await prisma.shift.updateMany({ where: { status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
  as(admin);
  await recalculateSalesSummaryAction({ preset: "today" });
  start = await day();
  as(cashier);
  const r = await shifts.openShiftAction({ openingCash: 100 });
  if (!r.ok) throw new Error(r.error);
  shiftId = r.shiftId;
});

afterAll(async () => {
  await prisma.returnItem.deleteMany({ where: { return: { orderId: { in: orderIds } } } });
  await prisma.return.deleteMany({ where: { orderId: { in: orderIds } } });
  await cleanupLedger(prisma, { orderIds, userIds: [admin.id, cashier.id] });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.auditLog.deleteMany({ where: { actorId: { in: [admin.id, cashier.id] } } });
  await prisma.user.deleteMany({ where: { id: { in: [admin.id, cashier.id] } } });
  as(admin);
  await recalculateSalesSummaryAction({ preset: "today" });
  await prisma.$disconnect();
});

describe("cash + card on one bill", () => {
  let A: Awaited<ReturnType<typeof mk>>;
  let B: typeof A;
  let C: typeof A;
  let D: typeof A;
  let E: typeof A;

  it("wrong cash parts are refused, nothing is saved", async () => {
    const before = await prisma.order.count();
    for (const cash of [0, -5, 60, 75.5]) {
      const r = await createOrderAction(bill(SPLIT(cash), [line("BB-01"), line("FR-02"), line("DR-01")])); // 60
      expect(r.ok, String(cash)).toBe(false);
    }
    const free = await createOrderAction(bill(SPLIT(1), [line("DR-01")], { discount: { type: "PERCENT", value: 100 } })); // total 0
    expect(free.ok).toBe(false);
    expect(await prisma.order.count()).toBe(before);
    // the database refuses a bad split too
    await expect(
      prisma.order.create({ data: { orderNumber: `${TAG}-BAD`, tokenNumber: 1, createdById: admin.id, subtotalExclTax: 9.52, totalTax: 0.48, grandTotal: 10, cashPaid: 10 } })
    ).rejects.toThrow();
  });

  it("new bills: 60.00 = cash 20 + card 40, a discounted one, and a retry", async () => {
    A = await mk(SPLIT(20), [line("BB-01"), line("FR-02"), line("DR-01")]); // 39+16+5 = 60: cash 20, card 40
    expect(A).toMatchObject({ grandTotal: "60.00", cashPaid: "20.00", paymentMethod: "CARD" });
    expect((await ledger(A.id)).sort()).toEqual(["SALE CARD 40", "SALE CASH 20"]);
    const key = `${TAG}-retry`;
    const disc = { discount: { type: "PERCENT", value: 10 }, clientRequestId: key };
    B = await mk(SPLIT(30.05), [line("CB-01", 2)], disc); // 76 − 7.60 = 68.40: cash 30.05, card 38.35
    expect(B).toMatchObject({ grandTotal: "68.40", cashPaid: "30.05" });
    const again = await mk(SPLIT(30.05), [line("CB-01", 2)], disc);
    expect(again.id).toBe(B.id);
    expect((await ledger(B.id)).length).toBe(2);
  });

  it("edits: card → split → other split → split keeps cash when the total changes → all cash", async () => {
    C = await mk({ paymentMethod: "CARD" }, [line("FR-02"), line("DR-01")]); // card 21
    const edit = async (pay: Pay, items: ReturnType<typeof line>[]) => {
      as(cashier);
      const r = await editOrderAction({ ...bill(pay, items), orderId: C.id });
      return r;
    };
    expect((await edit(SPLIT(6), [line("FR-02"), line("DR-01")])).ok).toBe(true); // cash 6, card 15
    expect(await ledger(C.id)).toEqual(expect.arrayContaining(["SALE CARD 21", "EDIT CARD -6", "EDIT CASH 6"]));
    expect((await edit(SPLIT(10), [line("FR-02"), line("DR-01")])).ok).toBe(true); // cash 10, card 11
    expect((await edit(SPLIT(10), [line("FR-02"), line("DR-01", 2)])).ok).toBe(true); // 26: cash 10, card 16
    const tooSmall = await edit(SPLIT(10), [line("DR-01")]); // total 5 < cash 10
    expect(tooSmall).toMatchObject({ ok: false });
    const same = (await ledger(C.id)).length;
    expect((await edit(SPLIT(10), [line("FR-02"), line("DR-01", 2)])).ok).toBe(true); // nothing changed
    expect((await ledger(C.id)).length).toBe(same); // no money row
    const last = await edit({ paymentMethod: "CASH", cashPaid: null }, [line("FR-02"), line("DR-01", 2)]); // cash 26
    expect(last).toMatchObject({ ok: true, order: { paymentMethod: "CASH", cashPaid: null } });
  });

  it("void gives both parts back", async () => {
    D = await mk(SPLIT(7), [line("FR-03")]); // 17: cash 7, card 10
    as(admin);
    expect((await voidOrderAction({ orderId: D.id, reason: "Customer left" })).ok).toBe(true);
    expect((await ledger(D.id)).sort()).toEqual(["SALE CARD 10", "SALE CASH 7", "VOID CARD -10", "VOID CASH -7"]);
  });

  it("returns: cash first, then the rest by card; all returned = exactly 20 cash and 40 card", async () => {
    as(cashier);
    const id = (sku: string) => A.items.find((i) => i.sku === sku)!.id;
    const ret = (sku: string, refundFirst?: "CASH" | "CARD") =>
      processReturnAction({ orderId: A.id, items: [{ orderItemId: id(sku), qty: 1 }], returnReason: "Wrong item", refundFirst });
    expect(await ret("FR-02")).toMatchObject({ ok: true, returnTotals: { grandTotal: "-16.00", refundCash: "16.00", refundCard: "0.00" } });
    const second = await ret("DR-01"); // 5: only 4 cash left → 4 cash + 1 card
    expect(second).toMatchObject({ ok: true, returnTotals: { refundCash: "4.00", refundCard: "1.00" } });
    if (second.ok) {
      const job = { kind: "RETURN" as const, order: second.order, settings, returnTotals: second.returnTotals };
      expect(renderPrintJob(job)).toMatch(/REFUND AED +-5\.00 *\nBack in cash +-4\.00 *\nBack to card +-1\.00/);
      expect(renderPrintJobHtml(job)).toContain("Back in cash");
    }
    expect(await ret("BB-01")).toMatchObject({ ok: true, returnTotals: { refundCash: "0.00", refundCard: "39.00", fullReturn: true } });
  });

  it("return with card first", async () => {
    E = await mk(SPLIT(20), [line("BB-01"), line("FR-02")]); // 55: cash 20, card 35
    const r = await processReturnAction({ orderId: E.id, items: [{ orderItemId: E.items.find((i) => i.sku === "FR-02")!.id, qty: 1 }], returnReason: "", refundFirst: "CARD" });
    expect(r).toMatchObject({ ok: true, returnTotals: { refundCash: "0.00", refundCard: "16.00" } });
  });

  // Worked out by hand —
  //   cash: A 20−20, B 30.05, C 26, D 0, E 20           = 76.05  → drawer 100 + 76.05 = 176.05
  //   card: A 40−40, B 38.35, C 0,  D 0, E 35−16        = 57.35
  //   bills (before returns): A 60 + B 68.40 + C 26 + E 55 = 209.40; returns 60 + 16 = 76; net 133.40
  it("drawer: 100 + 76.05 cash; card machine 57.35; each bill counted once", async () => {
    const { d, s } = await drawer();
    expect(s.cash.expected).toBe(176.05);
    expect(s.card.net).toBe(57.35);
    expect(s.bills).toMatchObject({ count: 4, voided: 1, total: 209.4 });
    expect(s.counts).toMatchObject({ sales: 5, voids: 1, refunds: 4 });
    expect(d.check.ok).toBe(true);
  });

  it("Reports: cash + card = bills, minus returns = net; saved totals = fresh recalculation", async () => {
    const check = (r: typeof start) => {
      const diff = (f: (x: typeof start) => string | number) => Math.round((Number(f(r)) - Number(f(start))) * 100) / 100;
      expect(diff((x) => x.kpis.orderCount)).toBe(4);
      expect(diff((x) => x.kpis.billedTotal)).toBe(209.4);
      expect(diff((x) => x.kpis.discountTotal)).toBe(7.6);
      expect(diff((x) => x.kpis.returnsTotal)).toBe(76);
      expect(diff((x) => x.kpis.netSales)).toBe(133.4);
      expect(diff((x) => x.payments.cash.total)).toBe(96.05); // 20 + 30.05 + 26 + 20
      expect(diff((x) => x.payments.card.total)).toBe(113.35); // 40 + 38.35 + 35
      expect(diff((x) => x.payments.cash.count)).toBe(4); // A B C E
      expect(diff((x) => x.payments.card.count)).toBe(3); // A B E
      expect(diff((x) => x.splitCount)).toBe(3);
      expect(diff((x) => x.payments.total.total)).toBe(133.4);
      expect(r.reconcile).toMatchObject({ equalsGross: true, equalsNetSales: true, equalsVat: true });
    };
    const live = await day();
    check(live);
    await recalculateSalesSummaryAction({ preset: "today" });
    const rebuilt = await day();
    check(rebuilt);
    expect(rebuilt.payments).toEqual(live.payments);
  });

  it("closing PDF: same cash and card as the drawer, both amounts on the bill", async () => {
    const { s } = await drawer();
    const r = (await loadFullReport(prisma, { kind: "SESSION", shiftId }, { generatedBy: "t", sessions: [s] }))!;
    expect(r.payments.cash).toMatchObject({ billed: 96.05, refunds: 20, net: 76.05 });
    expect(r.payments.card).toMatchObject({ billed: 113.35, refunds: 56, net: 57.35 });
    expect(r.payments.cash.net + r.payments.card.net).toBeCloseTo(r.sales.net, 6);
    expect(r.sales).toMatchObject({ bills: 4, splitBills: 3, billed: 209.4, net: 133.4 });
    expect(r.bills.find((b) => b.number === B.orderNumber)).toMatchObject({ method: "SPLIT", cash: 30.05, card: 38.35, total: 68.4 });
    expect(r.voids[0]).toMatchObject({ method: "SPLIT", cash: 7, card: 10 });
    expect(r.edits.some((e) => e.splitAfter === "Cash 6.00 + Card 15.00")).toBe(true);
    const range = (await loadFullReport(prisma, { kind: "RANGE", from: dubaiDateKey(), to: dubaiDateKey() }, { generatedBy: "t", sessions: [] }))!;
    expect(range.days[0]!.cash).toBeCloseTo(range.payments.cash.net, 6);
    expect(range.days[0]!.card).toBeCloseTo(range.payments.card.net, 6);
    const { GET } = await import("@/app/api/reports/pdf/route");
    const pdf = await GET(new NextRequest(`http://local/api/reports/pdf?session=${shiftId}`));
    expect(pdf.status).toBe(200);
    if (process.env.SPLIT_PDF_OUT) (await import("node:fs")).writeFileSync(process.env.SPLIT_PDF_OUT, Buffer.from(await pdf.arrayBuffer()));
  }, 60_000);

  it("order list, bill detail, receipt and Activity show both amounts", async () => {
    as(cashier);
    const list = await listOrdersAction({ from: ymd(), q: B.orderNumber });
    expect(list.orders[0]).toMatchObject({ cashPaid: "30.05" });
    const full = (await getOrderAction(B.id))!;
    expect(full.cashPaid).toBe("30.05");
    const text = renderPrintJob({ kind: "CUSTOMER", order: full, settings });
    expect(text).toMatch(/Pay: CASH \+ CARD/);
    expect(text).toMatch(/TOTAL AED +68\.40 *\nPaid in cash +30\.05 *\nPaid by card +38\.35/);
    expect(renderPrintJobHtml({ kind: "CUSTOMER", order: full, settings })).toContain("Paid by card");
    expect(renderPrintJob({ kind: "KOT", order: full, settings })).not.toMatch(/Paid|CASH/);
    as(admin);
    const log = [
      ...(await listActivityAction({ userId: cashier.id })).entries,
      ...(await listActivityAction({ userId: admin.id })).entries,
    ].flatMap((e) => e.details).join("\n");
    expect(log).toContain("Payment: Card → Cash 6.00 + Card 15.00");
    expect(log).toContain("Payment: Cash 10.00 + Card 16.00 → Cash");
    expect(log).toContain("Was paid by Cash 7.00 + Card 10.00");
    expect(log).toContain("Refund paid back: AED 4.00 in cash and AED 1.00 to the card");
  });

  it("split bill from an earlier session: the app asks about the cash part", async () => {
    await prisma.order.update({ where: { id: B.id }, data: { shiftId: null } });
    as(admin);
    const ask = await voidOrderAction({ orderId: B.id, reason: "Old bill" });
    expect(ask).toMatchObject({ ok: false, drawerQuestion: { method: "CASH", amount: -30.05 } });
    const before = (await drawer()).s;
    expect((await voidOrderAction({ orderId: B.id, reason: "Old bill", drawer: "NO_CHANGE" })).ok).toBe(true);
    const after = (await drawer()).s;
    expect(after.cash.expected).toBe(before.cash.expected);
    expect(after.card.net).toBe(before.card.net);
  });

  it("till screen: card part follows the total, bad cash part blocks, one type clears the split", async () => {
    const { usePosStore } = await import("@/store/usePosStore");
    const s = () => usePosStore.getState();
    s().addProduct({ id: P["BB-01"]!, sku: "BB-01", name: "Smash", price: 39, taxRate: 5, taxInclusive: true } as never);
    s().setCustomerName("Ali");
    s().setSplitPayment();
    expect(s().getTotals().splitError).toMatch(/Type how much/);
    s().setCashPaidAed(20);
    expect(s().getTotals()).toMatchObject({ grandTotal: 39, cardPart: 19, splitError: null });
    s().setSplitPayment(); // pressing it again keeps the amount
    expect(s().cashPaidAed).toBe(20);
    s().setDiscount({ type: "PERCENT", value: 50 }); // 19.50 < 20
    expect(s().getTotals().splitError).toMatch(/less than the bill total 19\.50/);
    s().setDiscount(null);
    expect(s().getCreatePayload()).toMatchObject({ ok: true, payload: { paymentMethod: "CARD", cashPaid: 20 } });
    s().setPaymentMethod("CASH");
    expect(s().getCreatePayload()).toMatchObject({ ok: true, payload: { paymentMethod: "CASH", cashPaid: null } });
    s().resetCart();
    expect(s()).toMatchObject({ splitPayment: false, cashPaidAed: null });
  });
});
