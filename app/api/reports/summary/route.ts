import type { NextRequest } from "next/server";
import { getSalesSummaryAction, type ReportPreset } from "@/app/actions/reports";
import { jsonRead, timed } from "@/lib/api/route-utils";

export const preferredRegion = "hnd1";
export const dynamic = "force-dynamic";

/** GET /api/reports/summary?preset=today|yesterday|last7|month|custom&from=&to= */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  return jsonRead((timings) =>
    timed(timings, "db", () =>
      getSalesSummaryAction({
        preset: (sp.get("preset") || "today") as ReportPreset,
        from: sp.get("from") || undefined,
        to: sp.get("to") || undefined,
      })
    )
  );
}
