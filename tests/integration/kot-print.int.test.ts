/**
 * Kitchen tickets (KOT) with the real Cafe Miza menu on the local DB: real
 * checkout → saved add-on snapshot → the exact text the printer receives.
 *
 *   npx vitest run -c vitest.integration.config.ts tests/integration/kot-print.int.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { cleanupLedger, ensureTestShift } from "./shift-helper";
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

const { createOrderAction, editOrderAction, processReturnAction } = await import("@/app/actions/orders");
const { renderKot, renderCustomerReceipt, renderPrintJob, renderPrintJobHtml } = await import("@/lib/print/templates");
const { encodeEscPos } = await import("@/lib/print/escpos");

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
  await ensureTestShift(prisma);
  const u = await prisma.user.create({ data: { email: `${TAG}@test.local`, name: `${TAG} Cashier`, role: "CASHIER" } });
  userId = u.id;
  session.current = { id: u.id, name: u.name, email: u.email, role: "CASHIER" };
  for (const p of await prisma.product.findMany({ select: { id: true, sku: true } })) P[p.sku] = p;
  for (const m of await prisma.modifier.findMany({ where: { isActive: true } })) M[m.code] = m.id;
  if (!P["BB-01"] || !M.ADD_BEEF_PATTY) throw new Error("load the Cafe Miza menu locally first");
});

afterAll(async () => {
  await cleanupLedger(prisma, { orderIds, userIds: [userId] });
  for (const id of orderIds) {
    // Returned bills have Return rows — delete those first or the bill stays behind and
    // breaks the next run's "ledger matches the bills" daily-closing check.
    await prisma.returnItem.deleteMany({ where: { return: { orderId: id } } });
    await prisma.return.deleteMany({ where: { orderId: id } });
    await prisma.order.delete({ where: { id } }).catch(() => {});
  }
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
      expect(k).toContain("2x Smash Burg");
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
    expect(rev).toMatch(/\[MORE\] 2->3x Smash Burg\s*\n\s+\+ Add On Beef Patty with Cheese \(each\)/);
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

  it("required choices: refused without them, printed for the kitchen with them", async () => {
    const noChoice = await createOrderAction({ ...base, items: [line("TR-01", 1)] });
    expect(noChoice).toEqual({ ok: false, error: "Loaded Chips (BYOC): Choose Chips and Chicken or beef (refresh the page if you do not see it)" });
    const half = await createOrderAction({ ...base, items: [line("TR-01", 1, [["CHIPS_DORITOS", 1]])] });
    expect(half).toEqual({ ok: false, error: "Loaded Chips (BYOC): Choose Chicken or beef (refresh the page if you do not see it)" });
    const noDip = await createOrderAction({ ...base, items: [line("TD-S4", 1)] });
    expect(noDip.ok).toBe(false);
    const mealNoDrink = await createOrderAction({ ...base, items: [line("CB-02", 1, [["MEAL", 1]])] });
    expect(mealNoDrink).toEqual({ ok: false, error: "Miza Burg: Choose Meal drink (refresh the page if you do not see it)" });
    // chips choices are not offered on Slider Duo (same category)
    const wrongItem = await createOrderAction({ ...base, items: [line("TR-02", 1, [["CHIPS_DORITOS", 1]])] });
    expect(wrongItem.ok).toBe(false);
    // patty add-on is not offered on the patty item itself
    const pattyOnPatty = await createOrderAction({ ...base, items: [line("CB-A1", 1, [["ADD_CHICKEN_PATTY", 1]])] });
    expect(pattyOnPatty.ok).toBe(false);

    const ok = await createOrderAction({
      ...base,
      items: [
        line("TR-01", 2, [["CHIPS_OMAN_CHIPS", 1], ["CHIPS_TOPPING_BEEF", 1]]),
        line("TD-S4", 1, [["TENDER_DIP_SIGNATURE", 1]]),
        line("WR-M1", 1, [["MEAL_ITEM_DRINK_FANTA", 1]]),
        line("FR-04", 1),
        line("TR-02", 1),
      ],
    });
    if (!ok.ok) throw new Error(ok.error);
    orderIds.push(ok.order.id);
    expect(ok.order.grandTotal).toBe("218.00"); // 2×50 + 38 + 18 + 22 + 40 (choices included in price)
    const k = renderKot(ok.order, settings("MM_56"), false);
    show("NEW KOT 56mm — required choices", k);
    expect(k).toMatch(/2x Loaded Chips \(BYOC\)\s*\n\s+\+ Chips: Oman Chips \(each\)\s*\n\s+\+ With Beef \(each\)/);
    expect(k).toMatch(/1x Spicy Tender \(4 Strips\)\s*\n\s+\+ Dip: Signature/);
    expect(k).toMatch(/1x Make It Meal \(Fries \+\s+Drink\)\s*\n\s+\+ Meal Drink: Fanta/);
  });

  it("customer receipt shows every add-on with its price and adds up", async () => {
    const created = await createOrderAction({
      ...base,
      items: [
        line("BB-01", 2, [["ADD_BEEF_PATTY_CHEESE", 1], ["MEAL", 1], ["MEAL_DRINK_SPRITE", 1]]),
        line("CB-01", 1, [["ADD_CHICKEN_PATTY", 2]]),
        line("TR-01", 1, [["CHIPS_DORITOS", 1], ["CHIPS_TOPPING_CHICKEN", 1]]),
        line("TD-C4", 1, [["TENDER_DIP_CHEESE", 1]]),
        line("DR-06", 1),
      ],
    });
    if (!created.ok) throw new Error(created.error);
    orderIds.push(created.order.id);
    const o = created.order;
    // Smash 39 + cheese patty 6 + meal 18 = 63 each ×2 = 126; Nashville 38 + 2×5 = 48; chips 50; tender 38; water 5
    expect(o.grandTotal).toBe("267.00");
    const lineTotals = o.items.map((i) => Number(i.lineTotal));
    expect(lineTotals).toEqual([126, 48, 50, 38, 5]);

    for (const w of ["MM_56", "MM_80"] as const) {
      const r = renderCustomerReceipt(o, settings(w));
      show(`CUSTOMER RECEIPT ${w}`, r);
      expect(r).toMatch(/Smash Burg 39\.00\s*\n\s+\+ Add On Beef Patty with\s+Cheese \+6\.00/);
      expect(r).toMatch(/\+ Make It Meal \(Fries \+\s+Drink\) \+18\.00/);
      expect(r).toMatch(/\+ Meal Drink: Sprite\s*\n/); // included: no price
      expect(r).not.toContain("(each)");
      expect(r).toMatch(/2 x 63\.00\s+126\.00/);
      expect(r).toMatch(/Nashville Burg 38\.00\s*\n\s+\+ Add On Chicken Patty x2\s+\+10\.00/);
      expect(r).toMatch(/1 x 48\.00\s+48\.00/);
      // included choices: no price, dish price unchanged
      expect(r).toMatch(/Loaded Chips \(BYOC\)\s*\n\s+\+ Chips: Doritos\s*\n\s+\+ With Chicken\s*\n\s*1 x 50\.00\s+50\.00/);
      expect(r).toMatch(/TOTAL AED\s+267\.00/);
    }
    // What the Bluetooth printer receives (shop has an Arabic name): no Arabic bytes, English kept
    const withAr = { ...settings("MM_56"), shopNameAr: "كافيه ميزا" };
    const bytes = encodeEscPos(renderCustomerReceipt(o, withAr), { cut: "none", feedLines: 0 });
    const printed = new TextDecoder().decode(bytes.slice(5)); // skip ESC @ + align-left
    show("BLUETOOTH BYTES 56mm (decoded)", printed);
    expect(/[\u0600-\u06FF]/.test(printed)).toBe(false);
    expect(/^[\x00-\x7f]*$/.test(printed)).toBe(true);
    expect(printed).toContain("TAX INVOICE");
    expect(printed).toMatch(/\n\s+Thank you\s+\n/);
    expect(printed).toContain("TOTAL AED               267.00");
    // Browser print keeps Arabic
    const htmlAr = renderPrintJobHtml({ kind: "CUSTOMER", order: o, settings: { ...settings("MM_80"), shopNameAr: "كافيه ميزا" } });
    expect(htmlAr).toContain("كافيه ميزا");
    expect(htmlAr).toContain("فاتورة ضريبية");
    const html = renderPrintJobHtml({ kind: "CUSTOMER", order: o, settings: settings("MM_80") });
    expect(html).toContain("+ Add On Beef Patty with Cheese +6.00</div>");
    expect(html).toContain("+ Meal Drink: Sprite</div>");
    expect(html).toMatch(/Smash Burg <span class="muted">39\.00<\/span>/);
    expect(html).toContain("267.00");
  });

  it("return receipt (credit note) shows returned add-ons and refund amounts", async () => {
    const sale = await createOrderAction({
      ...base,
      packagingChargeAed: 2,
      items: [
        line("BB-01", 2, [["ADD_BEEF_PATTY_CHEESE", 1], ["MEAL", 1], ["MEAL_DRINK_SPRITE", 1]]),
        line("TR-01", 1, [["CHIPS_CHEETOS", 1], ["CHIPS_TOPPING_BEEF", 1]]),
        line("TD-S2", 1, [["TENDER_DIP_KETCHUP", 1]]),
      ],
    });
    if (!sale.ok) throw new Error(sale.error);
    orderIds.push(sale.order.id);
    expect(sale.order.grandTotal).toBe("202.00"); // 2×63 + 50 + 24 + packaging 2
    const smash = sale.order.items.find((i) => i.sku === "BB-01")!;
    const chips = sale.order.items.find((i) => i.sku === "TR-01")!;
    const tender = sale.order.items.find((i) => i.sku === "TD-S2")!;

    // The Orders screen builds the print job exactly like this (OrdersClient)
    const job = (res: Extract<Awaited<ReturnType<typeof processReturnAction>>, { ok: true }>, reason: string) => ({
      kind: "RETURN" as const,
      order: res.order,
      settings: { ...settings("MM_56"), shopNameAr: "كافيه ميزا" },
      returnTotals: { ...res.returnTotals, reason, returnId: res.returnId, returnedAt: res.order.updatedAt, lines: res.returnTotals.lines },
    });

    // 1) Partial: 1 of 2 Smash Burgers (with its add-ons) — refund 63
    const r1 = await processReturnAction({ orderId: sale.order.id, returnReason: "Cold", items: [{ orderItemId: smash.id, qty: 1 }] });
    if (!r1.ok) throw new Error(r1.error);
    const t1 = renderPrintJob(job(r1, "Cold"));
    show("RETURN 1 (partial) 56mm", t1);
    expect(t1).toContain("TAX CREDIT NOTE");
    expect(t1).toMatch(/Smash Burg 39\.00\s*\n\s+\+ Add On Beef Patty with\s+Cheese \+6\.00\s*\n\s+\+ Make It Meal \(Fries \+\s+Drink\) \+18\.00\s*\n\s+\+ Meal Drink: Sprite\s*\n\s*1 x 63\.00\s+-63\.00/);
    expect(t1).toMatch(/REFUND AED\s+-63\.00/);
    expect(t1).not.toMatch(/Packaging/); // charges are refunded only with the last item

    // 2) The rest: 1 Smash, chips, tender + packaging 2 → 63 + 50 + 24 + 2 = 139
    const r2 = await processReturnAction({
      orderId: sale.order.id,
      returnReason: "",
      items: [{ orderItemId: smash.id, qty: 1 }, { orderItemId: chips.id, qty: 1 }, { orderItemId: tender.id, qty: 1 }],
    });
    if (!r2.ok) throw new Error(r2.error);
    const j2 = job(r2, "No reason provided");
    const t2 = renderPrintJob(j2);
    show("RETURN 2 (rest of the bill) 56mm", t2);
    expect(t2).toMatch(/Loaded Chips \(BYOC\)\s*\n\s+\+ Chips: Cheetos\s*\n\s+\+ With Beef\s*\n\s*1 x 50\.00\s+-50\.00/);
    expect(t2).toMatch(/Spicy Tender \(2 Strips\)\s*\n\s+\+ Dip: Ketchup\s*\n\s*1 x 24\.00\s+-24\.00/);
    expect(t2).toMatch(/Packaging\s+-2\.00/);
    expect(t2).toMatch(/REFUND AED\s+-139\.00/);
    // both refunds = the whole bill
    expect(Number(r1.returnTotals.grandTotal) + Number(r2.returnTotals.grandTotal)).toBe(-202);

    // Bluetooth bytes: no Arabic, plain ASCII
    const printed = new TextDecoder().decode(encodeEscPos(t2, { cut: "none", feedLines: 0 }).slice(5));
    expect(/^[\x00-\x7f]*$/.test(printed)).toBe(true);
    expect(printed).toContain("TAX CREDIT NOTE");
    // Browser print
    const html = renderPrintJobHtml(j2);
    expect(html).toContain("+ Chips: Cheetos</div>");
    expect(html).toMatch(/Smash Burg <span class="muted">39\.00<\/span>/);
    expect(html).toContain("-139.00");
  });
});
