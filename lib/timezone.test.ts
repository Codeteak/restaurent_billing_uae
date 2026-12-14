import { describe, expect, it } from "vitest";
import {
  addDubaiDays,
  dubaiDateKey,
  dubaiYmd,
  endOfDubaiDay,
  parseDubaiDateInput,
  startOfDubaiDay,
  startOfDubaiMonth,
} from "./timezone";

/** Dubai wall clock → UTC instant (UTC+4). */
const dubai = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(Date.UTC(y, mo - 1, d, h - 4, mi));

describe("business day 05:00 → 05:00 (Dubai)", () => {
  it("bills after midnight belong to the evening before", () => {
    expect(dubaiDateKey(dubai(2026, 12, 14, 15, 0))).toBe("20261214"); // shop opens 3 PM
    expect(dubaiDateKey(dubai(2026, 12, 14, 23, 59))).toBe("20261214");
    expect(dubaiDateKey(dubai(2026, 12, 15, 0, 30))).toBe("20261214");
    expect(dubaiDateKey(dubai(2026, 12, 15, 3, 0))).toBe("20261214"); // shop closes 3 AM
    expect(dubaiDateKey(dubai(2026, 12, 15, 4, 59))).toBe("20261214");
    expect(dubaiDateKey(dubai(2026, 12, 15, 5, 0))).toBe("20261215"); // new day at 05:00
  });

  it("day start / end are 05:00 and 04:59:59.999 next morning", () => {
    const at = dubai(2026, 12, 15, 2, 0);
    expect(startOfDubaiDay(at).toISOString()).toBe("2026-12-14T01:00:00.000Z");
    expect(endOfDubaiDay(at).toISOString()).toBe("2026-12-15T00:59:59.999Z");
    expect(endOfDubaiDay(at).getTime() - startOfDubaiDay(at).getTime()).toBe(24 * 3600 * 1000 - 1);
  });

  it("date inputs, yesterday and month start follow business days", () => {
    expect(parseDubaiDateInput("2026-12-14").toISOString()).toBe("2026-12-14T01:00:00.000Z");
    expect(dubaiYmd(parseDubaiDateInput("2026-12-14"))).toBe("2026-12-14");
    expect(dubaiYmd(dubai(2026, 12, 15, 1, 0))).toBe("2026-12-14");
    expect(dubaiYmd(addDubaiDays(dubai(2026, 12, 15, 1, 0), -1))).toBe("2026-12-13");
    expect(startOfDubaiMonth(dubai(2026, 12, 20, 12)).toISOString()).toBe("2026-12-01T01:00:00.000Z");
    // 03:00 on 1 Jan is still the business day 31 Dec → month is December
    expect(startOfDubaiMonth(dubai(2027, 1, 1, 3)).toISOString()).toBe("2026-12-01T01:00:00.000Z");
    expect(dubaiDateKey(dubai(2027, 1, 1, 3))).toBe("20261231");
  });
});
