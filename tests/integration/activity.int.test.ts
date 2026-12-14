/**
 * Activity log on the local DB: cashier edit + return, cashier void refused,
 * admin void, admin-only log, plain-English entries.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/activity.int.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { cleanupLedger, ensureTestShift } from "./shift-helper";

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

const { createOrderAction, editOrderAction, voidOrderAction, processReturnAction } = await import(
  "@/app/actions/orders"
);
const { listActivityAction } = await import("@/app/actions/activity");
const { shopTime } = await import("@/lib/audit/describe");

const prisma = new PrismaClient();
const TAG = `ACT${Date.now().toString(36).toUpperCase()}`;
const users = { admin: { id: "", name: `${TAG} Owner` }, cashier: { id: "", name: `${TAG} Cashier` } };
let burger: { id: string; sku: string };
let cola: { id: string; sku: string };
let patty = "";
const orderIds: string[] = [];

const as = (who: "admin" | "cashier") => {
  session.current = {
    id: users[who].id,
    name: users[who].name,
    email: `${who}-${TAG}@test.local`,
    role: who === "admin" ? "ADMIN" : "CASHIER",
  };
};
const line = (p: { id: string; sku: string }, qty: number, modifiers: Array<{ id: string; qty: number }> = []) => ({
  productId: p.id, sku: p.sku, name: "x", unitPrice: 0, taxRate: 5, taxInclusive: true, qty, modifiers,
});
const base = { customerName: "Ali", paymentMethod: "CASH" as const, packagingChargeAed: 0, extraChargeAed: 0 };

beforeAll(async () => {
  await ensureTestShift(prisma);
  for (const who of ["admin", "cashier"] as const) {
    const u = await prisma.user.create({
      data: { email: `${who}-${TAG}@test.local`, name: users[who].name, role: who === "admin" ? "ADMIN" : "CASHIER" },
    });
    users[who].id = u.id;
  }
  const cat = `${TAG} Burgers`;
  burger = await prisma.product.create({ data: { sku: `${TAG}-B`, name: "Miza Burg", category: cat, price: 38 } });
  cola = await prisma.product.create({ data: { sku: `${TAG}-C`, name: "Coca-Cola", category: `${TAG} Drinks`, price: 4 } });
  patty = (await prisma.modifier.create({
    data: { code: `${TAG}_PATTY`, name: "Add-on Patty", price: 5, maxQty: 3, categories: [cat] },
  })).id;
});

afterAll(async () => {
  await cleanupLedger(prisma, { orderIds, userIds: [users.admin.id, users.cashier.id] });
  for (const id of orderIds) {
    await prisma.returnItem.deleteMany({ where: { return: { orderId: id } } });
    await prisma.return.deleteMany({ where: { orderId: id } });
    await prisma.order.delete({ where: { id } }).catch(() => {});
  }
  await prisma.auditLog.deleteMany({ where: { actorId: { in: [users.admin.id, users.cashier.id] } } });
  await prisma.modifier.deleteMany({ where: { code: { startsWith: TAG } } });
  await prisma.product.deleteMany({ where: { sku: { startsWith: TAG } } });
  await prisma.user.deleteMany({ where: { id: { in: [users.admin.id, users.cashier.id] } } });
  await prisma.$disconnect();
});

const mine = async (type = "all") => {
  as("admin");
  const res = await listActivityAction({ type });
  return res.entries.filter((e) => e.who === users.admin.name || e.who === users.cashier.name);
};

describe("activity log", () => {
  it("cashier edit is logged with what changed", async () => {
    as("cashier");
    const created = await createOrderAction({ ...base, items: [line(burger, 1), line(cola, 1)] });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    orderIds.push(created.order.id);

    const edited = await editOrderAction({
      ...base,
      orderId: created.order.id,
      paymentMethod: "CARD",
      items: [line(burger, 2, [{ id: patty, qty: 1 }])],
    });
    expect(edited.ok).toBe(true);

    const [e] = await mine("edits");
    expect(e.who).toBe(users.cashier.name);
    expect(e.role).toBe("Cashier");
    expect(e.summary).toBe(
      `${users.cashier.name} changed bill ${created.order.orderNumber} (token ${created.order.tokenNumber}).`
    );
    expect(e.details).toEqual([
      `Bill was made by ${users.cashier.name} at ${shopTime(new Date(created.order.createdAt))}`,
      "Added 2 × Miza Burg (with Add-on Patty)",
      "Removed 1 × Miza Burg",
      "Removed 1 × Coca-Cola",
      "Payment: Cash → Card",
      "Bill total: AED 42.00 → AED 86.00",
      "Items before: 1 × Miza Burg — AED 38.00; 1 × Coca-Cola — AED 4.00",
      "Items now: 2 × Miza Burg (with Add-on Patty) — AED 86.00",
    ]);
  });

  it("cashier cannot cancel a bill and nothing is logged; admin can", async () => {
    as("cashier");
    const created = await createOrderAction({ ...base, items: [line(cola, 2)] });
    if (!created.ok) throw new Error(created.error);
    orderIds.push(created.order.id);

    const refused = await voidOrderAction({ orderId: created.order.id, reason: "testing" });
    expect(refused).toEqual({ ok: false, error: "Only shop main staff can void orders" });
    expect(await mine("voids")).toHaveLength(0);

    as("admin");
    const ok = await voidOrderAction({ orderId: created.order.id, reason: "Customer left" });
    expect(ok.ok).toBe(true);
    const [e] = await mine("voids");
    expect(e.summary).toBe(
      `${users.admin.name} cancelled bill ${created.order.orderNumber} (token ${created.order.tokenNumber}). AED 8.00 was removed from sales.`
    );
    expect(e.details).toEqual([
      "Reason: Customer left",
      "Items: 2 × Coca-Cola — AED 8.00",
      "Was paid by cash",
      `Bill was made by ${users.cashier.name} at ${shopTime(new Date(created.order.createdAt))}`,
      "Customer: Ali",
    ]);
  });

  it("returns are logged with items and refund; editing a returned bill is refused", async () => {
    as("cashier");
    const created = await createOrderAction({ ...base, items: [line(burger, 2), line(cola, 1)] });
    if (!created.ok) throw new Error(created.error);
    orderIds.push(created.order.id);
    const b = created.order.items.find((i) => i.name === "Miza Burg")!;

    const ret = await processReturnAction({ orderId: created.order.id, returnReason: "", items: [{ orderItemId: b.id, qty: 1 }] });
    expect(ret.ok).toBe(true);
    const [e] = await mine("returns");
    expect(e.summary).toBe(
      `${users.cashier.name} returned items from bill ${created.order.orderNumber} (token ${created.order.tokenNumber}). Refund AED 38.00.`
    );
    expect(e.details).toEqual([
      "1 × Miza Burg — AED 38.00",
      "Refund paid back by cash",
      "Bill total was AED 80.00; the rest stays sold",
      `Bill was made by ${users.cashier.name} at ${shopTime(new Date(created.order.createdAt))}`,
      "Customer: Ali",
      "No reason given",
    ]);

    const blocked = await editOrderAction({ ...base, orderId: created.order.id, items: [line(cola, 1)] });
    expect(blocked.ok).toBe(false);
    expect((await mine("edits")).length).toBe(1); // still only the first test's edit
  });

  it("only the admin can read the log; filters work", async () => {
    as("cashier");
    await expect(listActivityAction({})).rejects.toThrow("FORBIDDEN");

    const all = await mine("all");
    expect(all.map((e) => e.kind).sort()).toEqual(["edit", "return", "void"]);
    as("admin");
    const onlyCashier = await listActivityAction({ userId: users.cashier.id });
    expect(onlyCashier.entries.every((e) => e.who === users.cashier.name)).toBe(true);
    await expect(listActivityAction({ from: "2026-12-10", to: "2026-12-01" })).rejects.toThrow(/Invalid range/);

    // A maintenance note logged as ORDER_VOID without a bill is not shown as a cancelled bill
    await prisma.auditLog.create({
      data: { actorId: users.admin.id, action: "ORDER_VOID", entityType: "Order", reason: "maintenance note" },
    });
    expect((await mine("voids")).every((e) => !e.details.includes("Reason: maintenance note"))).toBe(true);
  });
});
