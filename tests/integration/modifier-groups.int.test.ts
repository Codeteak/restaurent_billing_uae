/**
 * Add-on groups: create / rename / move / delete, defaults, popup setting and meals with a drink,
 * on the local DB.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/modifier-groups.int.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { cleanupLedger, ensureTestShift } from "./shift-helper";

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

const { upsertModifierAction, upsertModifierGroupAction, deleteModifierGroupAction, listModifiersAction } = await import(
  "@/app/actions/modifiers"
);
const { createOrderAction, editOrderAction } = await import("@/app/actions/orders");

const prisma = new PrismaClient();
const TAG = `GRP${Date.now().toString(36).toUpperCase()}`;
let admin: Who;
let cashier: Who;
const orderIds: string[] = [];

const { defaultModifiers, needsChoiceOnAdd } = await import("@/lib/modifiers");
const { ensureModifierGroups } = await import("@/prisma/default-groups");
const as = (who: Who) => (session.current = who);
const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};
const G = (n: string) => `${TAG} ${n}`;
const SKU = { chips: `${TAG}-CH`, wrap: `${TAG}-WR` };
const P: Record<string, string> = {};
const M: Record<string, string> = {};
const addon = async (key: string, over: Record<string, unknown>) => {
  const r = ok(await upsertModifierAction({ code: `${TAG}_${key}`, name: G(key), price: 0, categories: [], productSkus: [], sortOrder: 900, ...over }));
  M[key] = r.modifier.id;
  return r.modifier;
};
const group = (over: Record<string, unknown>) => upsertModifierGroupAction({ askPopup: true, required: false, exclusive: true, addonIds: [], defaultIds: [], ...over });
const row = (key: string) => prisma.modifier.findUniqueOrThrow({ where: { id: M[key]! } });
const groupId = async (n: string) => (await prisma.modifierGroup.findUniqueOrThrow({ where: { name: G(n) } })).id;
const bill = (items: { sku: string; mods: string[] }[]) => ({
  customerName: "Ali", paymentMethod: "CASH" as const, packagingChargeAed: 0, extraChargeAed: 0,
  items: items.map((i) => ({ productId: P[i.sku]!, sku: i.sku, name: "x", unitPrice: 0, taxRate: 5, taxInclusive: true, qty: 1, modifiers: i.mods.map((k) => ({ id: M[k]!, qty: 1 })) })),
});

beforeAll(async () => {
  await ensureTestShift(prisma);
  const a = await prisma.user.create({ data: { email: `${TAG}a@test.local`, name: `${TAG} Admin`, role: "ADMIN" } });
  const c = await prisma.user.create({ data: { email: `${TAG}c@test.local`, name: `${TAG} Cashier`, role: "CASHIER" } });
  admin = { id: a.id, name: a.name, email: a.email, role: "ADMIN" };
  cashier = { id: c.id, name: c.name, email: c.email, role: "CASHIER" };
  for (const sku of Object.values(SKU)) {
    P[sku] = (await prisma.product.create({ data: { sku, name: sku, category: TAG, price: 38, taxRate: 5, taxInclusive: true } })).id;
  }
  as(admin);
});

afterAll(async () => {
  await cleanupLedger(prisma, { orderIds, userIds: [admin.id, cashier.id] });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.modifier.deleteMany({ where: { code: { startsWith: TAG } } });
  await prisma.modifierGroup.deleteMany({ where: { name: { startsWith: TAG } } });
  await prisma.product.deleteMany({ where: { sku: { startsWith: TAG } } });
  await prisma.auditLog.deleteMany({ where: { actorId: { in: [admin.id, cashier.id] } } });
  await prisma.user.deleteMany({ where: { id: { in: [admin.id, cashier.id] } } });
  await prisma.$disconnect();
});

describe("add-on groups", () => {
  it("only the admin can manage groups", async () => {
    as(cashier);
    await expect(group({ name: G("No") })).rejects.toThrow("FORBIDDEN");
    await expect(deleteModifierGroupAction("x")).rejects.toThrow("FORBIDDEN");
    as(admin);
  });

  it("creates a group with add-ons, rules and a default", async () => {
    for (const k of ["OMAN", "DORITOS", "BEEF"]) await addon(k, { productSkus: [SKU.chips] });
    const res = ok(await group({ name: G("Chips"), question: "Which chips?", required: true, addonIds: [M.OMAN, M.DORITOS], defaultIds: [M.OMAN] }));
    expect(res.groups.find((g) => g.name === G("Chips"))).toMatchObject({ askPopup: true, required: true, exclusive: true });
    expect(await row("OMAN")).toMatchObject({ groupName: G("Chips"), required: true, exclusive: true, isDefault: true });
    expect(await row("DORITOS")).toMatchObject({ groupName: G("Chips"), required: true, isDefault: false });
    expect(await row("BEEF")).toMatchObject({ groupName: "Add-ons", isDefault: false });
    expect(await group({ name: G("chips").toUpperCase() })).toMatchObject({ ok: false }); // same name, other case
    expect(await group({ name: "  " })).toMatchObject({ ok: false });
  });

  it("the till gets the default and the popup setting; popup off puts the default straight on", async () => {
    as(cashier);
    const target = { category: TAG, sku: SKU.chips };
    const mine = async () => (await listModifiersAction()).filter((m) => m.code.startsWith(TAG));
    expect((await mine()).find((m) => m.id === M.OMAN)).toMatchObject({ isDefault: true, askPopup: true, question: "Which chips?" });
    expect(needsChoiceOnAdd(await mine(), target)).toBe(true);
    as(admin);
    ok(await group({ id: await groupId("Chips"), name: G("Chips"), askPopup: false, required: true, addonIds: [M.OMAN, M.DORITOS], defaultIds: [M.DORITOS] }));
    expect(needsChoiceOnAdd(await mine(), target)).toBe(false);
    expect(defaultModifiers(await mine(), target).map((m) => m.id)).toEqual([M.DORITOS]);
  });

  it("two defaults for the same item are refused and nothing is saved", async () => {
    const res = await group({ id: await groupId("Chips"), name: G("Chips"), required: true, addonIds: [M.OMAN, M.DORITOS], defaultIds: [M.OMAN, M.DORITOS] });
    expect(res).toMatchObject({ ok: false });
    expect((res as { error: string }).error).toMatch(/both default/);
    expect(await row("OMAN")).toMatchObject({ isDefault: false });
    const m = await row("OMAN");
    const one = await upsertModifierAction({ ...m, price: 0, isDefault: true });
    expect((one as { error: string }).error).toMatch(/already the default/);
  });

  it("an add-on follows its group's rules and keeps its default when edited", async () => {
    const m = await row("DORITOS");
    const res = ok(await upsertModifierAction({ id: m.id, code: m.code, name: G("Doritos 2"), groupName: m.groupName, price: 1, productSkus: m.productSkus, required: false, exclusive: false }));
    expect(res.modifier).toMatchObject({ required: true, exclusive: true, isDefault: true, price: 1 });
  });

  it("renaming moves the add-ons too; taking one out returns it to Add-ons", async () => {
    ok(await group({ id: await groupId("Chips"), name: G("Crisps"), required: true, addonIds: [M.OMAN], defaultIds: [M.OMAN] }));
    expect(await row("OMAN")).toMatchObject({ groupName: G("Crisps") });
    expect(await row("DORITOS")).toMatchObject({ groupName: "Add-ons", required: false, exclusive: false, isDefault: false });
  });

  it("a group with add-ons cannot be deleted; an empty one can", async () => {
    const id = await groupId("Crisps");
    expect((await deleteModifierGroupAction(id)) as { error: string }).toMatchObject({ ok: false, error: expect.stringMatching(/still has 1 add-on —/) });
    ok(await group({ id, name: G("Crisps"), addonIds: [] }));
    ok(await deleteModifierGroupAction(id));
    expect(await prisma.modifierGroup.count({ where: { id } })).toBe(0);
    const base = await prisma.modifierGroup.findUniqueOrThrow({ where: { name: "Add-ons" } });
    expect(await deleteModifierGroupAction(base.id)).toMatchObject({ ok: false });
  });

  it("both meals (10 and 18) need one drink; only one meal; the bill has the right price", async () => {
    for (const [k, price] of [["M10", 10], ["M18", 18]] as const) await addon(k, { price, productSkus: [SKU.wrap] });
    ok(await group({ name: G("Meal"), question: "Make it a meal?", addonIds: [M.M10, M.M18] }));
    ok(await group({ name: G("Drink"), required: true }));
    for (const k of ["COKE", "WATER"]) await addon(k, { productSkus: [SKU.wrap], groupName: G("Drink"), requiresGroup: G("Meal") });

    as(cashier);
    const wrap = (...mods: string[]) => createOrderAction(bill([{ sku: SKU.wrap, mods }]));
    for (const m of ["M10", "M18"]) {
      expect((await wrap(m)) as { error: string }).toMatchObject({ ok: false, error: expect.stringMatching(/Choose .*Drink.*refresh/) });
    }
    expect((await wrap("M10", "M18", "COKE")) as { error: string }).toMatchObject({ ok: false, error: expect.stringMatching(/only one/) });
    expect(await wrap("COKE")).toMatchObject({ ok: false });
    for (const [mods, total] of [[[], "38.00"], [["M10", "COKE"], "48.00"], [["M18", "WATER"], "56.00"]] as const) {
      const r = ok(await wrap(...mods));
      orderIds.push(r.order.id);
      expect(r.order).toMatchObject({ grandTotal: total });
      expect(r.order.items[0]!.modifiers ?? []).toHaveLength(mods.length);
    }
    as(admin);
  });

  it("groups cannot wait for themselves or each other; renaming the parent keeps the link", async () => {
    const coke = await row("COKE");
    expect(await upsertModifierAction({ ...coke, price: 0, requiresGroup: G("Drink") })).toMatchObject({ ok: false });
    const m10 = await row("M10");
    expect(await upsertModifierAction({ ...m10, price: 10, requiresGroup: G("Drink") })).toMatchObject({ ok: false });
    expect(await upsertModifierAction({ ...coke, price: 0, requiresGroup: "Nope" })).toMatchObject({ ok: false });
    ok(await group({ id: await groupId("Meal"), name: G("Combo"), addonIds: [M.M10, M.M18] }));
    expect(await row("COKE")).toMatchObject({ requiresGroup: G("Combo") });
  });

  it("a bill saved before a choice became compulsory can still be edited", async () => {
    as(cashier);
    const old = ok(await createOrderAction(bill([{ sku: SKU.chips, mods: [] }])));
    orderIds.push(old.order.id);
    as(admin);
    ok(await group({ name: G("Meat"), required: true, addonIds: [M.BEEF] }));
    as(cashier);
    expect(await createOrderAction(bill([{ sku: SKU.chips, mods: [] }]))).toMatchObject({ ok: false });
    ok(await editOrderAction({ ...bill([{ sku: SKU.chips, mods: [] }]), orderId: old.order.id, paymentMethod: "CARD" }));
    as(admin);
  });

  it("new shops always get the Meal group; an existing one is never overwritten", async () => {
    await ensureModifierGroups(prisma);
    const before = await prisma.modifierGroup.findUniqueOrThrow({ where: { name: "Meal" } });
    await prisma.modifierGroup.update({ where: { id: before.id }, data: { question: "Mine" } });
    try {
      expect(await ensureModifierGroups(prisma)).toBe(0);
      expect(await prisma.modifierGroup.findUniqueOrThrow({ where: { name: "Meal" } })).toMatchObject({ question: "Mine" });
    } finally {
      await prisma.modifierGroup.update({ where: { id: before.id }, data: { question: before.question } });
    }
  });
});
