"use server";

import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole, requireSession } from "@/lib/auth/session";
import { rateLimit } from "@/lib/auth/rate-limit";
import { sanitizeText } from "@/lib/sanitize";
import { roundAed, toFils } from "@/lib/tax/vat";
import { dubaiDateKey, dubaiYmd, parseDubaiDateInput } from "@/lib/timezone";
import {
  blindReport,
  buildShiftReport,
  lockOpenShift,
  OLD_SHIFT_OPEN,
  shouldRemindClose,
  writeLedger,
  type ShiftReportData,
} from "@/lib/shift/ledger";

type Db = Prisma.TransactionClient | typeof prisma;

function failure(e: unknown, fallback: string) {
  const message = e instanceof Error ? e.message : "";
  if (message === "UNAUTHORIZED") return { ok: false as const, error: "Session expired — log in again" };
  if (message === "FORBIDDEN") return { ok: false as const, error: "Not allowed for this user" };
  if (message.startsWith("SHIFT:")) return { ok: false as const, error: message.slice(6) };
  console.error(fallback, e);
  return { ok: false as const, error: `${fallback} — check your connection and try again` };
}

const cashAmount = z.coerce
  .number({ error: "Enter the cash amount" })
  .finite()
  .min(0, "Cash cannot be negative")
  .max(1_000_000, "Amount is too large")
  .transform(roundAed);

const openSchema = z.object({ openingCash: cashAmount, note: z.string().max(300).optional().nullable() });
const closeSchema = z.object({
  countedCash: cashAmount,
  note: z.string().max(300).optional().nullable(),
  /** Counted again, still different: close anyway (needs a reason in the note). */
  acceptDifference: z.boolean().optional(),
  /** Staff confirmed this count although it is far from their other counts (or 0). */
  confirmCount: z.boolean().optional(),
});

/** Counts within 1 AED of each other are the same count. */
const sameCount = (a: number, b: number) => Math.abs(toFils(a) - toFils(b)) <= 100;

/**
 * Counts that did not match, kept as log rows of the session (no expected amount is ever
 * shown for them). Logged as SHIFT_CLOSE so no new database enum value is needed.
 */
const COUNT_ENTITY = "ShiftCount";
async function earlierCounts(db: Db, shiftId: string): Promise<number[]> {
  const rows = await db.auditLog.findMany({
    where: { entityType: COUNT_ENTITY, entityId: shiftId },
    orderBy: { createdAt: "asc" },
    select: { afterJson: true },
  });
  return rows.map((r) => Number((r.afterJson as { countedCash?: string } | null)?.countedCash ?? 0));
}
const moveSchema = z.object({
  type: z.enum(["IN", "OUT"]),
  amount: cashAmount.refine((v) => v > 0, "Enter an amount above 0"),
  reason: z.string().trim().min(2, "Write what the cash is for").max(200),
});

/** Full report of one session (frozen copy for a closed one). */
async function loadReport(db: Db, shiftId: string, { live = false } = {}): Promise<ShiftReportData | null> {
  const shift = await db.shift.findUnique({
    where: { id: shiftId },
    include: { openedBy: { select: { name: true } }, closedBy: { select: { name: true } } },
  });
  if (!shift) return null;
  if (shift.status === "CLOSED" && shift.closingReport && !live) {
    return shift.closingReport as unknown as ShiftReportData;
  }
  const [entries, orders] = await Promise.all([
    db.shiftEntry.findMany({
      where: { shiftId },
      orderBy: { createdAt: "asc" },
      select: {
        kind: true,
        method: true,
        amount: true,
        reason: true,
        createdAt: true,
        orderId: true,
        returnId: true,
        createdBy: { select: { name: true } },
      },
    }),
    db.order.findMany({
      where: { shiftId },
      select: {
        status: true,
        grandTotal: true,
        totalTax: true,
        discountGross: true,
        packagingGross: true,
        extraChargeGross: true,
      },
    }),
  ]);
  return buildShiftReport({
    shift: {
      id: shift.id,
      businessDate: shift.businessDate,
      status: shift.status,
      openedAt: shift.openedAt,
      openedBy: shift.openedBy.name,
      closedAt: shift.closedAt,
      closedBy: shift.closedBy?.name ?? null,
      openingCash: shift.openingCash,
      countedCash: shift.countedCash,
      openingNote: shift.openingNote,
      closingNote: shift.closingNote,
    },
    entries: entries.map((e) => ({ ...e, by: e.createdBy.name })),
    orders,
  });
}

export type CurrentShift = {
  id: string;
  businessDate: string;
  openedAt: string;
  openedBy: string;
  /** False when the open session is from an earlier business day (must be closed first). */
  isToday: boolean;
  /** Late at night and no bill for a while: remind staff to close. */
  remindClose: boolean;
};

/** Light status for the till: the open session (if any) and today's business date. */
export async function getCurrentShiftAction(): Promise<{
  shift: CurrentShift | null;
  today: string;
  lastClosed: { closedAt: string; countedCash: number; closedBy: string | null } | null;
}> {
  await requireSession();
  const [open, last] = await Promise.all([
    prisma.shift.findFirst({ where: { status: "OPEN" }, include: { openedBy: { select: { name: true } } } }),
    prisma.shift.findFirst({
      where: { status: "CLOSED" },
      orderBy: { closedAt: "desc" },
      select: { closedAt: true, countedCash: true, closedBy: { select: { name: true } } },
    }),
  ]);
  const today = dubaiDateKey();
  const lastBill = open
    ? await prisma.shiftEntry.findFirst({
        where: { shiftId: open.id, kind: "SALE" },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      })
    : null;
  return {
    today,
    shift: open
      ? {
          id: open.id,
          businessDate: open.businessDate,
          openedAt: open.openedAt.toISOString(),
          openedBy: open.openedBy.name,
          isToday: open.businessDate === today,
          remindClose: shouldRemindClose(new Date(), lastBill?.createdAt ?? open.openedAt),
        }
      : null,
    lastClosed:
      last?.closedAt
        ? { closedAt: last.closedAt.toISOString(), countedCash: Number(last.countedCash ?? 0), closedBy: last.closedBy?.name ?? null }
        : null,
  };
}

export async function openShiftAction(input: unknown) {
  try {
    const user = await requireSession();
    const rl = rateLimit(`shift:${user.id}`, 20, 60_000);
    if (!rl.ok) return { ok: false as const, error: "Too many tries — wait a minute" };
    const parsed = openSchema.safeParse(input);
    if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid amount" };
    const now = new Date();
    const shift = await prisma.$transaction(async (tx) => {
      const open = await tx.shift.findFirst({ where: { status: "OPEN" }, include: { openedBy: { select: { name: true } } } });
      if (open && open.businessDate !== dubaiDateKey(now)) throw new Error(`SHIFT:${OLD_SHIFT_OPEN}`);
      if (open) throw new Error(`SHIFT:A session is already open (started by ${open.openedBy.name})`);
      const created = await tx.shift.create({
        data: {
          businessDate: dubaiDateKey(now),
          openedAt: now,
          openedById: user.id,
          openingCash: new Prisma.Decimal(parsed.data.openingCash.toFixed(2)),
          openingNote: parsed.data.note ? sanitizeText(parsed.data.note, 300) || null : null,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "SHIFT_OPEN",
          entityType: "Shift",
          entityId: created.id,
          afterJson: {
            businessDate: created.businessDate,
            openingCash: parsed.data.openingCash.toFixed(2),
            note: created.openingNote,
          },
        },
      });
      return created;
    });
    return { ok: true as const, shiftId: shift.id };
  } catch (e) {
    // Two tills pressed Start at the same moment: the partial unique index lets one win
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false as const, error: "A session was just started on another device — reload" };
    }
    return failure(e, "Session not started");
  }
}

export async function closeShiftAction(input: unknown) {
  try {
    const user = await requireSession();
    const rl = rateLimit(`shift:${user.id}`, 20, 60_000);
    if (!rl.ok) return { ok: false as const, error: "Too many tries — wait a minute" };
    const parsed = closeSchema.safeParse(input);
    if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid amount" };
    const now = new Date();
    const note = parsed.data.note ? sanitizeText(parsed.data.note, 300) || null : null;
    const result = await prisma.$transaction(
      async (tx) => {
        // FOR UPDATE waits for bills still being saved (they hold FOR SHARE), then blocks new ones
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "Shift" WHERE status = 'OPEN' FOR UPDATE
        `;
        const id = rows[0]?.id;
        if (!id) throw new Error("SHIFT:No session is open");
        const before = (await loadReport(tx, id, { live: true }))!;
        const logged = await earlierCounts(tx, id);
        const counted = parsed.data.countedCash;
        const different = toFils(counted) !== toFils(before.cash.expected);
        if (different) {
          // First count is always checked again; only "it is different", never by how much
          if (!parsed.data.acceptDifference || logged.length === 0) {
            await tx.auditLog.create({
              data: {
                actorId: user.id,
                action: "SHIFT_CLOSE",
                entityType: COUNT_ENTITY,
                entityId: id,
                createdAt: now,
                afterJson: { countOnly: true, countedCash: counted.toFixed(2), businessDate: before.businessDate },
              },
            });
            return { check: "mismatch" as const, counts: [...logged, counted] };
          }
          if ((note ?? "").length < 3) throw new Error("SHIFT:Write why the cash is different");
          // A count far from the other counts (0 after 1,223 twice), or 0 while cash is expected,
          // is a typing slip more often than the real drawer: ask before it becomes final
          const odd = logged.some((c) => !sameCount(c, counted)) || (toFils(counted) === 0 && toFils(before.cash.expected) > 0);
          if (odd && !parsed.data.confirmCount) return { check: "confirm" as const, counts: logged };
        }
        await tx.shift.update({
          where: { id },
          data: {
            status: "CLOSED",
            closedAt: now,
            closedById: user.id,
            countedCash: new Prisma.Decimal(parsed.data.countedCash.toFixed(2)),
            closingNote: note,
          },
        });
        // Closing with a difference: the last logged count is the accepted one, not an earlier one
        const counts = different && logged.at(-1) === parsed.data.countedCash ? logged.slice(0, -1) : logged;
        const r: ShiftReportData = {
          ...(await loadReport(tx, id, { live: true }))!,
          ...(counts.length ? { earlierCounts: counts } : {}),
        };
        await tx.shift.update({
          where: { id },
          data: {
            expectedCash: new Prisma.Decimal(r.cash.expected.toFixed(2)),
            cashVariance: new Prisma.Decimal((r.variance ?? 0).toFixed(2)),
            closingReport: r as unknown as Prisma.InputJsonValue,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: "SHIFT_CLOSE",
            entityType: "Shift",
            entityId: id,
            afterJson: {
              businessDate: r.businessDate,
              openedAt: r.openedAt,
              openedBy: r.openedBy,
              openingCash: r.openingCash.toFixed(2),
              expectedCash: r.cash.expected.toFixed(2),
              countedCash: (r.countedCash ?? 0).toFixed(2),
              variance: (r.variance ?? 0).toFixed(2),
              bills: r.bills.count,
              billsTotal: r.bills.total.toFixed(2),
              cardTotal: r.card.net.toFixed(2),
              note: r.closingNote,
            },
          },
        });
        return r;
      },
      { timeout: 20_000 }
    );
    if ("check" in result) {
      return result.check === "mismatch"
        ? { ok: false as const, error: "The cash does not match. Count all the cash again.", mismatch: true as const, counts: result.counts }
        : {
            ok: false as const,
            error: "Your counts are different. Choose the amount that is in the drawer.",
            confirm: true as const,
            counts: result.counts,
          };
    }
    return { ok: true as const, report: result };
  } catch (e) {
    return failure(e, "Session not closed");
  }
}

/** Cash put into / taken out of the drawer during the session (change float, supplier paid…). */
export async function cashMoveAction(input: unknown) {
  try {
    const user = await requireSession();
    const rl = rateLimit(`cashmove:${user.id}`, 30, 60_000);
    if (!rl.ok) return { ok: false as const, error: "Too many tries — wait a minute" };
    const parsed = moveSchema.safeParse(input);
    if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid entry" };
    const reason = sanitizeText(parsed.data.reason, 200);
    const fils = toFils(parsed.data.amount);
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      const shift = await lockOpenShift(tx);
      if (!shift) throw new Error("SHIFT:No session is open — start a session first");
      await writeLedger(tx, { shiftId: shift.id, userId: user.id, at: now }, [
        {
          kind: parsed.data.type === "IN" ? "CASH_IN" : "CASH_OUT",
          method: "CASH",
          amountFils: parsed.data.type === "IN" ? fils : -fils,
          reason,
        },
      ]);
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "CASH_MOVE",
          entityType: "Shift",
          entityId: shift.id,
          reason,
          afterJson: { type: parsed.data.type, amount: parsed.data.amount.toFixed(2), businessDate: shift.businessDate },
        },
      });
    });
    return { ok: true as const };
  } catch (e) {
    return failure(e, "Cash entry not saved");
  }
}

/**
 * Report for a session (default: the open one). Cashiers see the open session
 * without drawer totals (blind count), and closed sessions they opened or closed.
 */
export async function getShiftReportAction(shiftId?: string) {
  try {
    const user = await requireSession();
    const id =
      shiftId ||
      (await prisma.shift.findFirst({ where: { status: "OPEN" }, select: { id: true } }))?.id ||
      null;
    if (!id) return { ok: true as const, report: null };
    if (user.role !== "ADMIN") {
      const s = await prisma.shift.findUnique({ where: { id }, select: { status: true, openedById: true, closedById: true } });
      if (!s) return { ok: true as const, report: null };
      if (s.status === "CLOSED" && s.openedById !== user.id && s.closedById !== user.id) {
        return { ok: false as const, error: "Only the admin can see other sessions" };
      }
    }
    const report = await loadReport(prisma, id);
    if (!report) return { ok: true as const, report: null };
    return { ok: true as const, report: user.role !== "ADMIN" && report.status === "OPEN" ? blindReport(report) : report };
  } catch (e) {
    return failure(e, "Session report not loaded");
  }
}

/** Admin: recent sessions with their cash result. */
export async function listShiftsAction(opts: { limit?: number } = {}) {
  await requireRole(["ADMIN"]);
  const rows = await prisma.shift.findMany({
    orderBy: { openedAt: "desc" },
    take: Math.min(opts.limit ?? 30, 100),
    include: { openedBy: { select: { name: true } }, closedBy: { select: { name: true } } },
  });
  return rows.map((s) => ({
    id: s.id,
    businessDate: s.businessDate,
    status: s.status,
    openedAt: s.openedAt.toISOString(),
    openedBy: s.openedBy.name,
    closedAt: s.closedAt?.toISOString() ?? null,
    closedBy: s.closedBy?.name ?? null,
    openingCash: Number(s.openingCash),
    expectedCash: s.expectedCash == null ? null : Number(s.expectedCash),
    countedCash: s.countedCash == null ? null : Number(s.countedCash),
    variance: s.cashVariance == null ? null : Number(s.cashVariance),
  }));
}

/**
 * Admin: daily closing for one business day (05:00 → 05:00) — every session of the
 * day, money moved while no session was open, and a check that the drawer ledger
 * agrees with the bills.
 */
export async function getDailyClosingAction(input: { date?: string }) {
  await requireRole(["ADMIN"]);
  const ymd = /^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "") ? input.date! : dubaiYmd();
  const key = dubaiDateKey(parseDubaiDateInput(ymd));

  const [shifts, outside, check] = await Promise.all([
    prisma.shift.findMany({ where: { businessDate: key }, orderBy: { openedAt: "asc" }, select: { id: true } }),
    prisma.shiftEntry.findMany({
      where: { businessDate: key, shiftId: null },
      orderBy: { createdAt: "asc" },
      select: { kind: true, method: true, amount: true, createdAt: true, reason: true, orderId: true, createdBy: { select: { name: true } } },
    }),
    // Ledger vs bills for this business day. Net sales (as Reports shows it) =
    //   today's bills as they stand now (sales ± edits − voids, whenever they happened)
    //   − refunds paid today.
    prisma.$queryRaw<Array<{ bills_fils: bigint | number; ledger_fils: bigint | number; refunds_fils: bigint | number; legacy: bigint | number }>>`
      WITH day_orders AS (
        SELECT o.id, o.status, o."grandTotal", o."shiftId"
        FROM "Order" o
        WHERE to_char(((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dubai') - interval '5 hours', 'YYYYMMDD') = ${key}
      )
      SELECT
        COALESCE((SELECT SUM(ROUND("grandTotal" * 100)) FROM day_orders WHERE status <> 'VOID'), 0)::bigint AS bills_fils,
        COALESCE((SELECT SUM(ROUND(e.amount * 100)) FROM "ShiftEntry" e
                  WHERE e.kind IN ('SALE', 'EDIT', 'VOID') AND e."orderId" IN (SELECT id FROM day_orders)), 0)::bigint AS ledger_fils,
        COALESCE((SELECT SUM(ROUND(e.amount * 100)) FROM "ShiftEntry" e
                  WHERE e.kind = 'REFUND' AND e."businessDate" = ${key}), 0)::bigint AS refunds_fils,
        (SELECT COUNT(*) FROM day_orders WHERE "shiftId" IS NULL)::bigint AS legacy
    `,
  ]);

  const sessions = (await Promise.all(shifts.map((s) => loadReport(prisma, s.id)))).filter(
    (r): r is ShiftReportData => !!r
  );
  const c = check[0];
  const billsFils = Number(c?.bills_fils ?? 0);
  const ledgerFils = Number(c?.ledger_fils ?? 0);
  const F = (v: Prisma.Decimal) => toFils(Number(v));
  const closed = sessions.filter((s) => s.status === "CLOSED");

  return {
    date: ymd,
    businessDate: key,
    sessions,
    outside: outside.map((e) => ({
      kind: e.kind,
      method: e.method,
      amount: Number(e.amount),
      at: e.createdAt.toISOString(),
      reason: e.reason,
      by: e.createdBy.name,
    })),
    outsideCash: outside.filter((e) => e.method === "CASH").reduce((s, e) => s + F(e.amount), 0) / 100,
    outsideCard: outside.filter((e) => e.method === "CARD").reduce((s, e) => s + F(e.amount), 0) / 100,
    totals: {
      openingCash: sessions.reduce((s, r) => s + toFils(r.openingCash), 0) / 100,
      expectedCash: closed.reduce((s, r) => s + toFils(r.cash.expected), 0) / 100,
      countedCash: closed.reduce((s, r) => s + toFils(r.countedCash ?? 0), 0) / 100,
      /** null until at least one session has been counted (closed). */
      variance: closed.some((r) => r.variance != null)
        ? closed.reduce((s, r) => s + toFils(r.variance ?? 0), 0) / 100
        : null,
      cardNet: sessions.reduce((s, r) => s + toFils(r.card.net), 0) / 100,
      openSessions: sessions.length - closed.length,
    },
    check: {
      /** Bills made before sessions existed have no ledger rows — check skipped. */
      applicable: Number(c?.legacy ?? 0) === 0,
      billsTotal: billsFils / 100,
      ledgerTotal: ledgerFils / 100,
      refundsToday: Number(c?.refunds_fils ?? 0) / 100,
      ok: billsFils === ledgerFils,
    },
  };
}
