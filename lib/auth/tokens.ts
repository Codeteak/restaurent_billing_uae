import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import type { Role, SessionUser } from "@/lib/types";

export const ACCESS_COOKIE = "pos_access";
export const REFRESH_COOKIE = "pos_refresh";
/** Legacy single-session cookie — cleared on new logins */
export const LEGACY_SESSION_COOKIE = "pos_session";

export const ACCESS_MAX_AGE = 60 * 15; // 15 minutes
export const REFRESH_MAX_AGE = 60 * 60 * 24 * 7; // 7 days

export type TokenKind = "access" | "refresh";

function secretKey() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET must be set (min 16 chars)");
  }
  return new TextEncoder().encode(secret);
}

export function cookieSecure() {
  return process.env.NODE_ENV === "production";
}

export function baseCookieOptions(maxAge: number) {
  return {
    httpOnly: true as const,
    secure: cookieSecure(),
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

export async function signAccessToken(user: SessionUser): Promise<string> {
  return new SignJWT({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    typ: "access" satisfies TokenKind,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_MAX_AGE}s`)
    .sign(secretKey());
}

export async function signRefreshToken(user: SessionUser): Promise<string> {
  return new SignJWT({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    typ: "refresh" satisfies TokenKind,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${REFRESH_MAX_AGE}s`)
    .sign(secretKey());
}

export function userFromPayload(payload: JWTPayload): SessionUser | null {
  if (!payload.id || !payload.email || !payload.role || !payload.name) return null;
  const role = String(payload.role);
  if (role !== "ADMIN" && role !== "CASHIER") return null;
  return {
    id: String(payload.id),
    name: String(payload.name),
    email: String(payload.email),
    role: role as Role,
  };
}

export async function verifyAccessToken(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey());
    if (payload.typ && payload.typ !== "access") return null;
    return userFromPayload(payload);
  } catch {
    return null;
  }
}

export async function verifyRefreshToken(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey());
    if (payload.typ !== "refresh") return null;
    return userFromPayload(payload);
  } catch {
    return null;
  }
}

/** Edge-safe: verify access, else refresh payload (without rotating). */
export async function resolveAuthFromTokens(input: {
  access?: string;
  refresh?: string;
  legacy?: string;
}): Promise<{ user: SessionUser; needsRefresh: boolean } | null> {
  if (input.access) {
    const user = await verifyAccessToken(input.access);
    if (user) return { user, needsRefresh: false };
  }

  // Legacy cookie treated as access-shaped JWT without typ
  if (input.legacy) {
    try {
      const { payload } = await jwtVerify(input.legacy, secretKey());
      const user = userFromPayload(payload);
      if (user) return { user, needsRefresh: true }; // migrate to access+refresh
    } catch {
      /* ignore */
    }
  }

  if (input.refresh) {
    const user = await verifyRefreshToken(input.refresh);
    if (user) return { user, needsRefresh: true };
  }

  return null;
}
