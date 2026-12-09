import type { NextRequest } from "next/server";
import { getProductAnalyticsAction, type ReportPreset } from "@/app/actions/reports";
import { jsonRead, timed } from "@/lib/api/route-utils";

export const preferredRegion = "bom1";
export const dynamic = "force-dynamic";

/** GET /api/reports/products?preset=&from=&to= — lazy product analytics (single GROUP BY). */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  return jsonRead((timings) =>
    timed(timings, "db", () =>
      getProductAnalyticsAction({
        preset: (sp.get("preset") || "today") as ReportPreset,
        from: sp.get("from") || undefined,
        to: sp.get("to") || undefined,
      })
    )
  );
}
