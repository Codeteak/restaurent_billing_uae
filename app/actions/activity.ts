"use server";

import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { dubaiYmd, endOfDubaiDay, parseDubaiDateInput, startOfDubaiDay } from "@/lib/timezone";
import {
  ACTIVITY_FILTERS,
  describeAuditRow,
  type ActivityEntry,
  type ActivityFilter,
} from "@/lib/audit/describe";

const PAGE = 50;
const MAX_RANGE_DAYS = 62;

/**
 * Admin activity log: logins, bill changes, cancellations (void) and returns,
 * as plain-English entries in shop time. Newest first, 50 per page.
 */
export async function listActivityAction(opts: {
  from?: string;
  to?: string;
  type?: string;
  userId?: string | null;
  cursor?: string | null;
}): Promise<{
  entries: ActivityEntry[];
  nextCursor: string | null;
  users: Array<{ id: string; name: string; role: string }>;
}> {
  await requireRole(["ADMIN"]);

  const fromYmd = /^\d{4}-\d{2}-\d{2}$/.test(opts.from ?? "") ? opts.from! : dubaiYmd();
  const toYmd = /^\d{4}-\d{2}-\d{2}$/.test(opts.to ?? "") ? opts.to! : fromYmd;
  const start = startOfDubaiDay(parseDubaiDateInput(fromYmd));
  const end = endOfDubaiDay(parseDubaiDateInput(toYmd));
  if (end < start) throw new Error("Invalid range: end date is before start date");
  if (end.getTime() - start.getTime() > MAX_RANGE_DAYS * 86_400_000) {
    throw new Error(`Invalid range: pick at most ${MAX_RANGE_DAYS} days`);
  }
  const type = (opts.type && opts.type in ACTIVITY_FILTERS ? opts.type : "all") as ActivityFilter;

  const [rows, users] = await Promise.all([
    prisma.auditLog.findMany({
      where: {
        action: { in: [...ACTIVITY_FILTERS[type]] },
        createdAt: { gte: start, lte: end },
        // Real bill actions always point at a bill; maintenance notes do not
        NOT: { action: { in: ["ORDER_EDIT", "ORDER_VOID", "ORDER_RETURN", "ORDER_DISCOUNT"] }, entityId: null },
        ...(opts.userId ? { actorId: opts.userId } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PAGE + 1,
      ...(opts.cursor ? { skip: 1, cursor: { id: opts.cursor } } : {}),
      select: {
        id: true,
        action: true,
        createdAt: true,
        reason: true,
        entityType: true,
        entityId: true,
        beforeJson: true,
        afterJson: true,
        actor: { select: { name: true, role: true } },
      },
    }),
    prisma.user.findMany({
      select: { id: true, name: true, role: true },
      orderBy: [{ role: "asc" }, { name: "asc" }],
    }),
  ]);

  const hasMore = rows.length > PAGE;
  const page = hasMore ? rows.slice(0, PAGE) : rows;

  // Older log rows only stored the order id — look the bill number up once
  const needNumbers = page
    .filter((r) => r.entityType === "Order" && r.entityId)
    .filter((r) => {
      const a = (r.afterJson ?? {}) as Record<string, unknown>;
      const b = (r.beforeJson ?? {}) as Record<string, unknown>;
      return !a.orderNumber && !b.orderNumber;
    })
    .map((r) => r.entityId!);
  const numbers = needNumbers.length
    ? new Map(
        (
          await prisma.order.findMany({
            where: { id: { in: [...new Set(needNumbers)] } },
            select: { id: true, orderNumber: true },
          })
        ).map((o) => [o.id, o.orderNumber])
      )
    : new Map<string, string>();

  return {
    entries: page.map((r) =>
      describeAuditRow({
        id: r.id,
        action: r.action,
        createdAt: r.createdAt,
        reason: r.reason,
        beforeJson: r.beforeJson,
        afterJson: r.afterJson,
        actorName: r.actor?.name ?? null,
        actorRole: r.actor?.role ?? null,
        fallbackOrderNumber: r.entityId ? numbers.get(r.entityId) ?? null : null,
      })
    ),
    nextCursor: hasMore ? page[page.length - 1]!.id : null,
    users,
  };
}
