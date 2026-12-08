import { describe, expect, it } from "vitest";
import {
  getCheckoutBlockReason,
  isValidCustomerPhone,
  isValidUaeMobile,
  normalizeCustomerPhone,
  normalizeUaePhone,
  validateCustomerCheckout,
} from "./validation";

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
