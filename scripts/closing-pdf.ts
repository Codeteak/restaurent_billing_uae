// Read-only: makes closing PDFs from the database in DATABASE_URL (writes only local files).
// Usage: npx tsx scripts/closing-pdf.ts <outDir> <YYYYMMDD | s:sessionId | r:YYYYMMDD:YYYYMMDD>...
import { writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { buildShiftReport, type ShiftReportData } from "@/lib/shift/ledger";
import { loadFullReport } from "@/lib/reports/full-report";
import { renderClosingReportPdf, closingReportFileName } from "@/lib/reports/pdf";

const db = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL! } } });
async function rep(id: string): Promise<ShiftReportData> {
  const sh = await db.shift.findUniqueOrThrow({ where: { id }, include: { openedBy: true, closedBy: true } });
  if (sh.status === "CLOSED" && sh.closingReport) return sh.closingReport as unknown as ShiftReportData;
  const entries = await db.shiftEntry.findMany({ where: { shiftId: id }, orderBy: { createdAt: "asc" }, include: { createdBy: true } });
  const orders = await db.order.findMany({ where: { shiftId: id } });
  return buildShiftReport({
    shift: { ...sh, openedBy: sh.openedBy.name, closedBy: sh.closedBy?.name ?? null },
    entries: entries.map((e) => ({ ...e, by: e.createdBy.name })),
    orders,
  });
}
(async () => {
  const out = process.argv[2];
  for (const arg of process.argv.slice(3)) {
    let r;
    if (arg.startsWith("r:")) {
      const [, from, to] = arg.split(":");
      const shifts = await db.shift.findMany({ where: { businessDate: { gte: from, lte: to } }, orderBy: { openedAt: "asc" } });
      r = await loadFullReport(db, { kind: "RANGE", from, to }, { generatedBy: "Check", sessions: await Promise.all(shifts.map((s) => rep(s.id))) });
    } else if (arg.startsWith("s:")) {
      const id = arg.slice(2);
      r = await loadFullReport(db, { kind: "SESSION", shiftId: id }, { generatedBy: "Check", sessions: [await rep(id)] });
    } else {
      const shifts = await db.shift.findMany({ where: { businessDate: arg }, orderBy: { openedAt: "asc" } });
      r = await loadFullReport(db, { kind: "DAY", businessDate: arg }, { generatedBy: "Check", sessions: await Promise.all(shifts.map((s) => rep(s.id))) });
    }
    if (!r) continue;
    const buf = await renderClosingReportPdf(r);
    const name = closingReportFileName(r);
    writeFileSync(`${out}/${name}`, buf);
    writeFileSync(`${out}/${name}.json`, JSON.stringify(r, null, 1));
    console.log(name, buf.length, JSON.stringify(r.sales), JSON.stringify(r.payments));
  }
  await db.$disconnect();
})();
