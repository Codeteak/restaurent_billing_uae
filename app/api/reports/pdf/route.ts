import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { requireSession } from "@/lib/auth/session";
import { getDailyClosingAction, getShiftReportAction } from "@/app/actions/shifts";
import { loadFullReport } from "@/lib/reports/full-report";
import { closingReportFileName, renderClosingReportPdf } from "@/lib/reports/pdf";
import { dubaiDateKey, parseDubaiDateInput } from "@/lib/timezone";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * GET /api/reports/pdf?date=YYYY-MM-DD → daily closing PDF (admin)
 * GET /api/reports/pdf?session=<id>    → one session's closing PDF
 *   (admin: any session; cashier: a closed session they opened or closed)
 * Read-only: builds the report from the database, writes nothing.
 */
export async function GET(req: NextRequest) {
  let user;
  try {
    user = await requireSession();
  } catch {
    return fail(401, "Log in again to download the report");
  }
  const sp = req.nextUrl.searchParams;
  const date = sp.get("date");
  const sessionId = sp.get("session");

  try {
    let report;
    if (sessionId) {
      const res = await getShiftReportAction(sessionId);
      if (!res.ok) return fail(403, res.error);
      if (!res.report) return fail(404, "Session not found");
      if (res.report.blind) return fail(403, "The report can be downloaded after the session is closed");
      report = await loadFullReport(prisma, { kind: "SESSION", shiftId: sessionId }, { generatedBy: user.name, sessions: [res.report] });
    } else if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      if (user.role !== "ADMIN") return fail(403, "Only the admin can download the daily report");
      const closing = await getDailyClosingAction({ date });
      const key = dubaiDateKey(parseDubaiDateInput(date));
      report = await loadFullReport(prisma, { kind: "DAY", businessDate: key }, { generatedBy: user.name, sessions: closing.sessions });
    } else {
      return fail(400, "Choose a business day or a session");
    }
    if (!report) return fail(404, "Nothing to report");

    const pdf = await renderClosingReportPdf(report);
    const name = closingReportFileName(report);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${sp.get("view") ? "inline" : "attachment"}; filename="${name}"`,
        "Content-Length": String(pdf.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (message === "UNAUTHORIZED") return fail(401, "Log in again to download the report");
    if (message === "FORBIDDEN") return fail(403, "Not allowed for this user");
    console.error("closing pdf failed", e);
    return fail(500, "Report could not be made - try again");
  }
}
