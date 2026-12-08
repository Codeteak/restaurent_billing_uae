import { describe, expect, it } from "vitest";
import {
  calcLineTax,
  fromFils,
  previewUnitPrice,
  proportionalReturnFromSnapshot,
  splitInclusiveChargeFils,
  sumOrderTax,
  sumOrderTaxWithCharges,
  toFils,
  totalsReconcile,
  vatFromInclusiveGrossFils,
} from "./vat";

describe("UAE FTA fils VAT (VATP006-style)", () => {
  it("converts aed <-> fils safely", () => {
    expect(toFils(10.5)).toBe(1050);
    expect(toFils(10.555)).toBe(1056);
    expect(fromFils(1050)).toBe(10.5);
  });

  it("Scenario A inclusive 105 @ 5% → base 100, vat 5, line 105 (never 110.25)", () => {
    const line = calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true });
    expect(fromFils(line.unitBaseFils)).toBe(100);
    expect(fromFils(line.unitTaxFils)).toBe(5);
    expect(fromFils(line.lineTotalFils)).toBe(105);
    // VAT-first formula
    expect(vatFromInclusiveGrossFils(10500, 5)).toBe(500);
  });

  it("Scenario B exclusive 100 @ 5% → base 100, vat 5, line 105", () => {
    const line = calcLineTax({ unitPriceAed: 100, qty: 1, taxRate: 5, taxInclusive: false });
    expect(fromFils(line.unitBaseFils)).toBe(100);
    expect(fromFils(line.unitTaxFils)).toBe(5);
    expect(fromFils(line.lineTotalFils)).toBe(105);
  });

  it("Scenario C zero-rated", () => {
    const inc = calcLineTax({ unitPriceAed: 20, qty: 1, taxRate: 0, taxInclusive: true });
    expect(inc.unitTaxFils).toBe(0);
    expect(inc.lineTotalFils).toBe(2000);
    const exc = calcLineTax({ unitPriceAed: 20, qty: 1, taxRate: 0, taxInclusive: false });
    expect(exc.unitTaxFils).toBe(0);
    expect(Number.isNaN(exc.unitTaxFils)).toBe(false);
  });

  it("custom 10% inclusive", () => {
    const line = calcLineTax({ unitPriceAed: 110, qty: 1, taxRate: 10, taxInclusive: true });
    expect(fromFils(line.unitBaseFils)).toBe(100);
    expect(fromFils(line.unitTaxFils)).toBe(10);
  });

  it("Scenario D mixed odd-decimal cart reconciles to the fil", () => {
    // AED 14.75 inclusive × 3 + AED 19.33 exclusive × 2 @ 5%
    const lines = [
      calcLineTax({ unitPriceAed: 14.75, qty: 3, taxRate: 5, taxInclusive: true }),
      calcLineTax({ unitPriceAed: 19.33, qty: 2, taxRate: 5, taxInclusive: false }),
    ];
    const totals = sumOrderTax(lines);
    expect(totalsReconcile(totals)).toBe(true);
    expect(totals.grandTotalFils).toBe(lines[0].lineTotalFils + lines[1].lineTotalFils);
  });

  it("preview matches inclusive/exclusive shelf price", () => {
    const inc = previewUnitPrice(105, 5, true);
    expect(inc.baseAed).toBe(100);
    expect(inc.vatAed).toBe(5);
    expect(inc.shelfOrReceiptAed).toBe(105);
    const exc = previewUnitPrice(100, 5, false);
    expect(exc.shelfOrReceiptAed).toBe(105);
  });

  it("partial return proportional VAT from snapshot", () => {
    // Line: 2 × inclusive 105 → base 200, vat 10, total 210
    const line = calcLineTax({ unitPriceAed: 105, qty: 2, taxRate: 5, taxInclusive: true });
    const ret = proportionalReturnFromSnapshot({
      soldQty: 2,
      returnQty: 1,
      lineBaseExclTaxAed: fromFils(line.lineBaseExclTaxFils),
      lineTaxAed: fromFils(line.lineTaxFils),
      lineTotalAed: fromFils(line.lineTotalFils),
    });
    expect(ret.baseFils).toBe(10000);
    expect(ret.taxFils).toBe(500);
    expect(ret.totalFils).toBe(10500);
  });

  it("inclusive packaging 2.10 @ 5% → net 2.00 VAT 0.10", () => {
    const split = splitInclusiveChargeFils(2.1, 5);
    expect(fromFils(split.baseFils)).toBe(2);
    expect(fromFils(split.taxFils)).toBe(0.1);
    expect(fromFils(split.grossFils)).toBe(2.1);
  });

  it("items + packaging + extra reconcile", () => {
    const lines = [calcLineTax({ unitPriceAed: 42, qty: 1, taxRate: 5, taxInclusive: true })];
    const totals = sumOrderTaxWithCharges(lines, {
      packagingGrossAed: 2.1,
      extraChargeGrossAed: 5.25,
      taxRate: 5,
    });
    expect(totalsReconcile(totals)).toBe(true);
    expect(fromFils(totals.packaging.taxFils)).toBe(0.1);
    expect(fromFils(totals.extra.baseFils)).toBe(5);
    expect(fromFils(totals.grandTotalFils)).toBe(49.35);
  });
});
