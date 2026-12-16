/**
 * LOCAL — remaining boundary / permission / refuse gates in one pass.
 *   npx vitest run -c vitest.demo.config.ts tests/demo/edge-gates.demo.ts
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

const { createOrderAction, editOrderAction, voidOrderAction, processReturnAction } = await import(
  "@/app/actions/orders"
);
const shifts = await import("@/app/actions/shifts");
const { updateShopSettingsAction, getShopSettingsAction } = await import("@/app/actions/settings");
const { OLD_SHIFT_OPEN } = await import("@/lib/shift/ledger");
const { dubaiDateKey, addDubaiDays } = await import("@/lib/timezone");
const { validateCustomerCheckout, settingsSchema } = await import("@/lib/validation");
const { renderCustomerReceipt } = await import("@/lib/print/templates");

const prisma = new PrismaClient();

describe("edge gates", () => {
  it("permissions, refuses, settings, variance over, stale session", async () => {
    const users = await prisma.user.findMany({
      where: { email: { in: ["admin@yaadro.ae", "cashier1@yaadro.ae"] } },
    });
    const a = users.find((u) => u.role === "ADMIN")!;
    const c = users.find((u) => u.role === "CASHIER")!;
    const admin: Who = { id: a.id, name: a.name, email: a.email, role: "ADMIN" };
    const cashier: Who = { id: c.id, name: c.name, email: c.email, role: "CASHIER" };
    const p = await prisma.product.findFirst({ where: { isActive: true } });
    if (!p) throw new Error("no product");
    const line = (qty: number) => ({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      unitPrice: Number(p.price),
      taxRate: Number(p.taxRate),
      taxInclusive: p.taxInclusive,
      qty,
      modifiers: [] as never[],
    });
    const bill = (pay: "CASH" | "CARD", name: string, qty = 1) => ({
      customerName: name,
      paymentMethod: pay,
      packagingChargeAed: 0,
      extraChargeAed: 0,
      items: [line(qty)],
    });

    // Customer validation
    expect(validateCustomerCheckout({ name: "", phone: "" }).valid).toBe(false);
    expect(validateCustomerCheckout({ name: "Ali", phone: "" }).valid).toBe(true);
    expect(validateCustomerCheckout({ name: "", phone: "+971501234567" }).valid).toBe(true);
    expect(settingsSchema.safeParse({
      shopName: "X", address: "", phone: "", trn: "", defaultTaxRate: 5, paperWidth: "MM_56", printMode: "SYSTEM",
    }).success).toBe(true);

    // Close any open
    session.current = admin;
    const open0 = await prisma.shift.findFirst({ where: { status: "OPEN" } });
    if (open0) {
      const r = await shifts.closeShiftAction({ countedCash: Number(open0.openingCash) || 0 });
      if (!r.ok) {
        await prisma.shift.update({
          where: { id: open0.id },
          data: { status: "CLOSED", closedAt: new Date(), closedById: admin.id, countedCash: 0 },
        });
      }
    }

    // Cash move with no session
    session.current = cashier;
    expect((await shifts.cashMoveAction({ type: "IN", amount: 10, reason: "x" })).ok).toBe(false);
    expect((await createOrderAction(bill("CASH", "NoSess"))).ok).toBe(false);

    // Open
    const op = await shifts.openShiftAction({ openingCash: 100, note: "edge" });
    expect(op.ok).toBe(true);
    if (!op.ok) throw new Error(op.error);

    const o = await createOrderAction(bill("CASH", "Edge VoidReturn", 2));
    expect(o.ok).toBe(true);
    if (!o.ok) throw new Error(o.error);

    // Cashier cannot void
    expect((await voidOrderAction({ orderId: o.order.id, reason: "nope" })).ok).toBe(false);

    // Partial return then try void → blocked
    const ret = await processReturnAction({
      orderId: o.order.id,
      items: [{ orderItemId: o.order.items[0]!.id, qty: 1 }],
      returnReason: "half",
    });
    expect(ret.ok).toBe(true);
    session.current = admin;
    const voidPartial = await voidOrderAction({ orderId: o.order.id, reason: "try void partial" });
    expect(voidPartial.ok).toBe(false);
    expect(String(voidPartial.error || "")).toMatch(/return/i);

    // Finish return
    session.current = cashier;
    const rest = await processReturnAction({
      orderId: o.order.id,
      items: [{ orderItemId: o.order.items[0]!.id, qty: 1 }],
      returnReason: "rest",
    });
    expect(rest.ok).toBe(true);

    // Edit returned → refused
    const editRet = await editOrderAction({ ...bill("CASH", "Edge VoidReturn", 1), orderId: o.order.id });
    expect(editRet.ok).toBe(false);

    // Void fully returned → refused
    session.current = admin;
    expect((await voidOrderAction({ orderId: o.order.id, reason: "again" })).ok).toBe(false);

    // Fresh bill → void → return/edit blocked; double void blocked
    session.current = cashier;
    const v = await createOrderAction(bill("CARD", "Edge ToVoid"));
    expect(v.ok).toBe(true);
    if (!v.ok) throw new Error(v.error);
    session.current = admin;
    expect((await voidOrderAction({ orderId: v.order.id, reason: "cancel" })).ok).toBe(true);
    expect((await voidOrderAction({ orderId: v.order.id, reason: "again" })).ok).toBe(false);
    session.current = cashier;
    expect(
      (await processReturnAction({
        orderId: v.order.id,
        items: [{ orderItemId: v.order.items[0]!.id, qty: 1 }],
        returnReason: "x",
      })).ok
    ).toBe(false);
    expect((await editOrderAction({ ...bill("CARD", "Edge ToVoid"), orderId: v.order.id })).ok).toBe(false);

    // Over-count close
    session.current = admin;
    const live = await shifts.getShiftReportAction();
    expect(live.ok && live.report).toBeTruthy();
    const expected = live.ok && live.report ? live.report.cash.expected : 100;
    expect(await shifts.closeShiftAction({ countedCash: expected + 3.5 })).toMatchObject({ ok: false, mismatch: true });
    const over = await shifts.closeShiftAction({ countedCash: expected + 3.5, note: "over", acceptDifference: true });
    expect(over.ok).toBe(true);
    if (!over.ok) throw new Error(over.error);
    expect(over.report.variance).toBeCloseTo(3.5, 2);

    // Stale day blocks
    const y = dubaiDateKey(addDubaiDays(new Date(), -1));
    await prisma.shift.create({ data: { businessDate: y, openedById: admin.id, openingCash: 0 } });
    session.current = cashier;
    const blocked = await createOrderAction(bill("CASH", "Stale"));
    expect(blocked.ok).toBe(false);
    expect(blocked.ok ? "" : blocked.error).toBe(OLD_SHIFT_OPEN);
    expect((await shifts.openShiftAction({ openingCash: 1 })).ok).toBe(false);
    expect((await shifts.closeShiftAction({ countedCash: 0 })).ok).toBe(true); // cashier may close

    // Settings: blank address/phone + 56mm (restore after)
    session.current = admin;
    const before = await getShopSettingsAction();
    if (!before) throw new Error("no settings");
    const saved = await updateShopSettingsAction({
      shopName: before.shopName,
      shopNameAr: before.shopNameAr,
      address: "",
      phone: "",
      trn: before.trn,
      defaultTaxRate: before.defaultTaxRate,
      currency: "AED",
      paperWidth: "MM_56",
      printMode: before.printMode,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error(saved.error);
    expect(saved.settings.address).toBe("");
    expect(saved.settings.phone).toBe("");
    expect(saved.settings.paperWidth).toBe("MM_56");

    // Need a session for a print sample
    session.current = cashier;
    await shifts.openShiftAction({ openingCash: 50 });
    const sample = await createOrderAction(bill("CASH", "Print Blank Addr"));
    expect(sample.ok).toBe(true);
    if (!sample.ok) throw new Error(sample.error);
    const text = renderCustomerReceipt(sample.order, saved.settings);
    expect(text).not.toContain(before.address || "___never___");
    if (before.phone) expect(text).not.toContain(before.phone);
    expect(text).toContain("TAX INVOICE");
    for (const row of text.split("\n")) expect(row.length).toBeLessThanOrEqual(30);

    // Restore settings
    session.current = admin;
    await updateShopSettingsAction({
      shopName: before.shopName,
      shopNameAr: before.shopNameAr,
      address: before.address,
      phone: before.phone,
      trn: before.trn,
      defaultTaxRate: before.defaultTaxRate,
      currency: "AED",
      paperWidth: before.paperWidth,
      printMode: before.printMode,
    });

    // Leave a clean open session for manual browsing
    const cur = await prisma.shift.findFirst({ where: { status: "OPEN" } });
    if (cur) {
      await shifts.closeShiftAction({ countedCash: 50 + Number(sample.order.grandTotal) });
    }
    session.current = cashier;
    await shifts.openShiftAction({ openingCash: 200, note: "Ready after edge-gates" });

    process.stdout.write(`
================ EDGE GATES OK ================
void/return/edit refuses, cashier void blocked, over-count +3.50, stale day, settings blank+56mm print, restore done
Open session left with float 200 for browser.
================================================
`);
    await prisma.$disconnect();
  });
});
