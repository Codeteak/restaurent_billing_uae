import type { PaymentMethod, Prisma } from "@prisma/client";
import { paymentParts } from "@/lib/payments";
import { toFils } from "@/lib/tax/vat";

export type DailySummaryDelta = {
  totalOrders?: number;
  cardOrders?: number;
  cashOrders?: number;
  grossSalesFils?: number;
  netSalesFils?: number;
  totalVatFils?: number;
  cardSalesFils?: number;
  cashSalesFils?: number;
  returnsCount?: number;
  returnsTotalFils?: number;
  returnsVatFils?: number;
  packagingGrossFils?: number;
  packagingVatFils?: number;
  extraGrossFils?: number;
  extraVatFils?: number;
  /** Discount given on bills (VAT-incl.) and the number of discounted bills. */
  discountFils?: number;
  discountOrders?: number;
};

export function aedToFils(aed: number | string | { toString(): string }): number {
  return toFils(Number(aed));
}

export function orderCreateDelta(input: {
  paymentMethod: PaymentMethod;
  /** Cash part of a split bill (counted as one card and one cash payment, still one bill). */
  cashPaid?: number | null;
  grandTotal: number | string;
  totalTax: number | string;
  packagingGross?: number | string;
  packagingTax?: number | string;
  extraChargeGross?: number | string;
  extraChargeTax?: number | string;
  discountGross?: number | string;
}): DailySummaryDelta {
  const gross = aedToFils(input.grandTotal);
  const discount = Math.abs(aedToFils(input.discountGross ?? 0));
  const vat = aedToFils(input.totalTax);
  const paid = paymentParts(input);
  const split = input.cashPaid != null;
  const card = input.paymentMethod === "CARD";
  return {
    totalOrders: 1,
    cardOrders: card || split ? 1 : 0,
    cashOrders: !card || split ? 1 : 0,
    grossSalesFils: gross,
    netSalesFils: gross,
    totalVatFils: vat,
    cardSalesFils: paid.cardFils,
    cashSalesFils: paid.cashFils,
    packagingGrossFils: aedToFils(input.packagingGross ?? 0),
    packagingVatFils: aedToFils(input.packagingTax ?? 0),
    extraGrossFils: aedToFils(input.extraChargeGross ?? 0),
    extraVatFils: aedToFils(input.extraChargeTax ?? 0),
    discountFils: discount,
    discountOrders: discount > 0 ? 1 : 0,
  };
}

/** Apply when voiding a non-void completed/edited order (reverse create). */
export function orderVoidDelta(input: {
  paymentMethod: PaymentMethod;
  /** Cash part of a split bill (counted as one card and one cash payment, still one bill). */
  cashPaid?: number | null;
  grandTotal: number | string;
  totalTax: number | string;
  packagingGross?: number | string;
  packagingTax?: number | string;
  extraChargeGross?: number | string;
  extraChargeTax?: number | string;
  discountGross?: number | string;
}): DailySummaryDelta {
  const d = orderCreateDelta(input);
  return {
    totalOrders: -(d.totalOrders || 0),
    cardOrders: -(d.cardOrders || 0),
    cashOrders: -(d.cashOrders || 0),
    grossSalesFils: -(d.grossSalesFils || 0),
    netSalesFils: -(d.netSalesFils || 0),
    totalVatFils: -(d.totalVatFils || 0),
    cardSalesFils: -(d.cardSalesFils || 0),
    cashSalesFils: -(d.cashSalesFils || 0),
    packagingGrossFils: -(d.packagingGrossFils || 0),
    packagingVatFils: -(d.packagingVatFils || 0),
    extraGrossFils: -(d.extraGrossFils || 0),
    extraVatFils: -(d.extraVatFils || 0),
    discountFils: -(d.discountFils || 0),
    discountOrders: -(d.discountOrders || 0),
  };
}

/** Edit: reverse previous totals, apply new (same Dubai day). */
export function orderEditDelta(input: {
  paymentMethod: PaymentMethod;
  prevGrandTotal: number | string;
  prevTotalTax: number | string;
  prevPaymentMethod: PaymentMethod;
  cashPaid?: number | null;
  prevCashPaid?: number | null;
  prevPackagingGross?: number | string;
  prevPackagingTax?: number | string;
  prevExtraGross?: number | string;
  prevExtraTax?: number | string;
  prevDiscountGross?: number | string;
  nextGrandTotal: number | string;
  nextTotalTax: number | string;
  nextPackagingGross?: number | string;
  nextPackagingTax?: number | string;
  nextExtraGross?: number | string;
  nextExtraTax?: number | string;
  nextDiscountGross?: number | string;
}): DailySummaryDelta {
  const prev = orderVoidDelta({
    paymentMethod: input.prevPaymentMethod,
    cashPaid: input.prevCashPaid,
    grandTotal: input.prevGrandTotal,
    totalTax: input.prevTotalTax,
    packagingGross: input.prevPackagingGross,
    packagingTax: input.prevPackagingTax,
    extraChargeGross: input.prevExtraGross,
    extraChargeTax: input.prevExtraTax,
    discountGross: input.prevDiscountGross,
  });
  const next = orderCreateDelta({
    paymentMethod: input.paymentMethod,
    cashPaid: input.cashPaid,
    grandTotal: input.nextGrandTotal,
    totalTax: input.nextTotalTax,
    packagingGross: input.nextPackagingGross,
    packagingTax: input.nextPackagingTax,
    extraChargeGross: input.nextExtraGross,
    extraChargeTax: input.nextExtraTax,
    discountGross: input.nextDiscountGross,
  });
  return {
    totalOrders: (prev.totalOrders || 0) + (next.totalOrders || 0),
    cardOrders: (prev.cardOrders || 0) + (next.cardOrders || 0),
    cashOrders: (prev.cashOrders || 0) + (next.cashOrders || 0),
    grossSalesFils: (prev.grossSalesFils || 0) + (next.grossSalesFils || 0),
    netSalesFils: (prev.netSalesFils || 0) + (next.netSalesFils || 0),
    totalVatFils: (prev.totalVatFils || 0) + (next.totalVatFils || 0),
    cardSalesFils: (prev.cardSalesFils || 0) + (next.cardSalesFils || 0),
    cashSalesFils: (prev.cashSalesFils || 0) + (next.cashSalesFils || 0),
    packagingGrossFils: (prev.packagingGrossFils || 0) + (next.packagingGrossFils || 0),
    packagingVatFils: (prev.packagingVatFils || 0) + (next.packagingVatFils || 0),
    extraGrossFils: (prev.extraGrossFils || 0) + (next.extraGrossFils || 0),
    extraVatFils: (prev.extraVatFils || 0) + (next.extraVatFils || 0),
    discountFils: (prev.discountFils || 0) + (next.discountFils || 0),
    discountOrders: (prev.discountOrders || 0) + (next.discountOrders || 0),
  };
}

export function returnDelta(input: {
  returnsCount?: number;
  grandTotal: number | string;
  totalTax: number | string;
  /** Signed as stored on Return rows (≤ 0). */
  packagingGross?: number | string;
  packagingTax?: number | string;
  extraChargeGross?: number | string;
  extraChargeTax?: number | string;
}): DailySummaryDelta {
  const total = Math.abs(aedToFils(input.grandTotal));
  const vat = Math.abs(aedToFils(input.totalTax));
  return {
    returnsCount: input.returnsCount ?? 1,
    returnsTotalFils: total,
    returnsVatFils: vat,
    netSalesFils: -total,
    totalVatFils: -vat,
    // Return fee fields are already signed negative on full return
    packagingGrossFils: aedToFils(input.packagingGross ?? 0),
    packagingVatFils: aedToFils(input.packagingTax ?? 0),
    extraGrossFils: aedToFils(input.extraChargeGross ?? 0),
    extraVatFils: aedToFils(input.extraChargeTax ?? 0),
  };
}

type Tx = Prisma.TransactionClient;

/** Atomic UPSERT increment for one Dubai dateKey. */
export async function applyDailySummaryDelta(
  tx: Tx,
  dateKey: string,
  delta: DailySummaryDelta
): Promise<void> {
  const d = {
    totalOrders: delta.totalOrders ?? 0,
    cardOrders: delta.cardOrders ?? 0,
    cashOrders: delta.cashOrders ?? 0,
    grossSalesFils: delta.grossSalesFils ?? 0,
    netSalesFils: delta.netSalesFils ?? 0,
    totalVatFils: delta.totalVatFils ?? 0,
    cardSalesFils: delta.cardSalesFils ?? 0,
    cashSalesFils: delta.cashSalesFils ?? 0,
    returnsCount: delta.returnsCount ?? 0,
    returnsTotalFils: delta.returnsTotalFils ?? 0,
    returnsVatFils: delta.returnsVatFils ?? 0,
    packagingGrossFils: delta.packagingGrossFils ?? 0,
    packagingVatFils: delta.packagingVatFils ?? 0,
    extraGrossFils: delta.extraGrossFils ?? 0,
    extraVatFils: delta.extraVatFils ?? 0,
    discountFils: delta.discountFils ?? 0,
    discountOrders: delta.discountOrders ?? 0,
  };

  if (Object.values(d).every((v) => v === 0)) return;

  await tx.$executeRaw`
    INSERT INTO "DailySalesSummary" (
      "dateKey",
      "totalOrders", "cardOrders", "cashOrders",
      "grossSalesFils", "netSalesFils", "totalVatFils",
      "cardSalesFils", "cashSalesFils",
      "returnsCount", "returnsTotalFils", "returnsVatFils",
      "packagingGrossFils", "packagingVatFils",
      "extraGrossFils", "extraVatFils",
      "discountFils", "discountOrders",
      "updatedAt"
    ) VALUES (
      ${dateKey},
      ${d.totalOrders}, ${d.cardOrders}, ${d.cashOrders},
      ${d.grossSalesFils}, ${d.netSalesFils}, ${d.totalVatFils},
      ${d.cardSalesFils}, ${d.cashSalesFils},
      ${d.returnsCount}, ${d.returnsTotalFils}, ${d.returnsVatFils},
      ${d.packagingGrossFils}, ${d.packagingVatFils},
      ${d.extraGrossFils}, ${d.extraVatFils},
      ${d.discountFils}, ${d.discountOrders},
      NOW()
    )
    ON CONFLICT ("dateKey") DO UPDATE SET
      "totalOrders" = "DailySalesSummary"."totalOrders" + EXCLUDED."totalOrders",
      "cardOrders" = "DailySalesSummary"."cardOrders" + EXCLUDED."cardOrders",
      "cashOrders" = "DailySalesSummary"."cashOrders" + EXCLUDED."cashOrders",
      "grossSalesFils" = "DailySalesSummary"."grossSalesFils" + EXCLUDED."grossSalesFils",
      "netSalesFils" = "DailySalesSummary"."netSalesFils" + EXCLUDED."netSalesFils",
      "totalVatFils" = "DailySalesSummary"."totalVatFils" + EXCLUDED."totalVatFils",
      "cardSalesFils" = "DailySalesSummary"."cardSalesFils" + EXCLUDED."cardSalesFils",
      "cashSalesFils" = "DailySalesSummary"."cashSalesFils" + EXCLUDED."cashSalesFils",
      "returnsCount" = "DailySalesSummary"."returnsCount" + EXCLUDED."returnsCount",
      "returnsTotalFils" = "DailySalesSummary"."returnsTotalFils" + EXCLUDED."returnsTotalFils",
      "returnsVatFils" = "DailySalesSummary"."returnsVatFils" + EXCLUDED."returnsVatFils",
      "packagingGrossFils" = "DailySalesSummary"."packagingGrossFils" + EXCLUDED."packagingGrossFils",
      "packagingVatFils" = "DailySalesSummary"."packagingVatFils" + EXCLUDED."packagingVatFils",
      "extraGrossFils" = "DailySalesSummary"."extraGrossFils" + EXCLUDED."extraGrossFils",
      "extraVatFils" = "DailySalesSummary"."extraVatFils" + EXCLUDED."extraVatFils",
      "discountFils" = "DailySalesSummary"."discountFils" + EXCLUDED."discountFils",
      "discountOrders" = "DailySalesSummary"."discountOrders" + EXCLUDED."discountOrders",
      "updatedAt" = NOW()
  `;
}
