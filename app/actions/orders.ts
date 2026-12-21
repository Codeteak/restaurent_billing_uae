"use server";

import { prisma } from "@/lib/db/prisma";
import { requireRole, requireSession } from "@/lib/auth/session";
import {
  createOrderSchema,
  editOrderSchema,
  MAX_BILL_FILS,
  processReturnSchema,
  voidOrderSchema,
  validateCustomerCheckout,
} from "@/lib/validation";
import { sanitizeMultiline, sanitizeText } from "@/lib/sanitize";
import {
  applyBillDiscount,
  calcLineTax,
  fromFils,
  normalizeBillDiscount,
  proportionalReturnFromSnapshot,
  sumOrderTaxWithCharges,
  toFils,
  totalsReconcile,
  type BillDiscount,
} from "@/lib/tax/vat";
import { type PaymentParts, isSplitPayment, paymentParts, splitPaymentError, splitRefund } from "@/lib/payments";
import { decimalToNumber, decimalToString, filsToDecimal } from "@/lib/money";
import {
  dubaiDateKey,
  dubaiYmd,
  endOfDubaiDay,
  parseDubaiDateInput,
  startOfDubaiDay,
} from "@/lib/timezone";
import { rateLimit } from "@/lib/auth/rate-limit";
import { getDefaultTaxRateCached } from "@/app/actions/settings";
import {
  applyDailySummaryDelta,
  orderCreateDelta,
  orderEditDelta,
  orderVoidDelta,
  returnDelta,
} from "@/lib/sales/daily-summary";
import type { KotLineDiff, LineModifier, OrderDTO, OrderListDTO, PaymentMethod } from "@/lib/types";
import {
  modifierKey,
  parseModifierSnapshot,
  resolveLineModifiers,
  unitPriceWithModifiers,
  type ModifierRule,
} from "@/lib/modifiers";
import type { ReturnPrintLine } from "@/lib/print/types";
import { EDIT_WINDOW_ERROR, isWithinEditWindow } from "@/lib/orders/return-policy";
import { Prisma } from "@prisma/client";
import {
  DrawerQuestionError,
  editLedgerRows,
  lockOpenShift,
  paymentLedgerRows,
  resolveLedgerShift,
  shiftErrorForNewBill,
  writeLedger,
} from "@/lib/shift/ledger";

type OrderItemRow = {
  id: string;
  productId: string | null;
  sku: string;
  name: string;
  nameAlt: string | null;
  unitPrice: Prisma.Decimal;
  taxRate: Prisma.Decimal;
  taxInclusive: boolean;
  qty: number;
  lineBaseExclTax: Prisma.Decimal;
  lineTax: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
  discount?: Prisma.Decimal;
  discountTax?: Prisma.Decimal;
  modifiers?: Prisma.JsonValue | null;
};


/** Unexpected failures (DB/network) become a normal error result instead of crashing the screen. */
function failure(e: unknown, fallback: string) {
  const message = e instanceof Error ? e.message : "";
  if (message === "UNAUTHORIZED") return { ok: false as const, error: "Session expired — log in again" };
  if (message === "FORBIDDEN") return { ok: false as const, error: "Not allowed for this user" };
  if (message.startsWith("SHIFT:")) return { ok: false as const, error: message.slice(6), noSession: true as const };
  console.error(fallback, e);
  return { ok: false as const, error: `${fallback} — check your connection and try again` };
}

function mapOrder(
  order: {
    id: string;
    orderNumber: string;
    tokenNumber: number;
    status: OrderDTO["status"];
    paymentMethod: PaymentMethod;
    cashPaid?: Prisma.Decimal | null;
    customerName: string | null;
    customerPhone: string | null;
    kitchenNotes: string | null;
    packagingGross: Prisma.Decimal;
    packagingBaseExclTax: Prisma.Decimal;
    packagingTax: Prisma.Decimal;
    extraChargeGross: Prisma.Decimal;
    extraChargeLabel: string | null;
    extraChargeBaseExclTax: Prisma.Decimal;
    extraChargeTax: Prisma.Decimal;
    discountType?: BillDiscount["type"] | null;
    discountValue?: Prisma.Decimal;
    discountGross?: Prisma.Decimal;
    discountBaseExclTax?: Prisma.Decimal;
    discountTax?: Prisma.Decimal;
    subtotalExclTax: Prisma.Decimal;
    totalTax: Prisma.Decimal;
    grandTotal: Prisma.Decimal;
    createdAt: Date;
    updatedAt: Date;
    createdBy?: { name: string } | null;
    items: OrderItemRow[];
  },
  returnedByItemId?: Map<string, number>
): OrderDTO {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    tokenNumber: order.tokenNumber,
    status: order.status,
    paymentMethod: order.paymentMethod,
    cashPaid: order.cashPaid == null ? null : decimalToString(order.cashPaid),
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    kitchenNotes: order.kitchenNotes,
    packagingGross: decimalToString(order.packagingGross),
    packagingBaseExclTax: decimalToString(order.packagingBaseExclTax),
    packagingTax: decimalToString(order.packagingTax),
    extraChargeGross: decimalToString(order.extraChargeGross),
    extraChargeLabel: order.extraChargeLabel,
    extraChargeBaseExclTax: decimalToString(order.extraChargeBaseExclTax),
    extraChargeTax: decimalToString(order.extraChargeTax),
    discountType: order.discountType ?? null,
    discountValue: decimalToString(order.discountValue ?? 0),
    discountGross: decimalToString(order.discountGross ?? 0),
    discountBaseExclTax: decimalToString(order.discountBaseExclTax ?? 0),
    discountTax: decimalToString(order.discountTax ?? 0),
    subtotalExclTax: decimalToString(order.subtotalExclTax),
    totalTax: decimalToString(order.totalTax),
    grandTotal: decimalToString(order.grandTotal),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    createdByName: order.createdBy?.name,
    items: order.items.map((i) => {
      const returnedQty = returnedByItemId?.get(i.id) ?? 0;
      return {
        id: i.id,
        productId: i.productId,
        sku: i.sku,
        name: i.name,
        nameAlt: i.nameAlt,
        unitPrice: decimalToString(i.unitPrice),
        taxRate: decimalToString(i.taxRate),
        taxInclusive: i.taxInclusive,
        qty: i.qty,
        returnedQty,
        remainingQty: Math.max(0, i.qty - returnedQty),
        lineBaseExclTax: decimalToString(i.lineBaseExclTax),
        lineTax: decimalToString(i.lineTax),
        lineTotal: decimalToString(i.lineTotal),
        discount: decimalToString(i.discount ?? 0),
        discountTax: decimalToString(i.discountTax ?? 0),
        modifiers: parseModifierSnapshot(i.modifiers),
      };
    }),
  };
}

function normalizeExtraLabel(label: string | null | undefined, extraGross: number): string | null {
  if (extraGross <= 0) return null;
  const cleaned = sanitizeText(label || "", 60).trim();
  return cleaned || "Extra charge";
}

function buildOrderTotals(
  items: Array<{
    productId: string;
    sku: string;
    name: string;
    nameAlt?: string | null;
    unitPrice: number;
    taxRate: number;
    taxInclusive: boolean;
    qty: number;
    modifiers?: LineModifier[];
  }>,
  charges: {
    packagingChargeAed: number;
    extraChargeAed: number;
    extraChargeLabel?: string | null;
    chargeTaxRate: number;
  },
  /** Bill discount on the items (admin or cashier; never on packaging / extra charge). */
  discountInput?: BillDiscount | null
) {
  const plainLines = items.map((item) =>
    calcLineTax({
      unitPriceAed: item.unitPrice,
      qty: item.qty,
      taxRate: item.taxRate,
      taxInclusive: item.taxInclusive,
    })
  );
  const discount = normalizeBillDiscount(discountInput);
  const { lines: taxLines, discount: discountSplit } = applyBillDiscount(plainLines, discount);
  const packagingChargeAed = Math.max(0, Number(charges.packagingChargeAed) || 0);
  const extraChargeAed = Math.max(0, Number(charges.extraChargeAed) || 0);
  const totals = sumOrderTaxWithCharges(taxLines, {
    packagingGrossAed: packagingChargeAed,
    extraChargeGrossAed: extraChargeAed,
    taxRate: charges.chargeTaxRate,
  });
  if (!totalsReconcile(totals)) {
    throw new Error("Order totals do not reconcile (subtotal + tax ≠ grand)");
  }
  const rows = items.map((item, idx) => {
    const t = taxLines[idx];
    return {
      productId: item.productId,
      sku: item.sku,
      name: item.name,
      nameAlt: item.nameAlt ?? null,
      unitPrice: filsToDecimal(t.unitPriceFils),
      taxRate: new Prisma.Decimal(Number(item.taxRate).toFixed(2)),
      taxInclusive: item.taxInclusive,
      qty: item.qty,
      lineBaseExclTax: filsToDecimal(t.lineBaseExclTaxFils),
      lineTax: filsToDecimal(t.lineTaxFils),
      lineTotal: filsToDecimal(t.lineTotalFils),
      discount: filsToDecimal(t.discountFils),
      discountTax: filsToDecimal(t.discountTaxFils),
      modifiers: item.modifiers?.length
        ? (item.modifiers as unknown as Prisma.InputJsonValue)
        : Prisma.DbNull,
    };
  });
  return {
    rows,
    packagingGross: filsToDecimal(totals.packaging.grossFils),
    packagingBaseExclTax: filsToDecimal(totals.packaging.baseFils),
    packagingTax: filsToDecimal(totals.packaging.taxFils),
    extraChargeGross: filsToDecimal(totals.extra.grossFils),
    extraChargeLabel: normalizeExtraLabel(charges.extraChargeLabel, extraChargeAed),
    extraChargeBaseExclTax: filsToDecimal(totals.extra.baseFils),
    extraChargeTax: filsToDecimal(totals.extra.taxFils),
    itemsGrossBeforeDiscountFils: plainLines.reduce((s, l) => s + l.lineTotalFils, 0),
    discountType: discountSplit.grossFils > 0 ? discount!.type : null,
    discountValue: new Prisma.Decimal(discountSplit.grossFils > 0 ? discount!.value.toFixed(2) : "0.00"),
    discountGross: filsToDecimal(discountSplit.grossFils),
    discountBaseExclTax: filsToDecimal(discountSplit.baseFils),
    discountTax: filsToDecimal(discountSplit.taxFils),
    subtotalExclTax: filsToDecimal(totals.subtotalExclTaxFils),
    totalTax: filsToDecimal(totals.totalTaxFils),
    grandTotal: filsToDecimal(totals.grandTotalFils),
  };
}

const BILL_TOO_LARGE = "Bill total exceeds AED 1,000,000 — split the order";
const billTooLarge = (grandTotal: Prisma.Decimal) => toFils(Number(grandTotal)) > MAX_BILL_FILS;

/** Payment as stored: a split bill is CARD + its cash part (checked against the bill total). */
function resolvePayment(
  input: { paymentMethod: PaymentMethod; cashPaid?: number | null },
  grandTotal: Prisma.Decimal
):
  | { ok: true; paymentMethod: PaymentMethod; cashPaid: Prisma.Decimal | null }
  | { ok: false; error: string } {
  if (input.cashPaid == null) return { ok: true, paymentMethod: input.paymentMethod, cashPaid: null };
  const cashFils = toFils(input.cashPaid);
  const error = splitPaymentError(cashFils, toFils(decimalToNumber(grandTotal)));
  return error ? { ok: false, error } : { ok: true, paymentMethod: "CARD", cashPaid: filsToDecimal(cashFils) };
}

const cashPaidNumber = (v: Prisma.Decimal | null) => (v == null ? null : decimalToNumber(v));

/** Activity-log view of the cash part (only on split bills). */
const auditSplit = (o: { cashPaid: Prisma.Decimal | null }) =>
  o.cashPaid == null ? {} : { cashPaid: decimalToString(o.cashPaid) };

/** An AED discount bigger than the items is a typing mistake — refuse instead of a free bill. */
function discountTooLarge(discount: BillDiscount | null, itemsGrossFils: number): string | null {
  if (discount?.type !== "AMOUNT" || toFils(discount.value) <= itemsGrossFils) return null;
  return `Discount AED ${discount.value.toFixed(2)} is more than the items total AED ${fromFils(itemsGrossFils).toFixed(2)}`;
}

/** Activity-log view of a bill's discount (null when none). */
function auditDiscount(order: {
  discountType: BillDiscount["type"] | null;
  discountValue: Prisma.Decimal;
  discountGross: Prisma.Decimal;
}) {
  if (!order.discountType || toFils(decimalToNumber(order.discountGross)) <= 0) return null;
  return {
    type: order.discountType,
    value: decimalToString(order.discountValue),
    amount: decimalToString(order.discountGross),
  };
}

/** Order columns written from buildOrderTotals (create + edit). */
function orderMoneyData(built: ReturnType<typeof buildOrderTotals>) {
  return {
    packagingGross: built.packagingGross,
    packagingBaseExclTax: built.packagingBaseExclTax,
    packagingTax: built.packagingTax,
    extraChargeGross: built.extraChargeGross,
    extraChargeLabel: built.extraChargeLabel,
    extraChargeBaseExclTax: built.extraChargeBaseExclTax,
    extraChargeTax: built.extraChargeTax,
    discountType: built.discountType,
    discountValue: built.discountValue,
    discountGross: built.discountGross,
    discountBaseExclTax: built.discountBaseExclTax,
    discountTax: built.discountTax,
    subtotalExclTax: built.subtotalExclTax,
    totalTax: built.totalTax,
    grandTotal: built.grandTotal,
  };
}

type CartLineInput = {
  productId: string;
  sku: string;
  name: string;
  nameAlt?: string | null;
  unitPrice: number;
  taxRate: number;
  taxInclusive: boolean;
  qty: number;
  /** Request: chosen add-on ids; authorized: priced snapshots. */
  modifiers?: Array<{ id: string; qty: number }>;
};

type AuthorizedLine = Omit<CartLineInput, "modifiers"> & { modifiers: LineModifier[] };

/**
 * The chosen add-ons plus every active one (a few dozen rows): needed to catch a missing
 * required choice and to name a missing main option ("needs Make It Meal").
 */
async function loadModifierRules(ids: string[]): Promise<Map<string, ModifierRule>> {
  const rows = await prisma.modifier.findMany({
    where: { OR: [...(ids.length ? [{ id: { in: ids } }] : []), { isActive: true }] },
  });
  return new Map(
    rows.map((m) => [
      m.id,
      {
        id: m.id,
        code: m.code,
        name: m.name,
        groupName: m.groupName,
        price: decimalToNumber(m.price),
        categories: m.categories ?? [],
        productSkus: m.productSkus ?? [],
        required: m.required,
        maxQty: m.maxQty,
        exclusive: m.exclusive,
        requiresCode: m.requiresCode,
        requiresGroup: m.requiresGroup,
        isActive: m.isActive,
      },
    ])
  );
}

/**
 * Enforce catalog price/tax/add-ons — products and modifiers in two parallel IN queries
 * (no per-line fetches). Client prices are ignored.
 */
async function authorizeCartItems(
  items: CartLineInput[]
): Promise<{ ok: true; items: AuthorizedLine[] } | { ok: false; error: string }> {
  const ids = [...new Set(items.map((i) => i.productId).filter(Boolean))];
  const skus = [...new Set(items.map((i) => i.sku).filter(Boolean))];
  const modIds = [...new Set(items.flatMap((i) => (i.modifiers ?? []).map((m) => m.id)))];
  const [products, rules] = await Promise.all([
    prisma.product.findMany({
      where: {
        isActive: true,
        OR: [
          ...(ids.length ? [{ id: { in: ids } }] : []),
          ...(skus.length ? [{ sku: { in: skus } }] : []),
        ],
      },
      select: {
        id: true,
        sku: true,
        name: true,
        nameAlt: true,
        category: true,
        price: true,
        taxRate: true,
        taxInclusive: true,
      },
    }),
    loadModifierRules(modIds),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  const bySku = new Map(products.map((p) => [p.sku, p]));

  const authorized: AuthorizedLine[] = [];
  for (const line of items) {
    const product = byId.get(line.productId) || bySku.get(line.sku);
    if (!product) {
      return { ok: false, error: `Product not found or inactive: ${line.sku || line.name}` };
    }
    const mods = resolveLineModifiers({ category: product.category, sku: product.sku }, line.modifiers, rules);
    if (!mods.ok) {
      // A till opened before the add-ons changed does not show the new choice yet
      const hint = mods.error.startsWith("Choose ") ? " (refresh the page if you do not see it)" : "";
      return { ok: false, error: `${product.name}: ${mods.error}${hint}` };
    }
    authorized.push({
      productId: product.id,
      sku: product.sku,
      name: product.name,
      nameAlt: product.nameAlt,
      unitPrice: unitPriceWithModifiers(decimalToNumber(product.price), mods.modifiers),
      taxRate: decimalToNumber(product.taxRate),
      taxInclusive: product.taxInclusive,
      qty: line.qty,
      modifiers: mods.modifiers,
    });
  }
  return { ok: true, items: authorized };
}

/**
 * Edit authorize: freeze price/tax/name/add-ons from prior OrderItem snapshots for
 * lines already on the bill (same product + same add-on set); catalog-price only
 * brand-new or re-customised lines. Preserves cart line order.
 */
async function authorizeEditCartItems(
  items: CartLineInput[],
  existingItems: OrderItemRow[]
): Promise<{ ok: true; items: AuthorizedLine[] } | { ok: false; error: string }> {
  const snapByProduct = new Map<string, OrderItemRow>();
  const snapBySku = new Map<string, OrderItemRow>();
  for (const i of existingItems) {
    const key = modifierKey(parseModifierSnapshot(i.modifiers));
    if (i.productId) snapByProduct.set(`${i.productId}#${key}`, i);
    snapBySku.set(`${i.sku}#${key}`, i);
  }

  const needCatalog: CartLineInput[] = [];
  const slots: Array<AuthorizedLine | null> = items.map((line) => {
    const key = modifierKey(line.modifiers);
    const snap = snapByProduct.get(`${line.productId}#${key}`) || snapBySku.get(`${line.sku}#${key}`);
    if (snap) {
      return {
        productId: snap.productId || line.productId,
        sku: snap.sku,
        name: snap.name,
        nameAlt: snap.nameAlt,
        unitPrice: decimalToNumber(snap.unitPrice),
        taxRate: decimalToNumber(snap.taxRate),
        taxInclusive: snap.taxInclusive,
        qty: line.qty,
        modifiers: parseModifierSnapshot(snap.modifiers),
      };
    }
    needCatalog.push(line);
    return null;
  });

  if (needCatalog.length === 0) {
    return { ok: true, items: slots as AuthorizedLine[] };
  }

  const authorizedNew = await authorizeCartItems(needCatalog);
  if (!authorizedNew.ok) return authorizedNew;

  let newIdx = 0;
  const merged = slots.map((slot) => {
    if (slot) return slot;
    return authorizedNew.items[newIdx++]!;
  });
  return { ok: true, items: merged };
}

/**
 * Row-lock the order for the rest of the transaction so concurrent edit / void /
 * return on the same bill run one at a time (each re-reads state after the lock).
 */
async function lockOrderRow(
  tx: Prisma.TransactionClient,
  orderId: string
): Promise<{ status: string; updatedAt: Date } | null> {
  const rows = await tx.$queryRaw<Array<{ status: string; updatedAt: Date }>>`
    SELECT status::text AS status, "updatedAt" FROM "Order" WHERE id = ${orderId} FOR UPDATE
  `;
  return rows[0] ?? null;
}

async function returnedQtyByOrderItem(orderId: string): Promise<Map<string, number>> {
  const rows = await prisma.returnItem.groupBy({
    by: ["orderItemId"],
    where: { return: { orderId } },
    _sum: { qty: true },
  });
  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(row.orderItemId, row._sum.qty || 0);
  }
  return map;
}

type KotSide = {
  sku: string;
  name: string;
  nameAlt?: string | null;
  qty: number;
  modifiers?: LineModifier[];
};

function computeKotDiffs(before: KotSide[], after: KotSide[]): KotLineDiff[] {
  // Same product with different add-ons is a different dish for the kitchen
  const keyOf = (l: KotSide) => `${l.sku}#${modifierKey(l.modifiers)}`;
  const prevQty = new Map<string, number>();
  const prevLine = new Map<string, KotSide>();
  for (const b of before) {
    const k = keyOf(b);
    prevQty.set(k, (prevQty.get(k) || 0) + b.qty);
    prevLine.set(k, b);
  }
  const nextQty = new Map<string, number>();
  const nextLine = new Map<string, KotSide>();
  for (const a of after) {
    const k = keyOf(a);
    nextQty.set(k, (nextQty.get(k) || 0) + a.qty);
    if (!nextLine.has(k)) nextLine.set(k, a);
  }

  const diffs: KotLineDiff[] = [];
  for (const [k, a] of nextLine) {
    const qty = nextQty.get(k)!;
    const base = {
      sku: a.sku,
      name: a.name,
      nameAlt: a.nameAlt,
      qty,
      modifiers: a.modifiers?.length ? a.modifiers : undefined,
    };
    const prev = prevQty.get(k);
    if (prev === undefined) diffs.push({ ...base, change: "ADDED" });
    else
      diffs.push({
        ...base,
        previousQty: prev,
        change: qty > prev ? "INCREASED" : qty < prev ? "DECREASED" : "UNCHANGED",
      });
  }
  for (const [k, b] of prevLine) {
    if (nextLine.has(k)) continue;
    diffs.push({
      sku: b.sku,
      name: b.name,
      nameAlt: b.nameAlt,
      qty: 0,
      previousQty: prevQty.get(k),
      modifiers: b.modifiers?.length ? b.modifiers : undefined,
      change: "REMOVED",
    });
  }
  return diffs;
}

const ORDER_FULL_INCLUDE = { items: { orderBy: { id: "asc" } }, createdBy: { select: { name: true } } } as const;

/** Bill lines for the activity log: what was on the bill, with prices and add-ons. */
function auditItems(
  items: Array<{
    name: string;
    qty: number;
    unitPrice: Prisma.Decimal;
    lineTotal: Prisma.Decimal;
    discount?: Prisma.Decimal;
    modifiers: Prisma.JsonValue;
  }>
) {
  return items.map((i) => ({
    name: i.name,
    qty: i.qty,
    unitPrice: decimalToString(i.unitPrice),
    lineTotal: decimalToString(i.lineTotal),
    ...(i.discount && Number(i.discount) > 0 ? { discount: decimalToString(i.discount) } : {}),
    modifiers: parseModifierSnapshot(i.modifiers).map((m) => ({ name: m.name, qty: m.qty })),
  }));
}

function createdResult(order: Parameters<typeof mapOrder>[0], replay = false) {
  return {
    ok: true as const,
    order: mapOrder(order),
    /** True when this was a retry of a bill that had already been saved. */
    replay,
    print: { customer: true, kot: true, kotMode: "NEW" as const },
  };
}

function isUniqueViolation(e: unknown, field: string) {
  return (
    e instanceof Prisma.PrismaClientKnownRequestError &&
    e.code === "P2002" &&
    JSON.stringify(e.meta ?? {}).includes(field)
  );
}

export async function createOrderAction(input: unknown) {
  try {
    return await createOrder(input);
  } catch (e) {
    return failure(e, "Bill not saved");
  }
}

async function createOrder(input: unknown) {
  const user = await requireSession();
  const rl = rateLimit(`order-create:${user.id}`, 60, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  const parsed = createOrderSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid order" };
  }
  const clientRequestId = parsed.data.clientRequestId || null;

  // Retry after a lost response: hand back the bill that was already saved
  if (clientRequestId) {
    const existing = await prisma.order.findUnique({
      where: { clientRequestId },
      include: ORDER_FULL_INCLUDE,
    });
    if (existing) return createdResult(existing, true);
  }

  const customer = validateCustomerCheckout({
    name: parsed.data.customerName || "",
    phone: parsed.data.customerPhone || "",
  });
  if (!customer.valid) {
    return { ok: false as const, error: customer.message || "Customer required" };
  }

  const discount = normalizeBillDiscount(parsed.data.discount ?? null);
  // Bills belong to the open session of today's business day (checked again under lock below)
  const openShift = await prisma.shift.findFirst({
    where: { status: "OPEN" },
    select: { id: true, businessDate: true },
  });
  const shiftError = shiftErrorForNewBill(openShift, new Date());
  if (shiftError) return { ok: false as const, error: shiftError, noSession: true as const };

  // Parallel: catalog authorize + cached tax rate (0 ShopSettings DB hit when warm)
  const [authorized, chargeTaxRate] = await Promise.all([
    authorizeCartItems(parsed.data.items),
    getDefaultTaxRateCached(),
  ]);
  if (!authorized.ok) return { ok: false as const, error: authorized.error };

  const built = buildOrderTotals(
    authorized.items,
    {
      packagingChargeAed: parsed.data.packagingChargeAed,
      extraChargeAed: parsed.data.extraChargeAed,
      extraChargeLabel: parsed.data.extraChargeLabel,
      chargeTaxRate,
    },
    discount
  );
  const tooBig = discountTooLarge(discount, built.itemsGrossBeforeDiscountFils);
  if (tooBig) return { ok: false as const, error: tooBig };
  if (billTooLarge(built.grandTotal)) return { ok: false as const, error: BILL_TOO_LARGE };
  const payment = resolvePayment(parsed.data, built.grandTotal);
  if (!payment.ok) return { ok: false as const, error: payment.error };
  // One instant for both the row and its rollup day (no split across Dubai midnight)
  const createdAt = new Date();
  const dateKey = dubaiDateKey(createdAt);
  const summaryDelta = orderCreateDelta({
    paymentMethod: payment.paymentMethod,
    cashPaid: cashPaidNumber(payment.cashPaid),
    grandTotal: Number(built.grandTotal),
    totalTax: Number(built.totalTax),
    packagingGross: Number(built.packagingGross),
    packagingTax: Number(built.packagingTax),
    extraChargeGross: Number(built.extraChargeGross),
    extraChargeTax: Number(built.extraChargeTax),
    discountGross: Number(built.discountGross),
  });

  let order;
  try {
    order = await prisma.$transaction(async (tx) => {
      // FOR SHARE: a session close waits for this bill, and a bill can't land in a closed session
      const shift = await lockOpenShift(tx);
      const lockedShiftError = shiftErrorForNewBill(shift, createdAt);
      if (lockedShiftError) throw new Error(`SHIFT:${lockedShiftError}`);

      // Atomic daily token / order seq (row-level UPSERT — no COUNT(*) / table lock)
      const counter = await tx.orderCounter.upsert({
        where: { dateKey },
        create: { dateKey, lastOrderSeq: 1, lastToken: 1 },
        update: { lastOrderSeq: { increment: 1 }, lastToken: { increment: 1 } },
      });

      const orderNumber = `${dateKey}-${String(counter.lastOrderSeq).padStart(4, "0")}`;
      const created = await tx.order.create({
        data: {
          orderNumber,
          tokenNumber: counter.lastToken,
          createdAt,
          clientRequestId,
          status: "COMPLETED",
          paymentMethod: payment.paymentMethod,
          cashPaid: payment.cashPaid,
          customerName: customer.name ?? null,
          customerPhone: customer.phone ?? null,
          kitchenNotes: parsed.data.kitchenNotes
            ? sanitizeMultiline(parsed.data.kitchenNotes, 500)
            : null,
          ...orderMoneyData(built),
          createdById: user.id,
          shiftId: shift!.id,
          items: { create: built.rows },
        },
        include: ORDER_FULL_INCLUDE,
      });

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "ORDER_CREATE",
          entityType: "Order",
          entityId: created.id,
          afterJson: {
            orderNumber: created.orderNumber,
            tokenNumber: created.tokenNumber,
            grandTotal: String(created.grandTotal),
            paymentMethod: created.paymentMethod,
            ...auditSplit(created),
            ...(auditDiscount(created) ? { discount: auditDiscount(created) } : {}),
          },
        },
      });

      await writeLedger(
        tx,
        { shiftId: shift!.id, userId: user.id, at: createdAt },
        paymentLedgerRows(paymentParts(created), 1, { kind: "SALE", orderId: created.id })
      );

      const given = auditDiscount(created);
      if (given) {
        // Own log row so the Activity page can list every discount (bill creates are not listed)
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: "ORDER_DISCOUNT",
            entityType: "Order",
            entityId: created.id,
            afterJson: {
              orderNumber: created.orderNumber,
              tokenNumber: created.tokenNumber,
              discount: given,
              itemsBeforeDiscount: fromFils(built.itemsGrossBeforeDiscountFils).toFixed(2),
              grandTotal: decimalToString(created.grandTotal),
              paymentMethod: created.paymentMethod,
              ...auditSplit(created),
              customerName: created.customerName,
              items: auditItems(created.items),
            },
          },
        });
      }

      await applyDailySummaryDelta(tx, dateKey, summaryDelta);

      return created;
    });
  } catch (e) {
    // Two copies of the same attempt raced: the other one won — return its bill
    if (clientRequestId && isUniqueViolation(e, "clientRequestId")) {
      const existing = await prisma.order.findUnique({
        where: { clientRequestId },
        include: ORDER_FULL_INCLUDE,
      });
      if (existing) return createdResult(existing, true);
    }
    throw e;
  }

  return createdResult(order);
}

export async function editOrderAction(input: unknown) {
  try {
    return await editOrder(input);
  } catch (e) {
    return failure(e, "Edit not saved");
  }
}

async function editOrder(input: unknown) {
  const user = await requireSession();
  const rl = rateLimit(`order-edit:${user.id}`, 60, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  const parsed = editOrderSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid edit" };
  }

  const customer = validateCustomerCheckout({
    name: parsed.data.customerName || "",
    phone: parsed.data.customerPhone || "",
  });
  if (!customer.valid) {
    return { ok: false as const, error: customer.message || "Customer required" };
  }

  // Load + authorize outside tx (catalog RTT must not hold PgBouncer interactive tx)
  const existing = await prisma.order.findUnique({
    where: { id: parsed.data.orderId },
    include: { items: { orderBy: { id: "asc" } }, createdBy: { select: { name: true } } },
  });
  if (!existing) return { ok: false as const, error: "Order not found" };
  if (
    existing.status === "VOID" ||
    existing.status === "RETURNED" ||
    existing.status === "PARTIALLY_RETURNED"
  ) {
    return { ok: false as const, error: "Cannot edit voided or returned orders" };
  }
  if (!isWithinEditWindow(existing.createdAt)) {
    return { ok: false as const, error: EDIT_WINDOW_ERROR };
  }

  // Admin and cashier can both set / change / remove the bill discount (every change is logged).
  const discount = normalizeBillDiscount(parsed.data.discount ?? null);

  const [authorized, chargeTaxRate] = await Promise.all([
    authorizeEditCartItems(parsed.data.items, existing.items),
    getDefaultTaxRateCached(),
  ]);
  if (!authorized.ok) return { ok: false as const, error: authorized.error };

  const built = buildOrderTotals(
    authorized.items,
    {
      packagingChargeAed: parsed.data.packagingChargeAed,
      extraChargeAed: parsed.data.extraChargeAed,
      extraChargeLabel: parsed.data.extraChargeLabel,
      chargeTaxRate,
    },
    discount
  );
  const tooBig = discountTooLarge(discount, built.itemsGrossBeforeDiscountFils);
  if (tooBig) return { ok: false as const, error: tooBig };
  if (billTooLarge(built.grandTotal)) return { ok: false as const, error: BILL_TOO_LARGE };
  const payment = resolvePayment(parsed.data, built.grandTotal);
  if (!payment.ok) return { ok: false as const, error: payment.error };
  const diffs = computeKotDiffs(
    existing.items.map((i) => ({
      sku: i.sku,
      name: i.name,
      nameAlt: i.nameAlt,
      qty: i.qty,
      modifiers: parseModifierSnapshot(i.modifiers),
    })),
    authorized.items
  );
  const dateKey = dubaiDateKey(existing.createdAt);
  const summaryDelta = orderEditDelta({
    paymentMethod: payment.paymentMethod,
    cashPaid: cashPaidNumber(payment.cashPaid),
    prevPaymentMethod: existing.paymentMethod,
    prevCashPaid: cashPaidNumber(existing.cashPaid),
    prevGrandTotal: decimalToNumber(existing.grandTotal),
    prevTotalTax: decimalToNumber(existing.totalTax),
    prevPackagingGross: decimalToNumber(existing.packagingGross),
    prevPackagingTax: decimalToNumber(existing.packagingTax),
    prevExtraGross: decimalToNumber(existing.extraChargeGross),
    prevExtraTax: decimalToNumber(existing.extraChargeTax),
    prevDiscountGross: decimalToNumber(existing.discountGross),
    nextGrandTotal: Number(built.grandTotal),
    nextTotalTax: Number(built.totalTax),
    nextPackagingGross: Number(built.packagingGross),
    nextPackagingTax: Number(built.packagingTax),
    nextExtraGross: Number(built.extraChargeGross),
    nextExtraTax: Number(built.extraChargeTax),
    nextDiscountGross: Number(built.discountGross),
  });

  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
      const locked = await lockOrderRow(tx, existing.id);
      if (!locked) throw new Error("Order not found");
      if (
        locked.status === "VOID" ||
        locked.status === "RETURNED" ||
        locked.status === "PARTIALLY_RETURNED"
      ) {
        throw new Error("Cannot edit voided or returned orders");
      }
      if (locked.updatedAt.getTime() !== existing.updatedAt.getTime()) {
        throw new Error("Order changed — reload and try again");
      }

      // Drawer: the difference lands in the session open now (money moves now) — unless the
      // bill is older and its cash was already right at the opening count (asked)
      const ledger = resolveLedgerShift({
        shift: await lockOpenShift(tx),
        order: existing,
        rows: editLedgerRows({
          orderId: existing.id,
          prev: existing,
          next: { paymentMethod: payment.paymentMethod, cashPaid: payment.cashPaid, grandTotal: built.grandTotal },
        }),
        answer: parsed.data.drawer,
      });
      await tx.orderItem.deleteMany({ where: { orderId: existing.id } });
      const order = await tx.order.update({
        where: { id: existing.id },
        data: {
          status: "EDITED",
          paymentMethod: payment.paymentMethod,
          cashPaid: payment.cashPaid,
          customerName: customer.name ?? null,
          customerPhone: customer.phone ?? null,
          kitchenNotes: parsed.data.kitchenNotes
            ? sanitizeMultiline(parsed.data.kitchenNotes, 500)
            : null,
          ...orderMoneyData(built),
          updatedById: user.id,
          items: { create: built.rows },
        },
        include: { items: { orderBy: { id: "asc" } }, createdBy: { select: { name: true } } },
      });

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "ORDER_EDIT",
          entityType: "Order",
          entityId: order.id,
          beforeJson: {
            orderNumber: existing.orderNumber,
            tokenNumber: existing.tokenNumber,
            billMadeBy: existing.createdBy?.name ?? null,
            billMadeAt: existing.createdAt.toISOString(),
            items: auditItems(existing.items),
            itemCount: existing.items.length,
            paymentMethod: existing.paymentMethod,
            ...auditSplit(existing),
            customerName: existing.customerName,
            customerPhone: existing.customerPhone,
            kitchenNotes: existing.kitchenNotes,
            packagingGross: decimalToString(existing.packagingGross),
            extraChargeGross: decimalToString(existing.extraChargeGross),
            discount: auditDiscount(existing),
            subtotalExclTax: decimalToString(existing.subtotalExclTax),
            totalTax: decimalToString(existing.totalTax),
            grandTotal: decimalToString(existing.grandTotal),
          },
          afterJson: {
            orderNumber: order.orderNumber,
            tokenNumber: order.tokenNumber,
            items: auditItems(order.items),
            itemCount: order.items.length,
            paymentMethod: order.paymentMethod,
            ...auditSplit(order),
            customerName: order.customerName,
            customerPhone: order.customerPhone,
            kitchenNotes: order.kitchenNotes,
            packagingGross: decimalToString(order.packagingGross),
            extraChargeGross: decimalToString(order.extraChargeGross),
            discount: auditDiscount(order),
            subtotalExclTax: decimalToString(order.subtotalExclTax),
            totalTax: decimalToString(order.totalTax),
            grandTotal: decimalToString(order.grandTotal),
            ...(ledger.unchanged ? { drawerUnchanged: true } : {}),
            diffs: diffs as unknown as Prisma.InputJsonValue,
          },
        },
      });

      await writeLedger(tx, { shiftId: ledger.shiftId, userId: user.id, at: new Date() }, ledger.rows);

      const wasDiscount = auditDiscount(existing);
      const nowDiscount = auditDiscount(order);
      // Only a real change (added / removed / other % or AED) — not the same 10% on new items
      if ((wasDiscount?.type ?? null) !== (nowDiscount?.type ?? null) || wasDiscount?.value !== nowDiscount?.value) {
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: "ORDER_DISCOUNT",
            entityType: "Order",
            entityId: order.id,
            beforeJson: { discount: wasDiscount, grandTotal: decimalToString(existing.grandTotal) },
            afterJson: {
              orderNumber: order.orderNumber,
              tokenNumber: order.tokenNumber,
              onEdit: true,
              discount: nowDiscount,
              itemsBeforeDiscount: fromFils(built.itemsGrossBeforeDiscountFils).toFixed(2),
              grandTotal: decimalToString(order.grandTotal),
              paymentMethod: order.paymentMethod,
              ...auditSplit(order),
              customerName: order.customerName,
              items: auditItems(order.items),
            },
          },
        });
      }

      await applyDailySummaryDelta(tx, dateKey, summaryDelta);

      return order;
    });
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : "Edit failed",
      drawerQuestion: e instanceof DrawerQuestionError ? e.question : undefined,
    };
  }

  return {
    ok: true as const,
    order: mapOrder(updated),
    kotDiffs: diffs,
    print: { customer: false, kot: true, kotMode: "REVISED" as const },
  };
}

export async function voidOrderAction(input: unknown) {
  try {
    return await voidOrder(input);
  } catch (e) {
    return failure(e, "Void not saved");
  }
}

async function voidOrder(input: unknown) {
  // Cashiers can return; only shop main staff (ADMIN) may void a bill
  let user;
  try {
    user = await requireRole(["ADMIN"]);
  } catch {
    return { ok: false as const, error: "Only shop main staff can void orders" };
  }
  const rl = rateLimit(`order-void:${user.id}`, 30, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  const parsed = voidOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "Reason required" };

  const existing = await prisma.order.findUnique({ where: { id: parsed.data.orderId } });
  if (!existing) return { ok: false as const, error: "Order not found" };
  if (existing.status === "VOID") return { ok: false as const, error: "Already voided" };
  // Void after return would desync DailySalesSummary (sale already counted + return already deducted).
  // Use returns only; do not void returned / partially returned bills.
  if (existing.status === "RETURNED" || existing.status === "PARTIALLY_RETURNED") {
    return {
      ok: false as const,
      error: "Cannot void returned orders — reverse via returns only",
    };
  }

  const dateKey = dubaiDateKey(existing.createdAt);

  let order;
  try {
    order = await prisma.$transaction(async (tx) => {
      // Row lock, then re-read (blocks concurrent double-void / void-vs-return rollup drift)
      if (!(await lockOrderRow(tx, existing.id))) throw new Error("Order not found");
      const locked = await tx.order.findUnique({ where: { id: existing.id } });
      if (!locked) throw new Error("Order not found");
      if (locked.status === "VOID") throw new Error("Already voided");
      if (locked.status === "RETURNED" || locked.status === "PARTIALLY_RETURNED") {
        throw new Error("Cannot void returned orders — reverse via returns only");
      }

      const summaryDelta = orderVoidDelta({
        paymentMethod: locked.paymentMethod,
        cashPaid: cashPaidNumber(locked.cashPaid),
        grandTotal: decimalToNumber(locked.grandTotal),
        totalTax: decimalToNumber(locked.totalTax),
        packagingGross: decimalToNumber(locked.packagingGross),
        packagingTax: decimalToNumber(locked.packagingTax),
        extraChargeGross: decimalToNumber(locked.extraChargeGross),
        extraChargeTax: decimalToNumber(locked.extraChargeTax),
        discountGross: decimalToNumber(locked.discountGross),
      });

      const ledger = resolveLedgerShift({
        shift: await lockOpenShift(tx),
        order: locked,
        rows: paymentLedgerRows(paymentParts(locked), -1, {
          kind: "VOID",
          orderId: locked.id,
          reason: sanitizeText(parsed.data.reason, 200),
        }),
        answer: parsed.data.drawer,
      });
      await writeLedger(tx, { shiftId: ledger.shiftId, userId: user.id, at: new Date() }, ledger.rows);

      const updated = await tx.order.update({
        where: { id: locked.id },
        data: { status: "VOID", updatedById: user.id },
        include: { items: { orderBy: { id: "asc" } }, createdBy: { select: { name: true } } },
      });

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "ORDER_VOID",
          entityType: "Order",
          entityId: updated.id,
          reason: sanitizeText(parsed.data.reason, 500),
          beforeJson: {
            status: locked.status,
            orderNumber: locked.orderNumber,
            tokenNumber: locked.tokenNumber,
            paymentMethod: locked.paymentMethod,
            ...auditSplit(locked),
            customerName: locked.customerName,
            customerPhone: locked.customerPhone,
            billMadeBy: updated.createdBy?.name ?? null,
            billMadeAt: locked.createdAt.toISOString(),
            items: auditItems(updated.items),
            packagingGross: decimalToString(locked.packagingGross),
            extraChargeGross: decimalToString(locked.extraChargeGross),
            discount: auditDiscount(locked),
            grandTotal: decimalToString(locked.grandTotal),
          },
          afterJson: { status: "VOID", ...(ledger.unchanged ? { drawerUnchanged: true } : {}) },
        },
      });

      await applyDailySummaryDelta(tx, dateKey, summaryDelta);

      return updated;
    });
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : "Void failed",
      drawerQuestion: e instanceof DrawerQuestionError ? e.question : undefined,
    };
  }

  return { ok: true as const, order: mapOrder(order), print: { customer: false, kot: false } };
}

export async function processReturnAction(input: unknown) {
  try {
    return await processReturn(input);
  } catch (e) {
    return failure(e, "Return not saved");
  }
}

async function processReturn(input: unknown) {
  const user = await requireSession();
  const rl = rateLimit(`order-return:${user.id}`, 30, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  const parsed = processReturnSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid return" };
  }

  const order = await prisma.order.findUnique({
    where: { id: parsed.data.orderId },
    include: { items: { orderBy: { id: "asc" } }, createdBy: { select: { name: true } } },
  });
  if (!order) return { ok: false as const, error: "Order not found" };
  if (order.status === "VOID" || order.status === "RETURNED") {
    return { ok: false as const, error: "Cannot return this order" };
  }

  const itemMap = new Map(order.items.map((i) => [i.id, i]));
  // Merge repeated lines so the remaining-qty guard sees the full requested qty
  const requestedQty = new Map<string, number>();
  for (const r of parsed.data.items) {
    if (!itemMap.has(r.orderItemId)) {
      return { ok: false as const, error: "Invalid order item" };
    }
    requestedQty.set(r.orderItemId, (requestedQty.get(r.orderItemId) || 0) + r.qty);
  }
  const requestItems = [...requestedQty].map(([orderItemId, qty]) => ({ orderItemId, qty }));

  const reasonRaw = sanitizeMultiline(parsed.data.returnReason || "", 500);
  const reason = reasonRaw.trim() || "No reason provided";

  type ReturnTxResult = {
    ret: { id: string };
    updated: typeof order;
    extraChargeLabel: string | null;
    lines: ReturnPrintLine[];
    subtotalExclTax: number;
    totalTax: number;
    grandTotal: number;
    chargeRefund: {
      packagingGross: number;
      packagingBaseExclTax: number;
      packagingTax: number;
      extraChargeGross: number;
      extraChargeBaseExclTax: number;
      extraChargeTax: number;
    };
    fullReturn: boolean;
    returnedMap: Map<string, number>;
    discountFils: number;
    /** Split bill only: how the refund is given back. */
    refund: PaymentParts | null;
  };

  let result: ReturnTxResult;
  const returnedAt = new Date();
  try {
    result = await prisma.$transaction(async (tx) => {
      // Lock first so a concurrent return/void can't read the same prior qtys
      const locked = await lockOrderRow(tx, order.id);
      if (!locked || locked.status === "VOID" || locked.status === "RETURNED") {
        throw new Error("Cannot return this order");
      }
      // An edit may have replaced the lines/charges since the unlocked read — price from the locked state
      const [current, priorRows] = await Promise.all([
        tx.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: { orderBy: { id: "asc" } } } }),
        tx.returnItem.groupBy({
          by: ["orderItemId"],
          where: { return: { orderId: order.id } },
          _sum: { qty: true },
        }),
      ]);
      const currentItems = new Map(current.items.map((i) => [i.id, i]));
      if (requestItems.some((r) => !currentItems.has(r.orderItemId))) {
        throw new Error("Order changed — reload and try again");
      }
      const alreadyReturned = new Map(
        priorRows.map((row) => [row.orderItemId, row._sum.qty || 0])
      );

      const returnRows: Array<{
        orderItemId: string;
        sku: string;
        name: string;
        qty: number;
        lineBaseExclTax: Prisma.Decimal;
        lineTax: Prisma.Decimal;
        lineTotal: Prisma.Decimal;
        discount: Prisma.Decimal;
        discountTax: Prisma.Decimal;
      }> = [];

      const lines: ReturnPrintLine[] = [];
      let baseFils = 0;
      let taxFils = 0;
      let totalFils = 0;
      let discountFils = 0;
      for (const r of requestItems) {
        const oi = currentItems.get(r.orderItemId)!;
        const prior = alreadyReturned.get(oi.id) || 0;
        const remaining = oi.qty - prior;
        if (r.qty > remaining) {
          throw new Error(
            `Return qty exceeds remaining for ${oi.name} (remaining ${remaining})`
          );
        }
        const prop = proportionalReturnFromSnapshot({
          soldQty: oi.qty,
          returnQty: r.qty,
          priorReturnedQty: prior,
          lineBaseExclTaxAed: decimalToNumber(oi.lineBaseExclTax),
          lineTaxAed: decimalToNumber(oi.lineTax),
          lineTotalAed: decimalToNumber(oi.lineTotal),
        });
        // Discount share = (menu-price share) − (paid share): the credit note then shows the
        // menu price exactly (1 × 39.00), and all returns of the line add up to its discount.
        const lineDiscFils = toFils(decimalToNumber(oi.discount));
        const lineDiscTaxFils = toFils(decimalToNumber(oi.discountTax));
        let disc = { totalFils: 0, taxFils: 0 };
        if (lineDiscFils !== 0) {
          const menu = proportionalReturnFromSnapshot({
            soldQty: oi.qty,
            returnQty: r.qty,
            priorReturnedQty: prior,
            lineBaseExclTaxAed: fromFils(
              toFils(decimalToNumber(oi.lineBaseExclTax)) + lineDiscFils - lineDiscTaxFils
            ),
            lineTaxAed: fromFils(toFils(decimalToNumber(oi.lineTax)) + lineDiscTaxFils),
            lineTotalAed: fromFils(toFils(decimalToNumber(oi.lineTotal)) + lineDiscFils),
          });
          disc = { totalFils: menu.totalFils - prop.totalFils, taxFils: menu.taxFils - prop.taxFils };
        }
        baseFils += prop.baseFils;
        taxFils += prop.taxFils;
        totalFils += prop.totalFils;
        discountFils += disc.totalFils;
        returnRows.push({
          orderItemId: oi.id,
          sku: oi.sku,
          name: oi.name,
          qty: r.qty,
          lineBaseExclTax: filsToDecimal(-prop.baseFils),
          lineTax: filsToDecimal(-prop.taxFils),
          lineTotal: filsToDecimal(-prop.totalFils),
          discount: filsToDecimal(-disc.totalFils),
          discountTax: filsToDecimal(-disc.taxFils),
        });
        lines.push({
          name: oi.name,
          nameAlt: oi.nameAlt,
          modifiers: parseModifierSnapshot(oi.modifiers),
          qty: r.qty,
          taxRate: decimalToString(oi.taxRate),
          lineBaseExclTax: fromFils(-prop.baseFils).toFixed(2),
          lineTax: fromFils(-prop.taxFils).toFixed(2),
          lineTotal: fromFils(-prop.totalFils).toFixed(2),
          discount: fromFils(-disc.totalFils).toFixed(2),
          discountTax: fromFils(-disc.taxFils).toFixed(2),
        });
      }

      const fullReturn = current.items.every(
        (oi) => (alreadyReturned.get(oi.id) || 0) + (requestedQty.get(oi.id) || 0) >= oi.qty
      );

      const chargeRefund = fullReturn
        ? {
            packagingGross: -decimalToNumber(current.packagingGross),
            packagingBaseExclTax: -decimalToNumber(current.packagingBaseExclTax),
            packagingTax: -decimalToNumber(current.packagingTax),
            extraChargeGross: -decimalToNumber(current.extraChargeGross),
            extraChargeBaseExclTax: -decimalToNumber(current.extraChargeBaseExclTax),
            extraChargeTax: -decimalToNumber(current.extraChargeTax),
          }
        : {
            packagingGross: 0,
            packagingBaseExclTax: 0,
            packagingTax: 0,
            extraChargeGross: 0,
            extraChargeBaseExclTax: 0,
            extraChargeTax: 0,
          };

      if (fullReturn) {
        baseFils -= toFils(chargeRefund.packagingBaseExclTax) + toFils(chargeRefund.extraChargeBaseExclTax);
        taxFils -= toFils(chargeRefund.packagingTax) + toFils(chargeRefund.extraChargeTax);
        totalFils -= toFils(chargeRefund.packagingGross) + toFils(chargeRefund.extraChargeGross);
      }
      // Return header rows are stored negative
      const subtotalExclTax = fromFils(-baseFils);
      const totalTax = fromFils(-taxFils);
      const grandTotal = fromFils(-totalFils);

      const ret = await tx.return.create({
        data: {
          orderId: order.id,
          createdAt: returnedAt,
          returnReason: reason,
          packagingGross: chargeRefund.packagingGross,
          packagingBaseExclTax: chargeRefund.packagingBaseExclTax,
          packagingTax: chargeRefund.packagingTax,
          extraChargeGross: chargeRefund.extraChargeGross,
          extraChargeBaseExclTax: chargeRefund.extraChargeBaseExclTax,
          extraChargeTax: chargeRefund.extraChargeTax,
          discountGross: fromFils(-discountFils),
          subtotalExclTax,
          totalTax,
          grandTotal,
          createdById: user.id,
          items: { create: returnRows },
        },
        include: { items: { orderBy: { id: "asc" } } },
      });

      // Refund is paid back the way the bill was paid, in the session open now. Split bill:
      // from what is left of the cash and card parts after earlier returns of this bill.
      const split = isSplitPayment(current);
      let refund: PaymentParts;
      if (split) {
        const paid = paymentParts(current);
        const earlier = await tx.shiftEntry.findMany({
          where: { orderId: order.id, kind: "REFUND" },
          select: { method: true, amount: true },
        });
        const given = (m: PaymentMethod) =>
          earlier.filter((e) => e.method === m).reduce((s, e) => s - toFils(decimalToNumber(e.amount)), 0);
        refund = splitRefund({
          refundFils: Math.abs(totalFils),
          cashLeftFils: paid.cashFils - given("CASH"),
          cardLeftFils: paid.cardFils - given("CARD"),
          first: parsed.data.refundFirst,
        });
      } else {
        refund = paymentParts({ paymentMethod: current.paymentMethod, grandTotal: fromFils(Math.abs(totalFils)) });
      }
      const shift = await lockOpenShift(tx);
      await writeLedger(
        tx,
        { shiftId: shift?.id ?? null, userId: user.id, at: returnedAt },
        paymentLedgerRows(refund, -1, { kind: "REFUND", orderId: order.id, returnId: ret.id, reason })
      );

      const updated = await tx.order.update({
        where: { id: order.id },
        data: {
          status: fullReturn ? "RETURNED" : "PARTIALLY_RETURNED",
          updatedById: user.id,
        },
        include: { items: { orderBy: { id: "asc" } }, createdBy: { select: { name: true } } },
      });

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "ORDER_RETURN",
          entityType: "Order",
          entityId: order.id,
          reason,
          afterJson: {
            returnId: ret.id,
            fullReturn,
            grandTotal,
            orderNumber: current.orderNumber,
            tokenNumber: current.tokenNumber,
            paymentMethod: current.paymentMethod,
            ...(split
              ? { refundCash: fromFils(refund.cashFils).toFixed(2), refundCard: fromFils(refund.cardFils).toFixed(2) }
              : {}),
            customerName: current.customerName,
            billTotal: decimalToString(current.grandTotal),
            billMadeBy: order.createdBy?.name ?? null,
            billMadeAt: current.createdAt.toISOString(),
            chargesRefunded: fullReturn
              ? -(chargeRefund.packagingGross + chargeRefund.extraChargeGross)
              : 0,
            ...(discountFils > 0
              ? { discountShare: fromFils(discountFils).toFixed(2), billDiscount: auditDiscount(current) }
              : {}),
            items: lines.map((l) => ({
              name: l.name,
              qty: l.qty,
              // positive refund for this line (print lines are negative)
              lineTotal: (-Number(l.lineTotal)).toFixed(2),
              modifiers: (l.modifiers ?? []).map((m) => ({ name: m.name, qty: m.qty })),
            })),
          },
        },
      });

      await applyDailySummaryDelta(
        tx,
        dubaiDateKey(returnedAt),
        returnDelta({
          grandTotal,
          totalTax,
          packagingGross: chargeRefund.packagingGross,
          packagingTax: chargeRefund.packagingTax,
          extraChargeGross: chargeRefund.extraChargeGross,
          extraChargeTax: chargeRefund.extraChargeTax,
        })
      );

      // Fold final returned qtys into tx result (avoids post-tx groupBy RTT)
      const returnedMap = new Map(alreadyReturned);
      for (const r of requestItems) {
        returnedMap.set(r.orderItemId, (returnedMap.get(r.orderItemId) || 0) + r.qty);
      }

      return {
        ret,
        updated,
        extraChargeLabel: current.extraChargeLabel,
        lines,
        subtotalExclTax,
        totalTax,
        grandTotal,
        chargeRefund,
        fullReturn,
        returnedMap,
        discountFils,
        refund: split ? refund : null,
      };
    });
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : "Return failed",
    };
  }

  return {
    ok: true as const,
    order: mapOrder(result.updated, result.returnedMap),
    returnId: result.ret.id,
    returnTotals: {
      subtotalExclTax: Number(result.subtotalExclTax).toFixed(2),
      totalTax: Number(result.totalTax).toFixed(2),
      grandTotal: Number(result.grandTotal).toFixed(2),
      packagingGross: Number(result.chargeRefund.packagingGross).toFixed(2),
      extraChargeGross: Number(result.chargeRefund.extraChargeGross).toFixed(2),
      extraChargeLabel: result.extraChargeLabel,
      discountGross: fromFils(-result.discountFils).toFixed(2),
      fullReturn: result.fullReturn,
      ...(result.refund
        ? {
            refundCash: fromFils(result.refund.cashFils).toFixed(2),
            refundCard: fromFils(result.refund.cardFils).toFixed(2),
          }
        : {}),
      lines: result.lines,
    },
    print: { customer: false, kot: false, returnReceipt: false },
  };
}

export async function getOrderAction(id: string) {
  await requireSession();
  // Parallel: order+items (indexed orderId) + return qty aggregation — one wall-clock RTT
  const [order, returnedMap] = await Promise.all([
    prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        orderNumber: true,
        tokenNumber: true,
        status: true,
        paymentMethod: true,
        cashPaid: true,
        customerName: true,
        customerPhone: true,
        kitchenNotes: true,
        packagingGross: true,
        packagingBaseExclTax: true,
        packagingTax: true,
        extraChargeGross: true,
        extraChargeLabel: true,
        extraChargeBaseExclTax: true,
        extraChargeTax: true,
        discountType: true,
        discountValue: true,
        discountGross: true,
        discountBaseExclTax: true,
        discountTax: true,
        subtotalExclTax: true,
        totalTax: true,
        grandTotal: true,
        createdAt: true,
        updatedAt: true,
        createdBy: { select: { name: true } },
        items: {
          select: {
            id: true,
            productId: true,
            sku: true,
            name: true,
            nameAlt: true,
            unitPrice: true,
            taxRate: true,
            taxInclusive: true,
            qty: true,
            lineBaseExclTax: true,
            lineTax: true,
            lineTotal: true,
            discount: true,
            discountTax: true,
            modifiers: true,
          },
          orderBy: { id: "asc" },
        },
      },
    }),
    returnedQtyByOrderItem(id),
  ]);
  if (!order) return null;
  return mapOrder(order, returnedMap);
}

export async function listOrdersAction(opts: {
  cursor?: string | null;
  limit?: number;
  q?: string;
  from?: string;
  to?: string;
}) {
  await requireSession();

  const limit = Math.min(opts.limit ?? 25, 50);
  const fromYmd = opts.from?.trim() || dubaiYmd();
  const toYmd = opts.to?.trim() || fromYmd;
  const start = startOfDubaiDay(parseDubaiDateInput(fromYmd));
  const end = endOfDubaiDay(parseDubaiDateInput(toYmd));
  const q = opts.q?.trim();

  const searchWhere = q
    ? q.includes("-") || /^[0-9]{8}/.test(q)
      ? { orderNumber: { startsWith: q, mode: "insensitive" as const } }
      : /^\+?\d{7,15}$/.test(q.replace(/\s/g, ""))
        ? { customerPhone: { contains: q.replace(/\s/g, "") } }
        : {
            OR: [
              { orderNumber: { contains: q, mode: "insensitive" as const } },
              { customerName: { contains: q, mode: "insensitive" as const } },
              { customerPhone: { contains: q } },
            ],
          }
    : undefined;

  const orders = await prisma.order.findMany({
    where: {
      createdAt: { gte: start, lte: end },
      status: { not: "VOID" },
      ...(searchWhere || {}),
    },
    take: limit + 1,
    ...(opts.cursor ? { skip: 1, cursor: { id: opts.cursor } } : {}),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      orderNumber: true,
      tokenNumber: true,
      status: true,
      paymentMethod: true,
      cashPaid: true,
      customerName: true,
      customerPhone: true,
      packagingGross: true,
      extraChargeGross: true,
      extraChargeLabel: true,
      discountGross: true,
      totalTax: true,
      grandTotal: true,
      createdAt: true,
    },
  });

  const hasMore = orders.length > limit;
  const page = hasMore ? orders.slice(0, limit) : orders;
  const mapped: OrderListDTO[] = page.map((o) => ({
    id: o.id,
    orderNumber: o.orderNumber,
    tokenNumber: o.tokenNumber,
    status: o.status,
    paymentMethod: o.paymentMethod,
    cashPaid: o.cashPaid == null ? null : decimalToString(o.cashPaid),
    customerName: o.customerName,
    customerPhone: o.customerPhone,
    packagingGross: decimalToString(o.packagingGross),
    extraChargeGross: decimalToString(o.extraChargeGross),
    extraChargeLabel: o.extraChargeLabel,
    discountGross: decimalToString(o.discountGross),
    totalTax: decimalToString(o.totalTax),
    grandTotal: decimalToString(o.grandTotal),
    createdAt: o.createdAt.toISOString(),
  }));
  return {
    orders: mapped,
    nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null,
    range: { start: start.toISOString(), end: end.toISOString(), from: fromYmd, to: toYmd },
  };
}
