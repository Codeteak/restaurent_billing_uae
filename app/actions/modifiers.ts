"use server";

import { prisma } from "@/lib/db/prisma";
import { requireRole, requireSession } from "@/lib/auth/session";
import { modifierInputSchema } from "@/lib/validation";
import { sanitizeText } from "@/lib/sanitize";
import { decimalToNumber } from "@/lib/money";
import { rateLimit } from "@/lib/auth/rate-limit";
import type { PosModifier } from "@/lib/types";
import type { Prisma } from "@prisma/client";

type ModifierRow = {
  id: string;
  code: string;
  name: string;
  nameAlt: string | null;
  groupName: string;
  price: Prisma.Decimal;
  categories: string[];
  productSkus: string[];
  required: boolean;
  maxQty: number;
  exclusive: boolean;
  requiresCode: string | null;
  sortOrder: number;
  isActive: boolean;
};

function mapModifier(m: ModifierRow): PosModifier {
  return {
    id: m.id,
    code: m.code,
    name: m.name,
    nameAlt: m.nameAlt,
    groupName: m.groupName,
    price: decimalToNumber(m.price),
    categories: m.categories ?? [],
    productSkus: m.productSkus ?? [],
    required: m.required,
    maxQty: m.maxQty,
    exclusive: m.exclusive,
    requiresCode: m.requiresCode,
    sortOrder: m.sortOrder,
    isActive: m.isActive,
  };
}

/** POS picker list (active only) or admin list (all). */
export async function listModifiersAction(opts?: { includeInactive?: boolean }): Promise<PosModifier[]> {
  if (opts?.includeInactive) await requireRole(["ADMIN"]);
  else await requireSession();
  const rows = await prisma.modifier.findMany({
    where: opts?.includeInactive ? undefined : { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  return rows.map(mapModifier);
}

export async function upsertModifierAction(input: unknown) {
  const user = await requireRole(["ADMIN"]);
  const rl = rateLimit(`modifier:${user.id}`, 60, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  const parsed = modifierInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid add-on" };
  }
  const v = parsed.data;
  const data = {
    code: v.code,
    name: sanitizeText(v.name, 80),
    nameAlt: v.nameAlt ? sanitizeText(v.nameAlt, 80) : null,
    groupName: sanitizeText(v.groupName, 40),
    price: v.price,
    categories: [...new Set(v.categories.map((c) => sanitizeText(c, 80)).filter(Boolean))],
    productSkus: [...new Set(v.productSkus.map((c) => sanitizeText(c, 40)).filter(Boolean))],
    required: v.required,
    maxQty: v.maxQty,
    exclusive: v.exclusive,
    requiresCode: v.requiresCode,
    sortOrder: v.sortOrder,
    isActive: v.isActive,
  };

  try {
    const before = v.id ? await prisma.modifier.findUnique({ where: { id: v.id } }) : null;
    if (v.id && !before) return { ok: false as const, error: "This add-on no longer exists — refresh the page" };
    // The code is the add-on's identity (other add-ons point at it) — it never changes after creation
    if (before) data.code = before.code;

    if (data.requiresCode) {
      if (data.requiresCode === data.code) {
        return { ok: false as const, error: "An add-on cannot require itself" };
      }
      const parent = await prisma.modifier.findUnique({ where: { code: data.requiresCode } });
      if (!parent) return { ok: false as const, error: "The add-on it needs does not exist" };
      if (parent.requiresCode === data.code) {
        return { ok: false as const, error: `${parent.name} already needs this add-on — pick another` };
      }
    }

    // New add-on: never overwrite an existing one that happens to share the code
    const row = before
      ? await prisma.modifier.update({ where: { id: before.id }, data })
      : await prisma.modifier.create({ data });

    await prisma.auditLog.create({
      data: {
        actorId: user.id,
        action: before ? "PRODUCT_UPDATE" : "PRODUCT_CREATE",
        entityType: "Modifier",
        entityId: row.id,
        beforeJson: before ? (JSON.parse(JSON.stringify(before)) as Prisma.InputJsonValue) : undefined,
        afterJson: JSON.parse(JSON.stringify(row)) as Prisma.InputJsonValue,
      },
    });
    return { ok: true as const, modifier: mapModifier(row) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("Unique constraint")) {
      return { ok: false as const, error: "An add-on with this code already exists — change the name" };
    }
    return { ok: false as const, error: "Save failed" };
  }
}

/**
 * Delete an add-on for good. Safe for old bills: every bill line keeps its own copy of the add-on's
 * name and price. Refused while another add-on still needs this one (e.g. meal drinks need "Make It Meal").
 */
export async function deleteModifierAction(id: string) {
  const user = await requireRole(["ADMIN"]);
  const rl = rateLimit(`modifier:${user.id}`, 60, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };
  if (typeof id !== "string" || !id) return { ok: false as const, error: "Invalid add-on" };

  try {
    const before = await prisma.modifier.findUnique({ where: { id } });
    if (!before) return { ok: false as const, error: "This add-on no longer exists — refresh the page" };

    const dependents = await prisma.modifier.findMany({
      where: { requiresCode: before.code },
      select: { name: true },
      orderBy: { sortOrder: "asc" },
    });
    if (dependents.length) {
      const names = dependents.slice(0, 3).map((d) => d.name).join(", ");
      const more = dependents.length > 3 ? ` and ${dependents.length - 3} more` : "";
      return {
        ok: false as const,
        error: `${before.name} is needed by ${names}${more}. Delete or change those first, or just turn it off.`,
      };
    }

    await prisma.$transaction([
      prisma.modifier.delete({ where: { id } }),
      prisma.auditLog.create({
        data: {
          actorId: user.id,
          action: "PRODUCT_UPDATE",
          entityType: "Modifier",
          entityId: id,
          beforeJson: JSON.parse(JSON.stringify(before)) as Prisma.InputJsonValue,
          afterJson: { deleted: true },
        },
      }),
    ]);
    return { ok: true as const };
  } catch {
    return { ok: false as const, error: "Delete failed" };
  }
}

/** Admin add-ons page: every add-on plus the items they can be attached to. */
export async function getAddonsAdminDataAction() {
  await requireRole(["ADMIN"]);
  const [modifiers, products] = await Promise.all([
    listModifiersAction({ includeInactive: true }),
    prisma.product.findMany({
      select: { sku: true, name: true, category: true, isActive: true },
      orderBy: [{ category: "asc" }, { name: "asc" }],
    }),
  ]);
  return { modifiers, products };
}
