import { describe, expect, it } from "vitest";
import {
  allocateBillDiscount,
  applyBillDiscount,
  billDiscountFils,
  calcLineTax,
  normalizeBillDiscount,
  proportionalReturnFromSnapshot,
  sumOrderTaxWithCharges,
  totalsReconcile,
} from "./vat";

const line = (unitPriceAed: number, qty: number, taxRate = 5, taxInclusive = true) =>
  calcLineTax({ unitPriceAed, qty, taxRate, taxInclusive });

describe("bill discount amount", () => {
  it("percent rounds half-up on the items total", () => {
    expect(billDiscountFils(9400, { type: "PERCENT", value: 10 })).toBe(940);
    expect(billDiscountFils(3900, { type: "PERCENT", value: 12.5 })).toBe(488); // 487.5 → 488
    expect(billDiscountFils(1, { type: "PERCENT", value: 50 })).toBe(1); // 0.5 → 1
  });
  it("AED amount, capped at the items total", () => {
    expect(billDiscountFils(9400, { type: "AMOUNT", value: 5 })).toBe(500);
    expect(billDiscountFils(9400, { type: "AMOUNT", value: 500 })).toBe(9400);
  });
  it("nothing for 0 / negative / junk / empty bill", () => {
    expect(billDiscountFils(9400, { type: "PERCENT", value: 0 })).toBe(0);
    expect(billDiscountFils(9400, { type: "AMOUNT", value: -3 })).toBe(0);
    expect(billDiscountFils(9400, null)).toBe(0);
    expect(billDiscountFils(0, { type: "PERCENT", value: 10 })).toBe(0);
    expect(normalizeBillDiscount({ type: "PERCENT", value: NaN })).toBeNull();
    expect(normalizeBillDiscount({ type: "PERCENT", value: 150 })).toEqual({ type: "PERCENT", value: 100 });
  });
});

describe("discount spread over the items", () => {
  it("2 × Smash Burg 39 + Classic Fries 16, 10% off — worked by hand", () => {
    const { lines, discount } = applyBillDiscount([line(39, 2), line(16, 1)], {
      type: "PERCENT",
      value: 10,
    });
    // 940 fils split 78:16 → 780 + 160
    expect(lines.map((l) => l.discountFils)).toEqual([780, 160]);
    // Burger: 78.00 − 7.80 = 70.20; VAT 3.72 − VAT(7.80)=0.37 → 3.35; net 66.85
    expect(lines[0]).toMatchObject({ lineTotalFils: 7020, lineTaxFils: 335, lineBaseExclTaxFils: 6685 });
    // Fries: 16.00 − 1.60 = 14.40; VAT 0.76 − VAT(1.60)=0.08 → 0.68; net 13.72
    expect(lines[1]).toMatchObject({ lineTotalFils: 1440, lineTaxFils: 68, lineBaseExclTaxFils: 1372 });
    expect(discount).toEqual({ grossFils: 940, taxFils: 45, baseFils: 895 });

    const totals = sumOrderTaxWithCharges(lines, { packagingGrossAed: 2, extraChargeGrossAed: 0, taxRate: 5 });
    expect(totals.grandTotalFils).toBe(8460 + 200); // packaging is never discounted
    expect(totalsReconcile(totals)).toBe(true);
  });

  it("100% makes the items free with no VAT left", () => {
    const { lines, discount } = applyBillDiscount([line(39, 2), line(5, 3)], { type: "PERCENT", value: 100 });
    for (const l of lines) expect([l.lineTotalFils, l.lineTaxFils, l.lineBaseExclTaxFils]).toEqual([0, 0, 0]);
    expect(discount.grossFils).toBe(9300);
  });

  it("random bills: shares add up, every line balances, nothing goes negative", () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let t = 0; t < 3000; t++) {
      const lines = Array.from({ length: 1 + rnd(8) }, () =>
        line((1 + rnd(9999)) / 100, 1 + rnd(12), [0, 5, 5, 5][rnd(4)]!, rnd(5) > 0)
      );
      const itemsGross = lines.reduce((s, l) => s + l.lineTotalFils, 0);
      const d =
        rnd(2) === 0
          ? { type: "PERCENT" as const, value: (1 + rnd(10000)) / 100 }
          : { type: "AMOUNT" as const, value: (1 + rnd(itemsGross)) / 100 };
      const { lines: out, discount } = applyBillDiscount(lines, d);
      expect(discount.grossFils).toBe(billDiscountFils(itemsGross, d));
      expect(out.reduce((s, l) => s + l.discountFils, 0)).toBe(discount.grossFils);
      out.forEach((l, i) => {
        expect(l.lineBaseExclTaxFils + l.lineTaxFils).toBe(l.lineTotalFils);
        expect(l.lineTotalFils).toBe(lines[i]!.lineTotalFils - l.discountFils);
        expect(l.lineTotalFils).toBeGreaterThanOrEqual(0);
        expect(l.lineTaxFils).toBeGreaterThanOrEqual(0);
        expect(l.lineBaseExclTaxFils).toBeGreaterThanOrEqual(0);
        expect(l.discountTaxFils).toBeGreaterThanOrEqual(0);
        if (Number(lines[i]!.taxRate) === 0) expect(l.discountTaxFils).toBe(0);
      });
      expect(totalsReconcile(sumOrderTaxWithCharges(out, { packagingGrossAed: 1.5, extraChargeGrossAed: 3, taxRate: 5 }))).toBe(true);
    }
  });

  it("no discount leaves the lines exactly as before", () => {
    const lines = [line(39, 2), line(16, 1)];
    const out = allocateBillDiscount(lines, 0);
    out.forEach((l, i) => {
      expect([l.discountFils, l.discountTaxFils]).toEqual([0, 0]);
      expect(l).toMatchObject(lines[i]!);
    });
  });
});

describe("returns of a discounted line", () => {
  it("one-by-one returns refund exactly what was paid, and the discount shares add up", () => {
    const [burger] = applyBillDiscount([line(39, 3), line(16, 1)], { type: "PERCENT", value: 15 }).lines;
    let total = 0;
    let disc = 0;
    for (let k = 0; k < 3; k++) {
      total += proportionalReturnFromSnapshot({
        soldQty: 3, returnQty: 1, priorReturnedQty: k,
        lineBaseExclTaxAed: burger!.lineBaseExclTaxFils / 100,
        lineTaxAed: burger!.lineTaxFils / 100,
        lineTotalAed: burger!.lineTotalFils / 100,
      }).totalFils;
      const paid = proportionalReturnFromSnapshot({
        soldQty: 3, returnQty: 1, priorReturnedQty: k,
        lineBaseExclTaxAed: burger!.lineBaseExclTaxFils / 100,
        lineTaxAed: burger!.lineTaxFils / 100,
        lineTotalAed: burger!.lineTotalFils / 100,
      }).totalFils;
      const menu = proportionalReturnFromSnapshot({
        soldQty: 3, returnQty: 1, priorReturnedQty: k,
        lineBaseExclTaxAed: 0,
        lineTaxAed: 0,
        lineTotalAed: (burger!.lineTotalFils + burger!.discountFils) / 100,
      }).totalFils;
      expect(menu).toBe(3900); // the credit note shows the menu price: 1 × 39.00
      disc += menu - paid;
    }
    expect(total).toBe(burger!.lineTotalFils);
    expect(disc).toBe(burger!.discountFils);
  });
});
