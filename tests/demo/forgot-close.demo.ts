/**
 * LOCAL DEMO — "the admin forgot to close last night's session".
 *
 *   npm run demo:forgot-close
 *
 * Builds a real session through the app's own server actions (bills, a void, a return,
 * cash out), then moves it back to last night (3 PM → after midnight) and leaves it OPEN.
 * Run it again any time to reset the scenario. Refuses to run against a non-local DB.
 */
import { describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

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

const { createOrderAction, voidOrderAction, processReturnAction } = await import("@/app/actions/orders");
const shifts = await import("@/app/actions/shifts");
const { recalculateSalesSummaryAction } = await import("@/app/actions/reports");
const { addDubaiDays, dubaiDateKey, dubaiYmd, startOfDubaiDay, formatDubai } = await import("@/lib/timezone");

const prisma = new PrismaClient();

describe("demo: admin forgot to close last night's session", () => {
  it("sets up the scenario", async () => {
    const users = await prisma.user.findMany({ where: { email: { in: ["admin@yaadro.ae", "cashier1@yaadro.ae"] } } });
    const a = users.find((u) => u.role === "ADMIN");
    const c = users.find((u) => u.role === "CASHIER");
    if (!a || !c) throw new Error("local users admin@yaadro.ae / cashier1@yaadro.ae not found — run the seed");
    const admin: Who = { id: a.id, name: a.name, email: a.email, role: "ADMIN" };
    const cashier: Who = { id: c.id, name: c.name, email: c.email, role: "CASHIER" };
    const P = Object.fromEntries((await prisma.product.findMany({ select: { id: true, sku: true } })).map((p) => [p.sku, p.id]));
    const line = (sku: string, qty: number) => ({
      productId: P[sku]!, sku, name: "x", unitPrice: 0, taxRate: 5, taxInclusive: true, qty, modifiers: [],
    });
    const bill = (pay: "CASH" | "CARD", name: string, items: ReturnType<typeof line>[]) => ({
      customerName: name, paymentMethod: pay, packagingChargeAed: 0, extraChargeAed: 0, items,
    });

    // 0. Reset: close whatever is open (local only)
    const stale = await prisma.shift.updateMany({
      where: { status: "OPEN" },
      data: { status: "CLOSED", closedAt: new Date(), closingNote: "Closed by demo reset" },
    });

    // 1. Last night, as it happened (made now, moved back below)
    const t0 = new Date();
    session.current = cashier;
    const open = await shifts.openShiftAction({ openingCash: 200, note: "Float from the safe" });
    if (!open.ok) throw new Error(open.error);
    const mk = async (pay: "CASH" | "CARD", name: string, items: ReturnType<typeof line>[]) => {
      const r = await createOrderAction(bill(pay, name, items));
      if (!r.ok) throw new Error(r.error);
      return r.order;
    };
    const b1 = await mk("CASH", "Ahmed", [line("BB-01", 2)]); //            cash 78
    const b2 = await mk("CARD", "Sara", [line("FR-02", 1), line("DR-01", 1)]); // card 21
    const b3 = await mk("CASH", "Table 4", [line("CB-01", 1)]); //          cash 38 → voided
    const b4 = await mk("CASH", "Omar", [line("DR-01", 3)]); //             cash 15, 1 drink returned
    session.current = admin;
    if (!(await voidOrderAction({ orderId: b3.id, reason: "Customer cancelled" })).ok) throw new Error("void");
    session.current = cashier;
    const ret = await processReturnAction({ orderId: b4.id, items: [{ orderItemId: b4.items[0]!.id, qty: 1 }], returnReason: "Spilled" });
    if (!ret.ok) throw new Error("return");
    if (!(await shifts.cashMoveAction({ type: "OUT", amount: 30, reason: "Ice and cups" })).ok) throw new Error("cash out");
    // Expected in drawer: 200 + 78 + 38 + 15 − 38 (void) − 5 (refund) − 30 = 258.00 · card 21.00

    // 2. Move it all back to last night (Dubai): start 15:00, bills until after midnight
    const yStart = startOfDubaiDay(addDubaiDays(new Date(), -1)); // yesterday 05:00
    const at = (h: number, m = 0) => new Date(yStart.getTime() + ((h - 5) * 60 + m) * 60_000); // h ≥ 24 = after midnight
    const yKey = dubaiDateKey(yStart);
    const when: Record<string, Date> = {
      [b1.id]: at(16, 20), [b2.id]: at(19, 45), [b3.id]: at(21, 10), [b4.id]: at(23, 30),
    };
    const voidAt = at(21, 25);
    const returnAt = at(24, 40); // 00:40
    const cashOutAt = at(25, 15); // 01:15
    const shiftId = open.shiftId;

    await prisma.$transaction(async (tx) => {
      await tx.shift.update({ where: { id: shiftId }, data: { businessDate: yKey, openedAt: at(15, 0) } });
      for (const [id, t] of Object.entries(when)) {
        await tx.order.update({ where: { id }, data: { createdAt: t, updatedAt: id === b3.id ? voidAt : t } });
      }
      await tx.return.update({ where: { id: ret.returnId }, data: { createdAt: returnAt } });
      const entries = await tx.shiftEntry.findMany({ where: { shiftId } });
      for (const e of entries) {
        const t = e.kind === "VOID" ? voidAt : e.kind === "REFUND" ? returnAt : e.kind === "CASH_OUT" ? cashOutAt : e.orderId ? when[e.orderId]! : at(15, 0);
        await tx.shiftEntry.update({ where: { id: e.id }, data: { createdAt: t, businessDate: yKey } });
      }
      const logs = await tx.auditLog.findMany({ where: { createdAt: { gte: t0 }, actorId: { in: [admin.id, cashier.id] } } });
      for (const l of logs) {
        const t =
          l.action === "SHIFT_OPEN" ? at(15, 0)
          : l.action === "CASH_MOVE" ? cashOutAt
          : l.action === "ORDER_VOID" ? voidAt
          : l.action === "ORDER_RETURN" ? returnAt
          : (l.entityId && when[l.entityId]) || at(15, 0);
        await tx.auditLog.update({ where: { id: l.id }, data: { createdAt: t } });
      }
    });
    session.current = admin;
    await recalculateSalesSummaryAction({ preset: "custom", from: dubaiYmd(yStart), to: dubaiYmd(new Date()) });

    // 3. What the shop sees now
    session.current = cashier;
    const cur = await shifts.getCurrentShiftAction();
    expect(cur.shift).toMatchObject({ id: shiftId, isToday: false, businessDate: yKey });
    const newBill = await createOrderAction(bill("CASH", "New customer", [line("DR-01", 1)]));
    const newSession = await shifts.openShiftAction({ openingCash: 0 });
    const cashierClose = await shifts.closeShiftAction({ countedCash: 258 });
    expect(newBill.ok).toBe(false);
    expect(newSession.ok).toBe(false);
    expect(cashierClose.ok).toBe(false);
    session.current = admin;
    const rep = await shifts.getShiftReportAction();
    if (!rep.ok || !rep.report) throw new Error("report");
    expect(rep.report.cash.expected).toBe(258);
    expect(rep.report.card.net).toBe(21);

    process.stdout.write(`
================ DEMO READY: admin forgot to close ================
${stale.count ? `(closed ${stale.count} session(s) left open before the reset)\n` : ""}Session from ${formatDubai(at(15, 0), "EEE dd MMM")} is still OPEN
  started ${formatDubai(at(15, 0), "dd MMM HH:mm")} by ${cashier.name} with AED 200.00
  bills: 16:20 cash 78 · 19:45 card 21 · 21:10 cash 38 (voided 21:25) · 23:30 cash 15
  00:40 return 1 drink (cash -5) · 01:15 cash out 30 (Ice and cups)
  admin sees expected cash in drawer: AED ${rep.report.cash.expected.toFixed(2)} · card AED ${rep.report.card.net.toFixed(2)}

What the shop sees right now:
  cashier makes a bill  -> ${newBill.ok ? "allowed?!" : newBill.error}
  cashier starts a new session -> ${newSession.ok ? "allowed?!" : newSession.error}
  cashier closes        -> ${cashierClose.ok ? "allowed?!" : cashierClose.error}

To fix (try it in the browser):
  1. Log in as the admin -> Session page -> red box -> Close session
  2. Enter the counted cash (258.00 = exact, 255.00 = short 3.00) -> Print slip
  3. Log in as cashier -> Start session with today's float -> billing works
  4. Admin: Reports -> Daily closing -> ${formatDubai(yStart, "dd MMM")} shows the late-closed session
Run "npm run demo:forgot-close" again to reset.
===================================================================
`);
    await prisma.$disconnect();
  });
});
