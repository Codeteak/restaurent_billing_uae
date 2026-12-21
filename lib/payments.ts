import { toFils } from "@/lib/tax/vat";
import type { PaymentMethod } from "@/lib/types";

/**
 * How a bill was paid. One type (CARD / CASH), or split: part cash, part card.
 * A split bill is stored as paymentMethod CARD + cashPaid (the cash part, AED);
 * the card part is always total − cashPaid, so the two can never disagree with the total.
 * Every cash / card figure (reports, drawer, PDF, prints) must come from `paymentParts`.
 */

type Amount = number | string | { toString(): string };

export type PaidBy = {
  paymentMethod: PaymentMethod;
  /** Cash part of a split bill; null / missing = one payment type. */
  cashPaid?: Amount | null;
  grandTotal: Amount;
};

export type PaymentParts = { cashFils: number; cardFils: number };

export const isSplitPayment = (o: Pick<PaidBy, "cashPaid">): boolean => o.cashPaid != null;

export function paymentParts(o: PaidBy): PaymentParts {
  const total = toFils(Number(o.grandTotal));
  if (o.cashPaid != null) {
    const cash = toFils(Number(o.cashPaid));
    return { cashFils: cash, cardFils: total - cash };
  }
  return o.paymentMethod === "CASH" ? { cashFils: total, cardFils: 0 } : { cashFils: 0, cardFils: total };
}

/** Why this cash part is not allowed on this bill, or null when it is fine. */
export function splitPaymentError(cashFils: number, totalFils: number): string | null {
  if (!(cashFils > 0)) return "Type how much the customer paid in cash";
  if (cashFils >= totalFils) {
    return `Cash part must be less than the bill total ${(totalFils / 100).toFixed(2)}. If all is paid in cash, choose CASH`;
  }
  return null;
}

/**
 * A refund on a split bill, taken from what is still left of each part.
 * `first` is used up before the other one; a full refund always gives back both exactly.
 */
export function splitRefund(input: {
  refundFils: number;
  cashLeftFils: number;
  cardLeftFils: number;
  first: PaymentMethod;
}): PaymentParts {
  const { refundFils, cashLeftFils, cardLeftFils, first } = input;
  if (first === "CASH") {
    const cashFils = Math.min(refundFils, Math.max(0, cashLeftFils));
    return { cashFils, cardFils: refundFils - cashFils };
  }
  const cardFils = Math.min(refundFils, Math.max(0, cardLeftFils));
  return { cashFils: refundFils - cardFils, cardFils };
}

/** "CARD", "CASH" or "CASH + CARD" (bill lists, receipt). */
export const paymentLabel = (o: Pick<PaidBy, "paymentMethod" | "cashPaid">): string =>
  isSplitPayment(o) ? "CASH + CARD" : o.paymentMethod;

/** "Cash 20.00 + Card 40.00" for a split bill, else null. */
export function splitText(o: PaidBy): string | null {
  if (!isSplitPayment(o)) return null;
  const { cashFils, cardFils } = paymentParts(o);
  return `Cash ${(cashFils / 100).toFixed(2)} + Card ${(cardFils / 100).toFixed(2)}`;
}
