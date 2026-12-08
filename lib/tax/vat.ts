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

export function toFils(aed: number): number {
  return Math.round(Number(aed) * 100);
}

export function fromFils(fils: number): number {
  return Math.round(fils) / 100;
}

export function formatAedFromFils(fils: number): string {
  return fromFils(fils).toFixed(2);
}

/** Half-up VAT amount in fils from a taxable base (exclusive path). */
export function vatFromExclusiveBaseFils(baseFils: number, taxRate: number): number {
  const rate = Number(taxRate) || 0;
  if (rate === 0) return 0;
  return Math.round((baseFils * rate) / 100);
}

/**
 * Inclusive: VAT embedded in gross.
 * VAT = round(grossFils * rate / (100 + rate)); Net = gross − VAT
 */
export function vatFromInclusiveGrossFils(grossFils: number, taxRate: number): number {
  const rate = Number(taxRate) || 0;
  if (rate === 0) return 0;
  return Math.round((grossFils * rate) / (100 + rate));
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

/** Proportional return of a frozen line snapshot for `returnQty` units. */
export function proportionalReturnFromSnapshot(input: {
  soldQty: number;
  returnQty: number;
  lineBaseExclTaxAed: number;
  lineTaxAed: number;
  lineTotalAed: number;
}): { baseFils: number; taxFils: number; totalFils: number } {
  const sold = Math.max(1, Math.floor(input.soldQty));
  const qty = Math.max(0, Math.min(sold, Math.floor(input.returnQty)));
  const baseFils = Math.round((toFils(input.lineBaseExclTaxAed) * qty) / sold);
  const taxFils = Math.round((toFils(input.lineTaxAed) * qty) / sold);
  const totalFils = Math.round((toFils(input.lineTotalAed) * qty) / sold);
  return { baseFils, taxFils, totalFils };
}
