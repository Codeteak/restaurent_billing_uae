"use server";

import { headers } from "next/headers";
import { prisma } from "@/lib/db/prisma";
import { verifyPassword, verifyPin } from "@/lib/auth/password";
import { createSession, destroySession, getSession, requireRole } from "@/lib/auth/session";
import { rateLimit } from "@/lib/auth/rate-limit";
import { loginSchema, pinSwitchSchema } from "@/lib/validation";
import { sanitizeText } from "@/lib/sanitize";
import { clientInfo } from "@/lib/audit/device";
import type { SessionUser } from "@/lib/types";

type CashierRow = { id: string; name: string; email: string; role: SessionUser["role"]; pinHash: string | null };

/**
 * All cashiers whose PIN matches. More than one match means a shared PIN, which
 * would log in the wrong person — refuse it instead of picking the first.
 */
async function cashiersMatchingPin(pin: string): Promise<CashierRow[]> {
  const cashiers = await prisma.user.findMany({
    where: { role: "CASHIER", isActive: true, pinHash: { not: null } },
    select: { id: true, name: true, email: true, role: true, pinHash: true },
  });
  const checks = await Promise.all(
    cashiers.map(async (c) => (c.pinHash && (await verifyPin(pin, c.pinHash)) ? c : null))
  );
  return checks.filter((c): c is CashierRow => c !== null);
}

const SHARED_PIN_ERROR = "This PIN is shared by more than one cashier — ask the admin to change it";

/** IP + device ("Chrome on Windows") for the activity log. */
async function requestInfo() {
  return clientInfo(await headers());
}

/**
 * Wrong PIN / password → one log row (never the PIN or password itself).
 * Best effort: a logging failure must not change the login answer.
 */
async function logFailedLogin(data: {
  method: "password" | "pin" | "switch";
  actorId?: string | null;
  email?: string;
  note?: string;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: data.actorId ?? null,
        action: "LOGIN_FAILED",
        entityType: "User",
        entityId: data.actorId ?? null,
        reason: data.note ?? null,
        afterJson: {
          method: data.method,
          ...(data.email ? { email: sanitizeText(data.email, 120) } : {}),
          ...(await requestInfo()),
        },
      },
    });
  } catch (e) {
    console.error("[auth] could not log failed login", e);
  }
}

async function clientIpKey(prefix: string): Promise<string> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || h.get("x-real-ip") || "unknown";
  return `${prefix}:${ip}`;
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  return getSession();
}

/** Shop / Admin login (email + password). */
export async function shopLoginAction(input: { email: string; password: string }) {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "Invalid credentials format" };

  const emailKey = parsed.data.email.toLowerCase();
  const rl = rateLimit(`login:shop:${emailKey}`, 10, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Too many attempts. Try again later." };
  const rlIp = rateLimit(await clientIpKey("login:shop-ip"), 30, 60_000);
  if (!rlIp.ok) return { ok: false as const, error: "Too many attempts. Try again later." };

  const user = await prisma.user.findUnique({
    where: { email: parsed.data.email.toLowerCase() },
  });
  if (!user || !user.isActive || user.role !== "ADMIN" || !user.passwordHash) {
    await logFailedLogin({ method: "password", email: emailKey });
    return { ok: false as const, error: "Invalid shop email or password" };
  }
  const valid = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!valid) {
    await logFailedLogin({ method: "password", email: emailKey, actorId: user.id });
    return { ok: false as const, error: "Invalid shop email or password" };
  }

  const sessionUser: SessionUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };
  await createSession(sessionUser);
  await prisma.auditLog.create({
    data: {
      actorId: user.id,
      action: "LOGIN",
      entityType: "User",
      entityId: user.id,
      reason: "shop_login",
      afterJson: await requestInfo(),
    },
  });
  return { ok: true as const, user: sessionUser };
}

/** @deprecated Use shopLoginAction — kept for older imports */
export async function loginAction(input: { email: string; password: string }) {
  return shopLoginAction(input);
}

/** Cashier login from the login page (PIN only — no prior session required). */
export async function cashierLoginAction(input: { pin: string }) {
  const parsed = pinSwitchSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "PIN must be 4–6 digits" };

  const rl = rateLimit(await clientIpKey("login:cashier-pin"), 15, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Too many PIN attempts" };

  const matches = await cashiersMatchingPin(parsed.data.pin);
  if (matches.length > 1) {
    await logFailedLogin({ method: "pin", note: "PIN shared by more than one cashier" });
    return { ok: false as const, error: SHARED_PIN_ERROR };
  }

  const c = matches[0];
  if (c) {
    const sessionUser: SessionUser = {
      id: c.id,
      name: c.name,
      email: c.email,
      role: c.role,
    };
    await createSession(sessionUser);
    await prisma.auditLog.create({
      data: {
        actorId: c.id,
        action: "LOGIN",
        entityType: "User",
        entityId: c.id,
        reason: "cashier_pin_login",
        afterJson: await requestInfo(),
      },
    });
    return { ok: true as const, user: sessionUser };
  }
  await logFailedLogin({ method: "pin" });
  return { ok: false as const, error: "Invalid cashier PIN" };
}

export async function logoutAction() {
  const session = await getSession();
  if (session) {
    await prisma.auditLog.create({
      data: {
        actorId: session.id,
        action: "LOGOUT",
        entityType: "User",
        entityId: session.id,
        afterJson: await requestInfo(),
      },
    });
  }
  await destroySession();
  return { ok: true as const };
}

/** In-app cashier switch (requires an existing session). */
export async function switchCashierAction(input: { pin: string }) {
  const session = await requireRole(["ADMIN", "CASHIER"]);
  const parsed = pinSwitchSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "PIN must be 4–6 digits" };

  const rl = rateLimit(`pin-switch:${session.id}`, 15, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Too many PIN attempts" };
  const rlIp = rateLimit(await clientIpKey("pin-switch-ip"), 30, 60_000);
  if (!rlIp.ok) return { ok: false as const, error: "Too many PIN attempts" };

  const matches = await cashiersMatchingPin(parsed.data.pin);
  if (matches.length > 1) {
    await logFailedLogin({ method: "switch", actorId: session.id, note: "PIN shared by more than one cashier" });
    return { ok: false as const, error: SHARED_PIN_ERROR };
  }

  const c = matches[0];
  if (c) {
    const sessionUser: SessionUser = {
      id: c.id,
      name: c.name,
      email: c.email,
      role: c.role,
    };
    await createSession(sessionUser);
    await prisma.auditLog.create({
      data: {
        actorId: c.id,
        action: "USER_SWITCH",
        entityType: "User",
        entityId: c.id,
        reason: "PIN switch",
        afterJson: { ...(await requestInfo()), from: session.name },
      },
    });
    return { ok: true as const, user: sessionUser };
  }
  await logFailedLogin({ method: "switch", actorId: session.id });
  return { ok: false as const, error: "Invalid PIN" };
}

export async function listCashiersAction() {
  await requireRole(["ADMIN", "CASHIER"]);
  const cashiers = await prisma.user.findMany({
    where: { role: "CASHIER", isActive: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  return cashiers;
}

export async function switchToAdminAction(input: { email: string; password: string }) {
  const parsed = loginSchema.safeParse({
    email: sanitizeText(input.email, 120),
    password: input.password,
  });
  if (!parsed.success) return { ok: false as const, error: "Invalid credentials" };
  return shopLoginAction(parsed.data);
}
