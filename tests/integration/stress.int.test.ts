/**
 * Stress audit: big carts (25+ lines), hundreds of concurrent orders, multi-step returns,
 * edits racing returns — every amount checked against an independent BigInt reference
 * (not lib/tax/vat), the DB, the rollup and the Reports actions. Local database only.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/stress.int.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { cleanupLedger, ensureTestShift } from "./shift-helper";

const dbUrl = process.env.DATABASE_URL || "";
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(dbUrl)) {
  throw new Error("stress test only runs against a local DATABASE_URL (refusing to touch a remote DB)");
}

const admin = vi.hoisted(() => ({ id: "", name: "Stress Audit", role: "ADMIN" as const }));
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
  updateTag: () => {},
}));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <T,>(fn: T) => fn,
}));

const { upsertProductAction } = await import("@/app/actions/products");
const { createOrderAction, editOrderAction, processReturnAction, getOrderAction, listOrdersAction } =
  await import("@/app/actions/orders");
const { getSalesSummaryAction, recalculateSalesSummaryAction } = await import("@/app/actions/reports");
const { calcLineTax, sumOrderTaxWithCharges, fromFils } = await import("@/lib/tax/vat");
const { renderCustomerReceipt, renderReturnReceipt } = await import("@/lib/print/templates");

const prisma = new PrismaClient();
const RUN = `STRS${Date.now().toString(36).toUpperCase()}`;
const orderIds: string[] = [];

/* ---------- independent reference (BigInt, exact rationals; no lib/tax code) ---------- */
const F = (v: string | number | { toString(): string }) => {
  const s = String(v).trim();
  const neg = s.startsWith("-");
  const [i, d = ""] = s.replace("-", "").split(".");
  const f = BigInt(i || "0") * BigInt(100) + BigInt((d + "00").slice(0, 2) || "0");
  if (d.length > 2) throw new Error(`more than 2dp: ${s}`);
  return neg ? -f : f;
};
const bp = (rate: number) => BigInt(Math.round(rate * 100));
/** Nearest integer to num/den, ties away from zero — checked by bounds, not by the app formula */
function nearest(num: bigint, den: bigint): bigint {
  let q = num / den;
  while (BigInt(2) * (q + BigInt(1)) * den <= BigInt(2) * num + den) q++;
  while (BigInt(2) * q * den > BigInt(2) * num + den) q--;
  return q;
}
type RefLine = { unitFils: bigint; qty: bigint; rate: number; incl: boolean; base: bigint; tax: bigint; total: bigint };
function refLine(priceAed: string, qty: number, rate: number, incl: boolean): RefLine {
  const unit = F(priceAed);
  const r = bp(rate);
  const q = BigInt(qty);
  if (incl) {
    const unitTax = r === BigInt(0) ? BigInt(0) : nearest(unit * r, BigInt(10_000) + r);
    return { unitFils: unit, qty: q, rate, incl, base: (unit - unitTax) * q, tax: unitTax * q, total: unit * q };
  }
  const unitTax = r === BigInt(0) ? BigInt(0) : nearest(unit * r, BigInt(10_000));
  return { unitFils: unit, qty: q, rate, incl, base: unit * q, tax: unitTax * q, total: (unit + unitTax) * q };
}
function refCharge(grossAed: number, rate: number) {
  const g = F(grossAed.toFixed(2));
  const r = bp(rate);
  const tax = g === BigInt(0) || r === BigInt(0) ? BigInt(0) : nearest(g * r, BigInt(10_000) + r);
  return { gross: g, tax, base: g - tax };
}

/* ---------- deterministic randomness ---------- */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261209);
const pick = <T,>(a: T[]) => a[Math.floor(rand() * a.length)];
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
function shuffle<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

type Product = { id: string; sku: string; name: string; price: string; taxRate: number; taxInclusive: boolean };
const PRODUCTS: Product[] = [];
const DEFS: Array<[string, number, boolean]> = [
  ["0.01", 5, true], ["0.05", 5, true], ["0.99", 5, true], ["1.05", 5, true], ["9.99", 5, true],
  ["10.00", 5, true], ["14.75", 5, true], ["18.50", 5, true], ["33.33", 5, true], ["105.00", 5, true],
  ["249.99", 5, true], ["1234.56", 5, true],
  ["0.01", 5, false], ["0.30", 5, false], ["1.01", 5, false], ["7.77", 5, false], ["19.33", 5, false],
  ["20.00", 5, false], ["45.45", 5, false], ["99.99", 5, false], ["333.33", 5, false], ["1999.99", 5, false],
  ["12.50", 0, true], ["7.00", 0, false], ["110.00", 10, true], ["1.00", 12.5, false],
];

const line = (p: Product, qty: number) => ({
  productId: p.id, sku: p.sku, name: p.name, unitPrice: Number(p.price), taxRate: p.taxRate, taxInclusive: p.taxInclusive, qty,
});
type Cart = ReturnType<typeof line>[];
function randomCart(n: number, maxQty = 50): Cart {
  return shuffle(PRODUCTS).slice(0, n).map((p) => line(p, int(1, maxQty)));
}
function expectedFor(cart: Cart, packaging = 0, extra = 0, chargeRate = 5) {
  const lines = cart.map((c) => {
    const p = PRODUCTS.find((x) => x.id === c.productId)!;
    return refLine(p.price, c.qty, p.taxRate, p.taxInclusive);
  });
  const pk = refCharge(packaging, chargeRate);
  const ex = refCharge(extra, chargeRate);
  const sum = (k: "base" | "tax" | "total") => lines.reduce((s, l) => s + l[k], BigInt(0));
  return {
    lines,
    base: sum("base") + pk.base + ex.base,
    tax: sum("tax") + pk.tax + ex.tax,
    total: sum("total") + pk.gross + ex.gross,
    pk,
    ex,
  };
}

type OrderDTO = Extract<Awaited<ReturnType<typeof createOrderAction>>, { ok: true }>["order"];
async function create(cart: Cart, extra: Record<string, unknown> = {}): Promise<OrderDTO> {
  const res = await createOrderAction({ paymentMethod: "CARD", customerName: "Stress", items: cart, ...extra });
  if (!res.ok) throw new Error(res.error);
  orderIds.push(res.order.id);
  return res.order;
}
function assertOrderMatches(order: OrderDTO, cart: Cart, packaging = 0, extra = 0) {
  const exp = expectedFor(cart, packaging, extra);
  expect(F(order.subtotalExclTax)).toBe(exp.base);
  expect(F(order.totalTax)).toBe(exp.tax);
  expect(F(order.grandTotal)).toBe(exp.total);
  expect(F(order.subtotalExclTax) + F(order.totalTax)).toBe(F(order.grandTotal));
  expect(order.items).toHaveLength(cart.length);
  for (const c of cart) {
    const it = order.items.find((i) => i.productId === c.productId)!;
    const ref = exp.lines[cart.indexOf(c)];
    expect([F(it.lineBaseExclTax), F(it.lineTax), F(it.lineTotal)]).toEqual([ref.base, ref.tax, ref.total]);
    expect(it.qty).toBe(c.qty);
  }
  return exp;
}

type Roll = Record<string, number>;
const ROLL_KEYS = [
  "totalOrders", "cardOrders", "cashOrders", "grossSalesFils", "netSalesFils", "totalVatFils",
  "cardSalesFils", "cashSalesFils", "returnsCount", "returnsTotalFils", "returnsVatFils",
  "packagingGrossFils", "packagingVatFils", "extraGrossFils", "extraVatFils",
] as const;
async function rollup(dateKey: string): Promise<Roll> {
  const row = (await prisma.dailySalesSummary.findUnique({ where: { dateKey } })) as Record<string, unknown> | null;
  return Object.fromEntries(ROLL_KEYS.map((k) => [k, Number(row?.[k] ?? 0)]));
}
const diff = (a: Roll, b: Roll) =>
  Object.fromEntries(Object.keys(b).filter((k) => b[k] !== a[k]).map((k) => [k, b[k] - a[k]]));

async function pool<T>(n: number, tasks: Array<() => Promise<T>>): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < tasks.length) {
        const i = next++;
        out[i] = await tasks[i]();
      }
    })
  );
  return out;
}

const SETTINGS = {
  shopName: "Stress Kitchen", shopNameAr: "", address: "Dubai", phone: "+97140000000", trn: "",
  defaultTaxRate: 5, currency: "AED", paperWidth: "MM_80", printMode: "SYSTEM",
} as never;
const timings: Record<string, number[]> = {};
async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const t = performance.now();
  try {
    return await fn();
  } finally {
    (timings[label] ||= []).push(performance.now() - t);
  }
}

let today = "";

beforeAll(async () => {
  await ensureTestShift(prisma);
  const user = await prisma.user.findFirst({ where: { role: "ADMIN", isActive: true } });
  if (!user) throw new Error("Seed an ADMIN user in the local DB first");
  admin.id = user.id;
  const stale = await prisma.order.findMany({ where: { customerName: "Stress" }, select: { id: true } });
  const staleIds = stale.map((o) => o.id);
  await prisma.return.deleteMany({ where: { orderId: { in: staleIds } } });
  await prisma.order.deleteMany({ where: { id: { in: staleIds } } });
  await prisma.product.deleteMany({ where: { category: "Stress" } });
  await prisma.shopSettings.upsert({ where: { id: "default" }, create: { id: "default" }, update: {} });
  const { dubaiDateKey } = await import("@/lib/timezone");
  today = dubaiDateKey();
  await recalculateSalesSummaryAction({ preset: "today" });

  for (const [i, [price, rate, incl]] of DEFS.entries()) {
    const res = await upsertProductAction({
      sku: `${RUN}-${String(i).padStart(2, "0")}`, name: `Stress item ${i} ${price}${incl ? "i" : "e"}${rate}`,
      category: "Stress", price: Number(price), taxRate: rate, taxInclusive: incl, isActive: true,
    });
    if (!res.ok) throw new Error(JSON.stringify(res));
    expect(Number(res.product.price).toFixed(2)).toBe(price);
    PRODUCTS.push({ id: res.product.id, sku: res.product.sku, name: res.product.name, price, taxRate: rate, taxInclusive: incl });
  }
}, 60_000);

afterAll(async () => {
  await cleanupLedger(prisma, { orderIds });
  for (let i = 0; i < orderIds.length; i += 500) {
    const ids = orderIds.slice(i, i + 500);
    await prisma.return.deleteMany({ where: { orderId: { in: ids } } });
    await prisma.order.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.product.deleteMany({ where: { sku: { startsWith: RUN } } });
  await recalculateSalesSummaryAction({ preset: "today" });
  await prisma.$disconnect();
  const fmt = (a: number[]) => {
    const s = [...a].sort((x, y) => x - y);
    return `n=${s.length} p50=${s[Math.floor(s.length / 2)].toFixed(0)}ms p95=${s[Math.floor(s.length * 0.95)].toFixed(0)}ms max=${s[s.length - 1].toFixed(0)}ms`;
  };
  for (const [k, v] of Object.entries(timings)) console.log(`[timing] ${k}: ${fmt(v)}`);
}, 120_000);

describe("A. Big carts (25 lines, mixed VAT, high qty)", () => {
  let big: OrderDTO;
  let bigCart: Cart;

  it("26-line cart: screen (POS store), server, DB and reference agree to the fil", async () => {
    bigCart = PRODUCTS.map((p) => line(p, int(1, 50)));
    // Exactly what the POS screen shows (store.getTotals uses these two functions)
    const screen = sumOrderTaxWithCharges(
      bigCart.map((c) => calcLineTax({ unitPriceAed: c.unitPrice, qty: c.qty, taxRate: c.taxRate, taxInclusive: c.taxInclusive })),
      { packagingGrossAed: 3.5, extraChargeGrossAed: 12.75, taxRate: 5 }
    );
    const before = await rollup(today);
    big = await timed("create 26-line order", () =>
      create(bigCart, { packagingChargeAed: 3.5, extraChargeAed: 12.75, extraChargeLabel: "Delivery" })
    );
    const exp = assertOrderMatches(big, bigCart, 3.5, 12.75);
    expect([BigInt(screen.subtotalExclTaxFils), BigInt(screen.totalTaxFils), BigInt(screen.grandTotalFils)]).toEqual([
      exp.base, exp.tax, exp.total,
    ]);

    const db = await prisma.order.findUniqueOrThrow({ where: { id: big.id }, include: { items: true } });
    expect(F(db.grandTotal)).toBe(exp.total);
    expect(db.items.reduce((s, i) => s + F(i.lineTotal), BigInt(0)) + F(db.packagingGross) + F(db.extraChargeGross)).toBe(F(db.grandTotal));
    expect(db.items.reduce((s, i) => s + F(i.lineTax), BigInt(0)) + F(db.packagingTax) + F(db.extraChargeTax)).toBe(F(db.totalTax));

    const fetched = await getOrderAction(big.id);
    expect(fetched!.grandTotal).toBe(big.grandTotal);
    expect(fetched!.items).toHaveLength(26);

    expect(diff(before, await rollup(today))).toMatchObject({
      totalOrders: 1, grossSalesFils: Number(exp.total), totalVatFils: Number(exp.tax),
      packagingGrossFils: 350, extraGrossFils: 1275,
    });
  });

  it("receipt (58mm + 80mm) lists all 26 lines, fits the paper and prints the same totals", () => {
    for (const [paperWidth, width] of [["MM_58", 32], ["MM_80", 48]] as const) {
      const text = renderCustomerReceipt(big, { ...(SETTINGS as object), paperWidth } as never);
      for (const l of text.split("\n")) expect(l.length).toBeLessThanOrEqual(width);
      for (const it of big.items) {
        expect(text).toContain(it.lineTotal);
        if (Number(it.taxRate) > 0) expect(text).toContain(`on net ${it.lineBaseExclTax}`);
      }
      expect(text).not.toContain("…");
      expect(text).toContain(big.grandTotal);
      expect(text).toContain(big.totalTax);
      expect(text).not.toContain("TRN");
    }
  });

  it("edit: drop 6 lines, change 10 qtys, keep snapshots — totals and rollup move by the exact delta", async () => {
    const before = await rollup(today);
    const kept = bigCart.slice(6).map((c, i) => (i < 10 ? { ...c, qty: int(1, 60) } : c));
    const res = await timed("edit 20-line order", () =>
      editOrderAction({
        orderId: big.id, paymentMethod: "CASH", customerName: "Stress", items: kept,
        packagingChargeAed: 3.5, extraChargeAed: 12.75, extraChargeLabel: "Delivery",
      })
    );
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    const exp = assertOrderMatches(res.order, kept, 3.5, 12.75);
    const d = diff(before, await rollup(today));
    expect(d.grossSalesFils ?? 0).toBe(Number(exp.total - F(big.grandTotal)));
    expect(d.totalVatFils ?? 0).toBe(Number(exp.tax - F(big.totalTax)));
    expect(d).toMatchObject({ cardOrders: -1, cashOrders: 1, cashSalesFils: Number(exp.total) });
    big = res.order;
    bigCart = kept;
  });

  it("5 rounds of random partial returns then return-the-rest: exact proportional VAT, charges only on the final", async () => {
    const remaining = new Map(big.items.map((i) => [i.id, i.qty]));
    const refunded = new Map(big.items.map((i) => [i.id, { base: BigInt(0), tax: BigInt(0), total: BigInt(0) }]));
    let headerSum = { base: BigInt(0), tax: BigInt(0), total: BigInt(0) };

    for (let round = 0; round < 6; round++) {
      const last = round === 5;
      const req = big.items
        .filter((i) => remaining.get(i.id)! > 0 && (last || rand() < 0.5))
        .map((i) => ({ orderItemId: i.id, qty: last ? remaining.get(i.id)! : int(1, remaining.get(i.id)!) }));
      if (!req.length) continue;
      const before = await rollup(today);
      const res = await timed("return", () => processReturnAction({ orderId: big.id, items: req }));
      expect(res.ok, JSON.stringify(res)).toBe(true);
      if (!res.ok) return;
      expect(res.order.status).toBe(last ? "RETURNED" : "PARTIALLY_RETURNED");
      expect(res.returnTotals.fullReturn).toBe(last);
      expect(F(res.returnTotals.packagingGross)).toBe(last ? -BigInt(350) : BigInt(0));
      expect(F(res.returnTotals.extraChargeGross)).toBe(last ? -BigInt(1275) : BigInt(0));

      const ret = await prisma.return.findUniqueOrThrow({ where: { id: res.returnId }, include: { items: true } });
      for (const ri of ret.items) {
        const oi = big.items.find((i) => i.id === ri.orderItemId)!;
        expect(F(ri.lineBaseExclTax) + F(ri.lineTax)).toBe(F(ri.lineTotal));
        // Each step within 1 fil of the exact pro-rata amount (|refund·sold − line·qty| ≤ sold)
        const sold = BigInt(oi.qty);
        const q = BigInt(ri.qty);
        for (const k of ["lineTotal", "lineTax"] as const) {
          const err = -F(ri[k]) * sold - F(oi[k]) * q;
          expect(err < BigInt(0) ? -err : err).toBeLessThanOrEqual(sold);
        }
        const acc = refunded.get(oi.id)!;
        acc.base -= F(ri.lineBaseExclTax);
        acc.tax -= F(ri.lineTax);
        acc.total -= F(ri.lineTotal);
        remaining.set(oi.id, remaining.get(oi.id)! - ri.qty);
      }
      expect(F(ret.subtotalExclTax) + F(ret.totalTax)).toBe(F(ret.grandTotal));
      headerSum = {
        base: headerSum.base - F(ret.subtotalExclTax),
        tax: headerSum.tax - F(ret.totalTax),
        total: headerSum.total - F(ret.grandTotal),
      };
      expect(diff(before, await rollup(today))).toMatchObject({
        returnsCount: 1, returnsTotalFils: -Number(F(ret.grandTotal)), returnsVatFils: -Number(F(ret.totalTax)),
      });
      const credit = renderReturnReceipt(res.order, SETTINGS, { ...res.returnTotals, returnId: res.returnId });
      expect(credit).toContain("TAX CREDIT NOTE");
      expect(credit).toContain(res.returnTotals.grandTotal);
      expect(res.returnTotals.lines).toHaveLength(req.length);
      for (const l of res.returnTotals.lines) expect(credit).toContain(l.lineTotal);
      expect(res.returnTotals.lines.reduce((s, l) => s + F(l.lineTotal), BigInt(0))).toBe(
        F(ret.grandTotal) - F(ret.packagingGross) - F(ret.extraChargeGross)
      );
    }

    for (const oi of big.items) {
      const acc = refunded.get(oi.id)!;
      expect([acc.base, acc.tax, acc.total]).toEqual([F(oi.lineBaseExclTax), F(oi.lineTax), F(oi.lineTotal)]);
    }
    expect([headerSum.base, headerSum.tax, headerSum.total]).toEqual([
      F(big.subtotalExclTax), F(big.totalTax), F(big.grandTotal),
    ]);
    const again = await processReturnAction({ orderId: big.id, items: [{ orderItemId: big.items[0].id, qty: 1 }] });
    expect(again.ok).toBe(false);
  }, 60_000);
});

describe("B. Volume: 400 orders × 1–26 lines, 12 tills in parallel", () => {
  const created: Array<{ order: OrderDTO; cart: Cart; pk: number; ex: number }> = [];

  it("every order equals the reference, invoice numbers stay unique and gap-free", async () => {
    const counterBefore = (await prisma.orderCounter.findUnique({ where: { dateKey: today } }))?.lastOrderSeq ?? 0;
    const tasks = Array.from({ length: 400 }, () => {
      const cart = randomCart(int(1, 26), 30);
      const pk = rand() < 0.3 ? Number((int(0, 500) / 100).toFixed(2)) : 0;
      const ex = rand() < 0.2 ? Number((int(0, 2500) / 100).toFixed(2)) : 0;
      const method = rand() < 0.6 ? "CARD" : "CASH";
      return async () => {
        const order = await timed("create order (12 parallel)", () =>
          create(cart, { paymentMethod: method, packagingChargeAed: pk, extraChargeAed: ex, extraChargeLabel: ex ? "Delivery" : null })
        );
        return { order, cart, pk, ex };
      };
    });
    created.push(...(await pool(12, tasks)));
    for (const c of created) assertOrderMatches(c.order, c.cart, c.pk, c.ex);

    const nums = created.map((c) => c.order.orderNumber);
    expect(new Set(nums).size).toBe(400);
    const seqs = nums.filter((n) => n.startsWith(`${today}-`)).map((n) => Number(n.split("-")[1])).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 400 }, (_, i) => counterBefore + 1 + i));
    expect(new Set(created.map((c) => c.order.tokenNumber)).size).toBe(400);
  }, 300_000);

  it("mixed concurrent load: edits, partial/full returns and edit-vs-return races stay consistent", async () => {
    const sample = shuffle(created).slice(0, 120);
    const edits = sample.slice(0, 40);
    const returns = sample.slice(40, 100);
    const races = sample.slice(100, 120);
    const results = await pool(12, [
      ...edits.map((c) => async () => {
        const cart = c.cart.map((l) => ({ ...l, qty: int(1, 40) }));
        const r = await editOrderAction({ orderId: c.order.id, paymentMethod: "CASH", customerName: "Stress", items: cart, packagingChargeAed: c.pk, extraChargeAed: c.ex });
        expect(r.ok, JSON.stringify(r)).toBe(true);
        if (r.ok) assertOrderMatches(r.order, cart, c.pk, c.ex);
        return "edit";
      }),
      ...returns.map((c) => async () => {
        const full = rand() < 0.4;
        const items = c.order.items.map((i) => ({ orderItemId: i.id, qty: full ? i.qty : int(1, i.qty) }));
        const r = await processReturnAction({ orderId: c.order.id, items: full ? items : items.slice(0, Math.max(1, items.length >> 1)) });
        expect(r.ok, JSON.stringify(r)).toBe(true);
        return "return";
      }),
      ...races.map((c) => async () => {
        const [e, r] = await Promise.all([
          editOrderAction({ orderId: c.order.id, paymentMethod: "CARD", customerName: "Stress", items: c.cart.map((l) => ({ ...l, qty: l.qty + 1 })), packagingChargeAed: c.pk, extraChargeAed: c.ex }),
          processReturnAction({ orderId: c.order.id, items: [{ orderItemId: c.order.items[0].id, qty: 1 }] }),
        ]);
        // Whatever wins, the stored state must be internally consistent (checked below)
        return `race edit=${e.ok} return=${r.ok}`;
      }),
    ]);
    console.log("[race outcomes]", Object.entries(results.reduce<Record<string, number>>((m, r) => ((m[r] = (m[r] || 0) + 1), m), {})));

    for (const c of races) {
      const o = await prisma.order.findUniqueOrThrow({ where: { id: c.order.id }, include: { items: true } });
      const rets = await prisma.returnItem.findMany({ where: { return: { orderId: o.id } } });
      const itemIds = new Set(o.items.map((i) => i.id));
      for (const ri of rets) expect(itemIds.has(ri.orderItemId), "return points at a live order line").toBe(true);
      for (const ri of rets) {
        const oi = o.items.find((i) => i.id === ri.orderItemId)!;
        expect(ri.qty).toBeLessThanOrEqual(oi.qty);
      }
      expect(F(o.subtotalExclTax) + F(o.totalTax)).toBe(F(o.grandTotal));
    }
  }, 300_000);

  it("rollup after the storm equals a fresh rebuild; Reports reconcile; raw SQL agrees", async () => {
    const live = await timed("reports summary (today)", () => getSalesSummaryAction({ preset: "today" }));
    await timed("recalculate today", () => recalculateSalesSummaryAction({ preset: "today" }));
    const fresh = await getSalesSummaryAction({ preset: "today" });
    expect(live.kpis).toEqual(fresh.kpis);
    expect(live.payments).toEqual(fresh.payments);
    expect(fresh.reconcile).toMatchObject({ equalsGross: true, equalsNetSales: true, equalsVat: true });

    const [raw] = await prisma.$queryRaw<Array<{ gross: string; vat: string; n: bigint }>>`
      SELECT COALESCE(SUM("grandTotal"),0)::text AS gross, COALESCE(SUM("totalTax"),0)::text AS vat, COUNT(*)::bigint AS n
      FROM "Order" WHERE status <> 'VOID'
        AND to_char((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dubai') - interval '5 hours','YYYYMMDD') = ${today}`;
    const [rawRet] = await prisma.$queryRaw<Array<{ total: string; vat: string }>>`
      SELECT COALESCE(SUM("grandTotal"),0)::text AS total, COALESCE(SUM("totalTax"),0)::text AS vat
      FROM "Return" WHERE to_char((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dubai') - interval '5 hours','YYYYMMDD') = ${today}`;
    const k = fresh.kpis;
    expect(F(k.billedTotal)).toBe(F(raw.gross));
    expect(F(k.grossSales)).toBe(F(raw.gross) + F(k.discountTotal));
    expect(k.orderCount).toBe(Number(raw.n));
    expect(F(k.returnsTotal)).toBe(-F(rawRet.total));
    expect(F(k.netSales)).toBe(F(raw.gross) + F(rawRet.total));
    expect(F(k.totalVat)).toBe(F(raw.vat) + F(rawRet.vat));
    const p = fresh.payments;
    for (const m of [p.card, p.cash, p.returns, p.total]) expect(F(m.net) + F(m.vat)).toBe(F(m.total));
    console.log(`[reports] orders=${k.orderCount} gross=${k.grossSales} returns=${k.returnsTotal} net=${k.netSales} vat=${k.totalVat}`);
  }, 120_000);

  it("Orders list pages through every order of the day without gaps or duplicates", async () => {
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof listOrdersAction>> = await timed("orders list page (50)", () =>
        listOrdersAction({ cursor, limit: 50 })
      );
      for (const o of page.orders) {
        expect(seen.has(o.id)).toBe(false);
        seen.add(o.id);
      }
      cursor = page.nextCursor;
      pages++;
    } while (cursor && pages < 100);
    for (const c of created) expect(seen.has(c.order.id)).toBe(true);
  }, 120_000);
});

describe("C. Limits", () => {
  it("very large cart (150 lines incl. duplicates of the same product) still reconciles", async () => {
    const cart: Cart = Array.from({ length: 150 }, (_, i) => line(PRODUCTS[i % PRODUCTS.length], int(1, 20)));
    const order = await timed("create 150-line order", () => create(cart));
    const exp = expectedFor(cart);
    expect(F(order.grandTotal)).toBe(exp.total);
    expect(F(order.totalTax)).toBe(exp.tax);
    expect(order.items).toHaveLength(150);
  }, 60_000);

  it("max qty 999 on an expensive item: exact, and qty 1000 is rejected", async () => {
    const p = PRODUCTS.find((x) => x.price === "333.33")!;
    const order = await create([line(p, 999)]);
    expect(F(order.grandTotal)).toBe(refLine(p.price, 999, 5, false).total);
    const over = await createOrderAction({ paymentMethod: "CARD", customerName: "Stress", items: [line(p, 1000)] });
    expect(over.ok).toBe(false);
  });

  it("more than 300 lines is rejected with a clear message", async () => {
    const cart: Cart = Array.from({ length: 301 }, (_, i) => line(PRODUCTS[i % PRODUCTS.length], 1));
    const r = await createOrderAction({ paymentMethod: "CARD", customerName: "Stress", items: cart });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/at most 300 lines/);
  });

  it("bill over AED 1,000,000 is rejected cleanly (create and edit) and leaves nothing behind", async () => {
    const p = PRODUCTS.find((x) => x.price === "1999.99")!;
    const atCap = await createOrderAction({ paymentMethod: "CARD", customerName: "Stress", items: [line(p, 476)] });
    expect(atCap.ok, "476 × 2,099.99 = AED 999,595.24 is allowed").toBe(true);
    if (!atCap.ok) return;
    orderIds.push(atCap.order.id);
    const over = await createOrderAction({ paymentMethod: "CARD", customerName: "Stress", items: [line(p, 477)] });
    expect(over).toMatchObject({ ok: false, error: expect.stringMatching(/exceeds AED 1,000,000/) });
    const edit = await editOrderAction({ orderId: atCap.order.id, paymentMethod: "CARD", customerName: "Stress", items: [line(p, 477)] });
    expect(edit).toMatchObject({ ok: false, error: expect.stringMatching(/exceeds AED 1,000,000/) });
  });

  it("order that would overflow storage fails cleanly and leaves nothing behind", async () => {
    const res = await upsertProductAction({
      sku: `${RUN}-MAX`, name: "Stress max price", category: "Stress", price: 999999.99, taxRate: 5, taxInclusive: false, isActive: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const cart = Array.from({ length: 30 }, () => ({
      productId: res.product.id, sku: res.product.sku, name: res.product.name, unitPrice: 999999.99, taxRate: 5, taxInclusive: false, qty: 999,
    }));
    const ordersBefore = await prisma.order.count();
    const counterBefore = await prisma.orderCounter.findUnique({ where: { dateKey: today } });
    const rollBefore = await rollup(today);
    let outcome: string;
    try {
      const r = await createOrderAction({ paymentMethod: "CARD", customerName: "Stress", items: cart });
      if (r.ok) orderIds.push(r.order.id);
      outcome = r.ok ? `accepted grand=${r.order.grandTotal}` : `rejected: ${r.error}`;
    } catch (e) {
      outcome = `threw: ${(e as Error).message.split("\n").slice(-2).join(" ").slice(0, 200)}`;
    }
    console.log("[overflow outcome]", outcome);
    expect(outcome).toMatch(/^rejected: Bill total exceeds AED 1,000,000/);
    expect(await prisma.order.count()).toBe(ordersBefore);
    expect((await prisma.orderCounter.findUnique({ where: { dateKey: today } }))?.lastOrderSeq).toBe(counterBefore?.lastOrderSeq);
    expect(await rollup(today)).toEqual(rollBefore);
  });

  it("reference self-check: app engine and BigInt reference agree on 20,000 random lines", () => {
    for (let i = 0; i < 20_000; i++) {
      const price = (int(1, 99_999_999) / 100).toFixed(2);
      const qty = int(1, 999);
      const rate = pick([0, 5, 5, 5, 10, 12.5, 0.5]);
      const incl = rand() < 0.5;
      const a = calcLineTax({ unitPriceAed: Number(price), qty, taxRate: rate, taxInclusive: incl });
      const r = refLine(price, qty, rate, incl);
      if (BigInt(a.lineTotalFils) !== r.total || BigInt(a.lineTaxFils) !== r.tax) {
        throw new Error(`mismatch ${price}×${qty} @${rate}% ${incl ? "incl" : "excl"}: app ${fromFils(a.lineTaxFils)} ref ${Number(r.tax) / 100}`);
      }
    }
  });
});
