import type { NextRequest } from "next/server";
import { syncProductsAction } from "@/app/actions/products";
import { jsonRead, timed } from "@/lib/api/route-utils";

export const preferredRegion = "bom1";
export const dynamic = "force-dynamic";

/** GET /api/products?since=ISO&cursor=id — chunked delta sync for the local catalog. */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  return jsonRead((timings) =>
    timed(timings, "db", () =>
      syncProductsAction({
        sinceIso: sp.get("since") || null,
        cursor: sp.get("cursor") || null,
      })
    )
  );
}
