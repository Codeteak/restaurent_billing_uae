import { NextResponse } from "next/server";

export const preferredRegion = "hnd1";
export const dynamic = "force-dynamic";

/** Public liveness + which Vercel region served it (compare with the Supabase pooler region). */
export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      service: "uae-pos",
      tz: process.env.APP_TZ || "Asia/Dubai",
      region: process.env.VERCEL_REGION ?? null,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
