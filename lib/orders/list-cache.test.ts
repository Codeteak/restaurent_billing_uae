import { beforeEach, describe, expect, it } from "vitest";
import {
  clearOrdersListCache,
  getCachedOrdersList,
  noteLocalOrderRemoved,
  noteLocalOrderRow,
  ordersListKey,
  setCachedOrdersList,
} from "./list-cache";
import { clearOrderDetailCache, getCachedOrderDetail, setCachedOrderDetail } from "./detail-cache";
import type { OrderDTO, OrderListDTO } from "@/lib/types";

const DAY = "2026-12-09";
const key = ordersListKey(DAY, DAY, "");

function row(id: string, status: OrderListDTO["status"] = "COMPLETED", hour = 10): OrderListDTO {
  return {
    id,
    orderNumber: `20261209-${id}`,
    tokenNumber: 1,
    status,
    paymentMethod: "CASH",
    packagingGross: "0.00",
    extraChargeGross: "0.00",
    totalTax: "5.00",
    grandTotal: "105.00",
    // 10:00 Dubai = 06:00Z
    createdAt: `2026-12-09T${String(hour - 4).padStart(2, "0")}:00:00.000Z`,
  };
}

describe("orders list cache — local writes beat stale server pages", () => {
  beforeEach(() => clearOrdersListCache());

  it("returns a stored page", () => {
    setCachedOrdersList(key, { from: DAY, to: DAY, q: "", orders: [row("a")], nextCursor: null });
    expect(getCachedOrdersList(key)?.orders.map((o) => o.id)).toEqual(["a"]);
  });

  it("keeps a just-returned status when an older server page arrives", () => {
    noteLocalOrderRow(row("a", "RETURNED"));
    const merged = setCachedOrdersList(key, {
      from: DAY,
      to: DAY,
      q: "",
      orders: [row("a", "COMPLETED")],
      nextCursor: null,
    });
    expect(merged.orders[0].status).toBe("RETURNED");
  });

  it("drops a voided order even if the server page still lists it", () => {
    noteLocalOrderRemoved("a");
    const merged = setCachedOrdersList(key, {
      from: DAY,
      to: DAY,
      q: "",
      orders: [row("a"), row("b")],
      nextCursor: null,
    });
    expect(merged.orders.map((o) => o.id)).toEqual(["b"]);
  });

  it("inserts a new POS order into the matching day list, newest first", () => {
    setCachedOrdersList(key, { from: DAY, to: DAY, q: "", orders: [row("a", "COMPLETED", 9)], nextCursor: null });
    noteLocalOrderRow(row("new", "COMPLETED", 12));
    expect(getCachedOrdersList(key)?.orders.map((o) => o.id)).toEqual(["new", "a"]);
  });

  it("does not inject local rows into search results", () => {
    const qKey = ordersListKey(DAY, DAY, "ali");
    setCachedOrdersList(qKey, { from: DAY, to: DAY, q: "ali", orders: [], nextCursor: null });
    noteLocalOrderRow(row("new"));
    expect(getCachedOrdersList(qKey)?.orders).toEqual([]);
  });
});

describe("order detail cache — never downgrade to an older snapshot", () => {
  beforeEach(() => clearOrderDetailCache());

  const detail = (updatedAt: string, status: OrderDTO["status"]): OrderDTO =>
    ({ ...row("a", status), kitchenNotes: null, packagingBaseExclTax: "0", packagingTax: "0",
      extraChargeBaseExclTax: "0", extraChargeTax: "0", subtotalExclTax: "100.00",
      updatedAt, items: [] }) as OrderDTO;

  it("ignores an HTTP-cached response older than the local write", () => {
    setCachedOrderDetail(detail("2026-12-09T08:00:05.000Z", "RETURNED"));
    const winner = setCachedOrderDetail(detail("2026-12-09T08:00:00.000Z", "COMPLETED"));
    expect(winner.status).toBe("RETURNED");
    expect(getCachedOrderDetail("a")?.status).toBe("RETURNED");
  });

  it("accepts a newer server snapshot", () => {
    setCachedOrderDetail(detail("2026-12-09T08:00:00.000Z", "COMPLETED"));
    setCachedOrderDetail(detail("2026-12-09T08:01:00.000Z", "PARTIALLY_RETURNED"));
    expect(getCachedOrderDetail("a")?.status).toBe("PARTIALLY_RETURNED");
  });
});
