/**
 * Cafe Miza menu (from "Cafe Miza.pdf", 2 pages). Prices are AED, VAT-inclusive (5%).
 * Used by prisma/seed.ts (local) and scripts/load-cafe-miza-menu.ts (production).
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
  categories: string[];
  maxQty: number;
  exclusive?: boolean;
  requiresCode?: string;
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

export const CAFE_MIZA_PRODUCTS: MenuProduct[] = [
  { sku: "CB-01", name: "Nashville Burg", category: CAT.chicken, price: 38 },
  { sku: "CB-02", name: "Miza Burg", category: CAT.chicken, price: 38 },
  { sku: "CB-03", name: "Grilled Chicken Burger", category: CAT.chicken, price: 24 },
  // Menu header: "ADD ON PATTY 5 AED | WITH CHEESE 6 AED" (also offered as add-ons on the burger line)
  { sku: "CB-A1", name: "Add On Chicken Patty", category: CAT.chicken, price: 5 },
  { sku: "CB-A2", name: "Add On Chicken Patty with Cheese", category: CAT.chicken, price: 6 },

  { sku: "WR-01", name: "Nashville Wrap", category: CAT.wraps, price: 38 },
  { sku: "WR-02", name: "Miza Wrap", category: CAT.wraps, price: 38 },
  // "MAKE IT MEAL — Add fries + drink 18 AED"
  { sku: "WR-M1", name: "Make It Meal (Fries + Drink)", category: CAT.wraps, price: 18, description: "Add fries + drink" },

  { sku: "BB-01", name: "Classic Burg", category: CAT.beef, price: 38 },
  { sku: "BB-02", name: "California Burg", category: CAT.beef, price: 36 },
  { sku: "BB-03", name: "Grilled Beef Burger", category: CAT.beef, price: 26 },
  // Menu header: "ADD ON PATTY 5 AED | WITH CHEESE 6 AED"
  { sku: "BB-A1", name: "Add On Beef Patty", category: CAT.beef, price: 5 },
  { sku: "BB-A2", name: "Add On Beef Patty with Cheese", category: CAT.beef, price: 6 },

  // Tenders come in 2 / 4 / 6 strips — one item per size keeps reports per size
  { sku: "TD-C2", name: "Classic Tender (2 Strips)", category: CAT.tenders, price: 24, description: "With dip and honey" },
  { sku: "TD-C4", name: "Classic Tender (4 Strips)", category: CAT.tenders, price: 38, description: "With dip and honey" },
  { sku: "TD-C6", name: "Classic Tender (6 Strips)", category: CAT.tenders, price: 48, description: "With dip and honey" },
  { sku: "TD-S2", name: "Spicy Tender (2 Strips)", category: CAT.tenders, price: 24, description: "With dip and honey" },
  { sku: "TD-S4", name: "Spicy Tender (4 Strips)", category: CAT.tenders, price: 38, description: "With dip and honey" },
  { sku: "TD-S6", name: "Spicy Tender (6 Strips)", category: CAT.tenders, price: 48, description: "With dip and honey" },

  { sku: "FR-01", name: "Loaded Fries", category: CAT.fries, price: 38 },
  { sku: "FR-02", name: "Salty Fries", category: CAT.fries, price: 30 },
  { sku: "FR-03", name: "Spicy Fries", category: CAT.fries, price: 32 },

  { sku: "TR-01", name: "Loaded Chips (BYOC)", category: CAT.sliders, price: 28 },
  { sku: "TR-02", name: "Slider Duo", category: CAT.sliders, price: 40, description: "2 beef sliders" },

  { sku: "DP-01", name: "Miza Dip", category: CAT.dips, price: 5 },
  { sku: "DP-02", name: "Signature Dip", category: CAT.dips, price: 5 },
  { sku: "DP-03", name: "Cheese Dip", category: CAT.dips, price: 5 },
  { sku: "DP-04", name: "Honey Dip", category: CAT.dips, price: 5 },
  { sku: "DP-05", name: "Ketchup Dip", category: CAT.dips, price: 5 },

  { sku: "DR-01", name: "Coca-Cola", category: CAT.drinks, price: 4 },
  { sku: "DR-02", name: "Coca-Cola Zero", category: CAT.drinks, price: 4 },
  { sku: "DR-03", name: "Sprite", category: CAT.drinks, price: 4 },
  { sku: "DR-04", name: "Fanta", category: CAT.drinks, price: 4 },
  { sku: "DR-05", name: "Mountain Dew", category: CAT.drinks, price: 4 },
  { sku: "DR-06", name: "Water", category: CAT.drinks, price: 3 },
];

const MEAL_ITEMS = [CAT.chicken, CAT.beef, CAT.wraps];
const MEAL_DRINKS = ["Coca-Cola", "Coca-Cola Zero", "Sprite", "Fanta", "Mountain Dew", "Water"];

export const CAFE_MIZA_MODIFIERS: MenuModifier[] = [
  // Burger sections: "ADD ON PATTY 5 AED | WITH CHEESE 6 AED" — chicken patty on chicken
  // burgers, beef patty on beef burgers, so the kitchen ticket says which patty
  { code: "ADD_CHICKEN_PATTY", name: "Add On Chicken Patty", groupName: "Add-ons", price: 5, categories: [CAT.chicken], maxQty: 3, sortOrder: 10 },
  { code: "ADD_CHICKEN_PATTY_CHEESE", name: "Add On Chicken Patty with Cheese", groupName: "Add-ons", price: 6, categories: [CAT.chicken], maxQty: 3, sortOrder: 20 },
  { code: "ADD_BEEF_PATTY", name: "Add On Beef Patty", groupName: "Add-ons", price: 5, categories: [CAT.beef], maxQty: 3, sortOrder: 11 },
  { code: "ADD_BEEF_PATTY_CHEESE", name: "Add On Beef Patty with Cheese", groupName: "Add-ons", price: 6, categories: [CAT.beef], maxQty: 3, sortOrder: 21 },
  // "MAKE IT MEAL — Add fries + drink 18 AED"
  { code: "MEAL", name: "Make It Meal (Fries + Drink)", groupName: "Meal", price: 18, categories: MEAL_ITEMS, maxQty: 1, sortOrder: 30 },
  // Which drink comes with the meal — tells the counter/kitchen, no extra charge
  ...MEAL_DRINKS.map((d, i) => ({
    code: `MEAL_DRINK_${d.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`,
    name: `Meal Drink: ${d}`,
    groupName: "Meal drink",
    price: 0,
    categories: MEAL_ITEMS,
    maxQty: 1,
    exclusive: true,
    requiresCode: "MEAL",
    sortOrder: 40 + i,
  })),
];
