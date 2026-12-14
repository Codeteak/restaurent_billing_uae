/**
 * Product categories are matched whatever the case — real Server Actions on the local DB.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/categories.int.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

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

const { upsertProductAction, bulkUpsertProductsAction } = await import("@/app/actions/products");

const prisma = new PrismaClient();
const TAG = `CAT${Date.now().toString(36).toUpperCase()}`;
const NEW_CAT = `${TAG} Shakes`; // a category that does not exist yet
let admin: Who;
const sku = (n: string) => `${TAG}-${n}`;
const product = (s: string, category: string) => ({
  sku: sku(s), name: `${TAG} ${s}`, category, price: 12, taxRate: 5, taxInclusive: true, isActive: true,
});
const cat = async (s: string) => (await prisma.product.findUniqueOrThrow({ where: { sku: sku(s) } })).category;

beforeAll(async () => {
  const a = await prisma.user.create({ data: { email: `${TAG}a@test.local`, name: `${TAG} Admin`, role: "ADMIN" } });
  admin = { id: a.id, name: a.name, email: a.email, role: "ADMIN" };
  session.current = admin;
  // "Drinks" exists in the local menu; make sure for this test
  await prisma.product.create({ data: { ...product("BASE", "Drinks"), price: 5 } });
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { actorId: admin.id } });
  await prisma.product.deleteMany({ where: { sku: { startsWith: `${TAG}-` } } });
  await prisma.user.delete({ where: { id: admin.id } });
  await prisma.$disconnect();
});

describe("product categories ignore upper/lower case", () => {
  it("new product typed 'drinks', 'DRINKS ', '  drinks' all land in 'Drinks'", async () => {
    for (const [s, typed] of [["A", "drinks"], ["B", "DRINKS "], ["C", "  dRiNkS"]] as const) {
      const r = await upsertProductAction(product(s, typed));
      expect(r.ok, JSON.stringify(r)).toBe(true);
      expect(await cat(s)).toBe("Drinks");
    }
  });

  it("editing a product keeps it in the existing category spelling", async () => {
    const r = await upsertProductAction({ ...product("A", "drinks"), price: 7 });
    expect(r.ok).toBe(true);
    expect(await cat("A")).toBe("Drinks");
  });

  it("a brand-new category keeps the spelling as typed; the next one joins it", async () => {
    expect((await upsertProductAction(product("D", `  ${NEW_CAT}  `))).ok).toBe(true);
    expect(await cat("D")).toBe(NEW_CAT);
    expect((await upsertProductAction(product("E", NEW_CAT.toUpperCase()))).ok).toBe(true);
    expect(await cat("E")).toBe(NEW_CAT);
  });

  it("blank category is refused", async () => {
    const r = await upsertProductAction(product("F", "   "));
    expect(r).toMatchObject({ ok: false, error: "Enter a category" });
  });

  it("CSV/Excel import: mixed case rows land in one category each", async () => {
    const NEW2 = `${TAG} Desserts`;
    const r = await bulkUpsertProductsAction([
      product("G", "DRINKS"),
      product("H", NEW2.toLowerCase()),
      product("I", NEW2.toUpperCase()),
      product("J", ` ${NEW_CAT.toLowerCase()} `),
      product("K", ""),
    ]);
    expect(r.ok).toBe(true);
    expect(await cat("G")).toBe("Drinks");
    expect(await cat("H")).toBe(NEW2.toLowerCase()); // first spelling seen wins
    expect(await cat("I")).toBe(NEW2.toLowerCase());
    expect(await cat("J")).toBe(NEW_CAT);
    expect((r.preview?.errors ?? []).some((e) => /category/i.test(e.error))).toBe(true);
  });

  it("only one spelling per category in the whole catalogue", async () => {
    const rows = await prisma.$queryRaw<Array<{ k: string; n: number }>>`
      SELECT lower(trim(category)) AS k, count(DISTINCT category)::int AS n
      FROM "Product" WHERE sku LIKE ${`${TAG}-%`} OR category = 'Drinks'
      GROUP BY 1 HAVING count(DISTINCT category) > 1`;
    expect(rows).toEqual([]);
  });
});
