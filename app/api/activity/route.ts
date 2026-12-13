import type { NextRequest } from "next/server";
import { listActivityAction } from "@/app/actions/activity";
import { jsonRead, timed } from "@/lib/api/route-utils";

export const preferredRegion = "hnd1";
export const dynamic = "force-dynamic";

/** GET /api/activity?from=YYYY-MM-DD&to=YYYY-MM-DD&type=all|logins|edits|voids|returns&userId=&cursor= (admin) */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  return jsonRead((timings) =>
    timed(timings, "db", () =>
      listActivityAction({
        from: sp.get("from") || undefined,
        to: sp.get("to") || undefined,
        type: sp.get("type") || undefined,
        userId: sp.get("userId") || null,
        cursor: sp.get("cursor") || null,
      })
    )
  );
}
