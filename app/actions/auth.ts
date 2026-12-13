"use server";

import { headers } from "next/headers";
import { prisma } from "@/lib/db/prisma";
import { verifyPassword, verifyPin } from "@/lib/auth/password";
import { createSession, destroySession, getSession, requireRole } from "@/lib/auth/session";
import { rateLimit } from "@/lib/auth/rate-limit";
import { loginSchema, pinSwitchSchema } from "@/lib/validation";
import { sanitizeText } from "@/lib/sanitize";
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
    return { ok: false as const, error: "Invalid shop email or password" };
  }
  const valid = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!valid) return { ok: false as const, error: "Invalid shop email or password" };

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
  if (matches.length > 1) return { ok: false as const, error: SHARED_PIN_ERROR };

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
      },
    });
    return { ok: true as const, user: sessionUser };
  }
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
  if (matches.length > 1) return { ok: false as const, error: SHARED_PIN_ERROR };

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
      },
    });
    return { ok: true as const, user: sessionUser };
  }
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
