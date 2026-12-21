/**
 * Cafe Miza menu (from "Cafe Miza - Text Menu.pdf", updated menu). Prices are AED,
 * VAT-inclusive (5%). Used by prisma/seed.ts (local) and scripts/load-cafe-miza-menu.ts
 * (production).
 */

export type MenuProduct = {
  sku: string;
  name: string;
  category: string;
  price: number;
  description?: string;
};

export type MenuModifier = {
  code: string;
  name: string;
  groupName: string;
  price: number;
  /** Whole categories (prefer productSkus: exact dishes, never the add-on items themselves). */
  categories: string[];
  /** Exact items (SKU) this choice is offered on. */
  productSkus?: string[];
  /** The cashier must pick one of the group before the item goes on the bill. */
  required?: boolean;
  maxQty: number;
  exclusive?: boolean;
  requiresCode?: string;
  /** Offered once any add-on of this group is chosen (wins over requiresCode). */
  requiresGroup?: string;
  /** Already chosen when the item is tapped. */
  isDefault?: boolean;
  sortOrder: number;
};

export const CAT = {
  chicken: "Chicken Burgers",
  beef: "Beef Burgers",
  wraps: "Wraps",
  tenders: "Tenders",
  fries: "Fries",
  sliders: "Trending & Sliders",
  dips: "Dips",
  drinks: "Drinks",
} as const;

const TENDER_NOTE = "Classic or Spicy, served with dip and honey";

export const CAFE_MIZA_PRODUCTS: MenuProduct[] = [
  // CHICKEN BURGERS — "ADD ON PATTY 5 AED | WITH CHEESE 6 AED"
  { sku: "CB-01", name: "Nashville Burg", category: CAT.chicken, price: 38, description: "Nashville hot chicken, Miza sauce, coleslaw, cheese, pickle" },
  { sku: "CB-02", name: "Miza Burg", category: CAT.chicken, price: 38, description: "Lettuce, Miza sauce, cheese, pickle" },
  { sku: "CB-03", name: "Grilled Chicken Burger", category: CAT.chicken, price: 24, description: "Grilled patty, lettuce, Miza sauce" },
  // Patty add-ons as items too (e.g. sold on their own); on a burger line use the Add-ons button
  { sku: "CB-A1", name: "Add On Chicken Patty", category: CAT.chicken, price: 5 },
  { sku: "CB-A2", name: "Add On Chicken Patty with Cheese", category: CAT.chicken, price: 6 },

  // WRAPS — "MAKE IT MEAL · Add fries + drink · 18 AED"
  { sku: "WR-01", name: "Nashville Wrap", category: CAT.wraps, price: 38 },
  { sku: "WR-02", name: "Miza Wrap", category: CAT.wraps, price: 38 },
  { sku: "WR-M1", name: "Make It Meal (Fries + Drink)", category: CAT.wraps, price: 18, description: "Add fries + drink" },

  // BEEF BURGERS — "ADD ON PATTY 5 AED | WITH CHEESE 6 AED"
  { sku: "BB-01", name: "Smash Burg", category: CAT.beef, price: 39, description: "Beef patty, caramelised onion, signature sauce, cheese" },
  { sku: "BB-02", name: "California Burg", category: CAT.beef, price: 39 },
  { sku: "BB-03", name: "Grilled Beef Burger", category: CAT.beef, price: 26, description: "Grilled patty, signature sauce, cheese" },
  { sku: "BB-A1", name: "Add On Beef Patty", category: CAT.beef, price: 5 },
  { sku: "BB-A2", name: "Add On Beef Patty with Cheese", category: CAT.beef, price: 6 },

  // TENDERS WITH DIP & HONEY — 2 / 4 / 6 strips, Classic or Spicy (one item per size + flavour for reports)
  { sku: "TD-C2", name: "Classic Tender (2 Strips)", category: CAT.tenders, price: 24, description: TENDER_NOTE },
  { sku: "TD-C4", name: "Classic Tender (4 Strips)", category: CAT.tenders, price: 38, description: TENDER_NOTE },
  { sku: "TD-C6", name: "Classic Tender (6 Strips)", category: CAT.tenders, price: 48, description: TENDER_NOTE },
  { sku: "TD-S2", name: "Spicy Tender (2 Strips)", category: CAT.tenders, price: 24, description: TENDER_NOTE },
  { sku: "TD-S4", name: "Spicy Tender (4 Strips)", category: CAT.tenders, price: 38, description: TENDER_NOTE },
  { sku: "TD-S6", name: "Spicy Tender (6 Strips)", category: CAT.tenders, price: 48, description: TENDER_NOTE },

  // FRIES
  { sku: "FR-01", name: "Loaded Fries", category: CAT.fries, price: 32, description: "Special sauces, ziggy fries, chicken tenders" },
  { sku: "FR-02", name: "Classic Fries", category: CAT.fries, price: 16, description: "Ziggy fries" },
  { sku: "FR-03", name: "Peri Peri Fries", category: CAT.fries, price: 17, description: "Ziggy fries with peri peri seasoning" },
  { sku: "FR-04", name: "Cheesy Fries", category: CAT.fries, price: 22, description: "Ziggy fries with cheese sauce" },

  // TRENDING & SLIDERS — Loaded Chips 50 AED (confirmed by the shop; not printed on the menu)
  { sku: "TR-01", name: "Loaded Chips (BYOC)", category: CAT.sliders, price: 50, description: "Choice of chips (Oman Chips, Doritos, Cheetos) with chicken or beef, salads and special sauce" },
  { sku: "TR-02", name: "Slider Duo", category: CAT.sliders, price: 40, description: "2 beef sliders" },

  // OUR DIPS — EACH DIP 5 AED
  { sku: "DP-01", name: "Miza Dip", category: CAT.dips, price: 5 },
  { sku: "DP-02", name: "Signature Dip", category: CAT.dips, price: 5 },
  { sku: "DP-03", name: "Cheese Dip", category: CAT.dips, price: 5 },
  { sku: "DP-04", name: "Honey Dip", category: CAT.dips, price: 5 },
  { sku: "DP-05", name: "Ketchup Dip", category: CAT.dips, price: 5 },

  // DRINKS — 5 AED each (confirmed by the shop; not printed on the menu)
  { sku: "DR-01", name: "Coca-Cola", category: CAT.drinks, price: 5 },
  { sku: "DR-02", name: "Coca-Cola Zero", category: CAT.drinks, price: 5 },
  { sku: "DR-03", name: "Sprite", category: CAT.drinks, price: 5 },
  { sku: "DR-04", name: "Fanta", category: CAT.drinks, price: 5 },
  { sku: "DR-05", name: "Mountain Dew", category: CAT.drinks, price: 5 },
  { sku: "DR-06", name: "Water", category: CAT.drinks, price: 5 },
];

// Exact dishes — so a patty add-on is never offered on the patty item itself
const CHICKEN_BURGERS = ["CB-01", "CB-02", "CB-03"];
const BEEF_BURGERS = ["BB-01", "BB-02", "BB-03"];
const WRAPS = ["WR-01", "WR-02"];
const MEAL_DISHES = [...CHICKEN_BURGERS, ...BEEF_BURGERS, ...WRAPS];
const TENDERS = ["TD-C2", "TD-C4", "TD-C6", "TD-S2", "TD-S4", "TD-S6"];
const DRINKS = ["Coca-Cola", "Coca-Cola Zero", "Sprite", "Fanta", "Mountain Dew", "Water"];
const codeOf = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, "_");

/** A required pick-one group (included in the price). */
const choiceGroup = (
  prefix: string,
  groupName: string,
  label: (o: string) => string,
  options: string[],
  productSkus: string[],
  sortFrom: number,
  extra: Partial<MenuModifier> = {}
): MenuModifier[] =>
  options.map((o, i) => ({
    code: `${prefix}_${codeOf(o)}`,
    name: label(o),
    groupName,
    price: 0,
    categories: [],
    productSkus,
    required: true,
    exclusive: true,
    maxQty: 1,
    sortOrder: sortFrom + i,
    ...extra,
  }));

export const CAFE_MIZA_MODIFIERS: MenuModifier[] = [
  // Burgers: "ADD ON PATTY 5 AED | WITH CHEESE 6 AED" — chicken patty on chicken burgers,
  // beef patty on beef burgers, so the kitchen ticket says which patty
  { code: "ADD_CHICKEN_PATTY", name: "Add On Chicken Patty", groupName: "Add-ons", price: 5, categories: [], productSkus: CHICKEN_BURGERS, maxQty: 3, sortOrder: 10 },
  { code: "ADD_CHICKEN_PATTY_CHEESE", name: "Add On Chicken Patty with Cheese", groupName: "Add-ons", price: 6, categories: [], productSkus: CHICKEN_BURGERS, maxQty: 3, sortOrder: 20 },
  { code: "ADD_BEEF_PATTY", name: "Add On Beef Patty", groupName: "Add-ons", price: 5, categories: [], productSkus: BEEF_BURGERS, maxQty: 3, sortOrder: 11 },
  { code: "ADD_BEEF_PATTY_CHEESE", name: "Add On Beef Patty with Cheese", groupName: "Add-ons", price: 6, categories: [], productSkus: BEEF_BURGERS, maxQty: 3, sortOrder: 21 },

  // "MAKE IT MEAL · Add fries + drink · 18 AED" on a burger or wrap; the drink must be chosen
  { code: "MEAL", name: "Make It Meal (Fries + Drink)", groupName: "Meal", price: 18, categories: [], productSkus: MEAL_DISHES, maxQty: 1, sortOrder: 30 },
  ...choiceGroup("MEAL_DRINK", "Meal drink", (d) => `Meal Drink: ${d}`, DRINKS, MEAL_DISHES, 40, { requiresCode: "MEAL", requiresGroup: "Meal" }),
  // The "Make It Meal" item sold on its own also needs its drink
  ...choiceGroup("MEAL_ITEM_DRINK", "Meal drink", (d) => `Meal Drink: ${d}`, DRINKS, ["WR-M1"], 50),

  // "TENDERS WITH DIP & HONEY" — honey always comes; which dip?
  ...choiceGroup("TENDER_DIP", "Dip (included)", (d) => `Dip: ${d}`, ["Miza", "Signature", "Cheese", "Ketchup"], TENDERS, 60),

  // "LOADED CHIPS (BYOC) — choice of chips (Oman Chips, Doritos, Cheetos) with chicken or beef"
  ...choiceGroup("CHIPS", "Chips", (c) => `Chips: ${c}`, ["Oman Chips", "Doritos", "Cheetos"], ["TR-01"], 70),
  ...choiceGroup("CHIPS_TOPPING", "Chicken or beef", (t) => `With ${t}`, ["Chicken", "Beef"], ["TR-01"], 80),
].map((m) => (["CHIPS_OMAN_CHIPS", "CHIPS_TOPPING_CHICKEN"].includes(m.code) ? { ...m, isDefault: true } : m));
