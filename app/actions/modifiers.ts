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
  if (data.requiresCode === data.code) {
    return { ok: false as const, error: "An add-on cannot require itself" };
  }

  try {
    const before = v.id ? await prisma.modifier.findUnique({ where: { id: v.id } }) : null;
    const row = before
      ? await prisma.modifier.update({ where: { id: before.id }, data })
      : await prisma.modifier.upsert({ where: { code: data.code }, create: data, update: data });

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
      return { ok: false as const, error: "Another add-on already uses this code" };
    }
    return { ok: false as const, error: "Save failed" };
  }
}
