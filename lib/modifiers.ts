import type { LineModifier, PosModifier } from "@/lib/types";
import { toFils, fromFils } from "@/lib/tax/vat";

/** Max distinct add-ons on one bill line. */
export const MAX_LINE_MODIFIERS = 20;

/** Stable identity of an add-on set: same product + same key = same bill line. */
export function modifierKey(mods: ReadonlyArray<{ id: string; qty: number }> | null | undefined): string {
  if (!mods?.length) return "";
  return mods
    .filter((m) => m.qty > 0)
    .map((m) => `${m.id}:${m.qty}`)
    .sort()
    .join("|");
}

/** Σ price × qty per unit of the line, in whole fils. */
export function modifiersUnitFils(mods: ReadonlyArray<{ price: number; qty: number }> | null | undefined): number {
  if (!mods?.length) return 0;
  return mods.reduce((sum, m) => sum + toFils(m.price) * m.qty, 0);
}

/** Base product price + add-ons, rounded to fils (AED). */
export function unitPriceWithModifiers(
  basePriceAed: number,
  mods: ReadonlyArray<{ price: number; qty: number }> | null | undefined
): number {
  return fromFils(toFils(basePriceAed) + modifiersUnitFils(mods));
}

/** "Extra Patty" / "Extra Patty x2" */
export function formatModifier(m: { name: string; qty: number }): string {
  return m.qty > 1 ? `${m.name} x${m.qty}` : m.name;
}

/** "+ Extra Patty x2, + Coca-Cola" (empty string when none). */
export function formatModifierList(mods: ReadonlyArray<{ name: string; qty: number }> | null | undefined): string {
  if (!mods?.length) return "";
  return mods.map((m) => `+ ${formatModifier(m)}`).join(", ");
}

export function modifierAppliesTo(mod: Pick<PosModifier, "categories">, category: string): boolean {
  return !mod.categories?.length || mod.categories.includes(category);
}

/** Active add-ons offered for a product category, in picker order. */
export function modifiersForCategory(all: PosModifier[], category: string): PosModifier[] {
  return all
    .filter((m) => m.isActive && modifierAppliesTo(m, category))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

/** Read an OrderItem.modifiers JSON snapshot defensively. */
export function parseModifierSnapshot(json: unknown): LineModifier[] {
  if (!Array.isArray(json)) return [];
  const out: LineModifier[] = [];
  for (const raw of json) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const qty = Number(r.qty);
    const price = Number(r.price);
    if (typeof r.id !== "string" || typeof r.name !== "string") continue;
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price)) continue;
    out.push({
      id: r.id,
      code: typeof r.code === "string" ? r.code : undefined,
      name: r.name,
      price,
      qty,
    });
  }
  return out;
}

export type ModifierRule = Pick<
  PosModifier,
  "id" | "code" | "name" | "groupName" | "price" | "categories" | "maxQty" | "exclusive" | "requiresCode" | "isActive"
>;

/**
 * Validate the add-ons chosen for one line against the modifier catalog and
 * return priced snapshots. Same rules on POS (live hints) and server (authoritative).
 */
export function resolveLineModifiers(
  category: string,
  chosen: ReadonlyArray<{ id: string; qty: number }> | null | undefined,
  catalog: ReadonlyMap<string, ModifierRule>
): { ok: true; modifiers: LineModifier[] } | { ok: false; error: string } {
  if (!chosen?.length) return { ok: true, modifiers: [] };
  if (chosen.length > MAX_LINE_MODIFIERS) {
    return { ok: false, error: `At most ${MAX_LINE_MODIFIERS} add-ons per item` };
  }

  const qtyById = new Map<string, number>();
  for (const c of chosen) {
    if (!Number.isInteger(c.qty) || c.qty <= 0) return { ok: false, error: "Invalid add-on quantity" };
    qtyById.set(c.id, (qtyById.get(c.id) || 0) + c.qty);
  }

  const picked: Array<{ rule: ModifierRule; qty: number }> = [];
  for (const [id, qty] of qtyById) {
    const rule = catalog.get(id);
    if (!rule || !rule.isActive) return { ok: false, error: "Add-on not available — refresh the menu" };
    if (!modifierAppliesTo(rule, category)) {
      return { ok: false, error: `${rule.name} is not available for ${category}` };
    }
    if (qty > Math.max(1, rule.maxQty)) {
      return { ok: false, error: `${rule.name}: at most ${Math.max(1, rule.maxQty)}` };
    }
    picked.push({ rule, qty });
  }

  const codes = new Set(picked.map((p) => p.rule.code));
  const exclusiveGroups = new Map<string, number>();
  for (const { rule, qty } of picked) {
    if (rule.requiresCode && !codes.has(rule.requiresCode)) {
      const parent = [...catalog.values()].find((m) => m.code === rule.requiresCode);
      return { ok: false, error: `${rule.name} needs ${parent?.name ?? rule.requiresCode}` };
    }
    if (rule.exclusive) {
      const n = (exclusiveGroups.get(rule.groupName) || 0) + qty;
      if (n > 1) return { ok: false, error: `Pick only one ${rule.groupName}` };
      exclusiveGroups.set(rule.groupName, n);
    }
  }

  const modifiers = picked
    .map(({ rule, qty }) => ({
      id: rule.id,
      code: rule.code,
      name: rule.name,
      price: fromFils(toFils(rule.price)),
      qty,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, modifiers };
}
