import { cache } from "react";
import { cookies } from "next/headers";
import type { Role, SessionUser } from "@/lib/types";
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
  verifyAccessToken,
  verifyRefreshToken,
} from "@/lib/auth/tokens";

export async function createSession(user: SessionUser): Promise<void> {
  const [access, refresh] = await Promise.all([
    signAccessToken(user),
    signRefreshToken(user),
  ]);

  const jar = await cookies();
  jar.set(ACCESS_COOKIE, access, baseCookieOptions(ACCESS_MAX_AGE));
  jar.set(REFRESH_COOKIE, refresh, baseCookieOptions(REFRESH_MAX_AGE));
  // Clear legacy cookie if present
  jar.set(LEGACY_SESSION_COOKIE, "", baseCookieOptions(0));
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const clear = baseCookieOptions(0);
  jar.set(ACCESS_COOKIE, "", clear);
  jar.set(REFRESH_COOKIE, "", clear);
  jar.set(LEGACY_SESSION_COOKIE, "", clear);
}

/**
 * Read session. Prefer short-lived access token.
 * If only refresh (or legacy) is valid, rotate cookies when allowed.
 * React cache() dedupes multiple requireSession() calls in one request.
 */
export const getSession = cache(async (): Promise<SessionUser | null> => {
  const jar = await cookies();
  const access = jar.get(ACCESS_COOKIE)?.value;
  const refresh = jar.get(REFRESH_COOKIE)?.value;
  const legacy = jar.get(LEGACY_SESSION_COOKIE)?.value;

  const resolved = await resolveAuthFromTokens({ access, refresh, legacy });
  if (!resolved) return null;

  if (resolved.needsRefresh) {
    try {
      await createSession(resolved.user);
    } catch {
      // Cookie mutation may fail in some RSC contexts — middleware will refresh next request.
    }
  }

  return resolved.user;
});

export const requireSession = cache(async (): Promise<SessionUser> => {
  const session = await getSession();
  if (!session) throw new Error("UNAUTHORIZED");
  return session;
});

export async function requireRole(roles: Role[]): Promise<SessionUser> {
  const session = await requireSession();
  if (!roles.includes(session.role)) throw new Error("FORBIDDEN");
  return session;
}

/** Helpers for server actions that need to inspect tokens without rotating. */
export async function peekAccessUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const access = jar.get(ACCESS_COOKIE)?.value;
  if (!access) return null;
  return verifyAccessToken(access);
}

export async function peekRefreshUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const refresh = jar.get(REFRESH_COOKIE)?.value;
  if (!refresh) return null;
  return verifyRefreshToken(refresh);
}

export {
  ACCESS_COOKIE as SESSION_COOKIE_NAME,
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  LEGACY_SESSION_COOKIE,
  ACCESS_MAX_AGE,
  REFRESH_MAX_AGE,
};
