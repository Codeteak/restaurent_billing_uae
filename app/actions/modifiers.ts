"use server";

import { prisma } from "@/lib/db/prisma";
import { requireRole, requireSession } from "@/lib/auth/session";
import { modifierGroupInputSchema, modifierInputSchema } from "@/lib/validation";
import { sanitizeText } from "@/lib/sanitize";
import { decimalToNumber } from "@/lib/money";
import { rateLimit } from "@/lib/auth/rate-limit";
import { modifierAppliesTo } from "@/lib/modifiers";
import type { PosModifier, PosModifierGroup } from "@/lib/types";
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
  requiresGroup: string | null;
  isDefault: boolean;
  sortOrder: number;
  isActive: boolean;
};

type GroupRow = PosModifierGroup;
/** Where add-ons go when they are taken out of their group. */
const BASE_GROUP = "Add-ons";

/** A message for the admin, thrown inside a transaction to roll it back. */
class RuleError extends Error {}

const mapGroup = (g: GroupRow): PosModifierGroup => ({
  id: g.id,
  name: g.name,
  question: g.question,
  askPopup: g.askPopup,
  required: g.required,
  exclusive: g.exclusive,
});

const snapshot = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

const findGroup = (tx: Prisma.TransactionClient, name: string) =>
  tx.modifierGroup.findFirst({ where: { name: { equals: name, mode: "insensitive" } } });

/** Two add-ons of a pick-one group that are both default on the same item, if any. */
async function clashingDefaults(tx: Prisma.TransactionClient, groupName: string) {
  const defaults = await tx.modifier.findMany({
    where: { groupName, isDefault: true, isActive: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  if (defaults.length < 2) return null;
  const products = await tx.product.findMany({ select: { sku: true, category: true } });
  for (let i = 0; i < defaults.length; i++) {
    for (let j = i + 1; j < defaults.length; j++) {
      const [a, b] = [defaults[i]!, defaults[j]!];
      if (products.some((p) => modifierAppliesTo(a, p) && modifierAppliesTo(b, p))) return [a, b] as const;
    }
  }
  return null;
}

/** "Only offered with" a group: it must exist and must not depend back on this add-on's group. */
async function checkGroupParents(tx: Prisma.TransactionClient, groupName: string) {
  const children = await tx.modifier.findMany({
    where: { groupName, requiresGroup: { not: null } },
    select: { name: true, requiresGroup: true },
  });
  for (const c of children) {
    if (c.requiresGroup === groupName) {
      throw new RuleError(`${c.name} is only offered with ${groupName}, so it cannot be in that group`);
    }
  }
  const parents = [...new Set(children.map((c) => c.requiresGroup!))];
  if (!parents.length) return;
  const loop = await tx.modifier.findFirst({ where: { groupName: { in: parents }, requiresGroup: groupName } });
  if (loop) throw new RuleError(`${loop.groupName} and ${groupName} cannot both wait for each other`);
}

function mapModifier(m: ModifierRow, group?: GroupRow | null): PosModifier {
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
    requiresGroup: m.requiresGroup,
    isDefault: m.isDefault,
    sortOrder: m.sortOrder,
    isActive: m.isActive,
    askPopup: group?.askPopup ?? false,
    question: group?.question ?? null,
  };
}

/** POS picker list (active only) or admin list (all). */
export async function listModifiersAction(opts?: { includeInactive?: boolean }): Promise<PosModifier[]> {
  if (opts?.includeInactive) await requireRole(["ADMIN"]);
  else await requireSession();
  const [rows, groups] = await Promise.all([
    prisma.modifier.findMany({
      where: opts?.includeInactive ? undefined : { isActive: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
    prisma.modifierGroup.findMany(),
  ]);
  const byName = new Map(groups.map((g) => [g.name, g]));
  return rows.map((m) => mapModifier(m, byName.get(m.groupName)));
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
    const saved = await prisma.$transaction(async (tx) => {
      const before = v.id ? await tx.modifier.findUnique({ where: { id: v.id } }) : null;
      if (v.id && !before) throw new RuleError("This add-on no longer exists — refresh the page");
      // The code is the add-on's identity (other add-ons point at it) — it never changes after creation
      if (before) data.code = before.code;

      // The group decides must-choose / pick-one; a new group name starts with what was sent
      const group =
        (await findGroup(tx, data.groupName)) ??
        (await tx.modifierGroup.create({
          data: { name: data.groupName, required: v.required, exclusive: v.exclusive, askPopup: v.required },
        }));
      const requiresGroup = v.requiresGroup === undefined ? before?.requiresGroup ?? null : v.requiresGroup || null;
      const row = {
        ...data,
        groupName: group.name,
        required: group.required,
        exclusive: group.exclusive,
        requiresGroup,
        requiresCode: requiresGroup ? null : data.requiresCode,
        isDefault: v.isDefault ?? before?.isDefault ?? false,
      };

      if (requiresGroup && !(await tx.modifierGroup.findUnique({ where: { name: requiresGroup } }))) {
        throw new RuleError("The group it needs does not exist");
      }
      if (row.requiresCode) {
        if (row.requiresCode === row.code) throw new RuleError("An add-on cannot require itself");
        const parent = await tx.modifier.findUnique({ where: { code: row.requiresCode } });
        if (!parent) throw new RuleError("The add-on it needs does not exist");
        if (parent.requiresCode === row.code && !parent.requiresGroup) {
          throw new RuleError(`${parent.name} already needs this add-on — pick another`);
        }
      }

      // New add-on: never overwrite an existing one that happens to share the code
      const after = before
        ? await tx.modifier.update({ where: { id: before.id }, data: row })
        : await tx.modifier.create({ data: row });
      await checkGroupParents(tx, group.name);
      if (group.exclusive && after.isDefault) {
        const clash = await clashingDefaults(tx, group.name);
        if (clash) {
          const other = clash.find((c) => c.id !== after.id) ?? clash[0];
          throw new RuleError(`${other.name} is already the default for the same item — take that off first`);
        }
      }

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: before ? "PRODUCT_UPDATE" : "PRODUCT_CREATE",
          entityType: "Modifier",
          entityId: after.id,
          beforeJson: before ? snapshot(before) : undefined,
          afterJson: snapshot(after),
        },
      });
      return { row: after, group };
    });
    return { ok: true as const, modifier: mapModifier(saved.row, saved.group), group: mapGroup(saved.group) };
  } catch (e) {
    if (e instanceof RuleError) return { ok: false as const, error: e.message };
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("Unique constraint")) {
      return { ok: false as const, error: "An add-on with this code already exists — change the name" };
    }
    return { ok: false as const, error: "Save failed" };
  }
}

/** Create or change a group: name, popup, rules, which add-ons are in it and which are default. */
export async function upsertModifierGroupAction(input: unknown) {
  const user = await requireRole(["ADMIN"]);
  const rl = rateLimit(`modifier:${user.id}`, 60, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };
  const parsed = modifierGroupInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid group" };
  const v = parsed.data;
  const name = sanitizeText(v.name, 40);
  if (!name) return { ok: false as const, error: "Enter a group name" };
  const data = {
    name,
    question: v.question ? sanitizeText(v.question, 60) || null : null,
    askPopup: v.askPopup,
    required: v.required,
    exclusive: v.exclusive,
  };

  try {
    await prisma.$transaction(async (tx) => {
      const before = v.id ? await tx.modifierGroup.findUnique({ where: { id: v.id } }) : null;
      if (v.id && !before) throw new RuleError("This group no longer exists — refresh the page");
      const twin = await findGroup(tx, name);
      if (twin && twin.id !== before?.id) throw new RuleError(`There is already a group called ${twin.name}`);
      if (before?.name === BASE_GROUP && name !== BASE_GROUP) {
        throw new RuleError(`${BASE_GROUP} is the main group and keeps its name`);
      }

      const group = before
        ? await tx.modifierGroup.update({ where: { id: before.id }, data })
        : await tx.modifierGroup.create({ data });
      if (before && before.name !== name) {
        await tx.modifier.updateMany({ where: { groupName: before.name }, data: { groupName: name } });
        await tx.modifier.updateMany({ where: { requiresGroup: before.name }, data: { requiresGroup: name } });
      }

      const ids = [...new Set(v.addonIds)];
      if ((await tx.modifier.count({ where: { id: { in: ids } } })) !== ids.length) {
        throw new RuleError("An add-on no longer exists — refresh the page");
      }
      if (name !== BASE_GROUP) {
        // Taken out of this group → back to the plain Add-ons group, with that group's rules
        const out = { groupName: name, id: { notIn: ids } };
        if (await tx.modifier.count({ where: out })) {
          const base =
            (await tx.modifierGroup.findUnique({ where: { name: BASE_GROUP } })) ??
            (await tx.modifierGroup.create({ data: { name: BASE_GROUP } }));
          await tx.modifier.updateMany({
            where: out,
            data: { groupName: BASE_GROUP, isDefault: false, required: base.required, exclusive: base.exclusive },
          });
        }
      }
      await tx.modifier.updateMany({ where: { id: { in: ids } }, data: { groupName: name } });
      await tx.modifier.updateMany({
        where: { groupName: name },
        data: { required: v.required, exclusive: v.exclusive, isDefault: false },
      });
      await tx.modifier.updateMany({ where: { groupName: name, id: { in: v.defaultIds } }, data: { isDefault: true } });

      await checkGroupParents(tx, name);
      const clash = v.exclusive ? await clashingDefaults(tx, name) : null;
      if (clash) {
        throw new RuleError(`${clash[0].name} and ${clash[1].name} are both default for the same item — keep one`);
      }

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: before ? "PRODUCT_UPDATE" : "PRODUCT_CREATE",
          entityType: "ModifierGroup",
          entityId: group.id,
          beforeJson: before ? snapshot(before) : undefined,
          afterJson: snapshot({ ...group, addonIds: ids, defaultIds: v.defaultIds }),
        },
      });
    });
    return { ok: true as const, ...(await addonLists()) };
  } catch (e) {
    return { ok: false as const, error: e instanceof RuleError ? e.message : "Save failed" };
  }
}

/** Delete an empty group. Refused while add-ons are in it or wait for it. */
export async function deleteModifierGroupAction(id: string) {
  const user = await requireRole(["ADMIN"]);
  const rl = rateLimit(`modifier:${user.id}`, 60, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };
  if (typeof id !== "string" || !id) return { ok: false as const, error: "Invalid group" };
  try {
    await prisma.$transaction(async (tx) => {
      const group = await tx.modifierGroup.findUnique({ where: { id } });
      if (!group) throw new RuleError("This group no longer exists — refresh the page");
      if (group.name === BASE_GROUP) throw new RuleError(`${BASE_GROUP} is the main group and cannot be deleted`);
      const inside = await tx.modifier.count({ where: { groupName: group.name } });
      if (inside) {
        throw new RuleError(`${group.name} still has ${inside} add-on${inside === 1 ? "" : "s"} — move or delete them first`);
      }
      const waiting = await tx.modifier.findFirst({ where: { requiresGroup: group.name }, select: { name: true } });
      if (waiting) throw new RuleError(`${waiting.name} is only offered with ${group.name} — change that first`);
      await tx.modifierGroup.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: "PRODUCT_UPDATE",
          entityType: "ModifierGroup",
          entityId: id,
          beforeJson: snapshot(group),
          afterJson: { deleted: true },
        },
      });
    });
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: e instanceof RuleError ? e.message : "Delete failed" };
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
      where: { requiresCode: before.code, requiresGroup: null },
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

async function addonLists() {
  const [modifiers, groups] = await Promise.all([
    listModifiersAction({ includeInactive: true }),
    prisma.modifierGroup.findMany({ orderBy: { name: "asc" } }),
  ]);
  return { modifiers, groups: groups.map(mapGroup) };
}

/** Admin add-ons page: every group and add-on plus the items they can be attached to. */
export async function getAddonsAdminDataAction() {
  await requireRole(["ADMIN"]);
  const [lists, products] = await Promise.all([
    addonLists(),
    prisma.product.findMany({
      select: { sku: true, name: true, category: true, isActive: true },
      orderBy: [{ category: "asc" }, { name: "asc" }],
    }),
  ]);
  return { ...lists, products };
}
