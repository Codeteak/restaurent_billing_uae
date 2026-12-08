import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";

export const dynamic = "force-dynamic";

export async function GET() {
  const databaseUrl = process.env.DATABASE_URL || "";
  const host =
    databaseUrl.match(/@([^/:?]+)/)?.[1] ||
    (databaseUrl ? "(unparseable)" : "(missing DATABASE_URL)");

  try {
    await prisma.$queryRaw`SELECT 1 as ok`;
    const settings = await prisma.shopSettings.findUnique({ where: { id: "default" } });
    const users = await prisma.user.count();
    return NextResponse.json({
      ok: true,
      host,
      shop: settings?.shopName ?? null,
      users,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return NextResponse.json(
      {
        ok: false,
        host,
        error: message.slice(0, 300),
      },
      { status: 500 }
    );
  }
}
