"use server";

import { prisma } from "@/lib/db/prisma";
import { requireSession } from "@/lib/auth/session";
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
  calcLineTax,
  fromFils,
  proportionalReturnFromSnapshot,
  sumOrderTaxWithCharges,
  toFils,
  totalsReconcile,
} from "@/lib/tax/vat";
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
import type { KotLineDiff, OrderDTO, OrderListDTO, PaymentMethod } from "@/lib/types";
import type { ReturnPrintLine } from "@/lib/print/types";
import { Prisma } from "@prisma/client";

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
};

function mapOrder(
  order: {
    id: string;
    orderNumber: string;
    tokenNumber: number;
    status: OrderDTO["status"];
    paymentMethod: PaymentMethod;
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
  }>,
  charges: {
    packagingChargeAed: number;
    extraChargeAed: number;
    extraChargeLabel?: string | null;
    chargeTaxRate: number;
  }
) {
  const taxLines = items.map((item) =>
    calcLineTax({
      unitPriceAed: item.unitPrice,
      qty: item.qty,
      taxRate: item.taxRate,
      taxInclusive: item.taxInclusive,
    })
  );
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
    subtotalExclTax: filsToDecimal(totals.subtotalExclTaxFils),
    totalTax: filsToDecimal(totals.totalTaxFils),
    grandTotal: filsToDecimal(totals.grandTotalFils),
  };
}

const BILL_TOO_LARGE = "Bill total exceeds AED 1,000,000 — split the order";
const billTooLarge = (grandTotal: Prisma.Decimal) => toFils(Number(grandTotal)) > MAX_BILL_FILS;

type CartLineInput = {
  productId: string;
  sku: string;
  name: string;
  nameAlt?: string | null;
  unitPrice: number;
  taxRate: number;
  taxInclusive: boolean;
  qty: number;
};

/** Enforce catalog price/tax — one lean IN query (no per-line fetches). */
async function authorizeCartItems(
  items: CartLineInput[]
): Promise<{ ok: true; items: CartLineInput[] } | { ok: false; error: string }> {
  const ids = [...new Set(items.map((i) => i.productId).filter(Boolean))];
  const skus = [...new Set(items.map((i) => i.sku).filter(Boolean))];
  const products = await prisma.product.findMany({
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
      price: true,
      taxRate: true,
      taxInclusive: true,
    },
  });
  const byId = new Map(products.map((p) => [p.id, p]));
  const bySku = new Map(products.map((p) => [p.sku, p]));

  const authorized: CartLineInput[] = [];
  for (const line of items) {
    const product = byId.get(line.productId) || bySku.get(line.sku);
    if (!product) {
      return { ok: false, error: `Product not found or inactive: ${line.sku || line.name}` };
    }
    authorized.push({
      productId: product.id,
      sku: product.sku,
      name: product.name,
      nameAlt: product.nameAlt,
      unitPrice: decimalToNumber(product.price),
      taxRate: decimalToNumber(product.taxRate),
      taxInclusive: product.taxInclusive,
      qty: line.qty,
    });
  }
  return { ok: true, items: authorized };
}

/**
 * Edit authorize: freeze price/tax/name from prior OrderItem snapshots for
 * SKUs already on the bill; catalog-price only brand-new lines.
 * Preserves cart line order.
 */
async function authorizeEditCartItems(
  items: CartLineInput[],
  existingItems: OrderItemRow[]
): Promise<{ ok: true; items: CartLineInput[] } | { ok: false; error: string }> {
  const snapByProductId = new Map(
    existingItems.filter((i) => i.productId).map((i) => [i.productId!, i])
  );
  const snapBySku = new Map(existingItems.map((i) => [i.sku, i]));

  const needCatalog: CartLineInput[] = [];
  const slots: Array<CartLineInput | null> = items.map((line) => {
    const snap = snapByProductId.get(line.productId) || snapBySku.get(line.sku);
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
      };
    }
    needCatalog.push(line);
    return null;
  });

  if (needCatalog.length === 0) {
    return { ok: true, items: slots as CartLineInput[] };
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

function computeKotDiffs(
  before: Array<{ sku: string; name: string; nameAlt: string | null; qty: number }>,
  after: Array<{ sku: string; name: string; nameAlt?: string | null; qty: number }>
): KotLineDiff[] {
  const map = new Map(before.map((b) => [b.sku, b]));
  const diffs: KotLineDiff[] = [];
  const seen = new Set<string>();

  for (const a of after) {
    seen.add(a.sku);
    const prev = map.get(a.sku);
    if (!prev) {
      diffs.push({ sku: a.sku, name: a.name, nameAlt: a.nameAlt, qty: a.qty, change: "ADDED" });
    } else if (a.qty > prev.qty) {
      diffs.push({
        sku: a.sku,
        name: a.name,
        nameAlt: a.nameAlt,
        qty: a.qty,
        previousQty: prev.qty,
        change: "INCREASED",
      });
    } else if (a.qty < prev.qty) {
      diffs.push({
        sku: a.sku,
        name: a.name,
        nameAlt: a.nameAlt,
        qty: a.qty,
        previousQty: prev.qty,
        change: "DECREASED",
      });
    } else {
      diffs.push({
        sku: a.sku,
        name: a.name,
        nameAlt: a.nameAlt,
        qty: a.qty,
        previousQty: prev.qty,
        change: "UNCHANGED",
      });
    }
  }

  for (const b of before) {
    if (!seen.has(b.sku)) {
      diffs.push({
        sku: b.sku,
        name: b.name,
        nameAlt: b.nameAlt,
        qty: 0,
        previousQty: b.qty,
        change: "REMOVED",
      });
    }
  }
  return diffs;
}

export async function createOrderAction(input: unknown) {
  const user = await requireSession();
  const rl = rateLimit(`order-create:${user.id}`, 60, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  const parsed = createOrderSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid order" };
  }

  const customer = validateCustomerCheckout({
    name: parsed.data.customerName || "",
    phone: parsed.data.customerPhone || "",
  });
  if (!customer.valid) {
    return { ok: false as const, error: customer.message || "Customer required" };
  }

  // Parallel: catalog authorize + cached tax rate (0 ShopSettings DB hit when warm)
  const [authorized, chargeTaxRate] = await Promise.all([
    authorizeCartItems(parsed.data.items),
    getDefaultTaxRateCached(),
  ]);
  if (!authorized.ok) return { ok: false as const, error: authorized.error };

  const built = buildOrderTotals(authorized.items, {
    packagingChargeAed: parsed.data.packagingChargeAed,
    extraChargeAed: parsed.data.extraChargeAed,
    extraChargeLabel: parsed.data.extraChargeLabel,
    chargeTaxRate,
  });
  if (billTooLarge(built.grandTotal)) return { ok: false as const, error: BILL_TOO_LARGE };
  // One instant for both the row and its rollup day (no split across Dubai midnight)
  const createdAt = new Date();
  const dateKey = dubaiDateKey(createdAt);
  const summaryDelta = orderCreateDelta({
    paymentMethod: parsed.data.paymentMethod,
    grandTotal: Number(built.grandTotal),
    totalTax: Number(built.totalTax),
    packagingGross: Number(built.packagingGross),
    packagingTax: Number(built.packagingTax),
    extraChargeGross: Number(built.extraChargeGross),
    extraChargeTax: Number(built.extraChargeTax),
  });

  const order = await prisma.$transaction(async (tx) => {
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
        status: "COMPLETED",
        paymentMethod: parsed.data.paymentMethod,
        customerName: customer.name ?? null,
        customerPhone: customer.phone ?? null,
        kitchenNotes: parsed.data.kitchenNotes
          ? sanitizeMultiline(parsed.data.kitchenNotes, 500)
          : null,
        packagingGross: built.packagingGross,
        packagingBaseExclTax: built.packagingBaseExclTax,
        packagingTax: built.packagingTax,
        extraChargeGross: built.extraChargeGross,
        extraChargeLabel: built.extraChargeLabel,
        extraChargeBaseExclTax: built.extraChargeBaseExclTax,
        extraChargeTax: built.extraChargeTax,
        subtotalExclTax: built.subtotalExclTax,
        totalTax: built.totalTax,
        grandTotal: built.grandTotal,
        createdById: user.id,
        items: { create: built.rows },
      },
      include: { items: true, createdBy: { select: { name: true } } },
    });

    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: "ORDER_CREATE",
        entityType: "Order",
        entityId: created.id,
        afterJson: { orderNumber: created.orderNumber, grandTotal: String(created.grandTotal) },
      },
    });

    await applyDailySummaryDelta(tx, dateKey, summaryDelta);

    return created;
  });

  return {
    ok: true as const,
    order: mapOrder(order),
    print: { customer: true, kot: true, kotMode: "NEW" as const },
  };
}

export async function editOrderAction(input: unknown) {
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
    include: { items: true, createdBy: { select: { name: true } } },
  });
  if (!existing) return { ok: false as const, error: "Order not found" };
  if (
    existing.status === "VOID" ||
    existing.status === "RETURNED" ||
    existing.status === "PARTIALLY_RETURNED"
  ) {
    return { ok: false as const, error: "Cannot edit voided or returned orders" };
  }

  const [authorized, chargeTaxRate] = await Promise.all([
    authorizeEditCartItems(parsed.data.items, existing.items),
    getDefaultTaxRateCached(),
  ]);
  if (!authorized.ok) return { ok: false as const, error: authorized.error };

  const built = buildOrderTotals(authorized.items, {
    packagingChargeAed: parsed.data.packagingChargeAed,
    extraChargeAed: parsed.data.extraChargeAed,
    extraChargeLabel: parsed.data.extraChargeLabel,
    chargeTaxRate,
  });
  if (billTooLarge(built.grandTotal)) return { ok: false as const, error: BILL_TOO_LARGE };
  const diffs = computeKotDiffs(
    existing.items.map((i) => ({
      sku: i.sku,
      name: i.name,
      nameAlt: i.nameAlt,
      qty: i.qty,
    })),
    authorized.items
  );
  const dateKey = dubaiDateKey(existing.createdAt);
  const summaryDelta = orderEditDelta({
    paymentMethod: parsed.data.paymentMethod,
    prevPaymentMethod: existing.paymentMethod,
    prevGrandTotal: decimalToNumber(existing.grandTotal),
    prevTotalTax: decimalToNumber(existing.totalTax),
    prevPackagingGross: decimalToNumber(existing.packagingGross),
    prevPackagingTax: decimalToNumber(existing.packagingTax),
    prevExtraGross: decimalToNumber(existing.extraChargeGross),
    prevExtraTax: decimalToNumber(existing.extraChargeTax),
    nextGrandTotal: Number(built.grandTotal),
    nextTotalTax: Number(built.totalTax),
    nextPackagingGross: Number(built.packagingGross),
    nextPackagingTax: Number(built.packagingTax),
    nextExtraGross: Number(built.extraChargeGross),
    nextExtraTax: Number(built.extraChargeTax),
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

      await tx.orderItem.deleteMany({ where: { orderId: existing.id } });
      const order = await tx.order.update({
        where: { id: existing.id },
        data: {
          status: "EDITED",
          paymentMethod: parsed.data.paymentMethod,
          customerName: customer.name ?? null,
          customerPhone: customer.phone ?? null,
          kitchenNotes: parsed.data.kitchenNotes
            ? sanitizeMultiline(parsed.data.kitchenNotes, 500)
            : null,
          packagingGross: built.packagingGross,
          packagingBaseExclTax: built.packagingBaseExclTax,
          packagingTax: built.packagingTax,
          extraChargeGross: built.extraChargeGross,
          extraChargeLabel: built.extraChargeLabel,
          extraChargeBaseExclTax: built.extraChargeBaseExclTax,
          extraChargeTax: built.extraChargeTax,
          subtotalExclTax: built.subtotalExclTax,
          totalTax: built.totalTax,
          grandTotal: built.grandTotal,
          updatedById: user.id,
          items: { create: built.rows },
        },
        include: { items: true, createdBy: { select: { name: true } } },
      });

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "ORDER_EDIT",
          entityType: "Order",
          entityId: order.id,
          beforeJson: {
            itemCount: existing.items.length,
            subtotalExclTax: decimalToString(existing.subtotalExclTax),
            totalTax: decimalToString(existing.totalTax),
            grandTotal: decimalToString(existing.grandTotal),
          },
          afterJson: {
            itemCount: order.items.length,
            subtotalExclTax: decimalToString(order.subtotalExclTax),
            totalTax: decimalToString(order.totalTax),
            grandTotal: decimalToString(order.grandTotal),
            diffs: diffs as unknown as Prisma.InputJsonValue,
          },
        },
      });

      await applyDailySummaryDelta(tx, dateKey, summaryDelta);

      return order;
    });
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : "Edit failed",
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
  const user = await requireSession();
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
        grandTotal: decimalToNumber(locked.grandTotal),
        totalTax: decimalToNumber(locked.totalTax),
        packagingGross: decimalToNumber(locked.packagingGross),
        packagingTax: decimalToNumber(locked.packagingTax),
        extraChargeGross: decimalToNumber(locked.extraChargeGross),
        extraChargeTax: decimalToNumber(locked.extraChargeTax),
      });

      const updated = await tx.order.update({
        where: { id: locked.id },
        data: { status: "VOID", updatedById: user.id },
        include: { items: true, createdBy: { select: { name: true } } },
      });

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "ORDER_VOID",
          entityType: "Order",
          entityId: updated.id,
          reason: sanitizeText(parsed.data.reason, 500),
          beforeJson: { status: locked.status },
          afterJson: { status: "VOID" },
        },
      });

      await applyDailySummaryDelta(tx, dateKey, summaryDelta);

      return updated;
    });
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : "Void failed",
    };
  }

  return { ok: true as const, order: mapOrder(order), print: { customer: false, kot: false } };
}

export async function processReturnAction(input: unknown) {
  const user = await requireSession();
  const rl = rateLimit(`order-return:${user.id}`, 30, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  const parsed = processReturnSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid return" };
  }

  const order = await prisma.order.findUnique({
    where: { id: parsed.data.orderId },
    include: { items: true, createdBy: { select: { name: true } } },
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
        tx.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } }),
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
      }> = [];

      const lines: ReturnPrintLine[] = [];
      let baseFils = 0;
      let taxFils = 0;
      let totalFils = 0;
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
        baseFils += prop.baseFils;
        taxFils += prop.taxFils;
        totalFils += prop.totalFils;
        returnRows.push({
          orderItemId: oi.id,
          sku: oi.sku,
          name: oi.name,
          qty: r.qty,
          lineBaseExclTax: filsToDecimal(-prop.baseFils),
          lineTax: filsToDecimal(-prop.taxFils),
          lineTotal: filsToDecimal(-prop.totalFils),
        });
        lines.push({
          name: oi.name,
          nameAlt: oi.nameAlt,
          qty: r.qty,
          taxRate: decimalToString(oi.taxRate),
          lineBaseExclTax: fromFils(-prop.baseFils).toFixed(2),
          lineTax: fromFils(-prop.taxFils).toFixed(2),
          lineTotal: fromFils(-prop.totalFils).toFixed(2),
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
          subtotalExclTax,
          totalTax,
          grandTotal,
          createdById: user.id,
          items: { create: returnRows },
        },
        include: { items: true },
      });

      const updated = await tx.order.update({
        where: { id: order.id },
        data: {
          status: fullReturn ? "RETURNED" : "PARTIALLY_RETURNED",
          updatedById: user.id,
        },
        include: { items: true, createdBy: { select: { name: true } } },
      });

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "ORDER_RETURN",
          entityType: "Order",
          entityId: order.id,
          reason,
          afterJson: { returnId: ret.id, fullReturn, grandTotal },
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
      fullReturn: result.fullReturn,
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
      customerName: true,
      customerPhone: true,
      packagingGross: true,
      extraChargeGross: true,
      extraChargeLabel: true,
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
    customerName: o.customerName,
    customerPhone: o.customerPhone,
    packagingGross: decimalToString(o.packagingGross),
    extraChargeGross: decimalToString(o.extraChargeGross),
    extraChargeLabel: o.extraChargeLabel,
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
