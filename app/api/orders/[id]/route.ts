import type { NextRequest } from "next/server";
import { getOrderAction } from "@/app/actions/orders";
import { jsonRead, timed } from "@/lib/api/route-utils";

export const preferredRegion = "hnd1";
export const dynamic = "force-dynamic";

/** GET /api/orders/:id — order + line items + returned qty (one parallel round trip). */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return jsonRead((timings) => timed(timings, "db", () => getOrderAction(id)), {
    notFound: "Order not found",
  });
}
