import { beforeEach, describe, expect, it } from "vitest";
import { CHOOSE_PAYMENT, usePosStore } from "@/store/usePosStore";
import { createOrderSchema } from "@/lib/validation";

const s = () => usePosStore.getState();
const fill = () => {
  s().addProduct({ id: "p1", sku: "BB-01", name: "Smash", price: 39, taxRate: 5, taxInclusive: true, isActive: true } as never);
  s().setCustomerName("Ali");
};

describe("staff must choose how the customer paid", () => {
  beforeEach(() => s().resetCart());

  it("a new bill has nothing chosen and cannot be saved", () => {
    fill();
    expect(s().paymentMethod).toBeNull();
    expect(s().canCheckout()).toBe(false);
    expect(s().getCheckoutBlockReason()).toBe(CHOOSE_PAYMENT);
    expect(s().getCreatePayload()).toEqual({ ok: false, error: CHOOSE_PAYMENT });
  });

  it("each of the three choices lets the bill be saved", () => {
    fill();
    s().setPaymentMethod("CARD");
    expect(s().canCheckout()).toBe(true);
    expect(s().getCreatePayload()).toMatchObject({ ok: true, payload: { paymentMethod: "CARD", cashPaid: null } });
    s().setPaymentMethod("CASH");
    expect(s().getCreatePayload()).toMatchObject({ ok: true, payload: { paymentMethod: "CASH", cashPaid: null } });
    s().setSplitPayment();
    s().setCashPaidAed(20);
    expect(s().canCheckout()).toBe(true);
    expect(s().getCreatePayload()).toMatchObject({ ok: true, payload: { paymentMethod: "CARD", cashPaid: 20 } });
  });

  it("the next bill starts with nothing chosen again", () => {
    fill();
    s().setPaymentMethod("CASH");
    s().resetCart();
    fill();
    expect(s().canCheckout()).toBe(false);
  });

  it("editing a saved bill keeps how it was paid", () => {
    s().loadForEdit({ orderId: "o1", customerName: "Ali", paymentMethod: "CASH", lines: [] });
    fill();
    expect(s().paymentMethod).toBe("CASH");
    expect(s().canCheckout()).toBe(true);
  });

  it("the server also refuses a new bill with no payment", () => {
    const { success, error } = createOrderSchema.safeParse({ customerName: "Ali", items: [] });
    expect(success).toBe(false);
    expect(error!.issues.map((i) => i.message)).toContain("Choose how the customer paid");
  });
});
