"use server";

import { prisma } from "@/lib/db/prisma";
import { verifyPassword, verifyPin } from "@/lib/auth/password";
import { createSession, destroySession, getSession, requireRole } from "@/lib/auth/session";
import { rateLimit } from "@/lib/auth/rate-limit";
import { loginSchema, pinSwitchSchema } from "@/lib/validation";
import { sanitizeText } from "@/lib/sanitize";
import type { SessionUser } from "@/lib/types";

export async function getCurrentUser(): Promise<SessionUser | null> {
  return getSession();
}

export async function loginAction(input: { email: string; password: string }) {
  const rl = rateLimit(`login:${input.email}`, 10, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Too many attempts. Try again later." };

  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "Invalid credentials format" };

  const user = await prisma.user.findUnique({ where: { email: parsed.data.email.toLowerCase() } });
  if (!user || !user.isActive || !user.passwordHash) {
    return { ok: false as const, error: "Invalid email or password" };
  }
  const valid = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!valid) return { ok: false as const, error: "Invalid email or password" };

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
    },
  });
  return { ok: true as const, user: sessionUser };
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

export async function switchCashierAction(input: { pin: string }) {
  const rl = rateLimit("pin-switch", 30, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Too many PIN attempts" };

  await requireRole(["ADMIN", "CASHIER"]);
  const parsed = pinSwitchSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "PIN must be 4–6 digits" };

  const cashiers = await prisma.user.findMany({
    where: { role: "CASHIER", isActive: true, pinHash: { not: null } },
  });

  for (const c of cashiers) {
    if (!c.pinHash) continue;
    if (await verifyPin(parsed.data.pin, c.pinHash)) {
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
  return loginAction(parsed.data);
}
