import type { PrismaClient } from "@prisma/client";
import { dubaiDateKey } from "@/lib/timezone";

/**
 * Bills need an open session of today's business day. Tests share one session opened
 * by the seeded local admin (a stale one from an earlier day is closed first).
 */
export async function ensureTestShift(prisma: PrismaClient): Promise<string> {
  const key = dubaiDateKey();
  const open = await prisma.shift.findFirst({ where: { status: "OPEN" } });
  if (open?.businessDate === key) return open.id;
  if (open) await prisma.shift.update({ where: { id: open.id }, data: { status: "CLOSED", closedAt: new Date() } });
  const owner = await prisma.user.findFirst({ where: { role: "ADMIN", isActive: true, email: { not: { endsWith: "@test.local" } } } });
  if (!owner) throw new Error("Seed an ADMIN user in the local DB first");
  const s = await prisma.shift.create({ data: { businessDate: key, openedById: owner.id, openingCash: 0 } });
  return s.id;
}

/** Remove ledger rows made by a test (its bills / its temporary users) before deleting them. */
export async function cleanupLedger(prisma: PrismaClient, opts: { orderIds?: string[]; userIds?: string[] }) {
  const orderIds = opts.orderIds ?? [];
  const userIds = opts.userIds ?? [];
  for (let i = 0; i < Math.max(orderIds.length, 1); i += 500) {
    const ids = orderIds.slice(i, i + 500);
    await prisma.shiftEntry.deleteMany({
      where: { OR: [...(ids.length ? [{ orderId: { in: ids } }] : []), ...(userIds.length ? [{ createdById: { in: userIds } }] : [])] },
    });
  }
  if (userIds.length) {
    const shifts = await prisma.shift.findMany({
      where: { OR: [{ openedById: { in: userIds } }, { closedById: { in: userIds } }] },
      select: { id: true },
    });
    const ids = shifts.map((s) => s.id);
    if (ids.length) {
      await prisma.shiftEntry.deleteMany({ where: { shiftId: { in: ids } } });
      await prisma.order.updateMany({ where: { shiftId: { in: ids } }, data: { shiftId: null } });
      await prisma.shift.deleteMany({ where: { id: { in: ids } } });
    }
  }
}
