import { describe, expect, it } from "vitest";
import { columns, renderCustomerReceipt } from "./templates";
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
  subtotalExclTax: "100.00",
  totalTax: "5.00",
  grandTotal: "105.00",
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
});
