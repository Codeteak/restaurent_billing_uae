import { describe, expect, it } from "vitest";
import {
  formatModifierList,
  modifierKey,
  missingRequiredGroups,
  modifiersForProduct,
  defaultModifiers,
  needsChoiceOnAdd,
  pickerGroups,
  withDefaults,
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
  productSkus: [],
  required: false,
  maxQty: 1,
  exclusive: false,
  requiresCode: null,
  isActive: true,
  ...r,
});

/** A bill line's item: category + SKU. */
const T = (category: string, sku = "ANY-1") => ({ category, sku });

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
    const r = resolveLineModifiers(T("Beef Burgers"), [{ id: "p", qty: 2 }, { id: "meal", qty: 1 }], catalog);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.modifiers.map((m) => [m.code, m.price, m.qty])).toEqual([
      ["ADD_PATTY", 5, 2],
      ["MEAL", 18, 1],
    ]);
    expect(unitPriceWithModifiers(38, r.modifiers)).toBe(66); // 38 + 2×5 + 18
  });

  it("rejects add-ons for the wrong category, over max, inactive or unknown", () => {
    expect(resolveLineModifiers(T("Drinks"), [{ id: "p", qty: 1 }], catalog).ok).toBe(false);
    expect(resolveLineModifiers(T("Beef Burgers"), [{ id: "p", qty: 4 }], catalog).ok).toBe(false);
    expect(resolveLineModifiers(T("Beef Burgers"), [{ id: "old", qty: 1 }], catalog).ok).toBe(false);
    expect(resolveLineModifiers(T("Beef Burgers"), [{ id: "nope", qty: 1 }], catalog).ok).toBe(false);
  });

  it("merges repeated ids before checking the max", () => {
    const r = resolveLineModifiers(T("Beef Burgers"), [{ id: "p", qty: 2 }, { id: "p", qty: 2 }], catalog);
    expect(r.ok).toBe(false);
  });

  it("meal drink needs the meal and only one drink", () => {
    expect(resolveLineModifiers(T("Wraps"), [{ id: "coke", qty: 1 }], catalog).ok).toBe(false);
    expect(
      resolveLineModifiers(T("Wraps"), [{ id: "meal", qty: 1 }, { id: "coke", qty: 1 }, { id: "water", qty: 1 }], catalog).ok
    ).toBe(false);
    const ok = resolveLineModifiers(T("Wraps"), [{ id: "meal", qty: 1 }, { id: "water", qty: 1 }], catalog);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(unitPriceWithModifiers(38, ok.modifiers)).toBe(56);
  });

  it("no add-ons → empty list and unchanged price", () => {
    const r = resolveLineModifiers(T("Drinks"), [], catalog);
    expect(r).toEqual({ ok: true, modifiers: [] });
    expect(unitPriceWithModifiers(4, [])).toBe(4);
  });
});

describe("item-specific and required choices", () => {
  // Loaded Chips (TR-01): chips + chicken/beef must be chosen; Slider Duo (TR-02) same category, no choices.
  // Make It Meal → its drink becomes required.
  const req = new Map<string, ModifierRule>(
    [
      rule({ id: "dor", code: "CHIPS_DORITOS", name: "Chips: Doritos", groupName: "Chips", exclusive: true, required: true, productSkus: ["TR-01"] }),
      rule({ id: "che", code: "CHIPS_CHEETOS", name: "Chips: Cheetos", groupName: "Chips", exclusive: true, required: true, productSkus: ["TR-01"] }),
      rule({ id: "chk", code: "CHIPS_TOPPING_CHICKEN", name: "With Chicken", groupName: "Chicken or beef", exclusive: true, required: true, productSkus: ["TR-01"] }),
      rule({ id: "bf", code: "CHIPS_TOPPING_BEEF", name: "With Beef", groupName: "Chicken or beef", exclusive: true, required: true, productSkus: ["TR-01"] }),
      rule({ id: "meal", code: "MEAL", name: "Make It Meal", groupName: "Meal", price: 18, productSkus: ["CB-01"] }),
      rule({ id: "md", code: "MD_COKE", name: "Meal Drink: Coca-Cola", groupName: "Meal drink", exclusive: true, required: true, requiresCode: "MEAL", productSkus: ["CB-01"] }),
      rule({ id: "patty", code: "ADD_CHICKEN_PATTY", name: "Add On Chicken Patty", price: 5, maxQty: 3, productSkus: ["CB-01"] }),
    ].map((r) => [r.id, r])
  );
  const chips = T("Trending & Sliders", "TR-01");
  const slider = T("Trending & Sliders", "TR-02");
  const burger = T("Chicken Burgers", "CB-01");
  const pattyItem = T("Chicken Burgers", "CB-A1");

  it("offers item-specific choices only on that item", () => {
    const mods: PosModifier[] = [...req.values()].map((r, i) => ({ ...r, sortOrder: i }));
    expect(modifiersForProduct(mods, slider)).toEqual([]);
    expect(modifiersForProduct(mods, chips).map((m) => m.code)).toEqual([
      "CHIPS_DORITOS", "CHIPS_CHEETOS", "CHIPS_TOPPING_CHICKEN", "CHIPS_TOPPING_BEEF",
    ]);
    // the patty add-on is not offered on the "Add On Chicken Patty" item itself
    expect(modifiersForProduct(mods, pattyItem)).toEqual([]);
    expect(needsChoiceOnAdd(mods, chips)).toBe(true);
    expect(needsChoiceOnAdd(mods, burger)).toBe(false); // the meal drink only once the meal is picked
    expect(needsChoiceOnAdd(mods, slider)).toBe(false);
  });

  it("refuses a line until every required choice is made", () => {
    expect(missingRequiredGroups(chips, [], req.values())).toEqual(["Chips", "Chicken or beef"]);
    const none = resolveLineModifiers(chips, [], req);
    expect(none).toEqual({ ok: false, error: "Choose Chips and Chicken or beef" });
    expect(resolveLineModifiers(chips, [{ id: "dor", qty: 1 }], req)).toEqual({ ok: false, error: "Choose Chicken or beef" });
    expect(resolveLineModifiers(chips, [{ id: "dor", qty: 1 }, { id: "che", qty: 1 }, { id: "chk", qty: 1 }], req).ok).toBe(false);
    const ok = resolveLineModifiers(chips, [{ id: "dor", qty: 1 }, { id: "bf", qty: 1 }], req);
    expect(ok.ok && ok.modifiers.map((m) => m.name)).toEqual(["Chips: Doritos", "With Beef"]);
    // a choice for another item is refused
    expect(resolveLineModifiers(slider, [{ id: "dor", qty: 1 }], req).ok).toBe(false);
  });

  it("meal drink is required only when the meal is on the line", () => {
    expect(resolveLineModifiers(burger, [], req).ok).toBe(true);
    expect(resolveLineModifiers(burger, [{ id: "patty", qty: 2 }], req).ok).toBe(true);
    expect(resolveLineModifiers(burger, [{ id: "meal", qty: 1 }], req)).toEqual({ ok: false, error: "Choose Meal drink" });
    expect(resolveLineModifiers(burger, [{ id: "meal", qty: 1 }, { id: "md", qty: 1 }], req).ok).toBe(true);
  });

  it("a required choice that is switched off is not demanded", () => {
    const off = new Map(req);
    for (const id of ["dor", "che"]) off.set(id, { ...off.get(id)!, isActive: false });
    expect(missingRequiredGroups(chips, [{ id: "chk", qty: 1 }], off.values())).toEqual([]);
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
    expect(modifiersForProduct(mods, T("Wraps")).map((m) => m.code)).toEqual(["MEAL", "MD_COKE", "MD_WATER"]);
  });
});

describe("edit window", () => {
  it("allows 24 hours, then blocks", () => {
    expect(EDIT_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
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
    expect(text).toContain("Classic Burg 38.00"); // dish price before add-ons
    expect(text).toContain("+ Add-on Patty x2 +10.00");
    expect(text).toContain("+ Make it Meal +18.00");
    expect(text).toContain("+ Meal Drink: Coca-Cola");
    expect(text).not.toContain("Coca-Cola +");
    expect(text).toContain("1 x 66.00"); // 38 + 10 + 18
  });

  it("kitchen ticket lists add-ons without prices", () => {
    const text = renderKot(order, settings, false);
    expect(text).toContain("1x Classic Burg");
    expect(text).toContain("+ Add-on Patty x2");
    expect(text).not.toContain("+10.00");
  });
});

describe("default choices and the popup", () => {
  const mk = (r: Partial<PosModifier> & Pick<PosModifier, "id" | "groupName">): PosModifier => ({
    code: r.id.toUpperCase(), name: r.id, price: 0, categories: [], productSkus: [], required: false, maxQty: 1,
    exclusive: true, requiresCode: null, requiresGroup: null, sortOrder: 0, isActive: true, ...r,
  });
  const chips = (askPopup: boolean, dflt = true) => [
    mk({ id: "oman", groupName: "Chips", required: true, askPopup, isDefault: dflt, sortOrder: 1 }),
    mk({ id: "doritos", groupName: "Chips", required: true, askPopup, sortOrder: 2 }),
    mk({ id: "chicken", groupName: "Meat", required: true, askPopup, isDefault: dflt, sortOrder: 3 }),
    mk({ id: "beef", groupName: "Meat", required: true, askPopup, sortOrder: 4 }),
  ];
  const meals = (extra: Partial<PosModifier> = {}) => [
    mk({ id: "meal10", groupName: "Meal", price: 10, askPopup: true, sortOrder: 1, ...extra }),
    mk({ id: "meal18", groupName: "Meal", price: 18, askPopup: true, productSkus: ["WR-01"], sortOrder: 2 }),
    mk({ id: "coke", groupName: "Drink", required: true, askPopup: true, requiresGroup: "Meal", sortOrder: 3 }),
    mk({ id: "water", groupName: "Drink", required: true, askPopup: true, requiresGroup: "Meal", sortOrder: 4 }),
  ];
  const item = { category: "X", sku: "TR-01" };
  const ids = (m: { id: string }[]) => m.map((x) => x.id);

  it("defaults are chosen; the popup setting decides whether staff are asked", () => {
    expect(ids(defaultModifiers(chips(true), item))).toEqual(["oman", "chicken"]);
    expect(needsChoiceOnAdd(chips(true), item)).toBe(true);
    expect(needsChoiceOnAdd(chips(false), item)).toBe(false);
  });
  it("a must-choose group without a default always asks", () => {
    expect(needsChoiceOnAdd(chips(false, false), item)).toBe(true);
  });
  it("changing a default keeps the change", () => {
    const o = chips(true);
    expect(withDefaults(o, { doritos: 1, chicken: 1 }, { oman: 1, chicken: 1 })).toEqual({ doritos: 1, chicken: 1 });
    expect(withDefaults(o, { chicken: 1 }, { oman: 1, chicken: 1 })).toEqual({ chicken: 1 }); // taken off, stays off
  });
  it("any meal asks for the drink, no meal does not", () => {
    const cat = new Map(meals().map((m) => [m.id, m]));
    const wrap = { category: "W", sku: "WR-01" };
    expect(resolveLineModifiers(wrap, [], cat)).toMatchObject({ ok: true });
    for (const id of ["meal10", "meal18"]) {
      expect(resolveLineModifiers(wrap, [{ id, qty: 1 }], cat)).toEqual({ ok: false, error: "Choose Drink" });
      expect(resolveLineModifiers(wrap, [{ id, qty: 1 }, { id: "water", qty: 1 }], cat)).toMatchObject({ ok: true });
    }
    expect(resolveLineModifiers(wrap, [{ id: "water", qty: 1 }], cat)).toEqual({ ok: false, error: "water needs Meal" });
    expect(resolveLineModifiers(wrap, [{ id: "meal10", qty: 1 }, { id: "meal18", qty: 1 }, { id: "coke", qty: 1 }], cat)).toEqual({ ok: false, error: "Pick only one Meal" });
  });
  it("a default drink comes with the meal only once the meal is chosen", () => {
    const o = meals().map((m) => (m.id === "coke" ? { ...m, isDefault: true } : m));
    expect(withDefaults(o, {})).toEqual({});
    expect(withDefaults(o, { meal10: 1 }, {})).toEqual({ meal10: 1, coke: 1 });
  });
  it("asks the meal before its drink, extras last, even when the meal has the highest order number", () => {
    const o = [mk({ id: "patty", groupName: "Add-ons", exclusive: false }), ...meals().filter((m) => m.groupName === "Drink"), ...meals()
      .filter((m) => m.groupName === "Meal")].map((m, i) => ({ ...m, sortOrder: i }));
    expect(pickerGroups(o).map(([g]) => g)).toEqual(["Meal", "Drink", "Add-ons"]);
  });
  it("two defaults in a pick-one group never both go on", () => {
    const o = chips(true).map((m) => ({ ...m, isDefault: true }));
    expect(ids(defaultModifiers(o, item))).toEqual(["oman", "chicken"]);
  });
});
