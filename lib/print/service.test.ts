import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderDTO, ShopSettingsDTO } from "../types";

/** Simulated BLE printer: each ticket takes SEND_MS to transmit; records start/end. */
const SEND_MS = 800;
const calls: Array<{ text: string; start: number; end: number }> = [];
let inflight = 0;
let maxInflight = 0;

vi.mock("./bluetooth", () => ({
  getBluetoothStatus: () => ({ connected: true, supported: true }),
  tryReconnectBluetoothPrinter: async () => ({ ok: true }),
  printViaBluetooth: async (text: string) => {
    inflight += 1;
    maxInflight = Math.max(maxInflight, inflight);
    const start = Date.now();
    await new Promise((r) => setTimeout(r, SEND_MS));
    calls.push({ text, start, end: Date.now() });
    inflight -= 1;
    return { ok: true };
  },
}));
vi.mock("./usb", () => ({ getUsbStatus: () => ({ connected: false }), printViaUsb: async () => ({ ok: false }) }));
vi.mock("./network", () => ({ printViaNetwork: async () => ({ ok: false }) }));
vi.mock("./capabilities", () => ({
  coercePrintModeForDevice: (m: string) => m,
  getPrintCapabilities: () => ({ bluetooth: true, usb: false, ios: false }),
  isSilentPrintMode: (m: string) => m !== "SYSTEM",
}));
vi.mock("./localPrefs", () => ({ getJobGapMs: () => 3000 }));
vi.mock("sonner", () => ({ toast: { message: () => {}, error: () => {} } }));

const { printJobsSequential } = await import("./service");
const { estimatePrintMs, waitBeforeNextTicketMs } = await import("./escpos");

const settings = {
  id: "d", shopName: "CAFE MIZA", shopNameAr: "", address: "", phone: "", trn: "",
  defaultTaxRate: 5, currency: "AED", paperWidth: "MM_56", printMode: "BLUETOOTH",
} as ShopSettingsDTO;

function order(token: number, lines: number): OrderDTO {
  return {
    id: `o${token}`, orderNumber: `20261213-000${token}`, tokenNumber: token, status: "COMPLETED",
    paymentMethod: "CASH", packagingGross: "0", packagingBaseExclTax: "0", packagingTax: "0",
    extraChargeGross: "0", extraChargeBaseExclTax: "0", extraChargeTax: "0", subtotalExclTax: "0",
    totalTax: "0", grandTotal: "0", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    items: Array.from({ length: lines }, (_, i) => ({
      id: `i${i}`, sku: `S${i}`, name: `Item ${i}`, unitPrice: "10", taxRate: "5", taxInclusive: true,
      qty: 1, lineBaseExclTax: "9.52", lineTax: "0.48", lineTotal: "10.00",
    })),
  };
}

const bill = (token: number, lines = 3) => [
  { kind: "CUSTOMER" as const, order: order(token, lines), settings },
  { kind: "KOT" as const, order: order(token, lines), settings },
];

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  inflight = 0;
  maxInflight = 0;
});
afterEach(() => vi.useRealTimers());

describe("print timing (Bluetooth)", () => {
  it("customer copy first, then KOT after the paper is done + 3 s gap", async () => {
    const done = printJobsSequential(bill(1, 3));
    await vi.runAllTimersAsync();
    expect((await done).ok).toBe(true);

    const [cust, kot] = calls;
    expect(cust.text).toContain("TAX INVOICE");
    expect(kot.text).toContain("NEW ORDER");
    const pause = kot.start - cust.end;
    expect(pause).toBe(waitBeforeNextTicketMs(cust.text, SEND_MS, 3000));
    // Paper finishes ~estimatePrintMs after send started; KOT waits a full 3 s after that
    expect(kot.start - (cust.start + Math.max(SEND_MS, estimatePrintMs(cust.text)))).toBe(3000);
  });

  it("a long bill waits longer (the gap is never eaten by print time)", async () => {
    const short = printJobsSequential(bill(1, 2));
    await vi.runAllTimersAsync();
    await short;
    const shortPause = calls[1].start - calls[0].end;
    calls.length = 0;

    // Long bill: start once the short bill's KOT is done
    const long = printJobsSequential(bill(2, 12));
    await vi.runAllTimersAsync();
    await long;
    const custEnd = calls[0].end;
    const longPause = calls[1].start - custEnd;
    expect(longPause).toBeGreaterThan(shortPause);
    expect(calls[1].start - (calls[0].start + estimatePrintMs(calls[0].text))).toBe(3000);
  });

  it("two bills created back to back never interleave and keep the gap between them", async () => {
    const a = printJobsSequential(bill(1));
    const b = printJobsSequential(bill(2)); // second bill while the first is still printing
    await vi.runAllTimersAsync();
    await Promise.all([a, b]);

    expect(maxInflight).toBe(1);
    expect(calls.map((c) => /20261213-000(\d)/.exec(c.text)?.[1])).toEqual(["1", "1", "2", "2"]);
    expect(calls.map((c) => (c.text.includes("TAX INVOICE") ? "bill" : "kot"))).toEqual([
      "bill", "kot", "bill", "kot",
    ]);
    const gapAkotToBcust = calls[2].start - calls[1].end;
    expect(gapAkotToBcust).toBe(waitBeforeNextTicketMs(calls[1].text, SEND_MS, 3000));
  });
});
