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
