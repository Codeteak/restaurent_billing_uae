import { describe, expect, it } from "vitest";
import { shouldRemindClose } from "./ledger";

const dubai = (s: string) => new Date(`${s}+04:00`);

describe("reminder to close at night", () => {
  it("after midnight with no bill for 45 minutes", () => {
    const last = dubai("2026-12-15T02:03:00"); // last bill of the 14 Dec session
    expect(shouldRemindClose(dubai("2026-12-15T02:30:00"), last)).toBe(false);
    expect(shouldRemindClose(dubai("2026-12-15T02:48:00"), last)).toBe(true);
    expect(shouldRemindClose(dubai("2026-12-15T04:59:00"), last)).toBe(true);
  });
  it("never during the day or evening", () => {
    const last = dubai("2026-12-15T15:00:00");
    expect(shouldRemindClose(dubai("2026-12-15T23:59:00"), last)).toBe(false);
    expect(shouldRemindClose(dubai("2026-12-16T05:00:00"), last)).toBe(false);
    expect(shouldRemindClose(dubai("2026-12-16T00:10:00"), last)).toBe(true);
  });
});
