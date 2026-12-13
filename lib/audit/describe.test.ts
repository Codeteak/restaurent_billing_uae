import { describe, expect, it } from "vitest";
import { describeAuditRow, describeEditChanges, shopTime } from "./describe";

const at = new Date("2026-12-13T10:15:00.000Z"); // 2:15 PM Dubai
const row = (r: Partial<Parameters<typeof describeAuditRow>[0]>) =>
  describeAuditRow({
    id: "a1",
    action: "LOGIN",
    createdAt: at,
    reason: null,
    beforeJson: null,
    afterJson: null,
    actorName: "Cashier One",
    actorRole: "CASHIER",
    ...r,
  });

describe("activity wording", () => {
  it("shows shop time (Dubai)", () => {
    expect(shopTime(at)).toBe("13 Dec 2026, 2:15 PM");
    expect(row({}).timeLabel).toBe("13 Dec 2026, 2:15 PM");
  });

  it("logins, PIN switch and logout", () => {
    expect(row({ reason: "cashier_pin_login" }).summary).toBe("Cashier One logged in with PIN.");
    const admin = row({ reason: "shop_login", actorName: "Shop Owner", actorRole: "ADMIN" });
    expect(admin.summary).toBe("Shop Owner logged in with email and password.");
    expect(admin.role).toBe("Admin");
    expect(row({ action: "USER_SWITCH" }).summary).toBe("Cashier One took over the till using PIN.");
    expect(row({ action: "LOGOUT" }).summary).toBe("Cashier One logged out.");
  });

  it("bill change lists exactly what changed", () => {
    const e = row({
      action: "ORDER_EDIT",
      beforeJson: {
        orderNumber: "20261213-0005",
        tokenNumber: 5,
        paymentMethod: "CASH",
        customerName: "Ali",
        customerPhone: null,
        kitchenNotes: null,
        packagingGross: "0.00",
        extraChargeGross: "0.00",
        grandTotal: "42.00",
      },
      afterJson: {
        orderNumber: "20261213-0005",
        tokenNumber: 5,
        paymentMethod: "CARD",
        customerName: "Ali",
        customerPhone: "+971501234567",
        kitchenNotes: "no onion",
        packagingGross: "2.00",
        extraChargeGross: "0.00",
        grandTotal: "70.00",
        diffs: [
          { name: "Miza Burg", qty: 2, previousQty: 1, change: "INCREASED" },
          { name: "Water", qty: 0, previousQty: 1, change: "REMOVED" },
          {
            name: "Classic Burg",
            qty: 1,
            change: "ADDED",
            modifiers: [{ name: "Add-on Patty", qty: 2 }],
          },
          { name: "Coca-Cola", qty: 1, previousQty: 1, change: "UNCHANGED" },
        ],
      },
    });
    expect(e.title).toBe("Bill changed");
    expect(e.summary).toBe("Cashier One changed bill 20261213-0005 (token 5).");
    expect(e.details).toEqual([
      "Miza Burg: quantity 1 → 2",
      "Removed 1 × Water",
      "Added 1 × Classic Burg (with Add-on Patty x2)",
      "Payment: Cash → Card",
      "Phone: (empty) → +971501234567",
      "Kitchen note changed",
      "Packaging charge: AED 0.00 → AED 2.00",
      "Bill total: AED 42.00 → AED 70.00",
    ]);
    expect(e.orderNumber).toBe("20261213-0005");
  });

  it("an edit that changed nothing says so", () => {
    expect(describeEditChanges({ grandTotal: "10" }, { grandTotal: "10", diffs: [] })).toEqual([
      "Saved again with no changes",
    ]);
  });

  it("cancelled bill says the amount and reason", () => {
    const e = row({
      action: "ORDER_VOID",
      actorName: "Shop Owner",
      actorRole: "ADMIN",
      reason: "Customer left",
      beforeJson: {
        status: "COMPLETED",
        orderNumber: "20261213-0004",
        tokenNumber: 4,
        paymentMethod: "CARD",
        customerName: "Sara",
        grandTotal: "42.00",
      },
    });
    expect(e.title).toBe("Bill cancelled (void)");
    expect(e.summary).toBe("Shop Owner cancelled bill 20261213-0004 (token 4). AED 42.00 was removed from sales.");
    expect(e.details).toEqual(["Reason: Customer left", "Was paid by card", "Customer: Sara"]);
  });

  it("return lists items, refund and reason (negative amounts shown positive)", () => {
    const e = row({
      action: "ORDER_RETURN",
      reason: "No reason provided",
      afterJson: {
        orderNumber: "20261213-0006",
        tokenNumber: 6,
        grandTotal: -56,
        fullReturn: true,
        items: [
          { name: "Nashville Burg", qty: 1, modifiers: [{ name: "Make it Meal (Fries + Drink)", qty: 1 }] },
        ],
      },
    });
    expect(e.summary).toBe("Cashier One returned items from bill 20261213-0006 (token 6). Refund AED 56.00.");
    expect(e.details).toEqual([
      "1 × Nashville Burg (with Make it Meal (Fries + Drink))",
      "The whole bill is now returned",
      "No reason given",
    ]);
  });

  it("old log rows without details still read sensibly", () => {
    const e = row({
      action: "ORDER_VOID",
      reason: "test",
      beforeJson: { status: "COMPLETED" },
      afterJson: { status: "VOID" },
      fallbackOrderNumber: "20261210-0002",
    });
    expect(e.summary).toBe("Cashier One cancelled bill 20261210-0002.");
    const gone = row({ action: "ORDER_EDIT", afterJson: { grandTotal: "5" }, beforeJson: { grandTotal: "4" } });
    expect(gone.summary).toBe("Cashier One changed a bill.");
    expect(gone.details).toEqual(["Bill total: AED 4.00 → AED 5.00"]);
    const noActor = row({ action: "LOGOUT", actorName: null, actorRole: null });
    expect(noActor.summary).toBe("Someone logged out.");
  });

  it("logins show device and IP; wrong PIN / password is logged without the secret", () => {
    const login = row({ reason: "cashier_pin_login", afterJson: { device: "Chrome on Windows", ip: "1.2.3.4" } });
    expect(login.details).toEqual(["Device: Chrome on Windows", "IP address: 1.2.3.4"]);

    const pin = row({ action: "LOGIN_FAILED", actorName: null, actorRole: null, afterJson: { method: "pin" } });
    expect(pin.kind).toBe("failed");
    expect(pin.title).toBe("Wrong PIN or password");
    expect(pin.who).toBe("Unknown person");
    expect(pin.summary).toContain("wrong cashier PIN");

    const pw = row({ action: "LOGIN_FAILED", afterJson: { method: "password", email: "shop@x.ae" } });
    expect(pw.summary).toBe("Wrong password entered for shop login (shop@x.ae). Nobody was logged in.");

    const sw = row({ action: "LOGIN_FAILED", afterJson: { method: "switch" } });
    expect(sw.who).toBe("Cashier One");
    expect(sw.summary).toContain("while Cashier One was on the till");

    const take = row({ action: "USER_SWITCH", actorName: "Cashier Two", afterJson: { from: "Cashier One" } });
    expect(take.summary).toBe("Cashier Two took over the till from Cashier One using PIN.");
  });

  it("void and return list every item with amounts", () => {
    const items = [
      { name: "Nashville Chicken Burger", qty: 2, lineTotal: "44.00", modifiers: [{ name: "Add On Chicken Patty", qty: 1 }] },
      { name: "Water", qty: 1, lineTotal: "3.00", modifiers: [] },
    ];
    const v = row({
      action: "ORDER_VOID",
      reason: "Customer left",
      beforeJson: {
        orderNumber: "20261213-0007",
        tokenNumber: 7,
        grandTotal: "47.00",
        paymentMethod: "CASH",
        customerPhone: "+971501234567",
        billMadeBy: "Cashier One",
        billMadeAt: "2026-12-13T10:00:00.000Z",
        items,
      },
    });
    expect(v.details).toContain(
      "Items: 2 × Nashville Chicken Burger (with Add On Chicken Patty) — AED 44.00; 1 × Water — AED 3.00"
    );
    expect(v.details).toContain("Bill was made by Cashier One at 13 Dec 2026, 2:00 PM");
    expect(v.details).toContain("Phone: +971501234567");

    const r = row({
      action: "ORDER_RETURN",
      reason: "Cold",
      afterJson: {
        orderNumber: "20261213-0007",
        tokenNumber: 7,
        grandTotal: "3.00",
        billTotal: "47.00",
        fullReturn: false,
        paymentMethod: "CARD",
        items: [items[1]],
      },
    });
    expect(r.details[0]).toBe("1 × Water — AED 3.00");
    expect(r.details).toContain("Refund paid back by card");
    expect(r.details).toContain("Bill total was AED 47.00; the rest stays sold");
  });

  it("bill change shows who made the bill and the items now", () => {
    const e = row({
      action: "ORDER_EDIT",
      beforeJson: {
        orderNumber: "20261213-0008",
        grandTotal: "20.00",
        billMadeBy: "Cashier One",
        items: [{ name: "Fries", qty: 1, lineTotal: "20.00" }],
      },
      afterJson: {
        orderNumber: "20261213-0008",
        grandTotal: "40.00",
        items: [{ name: "Fries", qty: 2, lineTotal: "40.00" }],
        diffs: [{ name: "Fries", qty: 2, previousQty: 1, change: "INCREASED" }],
      },
    });
    expect(e.details[0]).toBe("Bill was made by Cashier One");
    expect(e.details).toContain("Items before: 1 × Fries — AED 20.00");
    expect(e.details).toContain("Items now: 2 × Fries — AED 40.00");
  });
});
