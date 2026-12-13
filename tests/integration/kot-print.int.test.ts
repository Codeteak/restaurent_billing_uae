/**
 * Kitchen tickets (KOT) with the real Cafe Miza menu on the local DB: real
 * checkout → saved add-on snapshot → the exact text the printer receives.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/kot-print.int.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import type { ShopSettingsDTO } from "@/lib/types";

const dbUrl = process.env.DATABASE_URL || "";
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(dbUrl)) {
  throw new Error("integration test only runs against a local DATABASE_URL");
}

const session = vi.hoisted(() => ({
  current: { id: "", name: "", email: "", role: "CASHIER" as "ADMIN" | "CASHIER" },
}));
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
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

const { createOrderAction, editOrderAction } = await import("@/app/actions/orders");
const { renderKot } = await import("@/lib/print/templates");

const prisma = new PrismaClient();
const TAG = `KOT${Date.now().toString(36).toUpperCase()}`;
let userId = "";
const orderIds: string[] = [];
const P: Record<string, { id: string; sku: string }> = {};
const M: Record<string, string> = {};

const settings = (paperWidth: ShopSettingsDTO["paperWidth"]) =>
  ({
    id: "d", shopName: "CAFE MIZA", shopNameAr: "", address: "", phone: "", trn: "",
    defaultTaxRate: 5, currency: "AED", paperWidth, printMode: "BLUETOOTH",
  }) as ShopSettingsDTO;

const line = (sku: string, qty: number, mods: Array<[string, number]> = []) => ({
  productId: P[sku].id, sku, name: "x", unitPrice: 0, taxRate: 5, taxInclusive: true, qty,
  modifiers: mods.map(([code, q]) => ({ id: M[code], qty: q })),
});
const base = { customerName: "Ali", paymentMethod: "CASH" as const, packagingChargeAed: 0, extraChargeAed: 0 };

beforeAll(async () => {
  const u = await prisma.user.create({ data: { email: `${TAG}@test.local`, name: `${TAG} Cashier`, role: "CASHIER" } });
  userId = u.id;
  session.current = { id: u.id, name: u.name, email: u.email, role: "CASHIER" };
  for (const p of await prisma.product.findMany({ select: { id: true, sku: true } })) P[p.sku] = p;
  for (const m of await prisma.modifier.findMany({ where: { isActive: true } })) M[m.code] = m.id;
  if (!P["BB-01"] || !M.ADD_BEEF_PATTY) throw new Error("load the Cafe Miza menu locally first");
});

afterAll(async () => {
  for (const id of orderIds) await prisma.order.delete({ where: { id } }).catch(() => {});
  await prisma.auditLog.deleteMany({ where: { actorId: userId } });
  await prisma.user.delete({ where: { id: userId } }).catch(() => {});
  await prisma.$disconnect();
});

const show = (title: string, text: string) => process.stdout.write(`\n----- ${title} -----\n${text}\n`);

describe("KOT add-ons with the Cafe Miza menu", () => {
  it("new order and revised KOT show every add-on under its dish", async () => {
    const created = await createOrderAction({
      ...base,
      kitchenNotes: "Table 4",
      items: [
        line("BB-01", 2, [["ADD_BEEF_PATTY_CHEESE", 1]]),
        line("CB-01", 1, [["ADD_CHICKEN_PATTY", 2], ["MEAL", 1], ["MEAL_DRINK_SPRITE", 1]]),
        line("WR-02", 1, [["MEAL", 1], ["MEAL_DRINK_WATER", 1]]),
        line("CB-02", 1),
        line("CB-A2", 1),
        line("DR-01", 1),
      ],
    });
    if (!created.ok) throw new Error(created.error);
    orderIds.push(created.order.id);

    const k56 = renderKot(created.order, settings("MM_56"), false);
    const k80 = renderKot(created.order, settings("MM_80"), false);
    show("NEW KOT 56mm", k56);
    show("NEW KOT 80mm", k80);

    for (const k of [k56, k80]) {
      expect(k).toContain("2x Classic Burg");
      expect(k).toMatch(/\+ Add On Beef Patty with\s+Cheese \(each\)/);
      expect(k).toContain("+ Add On Chicken Patty x2");
      expect(k).toContain("+ Meal Drink: Sprite");
      expect(k).toContain("+ Meal Drink: Water");
      expect(k).toMatch(/1x Add On Chicken Patty\s+with\s+Cheese/);
      expect(k).not.toMatch(/\(\+\d/); // no prices on the kitchen ticket
    }
    // add-ons sit directly under their own dish
    const rows = k80.split("\n");
    const nash = rows.findIndex((r) => r.includes("1x Nashville Burg"));
    expect(rows[nash + 1]).toContain("+ Add On Chicken Patty x2");
    expect(rows.findIndex((r) => r.includes("1x Miza Burg")) - 1).toBeGreaterThan(nash);

    // Change: Nashville drops the meal, Classic 2 → 3, Miza Burg gets a patty
    const edited = await editOrderAction({
      ...base,
      orderId: created.order.id,
      kitchenNotes: "Table 4",
      items: [
        line("BB-01", 3, [["ADD_BEEF_PATTY_CHEESE", 1]]),
        line("CB-01", 1, [["ADD_CHICKEN_PATTY", 2]]),
        line("WR-02", 1, [["MEAL", 1], ["MEAL_DRINK_WATER", 1]]),
        line("CB-02", 1, [["ADD_CHICKEN_PATTY", 1]]),
        line("CB-A2", 1),
        line("DR-01", 1),
      ],
    });
    if (!edited.ok) throw new Error(edited.error);
    const rev = renderKot(edited.order, settings("MM_80"), true, edited.kotDiffs);
    show("REVISED KOT 80mm", rev);
    expect(rev).toContain("REVISED KOT");
    expect(rev).toMatch(/\[MORE\] 2->3x Classic Burg\s*\n\s+\+ Add On Beef Patty with Cheese \(each\)/);
    expect(rev).toMatch(/\[CANCEL\] 1x Nashville Burg\s*\n\s+\+ Add On Chicken Patty x2\s*\n\s+\+ Make It Meal/);
    expect(rev).toMatch(/\[ADD\] 1x Nashville Burg\s*\n\s+\+ Add On Chicken Patty x2\s*\n/);
    expect(rev).toMatch(/\[CANCEL\] 1x Miza Burg\s*\n/);
    expect(rev).toMatch(/\[ADD\] 1x Miza Burg\s*\n\s+\+ Add On Chicken Patty/);
    expect(rev).not.toContain("Miza Wrap"); // unchanged lines are not reprinted
    expect(rev).not.toMatch(/ 0x /); // a cancelled dish says how many to stop
    // cancellations print before additions
    expect(rev.indexOf("[CANCEL]")).toBeLessThan(rev.indexOf("[ADD]"));
    // only plain ASCII reaches the printer
    expect(/^[\x00-\x7f]*$/.test(rev) && /^[\x00-\x7f]*$/.test(k56)).toBe(true);
  });
});
