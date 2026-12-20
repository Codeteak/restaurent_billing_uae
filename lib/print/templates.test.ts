import { describe, expect, it } from "vitest";
import {
  columns,
  renderCustomerReceipt,
  renderKot,
  renderPrintJob,
  renderPrintJobHtml,
  renderReturnReceipt,
} from "./templates";
import { CHARS_PER_LINE } from "./types";
import type { OrderDTO, ShopSettingsDTO } from "@/lib/types";

const settings58: ShopSettingsDTO = {
  id: "default",
  shopName: "Yaadro Kitchen",
  shopNameAr: "مطبخ يادرو",
  address: "Al Quoz, Dubai, United Arab Emirates — long address line",
  phone: "+97145000000",
  trn: "100000000000003",
  defaultTaxRate: 5,
  currency: "AED",
  paperWidth: "MM_58",
  printMode: "SYSTEM",
};

const order: OrderDTO = {
  id: "1",
  orderNumber: "20261208-0001",
  tokenNumber: 12,
  status: "COMPLETED",
  paymentMethod: "CARD",
  customerName: "Customer With A Very Long Name That Could Overflow",
  customerPhone: "+971501234567",
  kitchenNotes: null,
  packagingGross: "2.10",
  packagingBaseExclTax: "2.00",
  packagingTax: "0.10",
  extraChargeGross: "5.25",
  extraChargeLabel: "Delivery",
  extraChargeBaseExclTax: "5.00",
  extraChargeTax: "0.25",
  subtotalExclTax: "107.00",
  totalTax: "5.35",
  grandTotal: "112.35",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  items: [
    {
      id: "i1",
      productId: "p1",
      sku: "HD-001",
      name: "Chicken Shawarma Sandwich Special Extra Long Name",
      nameAlt: "شاورما دجاج ساندويش طويل جداً للاختبار",
      unitPrice: "18.00",
      taxRate: "5",
      taxInclusive: true,
      qty: 3,
      lineBaseExclTax: "51.43",
      lineTax: "2.57",
      lineTotal: "54.00",
    },
  ],
};

describe("receipt layout", () => {
  it("columns never exceed width", () => {
    const line = columns(32, "Subtotal (Excl VAT) EXTRA", "105.00");
    expect(line.length).toBe(32);
    expect(line.endsWith("105.00") || line.trimEnd().endsWith("105.00")).toBe(true);
  });

  it("58mm customer receipt lines stay within 32 chars", () => {
    const text = renderCustomerReceipt(order, settings58);
    for (const line of text.split("\n")) {
      if (!line) continue;
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });

  it("customer receipt prints Packaging and Delivery charges", () => {
    const text = renderCustomerReceipt(order, settings58);
    expect(text).toContain("Packaging");
    expect(text).toContain("2.10");
    expect(text).toContain("Delivery");
    expect(text).toContain("5.25");
  });

  it("customer receipt omits zero charges", () => {
    const text = renderCustomerReceipt(
      {
        ...order,
        packagingGross: "0.00",
        packagingTax: "0.00",
        packagingBaseExclTax: "0.00",
        extraChargeGross: "0.00",
        extraChargeTax: "0.00",
        extraChargeBaseExclTax: "0.00",
        extraChargeLabel: null,
      },
      settings58
    );
    expect(text).not.toContain("Packaging");
    expect(text).not.toContain("Delivery");
  });

  describe("KOT customer name under the token", () => {
    const widths = ["MM_56", "MM_58", "MM_80"] as const;
    const kotFor = (paper: (typeof widths)[number], customerName: string | null, revised = false) =>
      renderKot({ ...order, customerName }, { ...settings58, paperWidth: paper }, revised, revised ? [] : undefined);
    const lineAfterToken = (text: string) => {
      const l = text.split("\n");
      return l.slice(l.findIndex((x) => x.includes("TOKEN #")) + 1);
    };

    it("prints a normal name right under the token, centred", () => {
      for (const paper of widths) {
        const text = kotFor(paper, "Ali Hassan");
        const next = lineAfterToken(text)[0]!;
        expect(next.trim()).toBe("Ali Hassan");
        expect(next.startsWith(" ")).toBe(true);
        expect(lineAfterToken(text)[1]!.trim()).toBe(order.orderNumber);
      }
    });

    it("the longest allowed name (120 chars) takes at most 2 lines and never passes the paper width", () => {
      const longest = "Mohammed Abdulrahman Al Mansoori Bin Khalid ".repeat(3).trim().slice(0, 120);
      expect(longest.length).toBe(120);
      for (const paper of widths) {
        const w = CHARS_PER_LINE[paper];
        const text = kotFor(paper, longest);
        for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(w);
        const after = lineAfterToken(text);
        const nameLines = after.slice(0, after.findIndex((x) => x.includes(order.orderNumber)));
        expect(nameLines.length).toBe(2);
        expect(nameLines[1]!.trimEnd().endsWith(".")).toBe(true); // cut, so the kitchen can tell
      }
    });

    it("a name that fits in two lines is printed in full, without a cut mark", () => {
      const name = "Mohammed Abdulrahman Al Mansoori"; // 32 chars: 2 lines on 56mm, 1 on 80mm
      for (const paper of widths) {
        const text = kotFor(paper, name);
        const after = lineAfterToken(text);
        const shown = after.slice(0, after.findIndex((x) => x.includes(order.orderNumber))).map((x) => x.trim());
        expect(shown.join(" ")).toBe(name);
      }
    });

    it("one very long word is hard-broken instead of overflowing", () => {
      for (const paper of widths) {
        const w = CHARS_PER_LINE[paper];
        const text = kotFor(paper, "A".repeat(120));
        for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(w);
      }
    });

    it("no name, or the 'Customer' placeholder of a phone-only bill, adds no line", () => {
      const without = kotFor("MM_58", null).split("\n").length;
      expect(kotFor("MM_58", "").split("\n").length).toBe(without);
      expect(kotFor("MM_58", "Customer").split("\n").length).toBe(without);
      expect(kotFor("MM_58", "  customer ").split("\n").length).toBe(without);
    });

    it("revised KOT shows the name too", () => {
      const text = kotFor("MM_58", "Sara", true);
      expect(text).toContain("REVISED KOT");
      expect(lineAfterToken(text)[0]!.trim()).toBe("Sara");
    });

    it("thermal text keeps the Latin part of a mixed name and leaves no blank line for an Arabic-only one", async () => {
      const { toPrinterText } = await import("./escpos");
      const mixed = toPrinterText(kotFor("MM_58", "Ali علي"));
      expect(mixed).toContain("Ali");
      expect(mixed).not.toMatch(/[\u0600-\u06FF]/);
      const arabicOnly = toPrinterText(kotFor("MM_58", "علي حسن"));
      const a = arabicOnly.split("\n");
      expect(a[a.findIndex((x) => x.includes("TOKEN #")) + 1]!.trim()).toBe(order.orderNumber);
    });

    it("prints the name once, not again in the item area", () => {
      const text = kotFor("MM_58", "Ali Hassan");
      expect(text.split("Ali Hassan").length - 1).toBe(1);
    });
  });

  it("KOT omits packaging and extra charges", () => {
    const text = renderKot(order, settings58, false);
    expect(text).toContain("Chicken Shawarma");
    expect(text).not.toContain("Packaging");
    expect(text).not.toContain("Delivery");
  });

  it("return receipt shows refunded packaging and extra", () => {
    const text = renderReturnReceipt(order, settings58, {
      subtotalExclTax: "-107.00",
      totalTax: "-5.35",
      grandTotal: "-112.35",
      packagingGross: "-2.10",
      extraChargeGross: "-5.25",
      extraChargeLabel: "Delivery",
      reason: "Customer cancelled",
    });
    expect(text).toContain("Packaging");
    expect(text).toContain("Delivery");
    expect(text).toContain("-2.10");
    expect(text).toContain("-5.25");
    for (const line of text.split("\n")) {
      if (!line) continue;
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });
});

describe("UAE FTA simplified tax invoice / credit note", () => {
  const exclusiveOrder: OrderDTO = {
    ...order,
    items: [
      {
        ...order.items[0],
        name: "Club Sandwich",
        nameAlt: null,
        unitPrice: "19.33",
        taxInclusive: false,
        qty: 3,
        lineBaseExclTax: "57.99",
        lineTax: "2.91",
        lineTotal: "60.90",
      },
      {
        ...order.items[0],
        id: "i2",
        name: "Water",
        nameAlt: null,
        unitPrice: "2.00",
        taxRate: "0",
        qty: 1,
        lineBaseExclTax: "2.00",
        lineTax: "0.00",
        lineTotal: "2.00",
      },
    ],
  };

  for (const paperWidth of ["MM_56", "MM_58", "MM_80"] as const) {
    const settings = { ...settings58, paperWidth };
    const width = CHARS_PER_LINE[paperWidth];

    it(`${paperWidth}: TAX INVOICE heading with all mandatory fields`, () => {
      const text = renderCustomerReceipt(exclusiveOrder, settings);
      expect(text).toContain("TAX INVOICE");
      expect(text).toContain("فاتورة ضريبية");
      expect(text).not.toMatch(/^\s*BILL\s*$/m);
      expect(text).toContain("Yaadro Kitchen");
      expect(text).toContain("مطبخ يادرو");
      expect(text).toContain("+97145000000");
      expect(text).toContain("TRN 100000000000003");
      expect(text).toContain("Invoice #: 20261208-0001");
      expect(text).toMatch(/Date: \d{2} \w{3} \d{4}, \d{2}:\d{2}/);
      expect(text).toMatch(/VAT AED\s+5\.35/);
      expect(text).toMatch(/TOTAL AED\s+112\.35/);
      for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(width);
    });

    it(`${paperWidth}: exclusive line shows VAT-inclusive unit, net base and line VAT`, () => {
      const text = renderCustomerReceipt(exclusiveOrder, settings);
      // 3 × 20.30 = 60.90 (never "3 x 19.33 … 60.90")
      expect(text).toMatch(/3 x 20\.30\s+60\.90/);
      expect(text).not.toContain("3 x 19.33");
      expect(text).toMatch(/VAT 5%( on net 57\.99)?\s+2\.91/);
      expect(text).toContain("on net 57.99");
      expect(text).toMatch(/VAT 0% (\(zero-rated\)|zero-rated)\s+0\.00/);
    });

    it(`${paperWidth}: return prints TAX CREDIT NOTE with credit note # and original invoice`, () => {
      const text = renderReturnReceipt(order, settings, {
        subtotalExclTax: "-107.00",
        totalTax: "-5.35",
        grandTotal: "-112.35",
        returnId: "cmabc123xyz9876",
        returnedAt: "2026-12-09T20:30:00.000Z",
      });
      expect(text).toContain("TAX CREDIT NOTE");
      expect(text).toContain("إشعار دائن ضريبي");
      expect(text).toContain("TRN 100000000000003");
      expect(text).toContain("Credit Note #: CN-3XYZ9876");
      expect(text).toContain("Orig. Invoice: 20261208-0001");
      expect(text).toContain("Date: 10 Dec 2026, 00:30");
      expect(text).toMatch(/VAT AED\s+-5\.35/);
      for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(width);
    });

    it(`${paperWidth}: credit note lists each returned line with qty, unit, VAT and refund`, () => {
      const text = renderReturnReceipt(order, settings, {
        subtotalExclTax: "-13620.63",
        totalTax: "-681.21",
        grandTotal: "-14301.84",
        lines: [
          { name: "Mandi Lamb Platter", qty: 3, taxRate: "5.00", lineBaseExclTax: "-3527.31", lineTax: "-176.37", lineTotal: "-3703.68" },
          { name: "Zero Water", qty: 2, taxRate: "0.00", lineBaseExclTax: "-2.00", lineTax: "0.00", lineTotal: "-2.00" },
        ],
      });
      expect(text).toMatch(/Mandi Lamb Platter/);
      expect(text).toMatch(/3 x 1234\.56\s+-3703\.68/);
      expect(text).toMatch(/VAT 5%( on net -3527\.31)?\s+-176\.37/);
      expect(text).toContain("on net -3527.31");
      expect(text).toMatch(/VAT 0% (\(zero-rated\)|zero-rated)\s+0\.00/);
      expect(text).toMatch(/REFUND AED\s+-14301\.84/);
      expect(text).not.toContain("…");
      for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(width);
    });

    it(`${paperWidth}: blank TRN is omitted from invoice and credit note`, () => {
      const noTrn = { ...settings, trn: "  " };
      const invoice = renderCustomerReceipt(exclusiveOrder, noTrn);
      const credit = renderReturnReceipt(order, noTrn, {
        subtotalExclTax: "-107.00",
        totalTax: "-5.35",
        grandTotal: "-112.35",
      });
      for (const text of [invoice, credit]) {
        expect(text).not.toContain("TRN");
        expect(text).toContain("Yaadro Kitchen");
      }
    });

    it(`${paperWidth}: blank address and phone are omitted from invoice and credit note`, () => {
      const bare = { ...settings, address: "", phone: "" };
      const invoice = renderCustomerReceipt(exclusiveOrder, bare);
      const credit = renderReturnReceipt(order, bare, {
        subtotalExclTax: "-107.00",
        totalTax: "-5.35",
        grandTotal: "-112.35",
      });
      for (const text of [invoice, credit]) {
        expect(text).not.toContain(settings58.address);
        expect(text).not.toContain(settings58.phone);
        expect(text).toContain("Yaadro Kitchen");
      }
      const html = renderPrintJobHtml({ kind: "CUSTOMER", order: exclusiveOrder, settings: bare });
      expect(html).not.toContain(settings58.phone);
      expect(html).not.toContain("Al Quoz");
      expect(html).toContain("Yaadro Kitchen");
    });
  }
});

describe("token is easy to see on every ticket", () => {
  const totals = { subtotalExclTax: "-1.00", totalTax: "0.00", grandTotal: "-1.00" };
  for (const paperWidth of ["MM_56", "MM_58", "MM_80"] as const) {
    const settings = { ...settings58, paperWidth };
    for (const kind of ["CUSTOMER", "KOT", "REVISED_KOT", "RETURN"] as const) {
      it(`${paperWidth} ${kind}: one token line, larger on thermal and on system print`, async () => {
        const { encodeEscPos } = await import("./escpos");
        const job = { kind, order, settings, kotDiffs: [], returnTotals: totals };
        const text = renderPrintJob(job);
        expect(text.match(/^ *TOKEN #12 *$/gm)).toHaveLength(1);
        expect(new TextDecoder().decode(encodeEscPos(text))).toContain("\x1b!\x38TOKEN #12\n");
        const html = renderPrintJobHtml(job);
        expect(html.match(/<div class="token">TOKEN #12</g)).toHaveLength(1);
        expect(html.match(/TOKEN #12/g)).toHaveLength(1);
      });
    }
  }
});
