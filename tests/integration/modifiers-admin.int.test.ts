/**
 * Add-ons (modifiers) admin: create / edit / turn off / delete rules on the local DB,
 * and proof that deleting an add-on never changes a bill that already used it.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/modifiers-admin.int.test.ts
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

const { upsertModifierAction, deleteModifierAction, listModifiersAction, getAddonsAdminDataAction } = await import(
  "@/app/actions/modifiers"
);
const { createOrderAction, editOrderAction, getOrderAction } = await import("@/app/actions/orders");

const prisma = new PrismaClient();
const TAG = `ADN${Date.now().toString(36).toUpperCase()}`;
let admin: Who;
let cashier: Who;
const orderIds: string[] = [];
let burgerId = "";

const input = (over: Record<string, unknown>) => ({
  code: `${TAG}_X`,
  name: `${TAG} Extra`,
  groupName: `${TAG} group`,
  price: 3,
  categories: [],
  productSkus: [],
  required: false,
  maxQty: 2,
  exclusive: false,
  requiresCode: null,
  sortOrder: 900,
  isActive: true,
  ...over,
});
const as = (who: Who) => (session.current = who);
const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};

beforeAll(async () => {
  await ensureTestShift(prisma);
  const a = await prisma.user.create({ data: { email: `${TAG}a@test.local`, name: `${TAG} Admin`, role: "ADMIN" } });
  const c = await prisma.user.create({ data: { email: `${TAG}c@test.local`, name: `${TAG} Cashier`, role: "CASHIER" } });
  admin = { id: a.id, name: a.name, email: a.email, role: "ADMIN" };
  cashier = { id: c.id, name: c.name, email: c.email, role: "CASHIER" };
  const burger = await prisma.product.findUnique({ where: { sku: "BB-01" } });
  if (!burger) throw new Error("load the Cafe Miza menu locally first");
  burgerId = burger.id;
  as(admin);
});

afterAll(async () => {
  await cleanupLedger(prisma, { orderIds, userIds: [admin.id, cashier.id] });
  await prisma.returnItem.deleteMany({ where: { return: { orderId: { in: orderIds } } } });
  await prisma.return.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.modifier.deleteMany({ where: { code: { startsWith: TAG } } });
  await prisma.auditLog.deleteMany({ where: { actorId: { in: [admin.id, cashier.id] } } });
  await prisma.user.deleteMany({ where: { id: { in: [admin.id, cashier.id] } } });
  await prisma.$disconnect();
});

describe("add-ons admin", () => {
  let parentId = "";
  let childId = "";

  it("only the admin can manage add-ons", async () => {
    as(cashier);
    await expect(upsertModifierAction(input({}))).rejects.toThrow("FORBIDDEN");
    await expect(deleteModifierAction("whatever")).rejects.toThrow("FORBIDDEN");
    await expect(getAddonsAdminDataAction()).rejects.toThrow("FORBIDDEN");
    // The POS picker (active add-ons only) stays open to cashiers
    await expect(listModifiersAction()).resolves.toBeInstanceOf(Array);
    as(admin);
  });

  it("creates an add-on and lists it with the items it can attach to", async () => {
    const res = ok(await upsertModifierAction(input({ code: `${TAG}_PARENT`, name: `${TAG} Parent`, price: 4.5 })));
    parentId = res.modifier.id;
    expect(res.modifier).toMatchObject({ code: `${TAG}_PARENT`, price: 4.5, maxQty: 2, isActive: true });
    const data = await getAddonsAdminDataAction();
    expect(data.modifiers.some((m) => m.id === parentId)).toBe(true);
    expect(data.products.some((p) => p.sku === "BB-01")).toBe(true);
  });

  it("a new add-on never overwrites one that has the same code", async () => {
    const dup = await upsertModifierAction(input({ code: `${TAG}_PARENT`, name: "Overwrite attempt", price: 99 }));
    expect(dup).toMatchObject({ ok: false });
    const row = await prisma.modifier.findUnique({ where: { id: parentId } });
    expect(row).toMatchObject({ name: `${TAG} Parent` });
    expect(Number(row!.price)).toBe(4.5);
  });

  it("editing keeps the code even if a different one is sent", async () => {
    const res = ok(
      await upsertModifierAction(input({ id: parentId, code: `${TAG}_RENAMED`, name: `${TAG} Parent 2`, price: 5 }))
    );
    expect(res.modifier).toMatchObject({ code: `${TAG}_PARENT`, name: `${TAG} Parent 2`, price: 5 });
    expect(await prisma.modifier.count({ where: { code: `${TAG}_RENAMED` } })).toBe(0);
    expect(await upsertModifierAction(input({ id: "does-not-exist" }))).toMatchObject({ ok: false });
  });

  it("'only offered with' must point at a real add-on, never itself, never in a loop", async () => {
    expect(await upsertModifierAction(input({ code: `${TAG}_C`, requiresCode: "NOPE_NOT_REAL" }))).toMatchObject({
      ok: false,
      error: "The add-on it needs does not exist",
    });
    expect(
      await upsertModifierAction(input({ id: parentId, requiresCode: `${TAG}_PARENT`, name: `${TAG} Parent 2` }))
    ).toMatchObject({ ok: false, error: "An add-on cannot require itself" });

    const child = ok(
      await upsertModifierAction(
        input({ code: `${TAG}_CHILD`, name: `${TAG} Child`, requiresCode: `${TAG}_PARENT`, price: 0 })
      )
    );
    childId = child.modifier.id;
    const loop = await upsertModifierAction(
      input({ id: parentId, name: `${TAG} Parent 2`, requiresCode: `${TAG}_CHILD` })
    );
    expect(loop).toMatchObject({ ok: false });
    expect((loop as { error: string }).error).toMatch(/already needs this add-on/);
  });

  it("an add-on that others need cannot be deleted until they are gone", async () => {
    const blocked = await deleteModifierAction(parentId);
    expect(blocked).toMatchObject({ ok: false });
    expect((blocked as { error: string }).error).toMatch(new RegExp(`needed by ${TAG} Child`));
    expect(await prisma.modifier.count({ where: { id: parentId } })).toBe(1);
  });

  it("deleting removes it for good and writes an audit entry; a missing one is reported", async () => {
    ok(await deleteModifierAction(childId));
    expect(await prisma.modifier.count({ where: { id: childId } })).toBe(0);
    const audit = await prisma.auditLog.findFirst({
      where: { entityType: "Modifier", entityId: childId, actorId: admin.id },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).not.toBeNull();
    expect(audit!.afterJson).toEqual({ deleted: true });
    expect(await deleteModifierAction(childId)).toMatchObject({ ok: false });
    ok(await deleteModifierAction(parentId)); // nothing needs it any more
  });

  it("a bill keeps its add-on after the add-on is deleted, and can still be edited", async () => {
    const m = ok(
      await upsertModifierAction(
        input({ code: `${TAG}_BILL`, name: `${TAG} Cheese`, price: 6, productSkus: ["BB-01"], maxQty: 3 })
      )
    ).modifier;
    const line = (qty: number) => ({
      productId: burgerId, sku: "BB-01", name: "x", unitPrice: 0, taxRate: 5, taxInclusive: true, qty,
      modifiers: [{ id: m.id, qty: 1 }],
    });
    const base = { customerName: "Ali", paymentMethod: "CASH" as const, packagingChargeAed: 0, extraChargeAed: 0 };
    as(cashier);
    const created = ok(await createOrderAction({ ...base, items: [line(1)] }));
    orderIds.push(created.order.id);
    expect(created.order.items[0]).toMatchObject({ unitPrice: "45.00", lineTotal: "45.00" }); // 39 + 6

    as(admin);
    ok(await deleteModifierAction(m.id));

    const back = await getOrderAction(created.order.id);
    expect(back!.items[0]).toMatchObject({ unitPrice: "45.00", lineTotal: "45.00" });
    expect(JSON.stringify(back!.items[0]!.modifiers)).toContain(`${TAG} Cheese`);

    // Same line, higher qty: still priced from the bill's own snapshot, not the (gone) catalog
    as(cashier);
    const edited = ok(await editOrderAction({ ...base, orderId: created.order.id, items: [line(2)] }));
    expect(edited.order.items[0]).toMatchObject({ unitPrice: "45.00", lineTotal: "90.00" });

    // A brand-new bill can no longer pick the deleted add-on
    const fresh = await createOrderAction({ ...base, items: [line(1)] });
    expect(fresh).toMatchObject({ ok: false });
    expect((fresh as { error: string }).error).toMatch(/Add-on not available/);
  });

  it("turning an add-on off hides it from the picker but keeps it for the admin", async () => {
    as(admin);
    const m = ok(await upsertModifierAction(input({ code: `${TAG}_OFF`, name: `${TAG} Off` }))).modifier;
    ok(await upsertModifierAction({ ...m, isActive: false }));
    expect((await listModifiersAction()).some((x) => x.id === m.id)).toBe(false);
    expect((await listModifiersAction({ includeInactive: true })).some((x) => x.id === m.id && !x.isActive)).toBe(true);
  });
});
