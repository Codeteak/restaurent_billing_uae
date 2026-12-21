import { z } from "zod";
import { sanitizePhone, sanitizeText } from "./sanitize";
import { roundAed } from "./tax/vat";

export const CUSTOMER_HELPER =
  "Enter either Customer Name or Phone Number to proceed.";

export const CART_HELPER = "Add at least one product to the bill.";

export const PHONE_HELPER =
  "Enter a valid mobile (UAE, India, or +country code for other countries).";

/** Digits only, strip leading 00 international prefix. */
export function phoneDigitsOnly(value: string): string {
  let digits = (value || "").replace(/\D/g, "");
  while (digits.startsWith("00")) digits = digits.slice(2);
  return digits;
}

/** National mobile digits after stripping UAE country / trunk prefixes. */
export function uaeNationalDigits(value: string): string {
  let digits = phoneDigitsOnly(value);
  if (digits.startsWith("971")) digits = digits.slice(3);
  if (digits.startsWith("0")) digits = digits.slice(1);
  if (digits.startsWith("971")) digits = digits.slice(3);
  if (digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}

/** Normalize UAE mobiles: +9715xxxxxxxx, 05xxxxxxxx, 5xxxxxxxx → +9715xxxxxxxx */
export function normalizeUaePhone(value: string): string {
  const digits = uaeNationalDigits(value);
  return digits ? `+971${digits}` : "";
}

/**
 * Common country calling codes for UAE locals + large expat communities.
 * Sorted longest-first so e.g. 880 / 977 / 234 beat shorter prefixes.
 */
const EXPAT_COUNTRY_CODES = [
  "880", // Bangladesh
  "977", // Nepal
  "249", // Sudan
  "251", // Ethiopia
  "254", // Kenya
  "234", // Nigeria
  "233", // Ghana
  "256", // Uganda
  "255", // Tanzania
  "971", // UAE
  "966", // Saudi Arabia
  "968", // Oman
  "974", // Qatar
  "973", // Bahrain
  "965", // Kuwait
  "962", // Jordan
  "961", // Lebanon
  "963", // Syria
  "967", // Yemen
  "970", // Palestine
  "91", // India
  "92", // Pakistan
  "94", // Sri Lanka
  "95", // Myanmar
  "63", // Philippines
  "62", // Indonesia
  "60", // Malaysia
  "86", // China
  "81", // Japan
  "82", // South Korea
  "44", // UK
  "33", // France
  "49", // Germany
  "39", // Italy
  "34", // Spain
  "90", // Turkey
  "61", // Australia
  "27", // South Africa
  "20", // Egypt
  "7", // Russia / Kazakhstan
  "1", // USA / Canada
] as const;

type PhoneRule = {
  code: string;
  /** Min/max length of national number (after country code). */
  min: number;
  max: number;
  /** Optional national first-digit check (after country code). */
  nationalStart?: RegExp;
};

const RULES: PhoneRule[] = [
  { code: "971", min: 9, max: 9, nationalStart: /^5/ }, // UAE mobile
  { code: "91", min: 10, max: 10, nationalStart: /^[6-9]/ }, // India mobile
  { code: "92", min: 10, max: 10, nationalStart: /^3/ }, // Pakistan mobile
  { code: "880", min: 10, max: 10, nationalStart: /^1/ }, // Bangladesh mobile
  { code: "94", min: 9, max: 9, nationalStart: /^7/ }, // Sri Lanka mobile
  { code: "977", min: 10, max: 10, nationalStart: /^9/ }, // Nepal mobile
  { code: "63", min: 10, max: 10, nationalStart: /^9/ }, // Philippines mobile
  { code: "62", min: 9, max: 12, nationalStart: /^8/ }, // Indonesia mobile
  { code: "966", min: 9, max: 9, nationalStart: /^5/ }, // KSA mobile
  { code: "968", min: 8, max: 8 }, // Oman
  { code: "974", min: 8, max: 8 }, // Qatar
  { code: "973", min: 8, max: 8 }, // Bahrain
  { code: "965", min: 8, max: 8 }, // Kuwait
  { code: "20", min: 10, max: 10, nationalStart: /^1/ }, // Egypt mobile
  { code: "962", min: 9, max: 9, nationalStart: /^7/ }, // Jordan mobile
  { code: "961", min: 7, max: 8 }, // Lebanon
  { code: "44", min: 10, max: 10 }, // UK
  { code: "1", min: 10, max: 10 }, // NANP
  { code: "86", min: 11, max: 11, nationalStart: /^1/ }, // China mobile
  { code: "7", min: 10, max: 10 }, // Russia
];

function matchCountryCode(digits: string): { code: string; national: string } | null {
  for (const code of EXPAT_COUNTRY_CODES) {
    if (digits.startsWith(code)) {
      return { code, national: digits.slice(code.length) };
    }
  }
  return null;
}

function ruleFor(code: string): PhoneRule | undefined {
  return RULES.find((r) => r.code === code);
}

/**
 * Normalize customer phone to E.164-ish (+country...).
 * Local heuristics (no +):
 * - 05xxxxxxxx / 5xxxxxxxx → UAE (+971)
 * - 10-digit Indian mobile (6–9…) → +91
 * - Otherwise require + / 00 country code for known UAE-community countries
 */
export function normalizeCustomerPhone(value: string): string {
  const raw = (value || "").trim();
  if (!raw) return "";

  const digits = phoneDigitsOnly(raw);
  if (!digits) return "";

  // Explicit international already in digits (00 stripped)
  const hasPlusOr00 = raw.includes("+") || /^\s*00/.test(raw);

  // Local UAE: 05xxxxxxxx or 5xxxxxxxx (9 digits starting with 5)
  if (!hasPlusOr00) {
    // Strip trunk 0 for local UAE / India patterns
    const local = digits.startsWith("0") ? digits.slice(1) : digits;

    // UAE local mobile: 5XXXXXXXX (9 digits)
    if (/^5\d{8}$/.test(local)) {
      return `+971${local}`;
    }

    // India local mobile: 10 digits starting 6–9
    if (/^[6-9]\d{9}$/.test(local)) {
      return `+91${local}`;
    }

    // If user typed full country code without + (e.g. 971501234567, 9198…)
    const matched = matchCountryCode(digits);
    if (matched) {
      return `+${matched.code}${matched.national}`;
    }

    // Still try after stripping a single trunk 0 from country-coded input (0971…)
    if (digits.startsWith("0")) {
      const without0 = digits.slice(1);
      const m2 = matchCountryCode(without0);
      if (m2) return `+${m2.code}${m2.national}`;
    }

    return "";
  }

  // International form
  const matched = matchCountryCode(digits);
  if (!matched) return "";
  // Drop trunk 0 after country code if present (e.g. +971 05…)
  let national = matched.national;
  if (national.startsWith("0")) national = national.slice(1);
  return `+${matched.code}${national}`;
}

export function isValidCustomerPhone(value: string): boolean {
  const normalized = normalizeCustomerPhone(value);
  if (!normalized.startsWith("+")) return false;
  const digits = normalized.slice(1);
  const matched = matchCountryCode(digits);
  if (!matched) return false;

  const rule = ruleFor(matched.code);
  if (rule) {
    if (matched.national.length < rule.min || matched.national.length > rule.max) return false;
    if (rule.nationalStart && !rule.nationalStart.test(matched.national)) return false;
    return true;
  }

  // Known community country without a tight rule: accept 7–12 national digits
  return matched.national.length >= 7 && matched.national.length <= 12;
}

/** UAE-only check (uses multi-country normalizer). */
export function isValidUaeMobile(value: string): boolean {
  return /^\+9715\d{8}$/.test(normalizeCustomerPhone(value));
}

/**
 * Phone still being typed. With a valid name we omit incomplete phone rather than blocking Create.
 */
export function isIncompletePhoneDraft(value: string): boolean {
  const digits = phoneDigitsOnly(value);
  if (!digits) return false;
  if (isValidCustomerPhone(value)) return false;
  // Short drafts (typing) — fewer than a full local mobile
  return digits.length > 0 && digits.length < 10;
}

/** Alias kept for older imports. */
export function isIncompleteUaeMobileDraft(value: string): boolean {
  return isIncompletePhoneDraft(value);
}

export type CustomerCheckoutResult = {
  valid: boolean;
  name?: string;
  phone?: string;
  message?: string;
  /** Soft hint when checkout is allowed but phone was omitted as incomplete. */
  hint?: string;
};

export function validateCustomerCheckout(customer: {
  name?: string;
  phone?: string;
}): CustomerCheckoutResult {
  const name = sanitizeText(customer.name ?? "", 120);
  const phoneRaw = sanitizePhone(customer.phone ?? "");

  if (!name && !phoneRaw) {
    return { valid: false, message: CUSTOMER_HELPER };
  }

  if (phoneRaw) {
    if (isValidCustomerPhone(phoneRaw)) {
      return {
        valid: true,
        // Phone-only checkout → default display name for receipts/orders
        name: name || "Customer",
        phone: normalizeCustomerPhone(phoneRaw),
      };
    }

    // Name present + incomplete phone while typing → allow, omit phone
    if (name && isIncompletePhoneDraft(phoneRaw)) {
      return {
        valid: true,
        name,
        phone: undefined,
        hint: "Phone looks incomplete — it will be omitted until it is a valid mobile number.",
      };
    }

    return {
      valid: false,
      name: name || undefined,
      phone: phoneRaw,
      message: PHONE_HELPER,
    };
  }

  return {
    valid: true,
    name: name || undefined,
    phone: undefined,
  };
}

/** Why Create Bill is disabled (empty cart, customer fields, or phone format). */
export function getCheckoutBlockReason(input: {
  lineCount: number;
  name?: string;
  phone?: string;
}): string | null {
  if (input.lineCount <= 0) return CART_HELPER;
  const customer = validateCustomerCheckout({
    name: input.name,
    phone: input.phone,
  });
  if (!customer.valid) return customer.message || CUSTOMER_HELPER;
  return null;
}

export const loginSchema = z.object({
  email: z.string().email().max(120),
  password: z.string().min(8).max(128),
});

export const reportRangeSchema = z.object({
  preset: z.enum(["today", "yesterday", "last7", "month", "custom"]),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

/** Allow only same-origin relative paths (block open redirects). */
export function safeInternalPath(raw: string | null | undefined, fallback = "/pos"): string {
  if (!raw) return fallback;
  const path = raw.trim();
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes(":")) {
    return fallback;
  }
  if (!/^\/[a-zA-Z0-9/_.-]*$/.test(path)) return fallback;
  return path;
}

export const pinSwitchSchema = z.object({
  pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits"),
});

export const productInputSchema = z.object({
  sku: z.string().min(1).max(64),
  name: z.string().min(1).max(160),
  nameAlt: z.string().max(160).optional().nullable(),
  category: z.string().trim().min(1, "Enter a category").max(80),
  /** Rounded to whole fils here so DB value, form preview and billing agree (e.g. CSV 1.005 → 1.01). */
  price: z.coerce
    .number()
    .transform(roundAed)
    .pipe(z.number().positive("Price must be at least AED 0.01").max(999999.99)),
  /** Omit to inherit shop `defaultTaxRate` (single + bulk). */
  taxRate: z.preprocess(
    (v) => (v === "" || v === null || v === undefined ? undefined : v),
    z.coerce.number().min(0).max(100).optional()
  ),
  taxInclusive: z.boolean().default(true),
  isActive: z.boolean().default(true),
  description: z.string().max(500).optional().nullable(),
});

export const cartLineSchema = z.object({
  productId: z.string().min(1),
  sku: z.string().min(1),
  name: z.string().min(1),
  nameAlt: z.string().optional().nullable(),
  unitPrice: z.number().nonnegative(),
  taxRate: z.number().min(0).max(100),
  taxInclusive: z.boolean(),
  qty: z.number().int().positive().max(999),
  /** Chosen add-ons — server re-prices them from the Modifier catalog. */
  modifiers: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        qty: z.number().int().positive().max(20),
      })
    )
    .max(20)
    .optional()
    .default([]),
});

const optionalChargeAed = z.coerce.number().min(0).max(500).default(0).transform(roundAed);
/** Bill paid part cash, part card: the cash part. null / missing = one payment type. */
const cashPart = z.number().finite().max(1_000_000).transform(roundAed).nullable().optional();
const optionalChargeLabel = z.string().max(60).optional().nullable();
export const MAX_CART_LINES = 300;
/** AED 1,000,000 per bill — keeps every order and day inside the DB column limits. */
export const MAX_BILL_FILS = 100_000_000;
const cartItems = z
  .array(cartLineSchema)
  .min(1)
  .max(MAX_CART_LINES, `A bill can have at most ${MAX_CART_LINES} lines — split the order`);

/**
 * Bill discount (admin or cashier). PERCENT: 0–100 with
 * up to 2 decimals; AMOUNT: AED off the items. null / missing = no discount.
 */
export const billDiscountSchema = z
  .object({
    type: z.enum(["PERCENT", "AMOUNT"]),
    value: z.coerce.number().finite().min(0, "Discount cannot be negative"),
  })
  .superRefine((d, ctx) => {
    if (d.type === "PERCENT" && d.value > 100) {
      ctx.addIssue({ code: "custom", message: "Discount cannot be more than 100%", path: ["value"] });
    }
    if (d.type === "AMOUNT" && d.value > 1_000_000) {
      ctx.addIssue({ code: "custom", message: "Discount amount is too large", path: ["value"] });
    }
  })
  .nullable()
  .optional();

export const createOrderSchema = z.object({
  /** One id per checkout attempt — a retry returns the already-saved bill. */
  clientRequestId: z.string().min(8).max(64).optional().nullable(),
  customerName: z.string().max(120).optional().nullable(),
  customerPhone: z.string().max(22).optional().nullable(),
  kitchenNotes: z.string().max(500).optional().nullable(),
  /** No default: staff must say how the customer paid. */
  paymentMethod: z.enum(["CARD", "CASH"], { message: "Choose how the customer paid" }),
  cashPaid: cashPart,
  packagingChargeAed: optionalChargeAed,
  extraChargeAed: optionalChargeAed,
  extraChargeLabel: optionalChargeLabel,
  discount: billDiscountSchema,
  items: cartItems,
});

/**
 * Bill from before the open session, its money changes: is it moving NOW, or is the
 * session's cash / card total already right (NO_CHANGE)?
 */
const drawerAnswer = z.enum(["NOW", "NO_CHANGE"]).optional();

export const editOrderSchema = z.object({
  orderId: z.string().min(1),
  drawer: drawerAnswer,
  customerName: z.string().max(120).optional().nullable(),
  customerPhone: z.string().max(22).optional().nullable(),
  kitchenNotes: z.string().max(500).optional().nullable(),
  paymentMethod: z.enum(["CARD", "CASH"]),
  cashPaid: cashPart,
  packagingChargeAed: optionalChargeAed,
  extraChargeAed: optionalChargeAed,
  extraChargeLabel: optionalChargeLabel,
  discount: billDiscountSchema,
  items: cartItems,
});

export const returnItemSchema = z.object({
  orderItemId: z.string().min(1),
  qty: z.number().int().positive(),
});

export const processReturnSchema = z.object({
  orderId: z.string().min(1),
  /** Optional — blank / omitted / null is allowed */
  returnReason: z.preprocess(
    (v) => (v == null ? "" : String(v).trim()),
    z.string().max(500)
  ),
  items: z.array(returnItemSchema).min(1),
  /** Split bill, part return: which part is given back first. */
  refundFirst: z.enum(["CASH", "CARD"]).default("CASH"),
});

export const voidOrderSchema = z.object({
  orderId: z.string().min(1),
  reason: z.string().min(3).max(500),
  drawer: drawerAnswer,
});

export const modifierInputSchema = z.object({
  id: z.string().optional().nullable(),
  code: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .transform((v) => v.toUpperCase().replace(/[^A-Z0-9_-]+/g, "_")),
  name: z.string().trim().min(1).max(80),
  nameAlt: z.string().max(80).optional().nullable(),
  groupName: z.string().trim().min(1).max(40).default("Add-ons"),
  price: z.coerce
    .number()
    .transform(roundAed)
    .pipe(z.number().min(0).max(10000)),
  categories: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
  productSkus: z.array(z.string().trim().min(1).max(40)).max(100).default([]),
  required: z.boolean().default(false),
  maxQty: z.coerce.number().int().min(1).max(20).default(1),
  exclusive: z.boolean().default(false),
  requiresCode: z
    .string()
    .max(40)
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim().toUpperCase() : null)),
  /** Missing = leave as it is. */
  requiresGroup: z.string().trim().max(40).nullable().optional(),
  isDefault: z.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).max(10000).default(0),
  isActive: z.boolean().default(true),
});

export const modifierGroupInputSchema = z.object({
  id: z.string().max(64).optional().nullable(),
  name: z.string().trim().min(1, "Enter a group name").max(40),
  question: z.string().trim().max(60).optional().nullable(),
  askPopup: z.boolean().default(false),
  required: z.boolean().default(false),
  exclusive: z.boolean().default(false),
  /** Every add-on of the group, and which of them are already chosen. */
  addonIds: z.array(z.string().min(1).max(64)).max(500).default([]),
  defaultIds: z.array(z.string().min(1).max(64)).max(500).default([]),
});

export const settingsSchema = z.object({
  shopName: z.string().min(1).max(120),
  shopNameAr: z.string().max(120).optional().default(""),
  // Optional — blank address / phone are omitted from receipts
  address: z.string().max(300).optional().default(""),
  phone: z.string().max(30).optional().default(""),
  // Optional UAE TRN — empty means omit from receipts / reports
  /** UAE TRN is exactly 15 digits; blank allowed until the shop is VAT-registered. */
  trn: z.preprocess(
    (v) => (v == null ? "" : String(v).replace(/[\s-]/g, "")),
    z.string().regex(/^(\d{15})?$/, "TRN must be exactly 15 digits")
  ),
  defaultTaxRate: z.coerce.number().min(0).max(100),
  currency: z.literal("AED").default("AED"),
  paperWidth: z.enum(["MM_56", "MM_58", "MM_80"]),
  printMode: z.enum(["SYSTEM", "BLUETOOTH", "USB", "NETWORK"]),
});
