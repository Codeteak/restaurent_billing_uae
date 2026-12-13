import type { NextRequest } from "next/server";
import { listModifiersAction } from "@/app/actions/modifiers";
import { jsonRead, timed } from "@/lib/api/route-utils";

export const preferredRegion = "hnd1";
export const dynamic = "force-dynamic";

/** GET /api/modifiers[?all=1] — add-ons for the POS picker (all=1: admin, incl. inactive). */
export async function GET(req: NextRequest) {
  const all = req.nextUrl.searchParams.get("all") === "1";
  return jsonRead((timings) =>
    timed(timings, "db", async () => ({
      modifiers: await listModifiersAction({ includeInactive: all }),
    }))
  );
}
