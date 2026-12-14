/**
 * Add-ons end to end on the local DB: server re-pricing, idempotent create,
 * edit snapshots + KOT diffs, returns, rollup and add-on analytics.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/modifiers.int.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { cleanupLedger, ensureTestShift } from "./shift-helper";

const dbUrl = process.env.DATABASE_URL || "";
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(dbUrl)) {
  throw new Error("integration test only runs against a local DATABASE_URL");
}

const admin = vi.hoisted(() => ({ id: "", name: "Modifier Audit", email: "mod-audit@test.local", role: "ADMIN" as const }));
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
}));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <T,>(fn: T) => fn,
}));

const { createOrderAction, editOrderAction, processReturnAction, getOrderAction } = await import(
  "@/app/actions/orders"
);
const { getProductAnalyticsAction, getSalesSummaryAction } = await import("@/app/actions/reports");

const prisma = new PrismaClient();
const TAG = `MODT${Date.now().toString(36).toUpperCase()}`;
const CAT = `${TAG} Burgers`;
let burger: { id: string; sku: string };
let drink: { id: string; sku: string };
const mod: Record<string, string> = {};
const orderIds: string[] = [];

const line = (p: { id: string; sku: string }, qty: number, modifiers: Array<{ id: string; qty: number }> = []) => ({
  productId: p.id,
  sku: p.sku,
  name: "client name ignored",
  unitPrice: 0.01, // client price must be ignored
  taxRate: 0,
  taxInclusive: true,
  qty,
  modifiers,
});

beforeAll(async () => {
  await ensureTestShift(prisma);
  const u = await prisma.user.upsert({
    where: { email: admin.email },
    update: {},
    create: { email: admin.email, name: admin.name, role: "ADMIN" },
  });
  admin.id = u.id;
  burger = await prisma.product.create({
    data: { sku: `${TAG}-B`, name: "Test Burg", category: CAT, price: 38, taxRate: 5, taxInclusive: true },
  });
  drink = await prisma.product.create({
    data: { sku: `${TAG}-D`, name: "Test Cola", category: `${TAG} Drinks`, price: 4, taxRate: 5, taxInclusive: true },
  });
  const mk = async (code: string, data: Record<string, unknown>) =>
    (mod[code] = (
      await prisma.modifier.create({
        data: { code: `${TAG}_${code}`, name: code, price: 0, categories: [CAT], ...data },
      })
    ).id);
  await mk("PATTY", { name: "Add-on Patty", price: 5, maxQty: 3 });
  await mk("MEAL", { name: "Make it Meal", groupName: "Meal", price: 18 });
  await mk("COKE", { name: "Meal Drink: Coke", groupName: "Meal drink", exclusive: true, requiresCode: `${TAG}_MEAL` });
});

afterAll(async () => {
  await cleanupLedger(prisma, { orderIds });
  for (const id of orderIds) {
    await prisma.returnItem.deleteMany({ where: { return: { orderId: id } } });
    await prisma.return.deleteMany({ where: { orderId: id } });
    await prisma.auditLog.deleteMany({ where: { entityId: id } });
    await prisma.order.delete({ where: { id } }).catch(() => {});
  }
  await prisma.modifier.deleteMany({ where: { code: { startsWith: TAG } } });
  await prisma.product.deleteMany({ where: { sku: { startsWith: TAG } } });
  await prisma.$disconnect();
});

const base = {
  customerName: "Mod Test",
  paymentMethod: "CASH" as const,
  packagingChargeAed: 0,
  extraChargeAed: 0,
};

describe("add-ons", () => {
  it("re-prices lines with add-ons on the server and snapshots them", async () => {
    const res = await createOrderAction({
      ...base,
      clientRequestId: `${TAG}-req-1`,
      items: [
        line(burger, 2, [{ id: mod.PATTY, qty: 2 }, { id: mod.MEAL, qty: 1 }, { id: mod.COKE, qty: 1 }]),
        line(burger, 1),
        line(drink, 3),
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    orderIds.push(res.order.id);
    const [custom, plain, cola] = res.order.items;
    expect(custom.unitPrice).toBe("66.00"); // 38 + 2×5 + 18 + 0
    expect(custom.lineTotal).toBe("132.00");
    expect(custom.modifiers?.map((m) => [m.name, m.price, m.qty])).toEqual([
      ["Add-on Patty", 5, 2],
      ["Make it Meal", 18, 1],
      ["Meal Drink: Coke", 0, 1],
    ]);
    expect(plain.unitPrice).toBe("38.00");
    expect(plain.modifiers).toEqual([]);
    expect(cola.lineTotal).toBe("12.00");
    expect(res.order.grandTotal).toBe("182.00");
    // 5% inclusive VAT reconciles
    expect(
      (Number(res.order.subtotalExclTax) + Number(res.order.totalTax)).toFixed(2)
    ).toBe(res.order.grandTotal);
  });

  it("a retry with the same checkout id returns the same bill (no duplicate)", async () => {
    const before = await prisma.order.count();
    const again = await createOrderAction({
      ...base,
      clientRequestId: `${TAG}-req-1`,
      items: [line(drink, 1)],
    });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.order.id).toBe(orderIds[0]);
    expect("replay" in again && again.replay).toBe(true);
    expect(await prisma.order.count()).toBe(before);
  });

  it("two identical requests racing produce one bill", async () => {
    const payload = { ...base, clientRequestId: `${TAG}-race`, items: [line(drink, 1)] };
    const [a, b] = await Promise.all([createOrderAction(payload), createOrderAction(payload)]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.order.id).toBe(b.order.id);
    orderIds.push(a.order.id);
  });

  it("rejects invalid add-ons with a clear error", async () => {
    const wrongCat = await createOrderAction({ ...base, items: [line(drink, 1, [{ id: mod.PATTY, qty: 1 }])] });
    expect(wrongCat.ok).toBe(false);
    const orphanDrink = await createOrderAction({ ...base, items: [line(burger, 1, [{ id: mod.COKE, qty: 1 }])] });
    expect(orphanDrink.ok).toBe(false);
    const tooMany = await createOrderAction({ ...base, items: [line(burger, 1, [{ id: mod.PATTY, qty: 4 }])] });
    expect(tooMany.ok).toBe(false);
  });

  it("edit keeps the frozen add-on price and reports a KOT diff per add-on set", async () => {
    // Raise catalog prices — the existing line must keep its billed price
    await prisma.product.update({ where: { id: burger.id }, data: { price: 40 } });
    await prisma.modifier.update({ where: { id: mod.PATTY }, data: { price: 6 } });

    const res = await editOrderAction({
      ...base,
      orderId: orderIds[0],
      items: [
        line(burger, 3, [{ id: mod.PATTY, qty: 2 }, { id: mod.MEAL, qty: 1 }, { id: mod.COKE, qty: 1 }]), // 2 → 3
        line(burger, 1, [{ id: mod.PATTY, qty: 1 }]), // plain line re-customised → new dish
        line(drink, 3),
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const [custom, newCustom] = res.order.items;
    expect(custom.unitPrice).toBe("66.00"); // frozen snapshot
    expect(newCustom.unitPrice).toBe("46.00"); // new line at catalog: 40 + 6
    const changes = res.kotDiffs.map((d) => [d.change, d.qty, d.modifiers?.map((m) => m.name).join("+") ?? ""]);
    expect(changes).toContainEqual(["INCREASED", 3, "Add-on Patty+Make it Meal+Meal Drink: Coke"]);
    expect(changes).toContainEqual(["ADDED", 1, "Add-on Patty"]);
    expect(changes).toContainEqual(["REMOVED", 0, ""]);
    expect(res.order.grandTotal).toBe((3 * 66 + 46 + 12).toFixed(2));
  });

  it("returns a customised line proportionally and keeps add-ons on the credit note", async () => {
    const order = await getOrderAction(orderIds[0]);
    const custom = order!.items.find((i) => (i.modifiers?.length ?? 0) > 1)!;
    const res = await processReturnAction({
      orderId: orderIds[0],
      returnReason: "test",
      items: [{ orderItemId: custom.id, qty: 1 }],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.returnTotals.grandTotal).toBe("-66.00");
    expect(res.returnTotals.lines[0].modifiers?.length).toBe(3);
  });

  it("product analytics counts add-on units net of returns", async () => {
    const analytics = await getProductAnalyticsAction({ preset: "today" });
    const patty = analytics.addons.find((a) => a.code === `${TAG}_PATTY`)!;
    // sold: 3 units × 2 patties + 1 × 1 = 7; returned 1 unit × 2 = 2 → 5
    expect(patty.units).toBe(5);
    expect(patty.gross).toBeCloseTo(3 * 2 * 5 + 1 * 6 - 2 * 5, 2);
    const meal = analytics.addons.find((a) => a.code === `${TAG}_MEAL`)!;
    expect(meal.units).toBe(2);

    const summary = await getSalesSummaryAction({ preset: "today" });
    expect(summary.reconcile.equalsGross).toBe(true);
  });
});
