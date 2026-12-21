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

/** The bill line an add-on is checked against. */
export type ModifierTarget = { category: string; sku: string };

/**
 * Offered on this item? Listed categories OR listed item codes (SKU);
 * with neither list it applies to every item.
 */
export function modifierAppliesTo(
  mod: Pick<PosModifier, "categories" | "productSkus">,
  target: ModifierTarget
): boolean {
  const cats = mod.categories ?? [];
  const skus = mod.productSkus ?? [];
  if (!cats.length && !skus.length) return true;
  return cats.includes(target.category) || skus.includes(target.sku);
}

/** Active add-ons offered for one item, in picker order. */
export function modifiersForProduct(all: PosModifier[], target: ModifierTarget): PosModifier[] {
  return all
    .filter((m) => m.isActive && modifierAppliesTo(m, target))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

type Parents = { codes: Set<string>; groups: Set<string> };
type ChildRule = Pick<PosModifier, "requiresCode" | "requiresGroup">;

/** Codes and groups on the line, for the "only offered with" checks. */
export function pickedParents(
  rules: Iterable<Pick<PosModifier, "id" | "code" | "groupName">>,
  pickedIds: { has(id: string): boolean }
): Parents {
  const out: Parents = { codes: new Set(), groups: new Set() };
  for (const r of rules) {
    if (!pickedIds.has(r.id)) continue;
    out.codes.add(r.code);
    out.groups.add(r.groupName);
  }
  return out;
}

export const hasParent = (r: ChildRule): boolean => !!(r.requiresGroup || r.requiresCode);

/** Is this add-on offered now? "Meal drink" only once a meal is on the line. */
export function parentPicked(r: ChildRule, picked: Parents): boolean {
  if (r.requiresGroup) return picked.groups.has(r.requiresGroup);
  return !r.requiresCode || picked.codes.has(r.requiresCode);
}

/**
 * Add the default choices to `chosen` (id → qty). With `before`, only for add-ons that have just
 * become available, so a default the cashier took off does not come back.
 */
export function withDefaults(
  options: PosModifier[],
  chosen: Record<string, number>,
  before?: Record<string, number>
): Record<string, number> {
  const out = { ...chosen };
  const ids = (q: Record<string, number>) => new Set(Object.keys(q).filter((id) => q[id]! > 0));
  const wasOpen = before && pickedParents(options, ids(before));
  for (let changed = true; changed; ) {
    changed = false;
    for (const o of options) {
      if (!o.isDefault || out[o.id]) continue;
      if (wasOpen && parentPicked(o, wasOpen)) continue;
      if (!parentPicked(o, pickedParents(options, ids(out)))) continue;
      if (o.exclusive && options.some((x) => x.groupName === o.groupName && out[x.id])) continue;
      out[o.id] = 1;
      changed = true;
    }
  }
  return out;
}

/**
 * Groups in the order the popup asks them: questions (chips, meal), then what they open
 * (meal drink), then plain extras — whatever the add-ons' own order numbers are.
 */
export function pickerGroups(options: PosModifier[]): Array<[string, PosModifier[]]> {
  const map = new Map<string, PosModifier[]>();
  for (const o of options) map.set(o.groupName, [...(map.get(o.groupName) ?? []), o]);
  const rank = (mods: PosModifier[]) =>
    !mods.some((m) => m.askPopup || m.required) ? 2 : mods.every(hasParent) ? 1 : 0;
  return [...map].sort((a, b) => rank(a[1]) - rank(b[1]));
}

/** The default choices of an item, ready for a bill line. */
export function defaultModifiers(all: PosModifier[], target: ModifierTarget): LineModifier[] {
  const options = modifiersForProduct(all, target);
  const chosen = withDefaults(options, {});
  return options
    .filter((o) => chosen[o.id])
    .map((o) => ({ id: o.id, code: o.code, name: o.name, price: o.price, qty: chosen[o.id]! }));
}

/**
 * Required choice groups still missing on a line, e.g. ["Chips", "Chicken or beef"].
 * A group counts only when it applies to the item and its parent (requiresCode) is picked:
 * "Meal drink" is required only once "Make It Meal" is on the line.
 */
export function missingRequiredGroups(
  target: ModifierTarget,
  chosen: ReadonlyArray<{ id: string; qty: number }> | null | undefined,
  catalog: Iterable<ModifierRule>
): string[] {
  const rules = [...catalog].filter((r) => r.isActive && modifierAppliesTo(r, target));
  const pickedIds = new Set((chosen ?? []).filter((c) => c.qty > 0).map((c) => c.id));
  const picked = pickedParents(rules, pickedIds);
  const needed = new Map<string, boolean>(); // group → satisfied
  for (const r of rules) {
    if (!r.required) continue;
    if (!parentPicked(r, picked)) continue;
    needed.set(r.groupName, (needed.get(r.groupName) ?? false) || pickedIds.has(r.id));
  }
  for (const r of rules) {
    if (needed.has(r.groupName) && pickedIds.has(r.id)) needed.set(r.groupName, true);
  }
  return [...needed].filter(([, ok]) => !ok).map(([g]) => g);
}

/**
 * Does tapping this item open the popup? Yes when one of its groups asks with a popup, or when a
 * must-choose group has no default (the bill cannot be saved without a choice).
 */
export function needsChoiceOnAdd(all: PosModifier[], target: ModifierTarget): boolean {
  const options = modifiersForProduct(all, target);
  if (options.some((m) => m.askPopup && !hasParent(m))) return true;
  return missingRequiredGroups(target, defaultModifiers(all, target), options).length > 0;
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
  | "id"
  | "code"
  | "name"
  | "groupName"
  | "price"
  | "categories"
  | "productSkus"
  | "required"
  | "maxQty"
  | "exclusive"
  | "requiresCode"
  | "requiresGroup"
  | "isActive"
>;

/**
 * Validate the add-ons chosen for one line against the modifier catalog and
 * return priced snapshots. Same rules on POS (live hints) and server (authoritative).
 */
export function resolveLineModifiers(
  target: ModifierTarget,
  chosen: ReadonlyArray<{ id: string; qty: number }> | null | undefined,
  catalog: ReadonlyMap<string, ModifierRule>
): { ok: true; modifiers: LineModifier[] } | { ok: false; error: string } {
  const missing = missingRequiredGroups(target, chosen, catalog.values());
  if (missing.length) return { ok: false, error: `Choose ${missing.join(" and ")}` };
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
    if (!modifierAppliesTo(rule, target)) {
      return { ok: false, error: `${rule.name} is not available for this item` };
    }
    if (qty > Math.max(1, rule.maxQty)) {
      return { ok: false, error: `${rule.name}: at most ${Math.max(1, rule.maxQty)}` };
    }
    picked.push({ rule, qty });
  }

  const parents = pickedParents(picked.map((p) => p.rule), qtyById);
  const exclusiveGroups = new Map<string, number>();
  for (const { rule, qty } of picked) {
    if (!parentPicked(rule, parents)) {
      const parent = rule.requiresGroup ? null : [...catalog.values()].find((m) => m.code === rule.requiresCode);
      return { ok: false, error: `${rule.name} needs ${rule.requiresGroup ?? parent?.name ?? rule.requiresCode}` };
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
