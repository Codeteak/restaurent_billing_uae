/**
 * Sessions (shifts), the drawer ledger, daily closing and business days — real Server
 * Actions on the local DB. Every cash figure is worked out by hand in the comments.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/shifts.int.test.ts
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

const { createOrderAction, editOrderAction, voidOrderAction, processReturnAction } = await import("@/app/actions/orders");
const shifts = await import("@/app/actions/shifts");
const { recalculateSalesSummaryAction } = await import("@/app/actions/reports");
const { listActivityAction } = await import("@/app/actions/activity");
const { renderShiftSlip } = await import("@/lib/shift/print");
const { NO_OPEN_SHIFT, OLD_SHIFT_OPEN, ONLY_ADMIN_CLOSES } = await import("@/lib/shift/ledger");
const { dubaiDateKey, dubaiYmd, startOfDubaiDay, addDubaiDays } = await import("@/lib/timezone");

const prisma = new PrismaClient();
const TAG = `SHF${Date.now().toString(36).toUpperCase()}`;
let admin: Who;
let cashier: Who;
const orderIds: string[] = [];
const P: Record<string, string> = {};
let shiftId = "";

const line = (sku: string, qty: number) => ({
  productId: P[sku]!, sku, name: "x", unitPrice: 0, taxRate: 5, taxInclusive: true, qty, modifiers: [],
});
const bill = (pay: "CASH" | "CARD", items: ReturnType<typeof line>[]) => ({
  customerName: "Shift test", paymentMethod: pay, packagingChargeAed: 0, extraChargeAed: 0, items,
});
const as = (w: Who) => (session.current = w);
async function mk(pay: "CASH" | "CARD", items: ReturnType<typeof line>[]) {
  const r = await createOrderAction(bill(pay, items));
  if (!r.ok) throw new Error(r.error);
  orderIds.push(r.order.id);
  return r.order;
}

beforeAll(async () => {
  const a = await prisma.user.create({ data: { email: `${TAG}a@test.local`, name: `${TAG} Admin`, role: "ADMIN" } });
  const c = await prisma.user.create({ data: { email: `${TAG}c@test.local`, name: `${TAG} Cashier`, role: "CASHIER" } });
  admin = { id: a.id, name: a.name, email: a.email, role: "ADMIN" };
  cashier = { id: c.id, name: c.name, email: c.email, role: "CASHIER" };
  for (const p of await prisma.product.findMany({ select: { id: true, sku: true } })) P[p.sku] = p.id;
  // Start from "no session open" (local DB only)
  await prisma.shift.updateMany({ where: { status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
});

afterAll(async () => {
  await cleanupLedger(prisma, { orderIds, userIds: [admin.id, cashier.id] });
  await prisma.returnItem.deleteMany({ where: { return: { orderId: { in: orderIds } } } });
  await prisma.return.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.auditLog.deleteMany({ where: { actorId: { in: [admin.id, cashier.id] } } });
  await prisma.user.deleteMany({ where: { id: { in: [admin.id, cashier.id] } } });
  as(admin);
  await recalculateSalesSummaryAction({ preset: "today" });
  await prisma.$disconnect();
});

describe("sessions and the cash drawer", () => {
  let A: { id: string };
  let B: { id: string };
  let C: { id: string };
  let D: { id: string; items: Array<{ id: string }> };

  it("no session → no new bills", async () => {
    as(cashier);
    const r = await createOrderAction(bill("CASH", [line("DR-01", 1)]));
    expect(r).toMatchObject({ ok: false, error: NO_OPEN_SHIFT, noSession: true });
  });

  it("cashier starts the session with AED 200; a second start is refused", async () => {
    const r = await shifts.openShiftAction({ openingCash: 200, note: "Float" });
    if (!r.ok) throw new Error(r.error);
    shiftId = r.shiftId;
    const again = await shifts.openShiftAction({ openingCash: 50 });
    expect(again.ok).toBe(false);
    const cur = await shifts.getCurrentShiftAction();
    expect(cur.shift).toMatchObject({ id: shiftId, isToday: true, businessDate: dubaiDateKey() });
  });

  it("bills, an edit, a payment change, a void, a refund, cash in and out", async () => {
    as(cashier);
    A = await mk("CASH", [line("BB-01", 2)]); //                 cash +78
    B = await mk("CARD", [line("FR-02", 1), line("DR-01", 1)]); // card +21
    C = await mk("CASH", [line("FR-03", 1)]); //                 cash +17
    D = await mk("CASH", [line("DR-01", 2)]); //                 cash +10

    const eA = await editOrderAction({ ...bill("CASH", [line("BB-01", 1)]), orderId: A.id }); // cash −39
    expect(eA.ok).toBe(true);
    const eB = await editOrderAction({ ...bill("CASH", [line("FR-02", 1), line("DR-01", 1)]), orderId: B.id }); // card −21, cash +21
    expect(eB.ok).toBe(true);

    as(admin);
    expect((await voidOrderAction({ orderId: C.id, reason: "Customer left" })).ok).toBe(true); // cash −17
    as(cashier);
    const ret = await processReturnAction({ orderId: D.id, items: [{ orderItemId: D.items[0]!.id, qty: 1 }], returnReason: "Spilled" }); // cash −5
    expect(ret.ok).toBe(true);

    expect((await shifts.cashMoveAction({ type: "IN", amount: 50, reason: "Change float" })).ok).toBe(true);
    expect((await shifts.cashMoveAction({ type: "OUT", amount: 30, reason: "Supplier paid" })).ok).toBe(true);
    const noReason = await shifts.cashMoveAction({ type: "OUT", amount: 5, reason: "" });
    expect(noReason.ok).toBe(false);
  });

  it("live report: expected cash worked by hand", async () => {
    as(admin);
    const r = await shifts.getShiftReportAction();
    if (!r.ok || !r.report) throw new Error("no report");
    const rep = r.report;
    // 200 + sales (78+17+10) + edits (−39 +21) + void (−17) + refund (−5) + in 50 − out 30 = 285
    expect(rep.openingCash).toBe(200);
    expect(rep.cash).toMatchObject({ sales: 105, edits: -18, voids: -17, refunds: -5, cashIn: 50, cashOut: 30, expected: 285 });
    expect(rep.card).toMatchObject({ sales: 21, edits: -21, net: 0 });
    expect(rep.bills).toMatchObject({ count: 3, voided: 1, total: 39 + 21 + 10 });
    expect(rep.movements.map((m) => [m.type, m.amount, m.reason])).toEqual([["IN", 50, "Change float"], ["OUT", 30, "Supplier paid"]]);

    as(cashier);
    const blind = await shifts.getShiftReportAction();
    if (!blind.ok || !blind.report) throw new Error("no report");
    expect(blind.report.blind).toBe(true);
    expect(blind.report.cash.expected).toBe(0);
  });

  it("a cashier cannot close the session (not even by calling the server directly)", async () => {
    as(cashier);
    const r = await shifts.closeShiftAction({ countedCash: 280 });
    expect(r).toMatchObject({ ok: false, error: ONLY_ADMIN_CLOSES });
    const row = await prisma.shift.findUniqueOrThrow({ where: { id: shiftId } });
    expect(row.status).toBe("OPEN");
    expect(row.countedCash).toBeNull();
  });

  it("admin closes with AED 280 counted → short 5.00; report is frozen", async () => {
    as(admin);
    const r = await shifts.closeShiftAction({ countedCash: 280, note: "Counted twice" });
    if (!r.ok) throw new Error(r.error);
    expect(r.report).toMatchObject({ status: "CLOSED", countedCash: 280, variance: -5 });
    expect(r.report.cash.expected).toBe(285);
    const row = await prisma.shift.findUniqueOrThrow({ where: { id: shiftId } });
    expect([Number(row.expectedCash), Number(row.countedCash), Number(row.cashVariance)]).toEqual([285, 280, -5]);
    const slip = renderShiftSlip(r.report, { shopName: "CAFE MIZA", paperWidth: "MM_56" } as never);
    process.stdout.write(`\n----- session closing slip -----\n${slip}\n`);
    expect(slip).toMatch(/= Expected cash\s+285\.00/);
    expect(slip).toMatch(/Difference\s+Short 5\.00/);
    expect(row.closedById).toBe(admin.id);
    // once closed, the cashier who opened it may see the full (not blind) report
    as(cashier);
    const mine = await shifts.getShiftReportAction(shiftId);
    expect(mine.ok && mine.report?.blind).toBeFalsy();
  });

  it("after closing: no new bills; a late edit is money outside any session", async () => {
    as(cashier);
    const r = await createOrderAction(bill("CASH", [line("DR-01", 1)]));
    expect(r).toMatchObject({ ok: false, error: NO_OPEN_SHIFT });
    const late = await editOrderAction({ ...bill("CASH", [line("BB-01", 2)]), orderId: A.id }); // +39 cash, no session
    expect(late.ok).toBe(true);
    const e = await prisma.shiftEntry.findFirst({ where: { orderId: A.id }, orderBy: { createdAt: "desc" } });
    expect(e).toMatchObject({ shiftId: null, kind: "EDIT", method: "CASH" });
    expect(Number(e!.amount)).toBe(39);
    // the closed session's report did not change
    as(admin);
    const frozen = await shifts.getShiftReportAction(shiftId);
    expect(frozen.ok && frozen.report?.cash.expected).toBe(285);
  });

  it("ledger per bill = the bill as it stands now", async () => {
    const sum = async (id: string) =>
      (await prisma.shiftEntry.findMany({ where: { orderId: id, kind: { in: ["SALE", "EDIT", "VOID"] } } })).reduce(
        (s, e) => s + Math.round(Number(e.amount) * 100),
        0
      );
    expect(await sum(A.id)).toBe(7800); // 78 → 39 → 78
    expect(await sum(B.id)).toBe(2100);
    expect(await sum(C.id)).toBe(0); // voided
    expect(await sum(D.id)).toBe(1000); // the refund is separate (REFUND)
  });

  it("daily closing: session listed, outside-session money shown, ledger check", async () => {
    as(admin);
    const d = await shifts.getDailyClosingAction({ date: dubaiYmd() });
    const s = d.sessions.find((x) => x.id === shiftId)!;
    expect(s).toBeTruthy();
    expect(s.variance).toBe(-5);
    expect(d.outside.some((e) => e.kind === "EDIT" && e.amount === 39)).toBe(true);
    if (d.check.applicable) expect(d.check.ok).toBe(true);
  });

  it("a session left open from an earlier day blocks new bills until closed", async () => {
    const y = dubaiDateKey(addDubaiDays(new Date(), -1));
    const old = await prisma.shift.create({ data: { businessDate: y, openedById: admin.id, openingCash: 0 } });
    as(cashier);
    const r = await createOrderAction(bill("CASH", [line("DR-01", 1)]));
    expect(r).toMatchObject({ ok: false, error: OLD_SHIFT_OPEN });
    expect((await shifts.getCurrentShiftAction()).shift).toMatchObject({ id: old.id, isToday: false });
    expect((await shifts.closeShiftAction({ countedCash: 0 })).ok).toBe(false);
    as(admin);
    const closed = await shifts.closeShiftAction({ countedCash: 0 });
    expect(closed.ok).toBe(true);
  });

  it("Activity lists sessions and cash in plain English", async () => {
    as(admin);
    const log = [
      ...(await listActivityAction({ type: "sessions", userId: cashier.id })).entries,
      ...(await listActivityAction({ type: "sessions", userId: admin.id })).entries,
    ];
    const text = log.map((e) => `${e.title}: ${e.summary}`).join("\n");
    process.stdout.write(`\n----- activity: sessions -----\n${text}\n`);
    expect(text).toMatch(/Session started: .* started a session with AED 200\.00/);
    expect(text).toMatch(/Cash put in: .* put AED 50\.00 into the drawer/);
    expect(text).toMatch(/Cash taken out: .* took AED 30\.00 out of the drawer/);
    expect(text).toMatch(new RegExp(`Session closed: ${admin.name}.* Cash was short by AED 5\\.00`));
  });

  it("reports put a 2 AM bill on the evening before (SQL = app business day)", async () => {
    // 02:00 Dubai today-calendar = business day before the current one's start + 21h
    const yesterdayStart = startOfDubaiDay(addDubaiDays(new Date(), -1));
    const at = new Date(yesterdayStart.getTime() + 21 * 3600 * 1000);
    const key = dubaiDateKey(at);
    expect(key).toBe(dubaiDateKey(yesterdayStart));
    const o = await prisma.order.create({
      data: {
        orderNumber: `${TAG}-2AM`, tokenNumber: 1, createdAt: at, createdById: admin.id, paymentMethod: "CASH",
        subtotalExclTax: 9.52, totalTax: 0.48, grandTotal: 10,
      },
    });
    orderIds.push(o.id);
    const ymd = `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`;
    await recalculateSalesSummaryAction({ preset: "custom", from: ymd, to: ymd });
    const before = await prisma.dailySalesSummary.findUnique({ where: { dateKey: key } });
    expect(before?.totalOrders ?? 0).toBeGreaterThanOrEqual(1);
    await prisma.order.delete({ where: { id: o.id } });
    await recalculateSalesSummaryAction({ preset: "custom", from: ymd, to: ymd });
    const after = await prisma.dailySalesSummary.findUnique({ where: { dateKey: key } });
    expect((before?.totalOrders ?? 0) - (after?.totalOrders ?? 0)).toBe(1);
    expect((before?.grossSalesFils ?? 0) - (after?.grossSalesFils ?? 0)).toBe(1000);
  });
});
