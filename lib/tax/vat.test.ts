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

  it("odd penny inclusive 9.99 @ 5% unit identity", () => {
    const line = calcLineTax({ unitPriceAed: 9.99, qty: 3, taxRate: 5, taxInclusive: true });
    expect(line.unitBaseFils + line.unitTaxFils).toBe(line.unitPriceFils);
    expect(line.lineBaseExclTaxFils + line.lineTaxFils).toBe(line.lineTotalFils);
    expect(line.lineTotalFils).toBe(line.unitPriceFils * 3);
  });

  it("exclusive tiny price 0.01 @ 5%", () => {
    const line = calcLineTax({ unitPriceAed: 0.01, qty: 1, taxRate: 5, taxInclusive: false });
    expect(line.lineTotalFils).toBe(line.unitPriceFils + line.unitTaxFils);
  });

  it("mixed incl + excl + zero-rated + packaging reconciles", () => {
    const totals = sumOrderTaxWithCharges(
      [
        calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true }),
        calcLineTax({ unitPriceAed: 100, qty: 2, taxRate: 5, taxInclusive: false }),
        calcLineTax({ unitPriceAed: 12.5, qty: 1, taxRate: 0, taxInclusive: true }),
      ],
      { packagingGrossAed: 2.1, extraChargeGrossAed: 0, taxRate: 5 }
    );
    expect(totalsReconcile(totals)).toBe(true);
  });

  it("partial returns 1+2 of qty 3 equal the original line exactly", () => {
    const sold = calcLineTax({ unitPriceAed: 10, qty: 3, taxRate: 5, taxInclusive: true });
    const snap = {
      soldQty: 3,
      lineBaseExclTaxAed: fromFils(sold.lineBaseExclTaxFils),
      lineTaxAed: fromFils(sold.lineTaxFils),
      lineTotalAed: fromFils(sold.lineTotalFils),
    };
    const r1 = proportionalReturnFromSnapshot({ ...snap, returnQty: 1 });
    const r2 = proportionalReturnFromSnapshot({ ...snap, returnQty: 2, priorReturnedQty: 1 });
    expect(r1.totalFils + r2.totalFils).toBe(sold.lineTotalFils);
    expect(r1.taxFils + r2.taxFils).toBe(sold.lineTaxFils);
    expect(r1.baseFils + r2.baseFils).toBe(sold.lineBaseExclTaxFils);
  });

  it("every partial-return sequence sums to the exact line (exhaustive 1..7 units)", () => {
    const prices = [0.01, 0.99, 1.05, 9.99, 10, 14.75, 19.33, 33.33, 105];
    const rates = [0, 5, 12.5];
    for (const unitPriceAed of prices)
      for (const taxRate of rates)
        for (const taxInclusive of [true, false])
          for (let soldQty = 1; soldQty <= 7; soldQty++) {
            const sold = calcLineTax({ unitPriceAed, qty: soldQty, taxRate, taxInclusive });
            const snap = {
              soldQty,
              lineBaseExclTaxAed: fromFils(sold.lineBaseExclTaxFils),
              lineTaxAed: fromFils(sold.lineTaxFils),
              lineTotalAed: fromFils(sold.lineTotalFils),
            };
            // returns of 1 unit at a time, and of (1, rest)
            for (const steps of [Array(soldQty).fill(1), soldQty > 1 ? [1, soldQty - 1] : [1]]) {
              let prior = 0;
              const sum = { base: 0, tax: 0, total: 0 };
              for (const k of steps) {
                const r = proportionalReturnFromSnapshot({ ...snap, returnQty: k, priorReturnedQty: prior });
                expect(r.baseFils + r.taxFils).toBe(r.totalFils);
                expect(r.totalFils).toBeGreaterThanOrEqual(0);
                sum.base += r.baseFils;
                sum.tax += r.taxFils;
                sum.total += r.totalFils;
                prior += k;
              }
              expect(sum).toEqual({
                base: sold.lineBaseExclTaxFils,
                tax: sold.lineTaxFils,
                total: sold.lineTotalFils,
              });
            }
          }
  });

  it("brief cases: 10.00 incl → VAT 0.48 / base 9.52; 19.33 excl → VAT 0.97 / total 20.30", () => {
    const inc = calcLineTax({ unitPriceAed: 10, qty: 1, taxRate: 5, taxInclusive: true });
    expect([inc.unitTaxFils, inc.unitBaseFils, inc.lineTotalFils]).toEqual([48, 952, 1000]);
    const exc = calcLineTax({ unitPriceAed: 19.33, qty: 1, taxRate: 5, taxInclusive: false });
    expect([exc.unitTaxFils, exc.unitBaseFils, exc.lineTotalFils]).toEqual([97, 1933, 2030]);
  });

  it("toFils matches Postgres NUMERIC(…,2) rounding on float-unsafe inputs", () => {
    expect(toFils(1.005)).toBe(101);
    expect(toFils(1.015)).toBe(102);
    expect(toFils(8.345)).toBe(835);
    expect(toFils(0.285)).toBe(29);
    expect(toFils(-1.005)).toBe(-101);
    expect(toFils(1e-7)).toBe(0);
    expect(toFils(Number.NaN)).toBe(0);
  });

  it("exact half fil rounds up for decimal rates (integer math, no float drift)", () => {
    // 100 fils × 12.5% = 12.5 fils → 13
    expect(calcLineTax({ unitPriceAed: 1, qty: 1, taxRate: 12.5, taxInclusive: false }).unitTaxFils).toBe(13);
    // 225 fils incl @ 12.5% → 225 × 1250 / 11250 = 25 exactly
    expect(vatFromInclusiveGrossFils(225, 12.5)).toBe(25);
    // 0.30 excl @ 5% = 1.5 fils → 2
    expect(calcLineTax({ unitPriceAed: 0.3, qty: 1, taxRate: 5, taxInclusive: false }).unitTaxFils).toBe(2);
  });

  it("preview equals billing engine for every price/rate/mode (same fils)", () => {
    for (const price of [0.01, 1.005, 9.99, 10, 19.33, 105, 999.99])
      for (const rate of [0, 5, 10, 12.5])
        for (const incl of [true, false]) {
          const p = previewUnitPrice(price, rate, incl);
          const line = calcLineTax({ unitPriceAed: price, qty: 1, taxRate: rate, taxInclusive: incl });
          expect(toFils(p.baseAed)).toBe(line.unitBaseFils);
          expect(toFils(p.vatAed)).toBe(line.unitTaxFils);
          expect(toFils(p.shelfOrReceiptAed)).toBe(line.lineTotalFils);
          expect(line.unitBaseFils + line.unitTaxFils).toBe(line.lineTotalFils);
        }
  });

  it("odd snapshot partial return keeps base+tax=total identity", () => {
    // Independently rounded proportions would diverge; residual base fixes it
    const ret = proportionalReturnFromSnapshot({
      soldQty: 2,
      returnQty: 1,
      lineBaseExclTaxAed: 10.01,
      lineTaxAed: 0.5,
      lineTotalAed: 10.51,
    });
    expect(ret.baseFils + ret.taxFils).toBe(ret.totalFils);
    expect(ret.totalFils).toBe(Math.round((1051 * 1) / 2));
  });

  it("qty=1 full return refunds the entire line snapshot", () => {
    const sold = calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true });
    const rem = Math.max(0, 1 - 0);
    expect(rem).toBe(1);
    const ret = proportionalReturnFromSnapshot({
      soldQty: 1,
      returnQty: rem,
      lineBaseExclTaxAed: fromFils(sold.lineBaseExclTaxFils),
      lineTaxAed: fromFils(sold.lineTaxFils),
      lineTotalAed: fromFils(sold.lineTotalFils),
    });
    expect(ret.baseFils).toBe(sold.lineBaseExclTaxFils);
    expect(ret.taxFils).toBe(sold.lineTaxFils);
    expect(ret.totalFils).toBe(sold.lineTotalFils);
  });

  it("over-return guard: cannot return qty 2 when only 1 purchased", () => {
    const purchased = 1;
    const already = 0;
    const remaining = Math.max(0, purchased - already);
    expect(remaining).toBe(1);
    expect(2 > remaining).toBe(true);
    // Snapshot helper clamps; action-level guard rejects before write
    const clamped = proportionalReturnFromSnapshot({
      soldQty: 1,
      returnQty: 2,
      lineBaseExclTaxAed: 100,
      lineTaxAed: 5,
      lineTotalAed: 105,
    });
    expect(clamped.totalFils).toBe(toFils(105));
  });
});
