/**
 * UAE FTA VAT math using integer fils (1 AED = 100 fils).
 * Half-up rounding via Math.round on fils.
 *
 * Inclusive (VATP006-style):
 *   VAT = round(Gross × rate / (100 + rate))
 *   Net = Gross − VAT
 * Exclusive:
 *   VAT = round(Unit × rate / 100)
 *   LineTotal = (Unit + VAT) × qty
 */

export type TaxLineInput = {
  unitPriceAed: number;
  qty: number;
  taxRate: number;
  taxInclusive: boolean;
};

export type TaxLineResult = {
  unitPriceFils: number;
  qty: number;
  taxRate: number;
  taxInclusive: boolean;
  unitBaseFils: number;
  unitTaxFils: number;
  lineBaseExclTaxFils: number;
  lineTaxFils: number;
  lineTotalFils: number;
};

export type OrderTaxTotals = {
  subtotalExclTaxFils: number;
  totalTaxFils: number;
  grandTotalFils: number;
};

/**
 * AED → fils, half-up away from zero on the decimal value (same as Postgres
 * NUMERIC(…,2) rounding). `1.005 * 100` is 100.4999… in binary floats, so the
 * shift is done on the decimal string instead.
 */
export function toFils(aed: number): number {
  const n = Number(aed);
  if (!Number.isFinite(n)) return 0;
  const abs = Math.abs(n);
  const str = String(abs);
  const shifted = str.includes("e") ? abs * 100 : Number(`${str}e2`);
  const fils = Math.round(shifted);
  return n < 0 ? -fils : fils;
}

/** Normalise any AED amount to exactly 2 dp (what the DB stores and billing uses). */
export function roundAed(aed: number): number {
  return toFils(aed) / 100;
}

/** Tax rate in basis points (5% → 500) so VAT math stays in integers. */
function rateBasisPoints(taxRate: number): number {
  const rate = Number(taxRate) || 0;
  return rate > 0 ? Math.round(rate * 100) : 0;
}

/** round-half-up(numerator / denominator) for non-negative integers, no float division. */
function divHalfUp(numerator: number, denominator: number): number {
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

export function fromFils(fils: number): number {
  return Math.round(fils) / 100;
}

export function formatAedFromFils(fils: number): string {
  return fromFils(fils).toFixed(2);
}

/** Half-up VAT amount in fils from a taxable base (exclusive path). */
export function vatFromExclusiveBaseFils(baseFils: number, taxRate: number): number {
  const bp = rateBasisPoints(taxRate);
  if (bp === 0 || baseFils <= 0) return 0;
  return divHalfUp(baseFils * bp, 10_000);
}

/**
 * Inclusive: VAT embedded in gross.
 * VAT = round(grossFils * rate / (100 + rate)); Net = gross − VAT
 */
export function vatFromInclusiveGrossFils(grossFils: number, taxRate: number): number {
  const bp = rateBasisPoints(taxRate);
  if (bp === 0 || grossFils <= 0) return 0;
  return divHalfUp(grossFils * bp, 10_000 + bp);
}

/** Case A inclusive / Case B exclusive — unit then × qty. */
export function calcLineTax(input: TaxLineInput): TaxLineResult {
  const qty = Math.max(0, Math.floor(input.qty));
  const taxRate = Number(input.taxRate) || 0;
  const unitPriceFils = toFils(input.unitPriceAed);

  let unitBaseFils: number;
  let unitTaxFils: number;
  let lineTotalFils: number;

  if (input.taxInclusive) {
    unitTaxFils = vatFromInclusiveGrossFils(unitPriceFils, taxRate);
    unitBaseFils = unitPriceFils - unitTaxFils;
    lineTotalFils = unitPriceFils * qty;
  } else {
    unitBaseFils = unitPriceFils;
    unitTaxFils = vatFromExclusiveBaseFils(unitPriceFils, taxRate);
    lineTotalFils = (unitPriceFils + unitTaxFils) * qty;
  }

  return {
    unitPriceFils,
    qty,
    taxRate,
    taxInclusive: input.taxInclusive,
    unitBaseFils,
    unitTaxFils,
    lineBaseExclTaxFils: unitBaseFils * qty,
    lineTaxFils: unitTaxFils * qty,
    lineTotalFils,
  };
}

export function sumOrderTax(lines: TaxLineResult[]): OrderTaxTotals {
  const subtotalExclTaxFils = lines.reduce((s, l) => s + l.lineBaseExclTaxFils, 0);
  const totalTaxFils = lines.reduce((s, l) => s + l.lineTaxFils, 0);
  const grandTotalFils = lines.reduce((s, l) => s + l.lineTotalFils, 0);
  return { subtotalExclTaxFils, totalTaxFils, grandTotalFils };
}

export type InclusiveChargeSplit = {
  baseFils: number;
  taxFils: number;
  grossFils: number;
};

/** Split a VAT-inclusive order-level charge (packaging / extra) into net + VAT. */
export function splitInclusiveChargeFils(grossAed: number, taxRate: number): InclusiveChargeSplit {
  const grossFils = Math.max(0, toFils(Number(grossAed) || 0));
  if (grossFils === 0) return { baseFils: 0, taxFils: 0, grossFils: 0 };
  const taxFils = vatFromInclusiveGrossFils(grossFils, taxRate);
  return { baseFils: grossFils - taxFils, taxFils, grossFils };
}

/** Items + VAT-inclusive packaging/extra — keeps subtotal + tax === grand in fils. */
export function sumOrderTaxWithCharges(
  lines: TaxLineResult[],
  charges: { packagingGrossAed: number; extraChargeGrossAed: number; taxRate: number }
): OrderTaxTotals & {
  packaging: InclusiveChargeSplit;
  extra: InclusiveChargeSplit;
} {
  const items = sumOrderTax(lines);
  const packaging = splitInclusiveChargeFils(charges.packagingGrossAed, charges.taxRate);
  const extra = splitInclusiveChargeFils(charges.extraChargeGrossAed, charges.taxRate);
  return {
    packaging,
    extra,
    subtotalExclTaxFils: items.subtotalExclTaxFils + packaging.baseFils + extra.baseFils,
    totalTaxFils: items.totalTaxFils + packaging.taxFils + extra.taxFils,
    grandTotalFils: items.grandTotalFils + packaging.grossFils + extra.grossFils,
  };
}

// ─── Bill discount (admin or cashier) ─────────────────────────────────────────────
//
// A discount given at the time of sale lowers the taxable value (FTA), so it is
// spread over the item lines and each line's net + VAT is reduced. Packaging and
// the extra charge are never discounted. Stored line totals are AFTER discount,
// so returns (proportional to the stored line) refund exactly what was paid and
// item / product reports add up to the bill totals.

export type BillDiscountType = "PERCENT" | "AMOUNT";
export type BillDiscount = { type: BillDiscountType; value: number };

export type DiscountedTaxLine = TaxLineResult & {
  /** VAT-inclusive discount taken off this line (fils). */
  discountFils: number;
  /** VAT part of that discount (fils). */
  discountTaxFils: number;
};

export type DiscountSplit = { grossFils: number; baseFils: number; taxFils: number };

/** Active discount, or null when there is none (0 / empty / not a number). */
export function normalizeBillDiscount(d: Partial<BillDiscount> | null | undefined): BillDiscount | null {
  if (!d || (d.type !== "PERCENT" && d.type !== "AMOUNT")) return null;
  const value = Number(d.value);
  if (!Number.isFinite(value) || value <= 0) return null;
  return { type: d.type, value: d.type === "PERCENT" ? Math.min(100, Math.round(value * 100) / 100) : roundAed(value) };
}

/** VAT-inclusive discount (fils) on an items total; never more than the items total. */
export function billDiscountFils(itemsGrossFils: number, discount: BillDiscount | null | undefined): number {
  const d = normalizeBillDiscount(discount);
  if (!d || itemsGrossFils <= 0) return 0;
  if (d.type === "PERCENT") {
    const bp = Math.round(d.value * 100); // 12.5% → 1250
    return Math.min(itemsGrossFils, divHalfUp(itemsGrossFils * bp, 10_000));
  }
  return Math.min(itemsGrossFils, toFils(d.value));
}

/**
 * Spread `discountFils` over the lines in proportion to each line total
 * (largest remainder, so the shares add up to the discount exactly), then
 * take the VAT part off each line. Every line keeps base + VAT === total.
 */
export function allocateBillDiscount(lines: TaxLineResult[], discountFils: number): DiscountedTaxLine[] {
  const totalGross = lines.reduce((s, l) => s + Math.max(0, l.lineTotalFils), 0);
  const D = Math.max(0, Math.min(Math.floor(discountFils), totalGross));
  if (D === 0 || totalGross === 0) {
    return lines.map((l) => ({ ...l, discountFils: 0, discountTaxFils: 0 }));
  }
  // BigInt: discount × line total can pass 2^53 on a very large bill
  const G = BigInt(totalGross);
  const shares = lines.map((l, idx) => {
    const num = BigInt(D) * BigInt(Math.max(0, l.lineTotalFils));
    return { idx, share: Number(num / G), rem: num % G };
  });
  let left = D - shares.reduce((s, x) => s + x.share, 0);
  const byRemainder = [...shares].sort((a, b) => (a.rem === b.rem ? a.idx - b.idx : a.rem > b.rem ? -1 : 1));
  for (const s of byRemainder) {
    if (left <= 0) break;
    s.share += 1;
    left -= 1;
  }

  return lines.map((l, idx) => {
    const share = shares[idx]!.share;
    if (share <= 0) return { ...l, discountFils: 0, discountTaxFils: 0 };
    let discountTax: number;
    if (share >= l.lineTotalFils) {
      discountTax = l.lineTaxFils; // whole line free: no VAT left on it
    } else {
      discountTax = Math.min(l.lineTaxFils, vatFromInclusiveGrossFils(share, l.taxRate));
      // never take more net off than the line has (1-fil rounding on near-free lines)
      if (share - discountTax > l.lineBaseExclTaxFils) discountTax = share - l.lineBaseExclTaxFils;
    }
    return {
      ...l,
      lineTotalFils: l.lineTotalFils - share,
      lineTaxFils: l.lineTaxFils - discountTax,
      lineBaseExclTaxFils: l.lineBaseExclTaxFils - (share - discountTax),
      discountFils: share,
      discountTaxFils: discountTax,
    };
  });
}

/** Lines after the bill discount + the discount split (gross / net / VAT). */
export function applyBillDiscount(
  lines: TaxLineResult[],
  discount: BillDiscount | null | undefined
): { lines: DiscountedTaxLine[]; discount: DiscountSplit } {
  const itemsGross = lines.reduce((s, l) => s + l.lineTotalFils, 0);
  const out = allocateBillDiscount(lines, billDiscountFils(itemsGross, discount));
  const grossFils = out.reduce((s, l) => s + l.discountFils, 0);
  const taxFils = out.reduce((s, l) => s + l.discountTaxFils, 0);
  return { lines: out, discount: { grossFils, taxFils, baseFils: grossFils - taxFils } };
}

/** Assert invoice identity: subtotal + tax === grand (exact fils). */
export function totalsReconcile(totals: OrderTaxTotals): boolean {
  return totals.subtotalExclTaxFils + totals.totalTaxFils === totals.grandTotalFils;
}

/** Live preview for product form: base, vat, shelf/receipt for qty=1 */
export function previewUnitPrice(unitPriceAed: number, taxRate: number, taxInclusive: boolean) {
  const line = calcLineTax({ unitPriceAed, qty: 1, taxRate, taxInclusive });
  return {
    baseAed: fromFils(line.unitBaseFils),
    vatAed: fromFils(line.unitTaxFils),
    shelfOrReceiptAed: fromFils(
      taxInclusive ? line.unitPriceFils : line.unitPriceFils + line.unitTaxFils
    ),
  };
}

/**
 * Proportional return of a frozen line snapshot for `returnQty` units after
 * `priorReturnedQty` units were already refunded.
 *
 * Amounts are cumulative differences — refund(k) = share(prior + k) − share(prior) —
 * so any sequence of partial returns sums to exactly the original line base,
 * VAT and total. Base is residual so `baseFils + taxFils === totalFils`.
 */
export function proportionalReturnFromSnapshot(input: {
  soldQty: number;
  returnQty: number;
  priorReturnedQty?: number;
  lineBaseExclTaxAed: number;
  lineTaxAed: number;
  lineTotalAed: number;
}): { baseFils: number; taxFils: number; totalFils: number } {
  const sold = Math.max(1, Math.floor(input.soldQty));
  const prior = Math.max(0, Math.min(sold, Math.floor(input.priorReturnedQty ?? 0)));
  const qty = Math.max(0, Math.min(sold - prior, Math.floor(input.returnQty)));
  const lineTotalFils = Math.abs(toFils(input.lineTotalAed));
  const lineTaxFils = Math.abs(toFils(input.lineTaxAed));
  const share = (fils: number, units: number) =>
    units >= sold ? fils : divHalfUp(fils * units, sold);
  const totalFils = share(lineTotalFils, prior + qty) - share(lineTotalFils, prior);
  const taxFils = share(lineTaxFils, prior + qty) - share(lineTaxFils, prior);
  return { baseFils: totalFils - taxFils, taxFils, totalFils };
}
