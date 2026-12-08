import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { updateSession } from "@/utils/supabase/middleware";

const PUBLIC = ["/login"];
const ADMIN_ONLY = ["/products", "/reports", "/settings"];

function getSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return null;
  return new TextEncoder().encode(secret);
}

/** Keep Set-Cookie from Supabase refresh when we redirect. */
function redirectWithCookies(from: NextResponse, url: URL) {
  const redirect = NextResponse.redirect(url);
  from.cookies.getAll().forEach((c) => redirect.cookies.set(c));
  return redirect;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Always refresh Supabase SSR cookies when configured
  const supabaseResponse = await updateSession(req);

  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    pathname.startsWith("/api/health") ||
    pathname.includes(".")
  ) {
    return supabaseResponse;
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
    return redirectWithCookies(supabaseResponse, url);
  }

  if (PUBLIC.includes(pathname)) {
    if (authed && pathname === "/login") {
      const url = req.nextUrl.clone();
      url.pathname = "/pos";
      return redirectWithCookies(supabaseResponse, url);
    }
    return supabaseResponse;
  }

  if (!authed) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return redirectWithCookies(supabaseResponse, url);
  }

  if (ADMIN_ONLY.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    if (role !== "ADMIN") {
      const url = req.nextUrl.clone();
      url.pathname = "/pos";
      return redirectWithCookies(supabaseResponse, url);
    }
  }

  return supabaseResponse;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\..*).*)"],
};
