import { describe, expect, it } from "vitest";
import {
  formatModifierList,
  modifierKey,
  modifiersForCategory,
  parseModifierSnapshot,
  resolveLineModifiers,
  unitPriceWithModifiers,
  type ModifierRule,
} from "./modifiers";
import { isWithinEditWindow, EDIT_WINDOW_MS } from "./orders/return-policy";
import { renderCustomerReceipt, renderKot } from "./print/templates";
import type { OrderDTO, PosModifier, ShopSettingsDTO } from "./types";

const rule = (r: Partial<ModifierRule> & Pick<ModifierRule, "id" | "code" | "name">): ModifierRule => ({
  groupName: "Add-ons",
  price: 0,
  categories: [],
  maxQty: 1,
  exclusive: false,
  requiresCode: null,
  isActive: true,
  ...r,
});

const catalog = new Map<string, ModifierRule>(
  [
    rule({ id: "p", code: "ADD_PATTY", name: "Add-on Patty", price: 5, maxQty: 3, categories: ["Beef Burgers"] }),
    rule({ id: "meal", code: "MEAL", name: "Make it Meal", groupName: "Meal", price: 18, categories: ["Beef Burgers", "Wraps"] }),
    rule({ id: "coke", code: "MD_COKE", name: "Meal Drink: Coca-Cola", groupName: "Meal drink", exclusive: true, requiresCode: "MEAL" }),
    rule({ id: "water", code: "MD_WATER", name: "Meal Drink: Water", groupName: "Meal drink", exclusive: true, requiresCode: "MEAL" }),
    rule({ id: "old", code: "OLD", name: "Retired", price: 2, isActive: false }),
  ].map((r) => [r.id, r])
);

describe("resolveLineModifiers", () => {
  it("prices add-ons from the catalog, not the client", () => {
    const r = resolveLineModifiers("Beef Burgers", [{ id: "p", qty: 2 }, { id: "meal", qty: 1 }], catalog);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.modifiers.map((m) => [m.code, m.price, m.qty])).toEqual([
      ["ADD_PATTY", 5, 2],
      ["MEAL", 18, 1],
    ]);
    expect(unitPriceWithModifiers(38, r.modifiers)).toBe(66); // 38 + 2×5 + 18
  });

  it("rejects add-ons for the wrong category, over max, inactive or unknown", () => {
    expect(resolveLineModifiers("Drinks", [{ id: "p", qty: 1 }], catalog).ok).toBe(false);
    expect(resolveLineModifiers("Beef Burgers", [{ id: "p", qty: 4 }], catalog).ok).toBe(false);
    expect(resolveLineModifiers("Beef Burgers", [{ id: "old", qty: 1 }], catalog).ok).toBe(false);
    expect(resolveLineModifiers("Beef Burgers", [{ id: "nope", qty: 1 }], catalog).ok).toBe(false);
  });

  it("merges repeated ids before checking the max", () => {
    const r = resolveLineModifiers("Beef Burgers", [{ id: "p", qty: 2 }, { id: "p", qty: 2 }], catalog);
    expect(r.ok).toBe(false);
  });

  it("meal drink needs the meal and only one drink", () => {
    expect(resolveLineModifiers("Wraps", [{ id: "coke", qty: 1 }], catalog).ok).toBe(false);
    expect(
      resolveLineModifiers("Wraps", [{ id: "meal", qty: 1 }, { id: "coke", qty: 1 }, { id: "water", qty: 1 }], catalog).ok
    ).toBe(false);
    const ok = resolveLineModifiers("Wraps", [{ id: "meal", qty: 1 }, { id: "water", qty: 1 }], catalog);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(unitPriceWithModifiers(38, ok.modifiers)).toBe(56);
  });

  it("no add-ons → empty list and unchanged price", () => {
    const r = resolveLineModifiers("Drinks", [], catalog);
    expect(r).toEqual({ ok: true, modifiers: [] });
    expect(unitPriceWithModifiers(4, [])).toBe(4);
  });
});

describe("modifier helpers", () => {
  it("modifierKey is order-independent and ignores qty 0", () => {
    expect(modifierKey([{ id: "b", qty: 1 }, { id: "a", qty: 2 }])).toBe(
      modifierKey([{ id: "a", qty: 2 }, { id: "b", qty: 1 }, { id: "c", qty: 0 }])
    );
    expect(modifierKey([])).toBe("");
    expect(modifierKey(undefined)).toBe("");
    expect(modifierKey([{ id: "a", qty: 1 }])).not.toBe(modifierKey([{ id: "a", qty: 2 }]));
  });

  it("avoids float drift (0.1 + 0.2 style)", () => {
    expect(unitPriceWithModifiers(0.1, [{ price: 0.2, qty: 1 }])).toBe(0.3);
    expect(unitPriceWithModifiers(24.99, [{ price: 5.01, qty: 3 }])).toBe(40.02);
  });

  it("parses snapshots defensively", () => {
    expect(parseModifierSnapshot(null)).toEqual([]);
    expect(parseModifierSnapshot("x")).toEqual([]);
    expect(
      parseModifierSnapshot([{ id: "p", name: "Patty", price: "5", qty: 2 }, { bad: true }, { id: "z", name: "Z", price: 1, qty: 0 }])
    ).toEqual([{ id: "p", code: undefined, name: "Patty", price: 5, qty: 2 }]);
  });

  it("formats lists and filters by category", () => {
    expect(formatModifierList([{ name: "Patty", qty: 2 }, { name: "Meal", qty: 1 }])).toBe("+ Patty x2, + Meal");
    const mods: PosModifier[] = [...catalog.values()].map((r, i) => ({ ...r, sortOrder: i }));
    expect(modifiersForCategory(mods, "Wraps").map((m) => m.code)).toEqual(["MEAL", "MD_COKE", "MD_WATER"]);
  });
});

describe("edit window", () => {
  it("allows 12 hours, then blocks", () => {
    const now = Date.UTC(2026, 11, 13, 12);
    expect(isWithinEditWindow(new Date(now - EDIT_WINDOW_MS), now)).toBe(true);
    expect(isWithinEditWindow(new Date(now - EDIT_WINDOW_MS - 1), now)).toBe(false);
    expect(isWithinEditWindow(new Date(now - 60_000).toISOString(), now)).toBe(true);
  });
});

describe("receipts with add-ons", () => {
  const settings: ShopSettingsDTO = {
    id: "default",
    shopName: "CAFE MIZA",
    shopNameAr: "",
    address: "",
    phone: "",
    trn: "",
    defaultTaxRate: 5,
    currency: "AED",
    paperWidth: "MM_80",
    printMode: "SYSTEM",
  };
  const order: OrderDTO = {
    id: "o1",
    orderNumber: "20261213-0001",
    tokenNumber: 1,
    status: "COMPLETED",
    paymentMethod: "CASH",
    packagingGross: "0",
    packagingBaseExclTax: "0",
    packagingTax: "0",
    extraChargeGross: "0",
    extraChargeBaseExclTax: "0",
    extraChargeTax: "0",
    subtotalExclTax: "62.86",
    totalTax: "3.14",
    grandTotal: "66.00",
    createdAt: "2026-12-13T08:00:00.000Z",
    updatedAt: "2026-12-13T08:00:00.000Z",
    items: [
      {
        id: "i1",
        sku: "BB-01",
        name: "Classic Burg",
        unitPrice: "66.00",
        taxRate: "5",
        taxInclusive: true,
        qty: 1,
        lineBaseExclTax: "62.86",
        lineTax: "3.14",
        lineTotal: "66.00",
        modifiers: [
          { id: "p", name: "Add-on Patty", price: 5, qty: 2 },
          { id: "meal", name: "Make it Meal", price: 18, qty: 1 },
          { id: "coke", name: "Meal Drink: Coca-Cola", price: 0, qty: 1 },
        ],
      },
    ],
  };

  it("customer copy lists each add-on with its price", () => {
    const text = renderCustomerReceipt(order, settings);
    expect(text).toContain("+ Add-on Patty x2 (+10.00)");
    expect(text).toContain("+ Make it Meal (+18.00)");
    expect(text).toContain("+ Meal Drink: Coca-Cola");
    expect(text).not.toContain("Coca-Cola (+");
  });

  it("kitchen ticket lists add-ons without prices", () => {
    const text = renderKot(order, settings, false);
    expect(text).toContain("1x Classic Burg");
    expect(text).toContain("+ Add-on Patty x2");
    expect(text).not.toContain("+10.00");
  });
});
