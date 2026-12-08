import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({ ok: true, service: "uae-pos", tz: process.env.APP_TZ || "Asia/Dubai" });
}
