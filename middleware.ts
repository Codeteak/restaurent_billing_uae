import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { updateSession } from "@/utils/supabase/middleware";
import {
  ACCESS_COOKIE,
  ACCESS_MAX_AGE,
  LEGACY_SESSION_COOKIE,
  REFRESH_COOKIE,
  REFRESH_MAX_AGE,
  baseCookieOptions,
  resolveAuthFromTokens,
  signAccessToken,
  signRefreshToken,
} from "@/lib/auth/tokens";

const PUBLIC = ["/login"];
const ADMIN_ONLY = ["/products", "/reports", "/settings", "/activity", "/api/reports", "/api/activity"];

function applyCookies(target: NextResponse, from: NextResponse) {
  from.cookies.getAll().forEach((c) => target.cookies.set(c));
  return target;
}

function redirectWithCookies(from: NextResponse, url: URL) {
  return applyCookies(NextResponse.redirect(url), from);
}

async function attachRotatedSession(
  response: NextResponse,
  user: { id: string; name: string; email: string; role: string }
) {
  const sessionUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role as "ADMIN" | "CASHIER",
  };
  const [access, refresh] = await Promise.all([
    signAccessToken(sessionUser),
    signRefreshToken(sessionUser),
  ]);
  response.cookies.set(ACCESS_COOKIE, access, baseCookieOptions(ACCESS_MAX_AGE));
  response.cookies.set(REFRESH_COOKIE, refresh, baseCookieOptions(REFRESH_MAX_AGE));
  response.cookies.set(LEGACY_SESSION_COOKIE, "", baseCookieOptions(0));
  return response;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Keep Supabase SSR cookies fresh when configured
  let response = await updateSession(req);

  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    pathname === "/api/health" ||
    pathname.includes(".")
  ) {
    return response;
  }

  const resolved = await resolveAuthFromTokens({
    access: req.cookies.get(ACCESS_COOKIE)?.value,
    refresh: req.cookies.get(REFRESH_COOKIE)?.value,
    legacy: req.cookies.get(LEGACY_SESSION_COOKIE)?.value,
  });

  let role: string | null = null;
  let authed = false;

  if (resolved) {
    authed = true;
    role = resolved.user.role;
    if (resolved.needsRefresh) {
      response = await attachRotatedSession(response, resolved.user);
    }
  }

  if (pathname === "/") {
    const url = req.nextUrl.clone();
    url.pathname = authed ? "/pos" : "/login";
    return redirectWithCookies(response, url);
  }

  if (PUBLIC.includes(pathname)) {
    if (authed && pathname === "/login") {
      const url = req.nextUrl.clone();
      url.pathname = "/pos";
      return redirectWithCookies(response, url);
    }
    return response;
  }

  if (!authed) {
    // fetch() callers need a status, not an HTML redirect to /login
    if (pathname.startsWith("/api/")) {
      return applyCookies(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        response
      );
    }
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return redirectWithCookies(response, url);
  }

  if (ADMIN_ONLY.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    if (role !== "ADMIN") {
      if (pathname.startsWith("/api/")) {
        return applyCookies(NextResponse.json({ error: "Forbidden" }, { status: 403 }), response);
      }
      const url = req.nextUrl.clone();
      url.pathname = "/pos";
      return redirectWithCookies(response, url);
    }
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\..*).*)"],
};
