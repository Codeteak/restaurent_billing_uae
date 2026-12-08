import type { PaymentMethod, Prisma } from "@prisma/client";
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
};

export function aedToFils(aed: number | string | { toString(): string }): number {
  return toFils(Number(aed));
}

export function orderCreateDelta(input: {
  paymentMethod: PaymentMethod;
  grandTotal: number | string;
  totalTax: number | string;
}): DailySummaryDelta {
  const gross = aedToFils(input.grandTotal);
  const vat = aedToFils(input.totalTax);
  const card = input.paymentMethod === "CARD";
  return {
    totalOrders: 1,
    cardOrders: card ? 1 : 0,
    cashOrders: card ? 0 : 1,
    grossSalesFils: gross,
    netSalesFils: gross,
    totalVatFils: vat,
    cardSalesFils: card ? gross : 0,
    cashSalesFils: card ? 0 : gross,
  };
}

/** Apply when voiding a non-void completed/edited order (reverse create). */
export function orderVoidDelta(input: {
  paymentMethod: PaymentMethod;
  grandTotal: number | string;
  totalTax: number | string;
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
  };
}

/** Edit: reverse previous totals, apply new (same Dubai day). */
export function orderEditDelta(input: {
  paymentMethod: PaymentMethod;
  prevGrandTotal: number | string;
  prevTotalTax: number | string;
  prevPaymentMethod: PaymentMethod;
  nextGrandTotal: number | string;
  nextTotalTax: number | string;
}): DailySummaryDelta {
  const prev = orderVoidDelta({
    paymentMethod: input.prevPaymentMethod,
    grandTotal: input.prevGrandTotal,
    totalTax: input.prevTotalTax,
  });
  const next = orderCreateDelta({
    paymentMethod: input.paymentMethod,
    grandTotal: input.nextGrandTotal,
    totalTax: input.nextTotalTax,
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
  };
}

export function returnDelta(input: {
  returnsCount?: number;
  grandTotal: number | string;
  totalTax: number | string;
}): DailySummaryDelta {
  // Return rows store negative grandTotal/tax; rollup stores positive returns magnitude
  const total = Math.abs(aedToFils(input.grandTotal));
  const vat = Math.abs(aedToFils(input.totalTax));
  return {
    returnsCount: input.returnsCount ?? 1,
    returnsTotalFils: total,
    returnsVatFils: vat,
    netSalesFils: -total,
    totalVatFils: -vat,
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
  };

  if (Object.values(d).every((v) => v === 0)) return;

  await tx.$executeRaw`
    INSERT INTO "DailySalesSummary" (
      "dateKey",
      "totalOrders", "cardOrders", "cashOrders",
      "grossSalesFils", "netSalesFils", "totalVatFils",
      "cardSalesFils", "cashSalesFils",
      "returnsCount", "returnsTotalFils", "returnsVatFils",
      "updatedAt"
    ) VALUES (
      ${dateKey},
      ${d.totalOrders}, ${d.cardOrders}, ${d.cashOrders},
      ${d.grossSalesFils}, ${d.netSalesFils}, ${d.totalVatFils},
      ${d.cardSalesFils}, ${d.cashSalesFils},
      ${d.returnsCount}, ${d.returnsTotalFils}, ${d.returnsVatFils},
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
      "updatedAt" = NOW()
  `;
}
