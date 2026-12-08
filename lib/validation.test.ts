import { describe, expect, it } from "vitest";
import {
  getCheckoutBlockReason,
  isValidCustomerPhone,
  isValidUaeMobile,
  normalizeCustomerPhone,
  normalizeUaePhone,
  processReturnSchema,
  safeInternalPath,
  validateCustomerCheckout,
} from "./validation";
import {
  isFullOrderReturn,
  remainingReturnQty,
  shouldEditInsteadOfReturn,
} from "./orders/return-policy";

describe("normalizeUaePhone", () => {
  it("normalizes common UAE formats", () => {
    expect(normalizeUaePhone("0501234567")).toBe("+971501234567");
    expect(normalizeUaePhone("501234567")).toBe("+971501234567");
    expect(normalizeUaePhone("+971 50 123 4567")).toBe("+971501234567");
    expect(normalizeUaePhone("00971501234567")).toBe("+971501234567");
    expect(normalizeUaePhone("9710501234567")).toBe("+971501234567");
  });
});

describe("normalizeCustomerPhone / multi-country", () => {
  it("accepts UAE local and intl", () => {
    expect(normalizeCustomerPhone("0501234567")).toBe("+971501234567");
    expect(normalizeCustomerPhone("+971501234567")).toBe("+971501234567");
    expect(isValidCustomerPhone("0501234567")).toBe(true);
  });

  it("accepts India local 10-digit and +91", () => {
    expect(normalizeCustomerPhone("9876543210")).toBe("+919876543210");
    expect(normalizeCustomerPhone("+91 98765 43210")).toBe("+919876543210");
    expect(normalizeCustomerPhone("00919876543210")).toBe("+919876543210");
    expect(isValidCustomerPhone("9876543210")).toBe(true);
  });

  it("accepts other UAE-community countries with + / 00", () => {
    expect(isValidCustomerPhone("+923001234567")).toBe(true); // Pakistan
    expect(isValidCustomerPhone("+8801712345678")).toBe(true); // Bangladesh
    expect(isValidCustomerPhone("+639171234567")).toBe(true); // Philippines
    expect(isValidCustomerPhone("+201012345678")).toBe(true); // Egypt
    expect(isValidCustomerPhone("+966501234567")).toBe(true); // KSA
    expect(isValidCustomerPhone("+447911123456")).toBe(true); // UK
  });

  it("rejects landline-looking UAE 04 without name-only path", () => {
    expect(isValidCustomerPhone("0412345678")).toBe(false);
  });
});

describe("validateCustomerCheckout", () => {
  it("requires name or phone", () => {
    expect(validateCustomerCheckout({ name: "", phone: "" }).valid).toBe(false);
  });

  it("allows name only", () => {
    const r = validateCustomerCheckout({ name: "Ali", phone: "" });
    expect(r.valid).toBe(true);
    expect(r.name).toBe("Ali");
    expect(r.phone).toBeUndefined();
  });

  it("allows UAE phone only and defaults name to Customer", () => {
    const r = validateCustomerCheckout({ name: "", phone: "0501234567" });
    expect(r.valid).toBe(true);
    expect(r.phone).toBe("+971501234567");
    expect(r.name).toBe("Customer");
  });

  it("allows India phone only and defaults name to Customer", () => {
    const r = validateCustomerCheckout({ name: "", phone: "9876543210" });
    expect(r.valid).toBe(true);
    expect(r.phone).toBe("+919876543210");
    expect(r.name).toBe("Customer");
  });

  it("keeps provided name when phone is also present", () => {
    const r = validateCustomerCheckout({ name: "Ali", phone: "0501234567" });
    expect(r.valid).toBe(true);
    expect(r.name).toBe("Ali");
  });

  it("allows name with incomplete phone draft (omits phone)", () => {
    const r = validateCustomerCheckout({ name: "Ali", phone: "050" });
    expect(r.valid).toBe(true);
    expect(r.name).toBe("Ali");
    expect(r.phone).toBeUndefined();
    expect(r.hint).toBeTruthy();
  });

  it("blocks invalid complete phone even with name", () => {
    const r = validateCustomerCheckout({ name: "Ali", phone: "0412345678" });
    expect(r.valid).toBe(false);
    expect(r.message).toMatch(/UAE|India|country/i);
  });

  it("accepts valid name + UAE phone together", () => {
    const r = validateCustomerCheckout({ name: "Ali", phone: "0501234567" });
    expect(r.valid).toBe(true);
    expect(isValidUaeMobile(r.phone!)).toBe(true);
  });
});

describe("getCheckoutBlockReason", () => {
  it("blocks empty cart first", () => {
    expect(
      getCheckoutBlockReason({ lineCount: 0, name: "Ali", phone: "0501234567" })
    ).toMatch(/product/i);
  });

  it("allows when cart + name", () => {
    expect(getCheckoutBlockReason({ lineCount: 1, name: "Ali", phone: "" })).toBeNull();
  });
});

describe("processReturnSchema — optional reason + qty=1", () => {
  const base = {
    orderId: "ord_1",
    items: [{ orderItemId: "oi_1", qty: 1 }],
  };

  it("accepts empty returnReason", () => {
    const r = processReturnSchema.safeParse({ ...base, returnReason: "" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.returnReason).toBe("");
  });

  it("accepts omitted / undefined / null returnReason", () => {
    expect(processReturnSchema.safeParse(base).success).toBe(true);
    expect(
      processReturnSchema.safeParse({ ...base, returnReason: undefined }).success
    ).toBe(true);
    expect(
      processReturnSchema.safeParse({ ...base, returnReason: null }).success
    ).toBe(true);
  });

  it("accepts returning qty 1 on a single-item line", () => {
    const r = processReturnSchema.safeParse({
      ...base,
      returnReason: "",
      items: [{ orderItemId: "oi_1", qty: 1 }],
    });
    expect(r.success).toBe(true);
  });

  it("rejects over-return qty at schema (must be positive int) still allows 1", () => {
    expect(
      processReturnSchema.safeParse({
        ...base,
        items: [{ orderItemId: "oi_1", qty: 0 }],
      }).success
    ).toBe(false);
  });
});

describe("return policy — qty=1 always returnable", () => {
  it("never forces edit instead of return", () => {
    expect(
      shouldEditInsteadOfReturn({
        orderStatus: "COMPLETED",
        lines: [
          { id: "a", qty: 1 },
          { id: "b", qty: 2 },
        ],
        returnItems: [{ orderItemId: "a", qty: 1 }],
      })
    ).toBe(false);
  });

  it("remainingReturnQty allows 1 when purchased 1", () => {
    expect(remainingReturnQty(1, 0)).toBe(1);
    expect(remainingReturnQty(1, 1)).toBe(0);
  });

  it("isFullOrderReturn true for single qty=1 line", () => {
    expect(
      isFullOrderReturn({
        lines: [{ id: "a", qty: 1 }],
        alreadyReturned: {},
        returnItems: [{ orderItemId: "a", qty: 1 }],
      })
    ).toBe(true);
  });
});

describe("safeInternalPath", () => {
  it("allows relative app paths", () => {
    expect(safeInternalPath("/pos")).toBe("/pos");
    expect(safeInternalPath("/orders")).toBe("/orders");
  });

  it("blocks open redirects", () => {
    expect(safeInternalPath("//evil.com")).toBe("/pos");
    expect(safeInternalPath("https://evil.com")).toBe("/pos");
    expect(safeInternalPath("/\\evil")).toBe("/pos");
  });
});
