import { describe, expect, it } from "vitest";
import {
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  resolveAuthFromTokens,
} from "./tokens";

const user = {
  id: "u1",
  name: "Shop Owner",
  email: "admin@yaadro.ae",
  role: "ADMIN" as const,
};

describe("access + refresh tokens", () => {
  it("signs and verifies access token", async () => {
    process.env.SESSION_SECRET = "test-session-secret-16+";
    const token = await signAccessToken(user);
    const parsed = await verifyAccessToken(token);
    expect(parsed).toEqual(user);
  });

  it("rejects access token used as refresh", async () => {
    process.env.SESSION_SECRET = "test-session-secret-16+";
    const token = await signAccessToken(user);
    expect(await verifyRefreshToken(token)).toBeNull();
  });

  it("refresh resolves needsRefresh when access missing", async () => {
    process.env.SESSION_SECRET = "test-session-secret-16+";
    const refresh = await signRefreshToken(user);
    const resolved = await resolveAuthFromTokens({ refresh });
    expect(resolved?.needsRefresh).toBe(true);
    expect(resolved?.user.email).toBe(user.email);
  });

  it("rejects forged non-role payloads via userFromPayload whitelist", async () => {
    process.env.SESSION_SECRET = "test-session-secret-16+";
    const { SignJWT } = await import("jose");
    const secret = new TextEncoder().encode(process.env.SESSION_SECRET);
    const bad = await new SignJWT({
      id: "x",
      name: "Hack",
      email: "x@y.z",
      role: "SUPERADMIN",
      typ: "access",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("15m")
      .sign(secret);
    expect(await verifyAccessToken(bad)).toBeNull();
  });
});
