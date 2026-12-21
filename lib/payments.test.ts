import { describe, expect, it } from "vitest";
import { isSplitPayment, paymentLabel, paymentParts, splitPaymentError, splitRefund, splitText, type PaidBy } from "./payments";
import { orderCreateDelta, orderEditDelta, orderVoidDelta } from "./sales/daily-summary";
import { editLedgerRows, paymentLedgerRows } from "./shift/ledger";

const split = (total: number, cash: number): PaidBy => ({ paymentMethod: "CARD", cashPaid: cash.toFixed(2), grandTotal: total.toFixed(2) });

describe("bill paid part cash, part card", () => {
  it("parts always add up to the total", () => {
    expect(paymentParts(split(60, 20))).toEqual({ cashFils: 2000, cardFils: 4000 });
    expect(paymentParts(split(68.4, 30.05))).toEqual({ cashFils: 3005, cardFils: 3835 });
    expect(paymentParts({ paymentMethod: "CASH", cashPaid: null, grandTotal: "60.00" })).toEqual({ cashFils: 6000, cardFils: 0 });
    expect(paymentParts({ paymentMethod: "CARD", grandTotal: "60.00" })).toEqual({ cashFils: 0, cardFils: 6000 });
  });

  it("labels", () => {
    expect(paymentLabel(split(60, 20))).toBe("CASH + CARD");
    expect(paymentLabel({ paymentMethod: "CASH" })).toBe("CASH");
    expect(splitText(split(60, 20))).toBe("Cash 20.00 + Card 40.00");
    expect(splitText({ paymentMethod: "CARD", grandTotal: 60 })).toBeNull();
    expect(isSplitPayment({ cashPaid: null })).toBe(false);
  });

  it("cash part must be above 0 and below the total", () => {
    expect(splitPaymentError(0, 6000)).toMatch(/Type how much/);
    expect(splitPaymentError(-5, 6000)).toMatch(/Type how much/);
    expect(splitPaymentError(6000, 6000)).toMatch(/less than the bill total 60\.00/);
    expect(splitPaymentError(1, 0)).toMatch(/less than the bill total/);
    expect(splitPaymentError(1, 6000)).toBeNull();
    expect(splitPaymentError(5999, 6000)).toBeNull();
  });

  it("day totals: one bill, one cash and one card payment", () => {
    const d = orderCreateDelta({ paymentMethod: "CARD", cashPaid: 20, grandTotal: 60, totalTax: 2.86 });
    expect(d).toMatchObject({ totalOrders: 1, cardOrders: 1, cashOrders: 1, grossSalesFils: 6000, cashSalesFils: 2000, cardSalesFils: 4000 });
  });

  it("5,000 random bills and edits: day totals and drawer rows follow the parts exactly", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const make = (): PaidBy & { cashPaid: number | null; grandTotal: number } => {
      const total = 2 + rnd(100_000);
      const kind = rnd(3);
      return {
        paymentMethod: kind === 1 ? "CASH" : "CARD",
        cashPaid: kind === 2 ? (1 + rnd(total - 1)) / 100 : null,
        grandTotal: total / 100,
      };
    };
    for (let i = 0; i < 5000; i++) {
      const a = make();
      const b = make();
      const pa = paymentParts(a);
      const pb = paymentParts(b);
      expect(pb.cashFils + pb.cardFils).toBe(Math.round(b.grandTotal * 100));
      const rows = editLedgerRows({ orderId: "x", prev: a, next: b });
      const sum = (m: string) => rows.filter((r) => r.method === m).reduce((s, r) => s + r.amountFils, 0);
      expect(sum("CASH")).toBe(pb.cashFils - pa.cashFils);
      expect(sum("CARD")).toBe(pb.cardFils - pa.cardFils);
      const e = orderEditDelta({
        paymentMethod: b.paymentMethod, cashPaid: b.cashPaid, nextGrandTotal: b.grandTotal, nextTotalTax: 0,
        prevPaymentMethod: a.paymentMethod, prevCashPaid: a.cashPaid, prevGrandTotal: a.grandTotal, prevTotalTax: 0,
      });
      expect(e.cashSalesFils).toBe(sum("CASH"));
      expect(e.cardSalesFils).toBe(sum("CARD"));
      expect(e.totalOrders).toBe(0);
      const v = orderVoidDelta({ ...b, totalTax: 0 });
      const voidRows = paymentLedgerRows(pb, -1, { kind: "VOID" });
      expect(voidRows.reduce((s, r) => s + r.amountFils, 0)).toBe(v.grossSalesFils);
    }
  });

  it("returns in any order never give back more than was paid each way, and end exactly at 0", () => {
    let seed = 99;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 2000; i++) {
      const total = 2 + rnd(50_000);
      let cash = 1 + rnd(total - 1);
      let card = total - cash;
      while (cash + card > 0) {
        const left = cash + card;
        const r = splitRefund({ refundFils: rnd(3) ? 1 + rnd(left) : left, cashLeftFils: cash, cardLeftFils: card, first: rnd(2) ? "CASH" : "CARD" });
        expect(r.cashFils).toBeGreaterThanOrEqual(0);
        expect(r.cardFils).toBeGreaterThanOrEqual(0);
        cash -= r.cashFils;
        card -= r.cardFils;
        expect(cash).toBeGreaterThanOrEqual(0);
        expect(card).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
