import type { NextRequest } from "next/server";
import { listOrdersAction } from "@/app/actions/orders";
import { jsonRead, timed } from "@/lib/api/route-utils";

export const preferredRegion = "bom1";
export const dynamic = "force-dynamic";

/** GET /api/orders?from=YYYY-MM-DD&to=YYYY-MM-DD&q=&cursor=&limit= */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const limit = Number(sp.get("limit"));
  return jsonRead((timings) =>
    timed(timings, "db", () =>
      listOrdersAction({
        from: sp.get("from") || undefined,
        to: sp.get("to") || undefined,
        q: sp.get("q") || undefined,
        cursor: sp.get("cursor") || null,
        limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
      })
    )
  );
}
