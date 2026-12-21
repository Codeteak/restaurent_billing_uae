import { Prisma, type PaymentMethod, type ShiftEntryKind } from "@prisma/client";
import { paymentParts, type PaidBy, type PaymentParts } from "@/lib/payments";
import { toFils } from "@/lib/tax/vat";
import { dubaiDateKey } from "@/lib/timezone";

/**
 * Till sessions ("shifts") and the drawer ledger.
 *
 * Every money event writes one ledger row in the SAME transaction as the bill change:
 *   SALE +bill total · EDIT ±difference · VOID −bill total · REFUND −refund
 *   CASH_IN +amount · CASH_OUT −amount
 * Expected cash = opening cash + every CASH row of the session. Card rows add up to
 * what the card machine should show. Nothing is derived from times, so a bill changed
 * hours later still lands in the session where the money actually moved.
 */

type Tx = Prisma.TransactionClient;

export const NO_OPEN_SHIFT =
  "No session is open — count the cash in the drawer and start a session first";
export const OLD_SHIFT_OPEN =
  "The session from an earlier day is still open — close it (count the cash) before today's session can start";

export type OpenShiftRef = { id: string; businessDate: string; openedAt: Date };

/**
 * The open session, row-locked FOR SHARE: bills can be written in parallel, but a
 * close (FOR UPDATE) waits until they commit, so its report never misses one.
 */
export async function lockOpenShift(tx: Tx): Promise<OpenShiftRef | null> {
  const rows = await tx.$queryRaw<OpenShiftRef[]>`
    SELECT id, "businessDate", "openedAt" FROM "Shift" WHERE status = 'OPEN' FOR SHARE
  `;
  return rows[0] ?? null;
}

/** New bills need an open session of the current business day. */
export function shiftErrorForNewBill(shift: Pick<OpenShiftRef, "businessDate"> | null, now: Date): string | null {
  if (!shift) return NO_OPEN_SHIFT;
  if (shift.businessDate !== dubaiDateKey(now)) return OLD_SHIFT_OPEN;
  return null;
}

/**
 * A bill from before the open session changes its cash or card amount. The cash may already
 * have been in the drawer at the opening count (adding it again makes the drawer look
 * short), and an old card bill may be corrected without using the card machine today, so
 * the user is asked instead of guessing. Thrown inside the bill transaction.
 */
export class DrawerQuestionError extends Error {
  constructor(public readonly question: DrawerQuestion) {
    super("This bill was made before this session started. Reload the page and try again.");
  }
}
export type DrawerQuestion = {
  orderNumber: string;
  /** CASH when the drawer would change (also card ↔ cash), CARD when only the card total would. */
  method: PaymentMethod;
  /** AED, signed: + money would come in, − go out. */
  amount: number;
  sessionStartedAt: string;
};
export type DrawerAnswer = "NOW" | "NO_CHANGE";
export const DRAWER_UNCHANGED = "Earlier bill corrected - this session not changed";

/**
 * Which session the rows of a bill change belong to. Same session, no session, or no money
 * change: the open session. Older bill with a money change: NOW = the open session,
 * NO_CHANGE = no session (its cash and card totals are already right).
 */
export function resolveLedgerShift(input: {
  shift: OpenShiftRef | null;
  order: { shiftId: string | null; orderNumber: string };
  rows: LedgerRow[];
  answer?: DrawerAnswer;
}): { shiftId: string | null; rows: LedgerRow[]; unchanged: boolean } {
  const { shift, order, rows, answer } = input;
  const total = (m: PaymentMethod) => rows.filter((r) => r.method === m).reduce((s, r) => s + r.amountFils, 0);
  const method: PaymentMethod = total("CASH") !== 0 ? "CASH" : "CARD";
  const fils = total(method);
  if (!shift || order.shiftId === shift.id || fils === 0) {
    return { shiftId: shift?.id ?? null, rows, unchanged: false };
  }
  if (!answer) {
    throw new DrawerQuestionError({
      orderNumber: order.orderNumber,
      method,
      amount: fils / 100,
      sessionStartedAt: shift.openedAt.toISOString(),
    });
  }
  if (answer === "NOW") return { shiftId: shift.id, rows, unchanged: false };
  return { shiftId: null, rows: rows.map((r) => ({ ...r, reason: r.reason ?? DRAWER_UNCHANGED })), unchanged: true };
}

export type LedgerRow = {
  kind: ShiftEntryKind;
  method: PaymentMethod;
  /** Signed fils (+ in, − out). Zero rows are skipped. */
  amountFils: number;
  orderId?: string | null;
  returnId?: string | null;
  reason?: string | null;
};

export async function writeLedger(
  tx: Tx,
  ctx: { shiftId: string | null; userId: string; at: Date },
  rows: LedgerRow[]
): Promise<void> {
  const data = rows
    .filter((r) => r.amountFils !== 0)
    .map((r) => ({
      shiftId: ctx.shiftId,
      businessDate: dubaiDateKey(ctx.at),
      kind: r.kind,
      method: r.method,
      amount: new Prisma.Decimal((r.amountFils / 100).toFixed(2)),
      orderId: r.orderId ?? null,
      returnId: r.returnId ?? null,
      reason: r.reason ?? null,
      createdById: ctx.userId,
      createdAt: ctx.at,
    }));
  if (data.length) await tx.shiftEntry.createMany({ data });
}

/** One row per payment part that moved: a bill paid part cash, part card gives two rows. */
export function paymentLedgerRows(parts: PaymentParts, sign: 1 | -1, row: Omit<LedgerRow, "method" | "amountFils">): LedgerRow[] {
  return (
    [
      ["CASH", parts.cashFils],
      ["CARD", parts.cardFils],
    ] as const
  )
    .filter(([, fils]) => fils !== 0)
    .map(([method, fils]) => ({ ...row, method, amountFils: sign * fils }));
}

/**
 * Ledger rows for an edit: the difference in the cash part and in the card part
 * (money going out first). Same total, cash → card = two rows; no money change = none.
 */
export function editLedgerRows(input: { orderId: string; prev: PaidBy; next: PaidBy }): LedgerRow[] {
  const prev = paymentParts(input.prev);
  const next = paymentParts(input.next);
  return paymentLedgerRows(
    { cashFils: next.cashFils - prev.cashFils, cardFils: next.cardFils - prev.cardFils },
    1,
    { kind: "EDIT", orderId: input.orderId }
  ).sort((a, b) => a.amountFils - b.amountFils);
}

/** After midnight with no bill for this long, the till reminds staff to close. */
export const CLOSE_REMINDER_IDLE_MIN = 45;

/** Midnight → 05:00 Dubai and no bill (or session start) for a while: time to close. */
export function shouldRemindClose(now: Date, lastActivity: Date): boolean {
  const hour = (now.getUTCHours() + 4) % 24;
  return hour < 5 && now.getTime() - lastActivity.getTime() >= CLOSE_REMINDER_IDLE_MIN * 60_000;
}

// ─── Session report ──────────────────────────────────────────────────────────

export type MoneySplit = { sales: number; edits: number; voids: number; refunds: number; net: number };

export interface ShiftReportData {
  id: string;
  businessDate: string;
  status: "OPEN" | "CLOSED";
  openedAt: string;
  openedBy: string;
  closedAt: string | null;
  closedBy: string | null;
  openingNote: string | null;
  closingNote: string | null;
  /** AED, 2 dp as numbers (computed in fils). */
  openingCash: number;
  cash: MoneySplit & { cashIn: number; cashOut: number; expected: number };
  card: MoneySplit;
  countedCash: number | null;
  /** counted − expected; negative = short. */
  variance: number | null;
  bills: {
    count: number;
    voided: number;
    total: number;
    vat: number;
    discount: number;
    discountBills: number;
    packaging: number;
    extra: number;
  };
  counts: { sales: number; edits: number; voids: number; refunds: number };
  movements: Array<{ at: string; type: "IN" | "OUT"; amount: number; reason: string; by: string }>;
  /** Earlier counts that did not match, before the final one (oldest first). */
  earlierCounts?: number[];
  /** True for a cashier looking at an open session: cash figures are hidden until close. */
  blind?: boolean;
}

const aed = (fils: number) => Math.round(fils) / 100;

/** Build the report for one session from its ledger rows and bills (pure, in fils). */
export function buildShiftReport(input: {
  shift: {
    id: string;
    businessDate: string;
    status: "OPEN" | "CLOSED";
    openedAt: Date;
    openedBy: string;
    closedAt: Date | null;
    closedBy: string | null;
    openingCash: Prisma.Decimal | number | string;
    countedCash: Prisma.Decimal | number | string | null;
    openingNote: string | null;
    closingNote: string | null;
  };
  entries: Array<{
    kind: ShiftEntryKind;
    method: PaymentMethod;
    amount: Prisma.Decimal | number | string;
    reason: string | null;
    createdAt: Date;
    by: string;
    orderId?: string | null;
    returnId?: string | null;
  }>;
  orders: Array<{
    status: string;
    grandTotal: Prisma.Decimal | number | string;
    totalTax: Prisma.Decimal | number | string;
    discountGross: Prisma.Decimal | number | string;
    packagingGross: Prisma.Decimal | number | string;
    extraChargeGross: Prisma.Decimal | number | string;
  }>;
}): ShiftReportData {
  const F = (v: Prisma.Decimal | number | string) => toFils(Number(v));
  const split = () => ({ sales: 0, edits: 0, voids: 0, refunds: 0 });
  const cash = { ...split(), cashIn: 0, cashOut: 0 };
  const card = split();
  const counts = { sales: 0, edits: 0, voids: 0, refunds: 0 };
  const movements: ShiftReportData["movements"] = [];
  // A split bill writes a cash and a card row for the same event: count it once
  const seen = new Set<string>();
  const first = (kind: string, id: string | null | undefined) => {
    if (!id) return 1;
    const key = `${kind}:${id}`;
    if (seen.has(key)) return 0;
    seen.add(key);
    return 1;
  };

  for (const e of input.entries) {
    const f = F(e.amount);
    const bucket = e.method === "CASH" ? cash : card;
    switch (e.kind) {
      case "SALE":
        bucket.sales += f;
        counts.sales += first("SALE", e.orderId);
        break;
      case "EDIT":
        bucket.edits += f;
        break;
      case "VOID":
        bucket.voids += f;
        counts.voids += first("VOID", e.orderId);
        break;
      case "REFUND":
        bucket.refunds += f;
        counts.refunds += first("REFUND", e.returnId);
        break;
      case "CASH_IN":
        cash.cashIn += f;
        movements.push({ at: e.createdAt.toISOString(), type: "IN", amount: aed(f), reason: e.reason ?? "", by: e.by });
        break;
      case "CASH_OUT":
        cash.cashOut += f; // negative
        movements.push({ at: e.createdAt.toISOString(), type: "OUT", amount: aed(-f), reason: e.reason ?? "", by: e.by });
        break;
    }
  }
  counts.edits = input.entries.filter((e) => e.kind === "EDIT").length;

  const openingFils = F(input.shift.openingCash);
  const cashNet = cash.sales + cash.edits + cash.voids + cash.refunds;
  const expectedFils = openingFils + cashNet + cash.cashIn + cash.cashOut;
  const countedFils = input.shift.countedCash == null ? null : F(input.shift.countedCash);

  const live = input.orders.filter((o) => o.status !== "VOID");
  const sum = (rows: typeof live, k: "grandTotal" | "totalTax" | "discountGross" | "packagingGross" | "extraChargeGross") =>
    rows.reduce((s, o) => s + F(o[k]), 0);

  return {
    id: input.shift.id,
    businessDate: input.shift.businessDate,
    status: input.shift.status,
    openedAt: input.shift.openedAt.toISOString(),
    openedBy: input.shift.openedBy,
    closedAt: input.shift.closedAt?.toISOString() ?? null,
    closedBy: input.shift.closedBy,
    openingNote: input.shift.openingNote,
    closingNote: input.shift.closingNote,
    openingCash: aed(openingFils),
    cash: {
      sales: aed(cash.sales),
      edits: aed(cash.edits),
      voids: aed(cash.voids),
      refunds: aed(cash.refunds),
      net: aed(cashNet),
      cashIn: aed(cash.cashIn),
      cashOut: aed(-cash.cashOut),
      expected: aed(expectedFils),
    },
    card: {
      sales: aed(card.sales),
      edits: aed(card.edits),
      voids: aed(card.voids),
      refunds: aed(card.refunds),
      net: aed(card.sales + card.edits + card.voids + card.refunds),
    },
    countedCash: countedFils == null ? null : aed(countedFils),
    variance: countedFils == null ? null : aed(countedFils - expectedFils),
    bills: {
      count: live.length,
      voided: input.orders.length - live.length,
      total: aed(sum(live, "grandTotal")),
      vat: aed(sum(live, "totalTax")),
      discount: aed(sum(live, "discountGross")),
      discountBills: live.filter((o) => F(o.discountGross) > 0).length,
      packaging: aed(sum(live, "packagingGross")),
      extra: aed(sum(live, "extraChargeGross")),
    },
    counts,
    movements,
  };
}

/** Hide drawer figures from a cashier until the session is closed (blind count). */
export function blindReport(r: ShiftReportData): ShiftReportData {
  const zero: MoneySplit = { sales: 0, edits: 0, voids: 0, refunds: 0, net: 0 };
  return {
    ...r,
    earlierCounts: undefined,
    blind: true,
    cash: { ...zero, cashIn: r.cash.cashIn, cashOut: r.cash.cashOut, expected: 0 },
    card: zero,
    bills: { ...r.bills, total: 0, vat: 0, discount: 0, packaging: 0, extra: 0 },
  };
}
