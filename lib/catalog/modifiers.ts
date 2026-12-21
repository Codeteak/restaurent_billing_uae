"use client";

import type { PosModifier } from "@/lib/types";
import { getJson } from "@/lib/api/client";
import { modifiersForProduct, type ModifierTarget } from "@/lib/modifiers";

// v2: add-ons carry productSkus + required
const STORAGE_KEY = "uae-pos-modifiers-v2";

let modifiers: PosModifier[] = readStored();
let inflight: Promise<PosModifier[]> | null = null;
const listeners = new Set<() => void>();

function readStored(): PosModifier[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as PosModifier[]) : [];
  } catch {
    return [];
  }
}

function setModifiers(list: PosModifier[]) {
  modifiers = list;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // storage full / private mode — memory copy still works
  }
  listeners.forEach((l) => l());
}

export function getModifiers(): PosModifier[] {
  return modifiers;
}

export function getModifiersForProduct(target: ModifierTarget): PosModifier[] {
  return modifiersForProduct(modifiers, target);
}

export function subscribeModifiers(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Pull active add-ons from the server (tiny list — no delta sync needed). */
export function refreshModifiers(): Promise<PosModifier[]> {
  if (inflight) return inflight;
  inflight = getJson<{ modifiers: PosModifier[] }>("/api/modifiers", undefined, { fresh: true })
    .then((res) => {
      setModifiers(res.modifiers);
      return res.modifiers;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** After an admin deletes an add-on. */
export function removeModifierLocally(id: string) {
  setModifiers(modifiers.filter((m) => m.id !== id));
}

/** After an admin saves a group: every add-on, on or off, as the server has them now. */
export function replaceModifiersLocally(list: PosModifier[]) {
  setModifiers(list.filter((m) => m.isActive));
}

/** After an admin edit — update the local list without a round trip. */
export function applyModifierLocally(mod: PosModifier) {
  const others = modifiers.filter((m) => m.id !== mod.id);
  setModifiers(mod.isActive ? [...others, mod] : others);
}
