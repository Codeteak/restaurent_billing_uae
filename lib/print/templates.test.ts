import { describe, expect, it } from "vitest";
import {
  columns,
  renderCustomerReceipt,
  renderKot,
  renderReturnReceipt,
} from "./templates";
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
