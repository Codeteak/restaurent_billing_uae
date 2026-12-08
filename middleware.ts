import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { jwtVerify } from "jose";

const PUBLIC = ["/login"];
const ADMIN_ONLY = ["/products", "/reports", "/settings"];

function getSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return null;
  return new TextEncoder().encode(secret);
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    pathname.startsWith("/api/health") ||
    pathname.includes(".")
  ) {
    return NextResponse.next();
  }

  const token = req.cookies.get("pos_session")?.value;
  const secret = getSecret();

  let role: string | null = null;
  let authed = false;
  if (token && secret) {
    try {
      const { payload } = await jwtVerify(token, secret);
      role = String(payload.role || "");
      authed = true;
    } catch {
      authed = false;
    }
  }

  if (pathname === "/") {
    const url = req.nextUrl.clone();
    url.pathname = authed ? "/pos" : "/login";
    return NextResponse.redirect(url);
  }

  if (PUBLIC.includes(pathname)) {
    if (authed && pathname === "/login") {
      const url = req.nextUrl.clone();
      url.pathname = "/pos";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  if (!authed) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  if (ADMIN_ONLY.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    if (role !== "ADMIN") {
      const url = req.nextUrl.clone();
      url.pathname = "/pos";
      return NextResponse.redirect(url);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\..*).*)"],
};
