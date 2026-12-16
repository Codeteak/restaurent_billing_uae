import { describe, expect, it } from "vitest";
import { renderDailyClosing, renderShiftSlip } from "./print";
import type { ShiftReportData } from "./ledger";
import { toPrinterText } from "@/lib/print/escpos";
import { CHARS_PER_LINE } from "@/lib/print/types";
import type { ShopSettingsDTO } from "@/lib/types";

const report: ShiftReportData = {
  id: "s1",
  businessDate: "20261214",
  status: "CLOSED",
  openedAt: "2026-12-14T11:00:00.000Z", // 15:00 Dubai
  openedBy: "Cashier One محمد",
  closedAt: "2026-12-14T23:10:00.000Z", // 03:10 Dubai
  closedBy: "Shop Owner",
  openingNote: null,
  closingNote: "Drawer counted twice with the owner — two 50 notes kept aside ملاحظة",
  openingCash: 300,
  cash: { sales: 123.1, edits: -78, voids: 0, refunds: -5, net: 40.1, cashIn: 50, cashOut: 20, expected: 370.1 },
  card: { sales: 59, edits: 78, voids: -38, refunds: 0, net: 99 },
  countedCash: 372,
  variance: 1.9,
  bills: { count: 4, voided: 1, total: 144.1, vat: 6.87, discount: 3.9, discountBills: 1, packaging: 0, extra: 0 },
  counts: { sales: 5, edits: 1, voids: 1, refunds: 1 },
  movements: [
    { at: "2026-12-14T12:00:00.000Z", type: "OUT", amount: 20, reason: "Ice bought", by: "Cashier One" },
    { at: "2026-12-14T13:00:00.000Z", type: "OUT", amount: 1234.5, reason: "Paid the vegetable supplier for tomatoes and lettuce", by: "Shop Owner" },
    { at: "2026-12-14T14:00:00.000Z", type: "IN", amount: 50, reason: "Change from owner", by: "Shop Owner" },
  ],
};
const settings = (paperWidth: ShopSettingsDTO["paperWidth"]) =>
  ({ shopName: "CAFE MIZA", trn: "100000000000003", paperWidth }) as ShopSettingsDTO;

/** What the Bluetooth printer actually receives. */
const printed = (t: string) => toPrinterText(t).split("\n");

describe("session closing slip (thermal printer)", () => {
  for (const pw of ["MM_56", "MM_58", "MM_80"] as const) {
    it(`fits ${pw} paper, plain ASCII, nothing lost`, () => {
      const w = CHARS_PER_LINE[pw];
      const lines = printed(renderShiftSlip(report, settings(pw)));
      for (const l of lines) {
        expect(l.length, l).toBeLessThanOrEqual(w);
        expect(l, l).toMatch(/^[\x20-\x7e]*$/);
      }
      const text = lines.join("\n");
      expect(text).toMatch(/= Expected cash\s+370\.10/);
      expect(text).toMatch(/Counted cash\s+372\.00/);
      expect(text).toMatch(/Difference\s+1\.90 MORE/);
      expect(text).toMatch(/= Card total\s+99\.00/);
      expect(text).toMatch(/Out Paid the.*-1234\.50/);
      // long reasons and notes wrap: every word is still on the slip
      const words = text.replace(/\s+/g, " ");
      expect(words).toContain("tomatoes and lettuce");
      expect(words).toContain("two 50 notes kept aside");
      expect(words).toContain("by Cashier One");
    });
  }

  it("open session (X report) shows no counted / difference lines", () => {
    const text = printed(renderShiftSlip({ ...report, status: "OPEN", closedAt: null, closedBy: null, countedCash: null, variance: null }, settings("MM_58"))).join("\n");
    expect(text).toContain("SESSION REPORT (OPEN)");
    expect(text).not.toMatch(/Counted cash|Difference/);
  });

  it("daily closing fits the paper and prints 0.00 (not -0.00) without returns", () => {
    const day = {
      businessDate: "20261214",
      sessions: [report],
      totals: { openingCash: 300, expectedCash: 370.1, countedCash: 372, variance: 1.9, cardNet: 99, openSessions: 0 },
      outsideCash: 0,
      outsideCard: 0,
      check: { applicable: true, ok: true },
    };
    const sum = {
      grossSales: "148.00", netSales: "144.10", totalVat: "6.87", orderCount: 4, returnsTotal: "0.00", returnsCount: 0,
      discountTotal: "3.90", discountCount: 1, packagingGross: "0.00", extraChargeGross: "0.00", card: "99.00", cash: "45.10",
    };
    for (const pw of ["MM_56", "MM_80"] as const) {
      const lines = printed(renderDailyClosing(day, sum, settings(pw)));
      for (const l of lines) expect(l.length, l).toBeLessThanOrEqual(CHARS_PER_LINE[pw]);
      const text = lines.join("\n");
      expect(text).toMatch(/Returns \(0\)\s+0\.00/);
      expect(text).toMatch(/Gross sales\s+148\.00/);
      expect(text).toMatch(/Discounts \(1\)\s+-3\.90/);
      expect(text).toMatch(/NET SALES\s+144\.10/);
      expect(text).not.toContain("-0.00");
      expect(text).toMatch(/Total difference\s+1\.90 MORE/);
    }
  });
});
