import { Prisma, type PaymentMethod, type ShiftEntryKind } from "@prisma/client";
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
  "The session from an earlier day is still open — the admin must close it (count the cash) before today's session can start";
export const ONLY_ADMIN_CLOSES = "Only the admin can close a session";

export type OpenShiftRef = { id: string; businessDate: string };

/**
 * The open session, row-locked FOR SHARE: bills can be written in parallel, but a
 * close (FOR UPDATE) waits until they commit, so its report never misses one.
 */
export async function lockOpenShift(tx: Tx): Promise<OpenShiftRef | null> {
  const rows = await tx.$queryRaw<OpenShiftRef[]>`
    SELECT id, "businessDate" FROM "Shift" WHERE status = 'OPEN' FOR SHARE
  `;
  return rows[0] ?? null;
}

/** New bills need an open session of the current business day. */
export function shiftErrorForNewBill(shift: OpenShiftRef | null, now: Date): string | null {
  if (!shift) return NO_OPEN_SHIFT;
  if (shift.businessDate !== dubaiDateKey(now)) return OLD_SHIFT_OPEN;
  return null;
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

/**
 * Ledger rows for an edit: take the old bill out, put the new one in. Same payment
 * method → one row with the difference; method changed (cash → card) → two rows.
 */
export function editLedgerRows(input: {
  orderId: string;
  prevMethod: PaymentMethod;
  prevTotalFils: number;
  nextMethod: PaymentMethod;
  nextTotalFils: number;
}): LedgerRow[] {
  if (input.prevMethod === input.nextMethod) {
    return [
      {
        kind: "EDIT",
        method: input.nextMethod,
        amountFils: input.nextTotalFils - input.prevTotalFils,
        orderId: input.orderId,
      },
    ];
  }
  return [
    { kind: "EDIT", method: input.prevMethod, amountFils: -input.prevTotalFils, orderId: input.orderId },
    { kind: "EDIT", method: input.nextMethod, amountFils: input.nextTotalFils, orderId: input.orderId },
  ];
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

  for (const e of input.entries) {
    const f = F(e.amount);
    const bucket = e.method === "CASH" ? cash : card;
    switch (e.kind) {
      case "SALE":
        bucket.sales += f;
        counts.sales++;
        break;
      case "EDIT":
        bucket.edits += f;
        break;
      case "VOID":
        bucket.voids += f;
        counts.voids++;
        break;
      case "REFUND":
        bucket.refunds += f;
        counts.refunds++;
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
    blind: true,
    cash: { ...zero, cashIn: r.cash.cashIn, cashOut: r.cash.cashOut, expected: 0 },
    card: zero,
    bills: { ...r.bills, total: 0, vat: 0, discount: 0, packaging: 0, extra: 0 },
  };
}
