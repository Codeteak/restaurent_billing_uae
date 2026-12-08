"use client";

import type { PosProduct } from "@/lib/types";
import { posDb } from "@/lib/db";
import { syncProductsAction } from "@/app/actions/products";

let memoryProducts: PosProduct[] = [];
const byId = new Map<string, PosProduct>();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export function subscribeCatalog(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getMemoryProducts(): PosProduct[] {
  return memoryProducts;
}

export function getProductById(id: string) {
  return byId.get(id);
}

function rebuildMemory(list: PosProduct[]) {
  memoryProducts = list.filter((p) => p.isActive).sort((a, b) => a.name.localeCompare(b.name));
  byId.clear();
  for (const p of memoryProducts) byId.set(p.id, p);
  emit();
}

export async function hydrateCatalogFromDexie() {
  if (!posDb) return;
  const all = await posDb.products.toArray();
  rebuildMemory(all);
}

export async function syncCatalogFromServer(): Promise<{ count: number }> {
  if (!posDb) return { count: 0 };
  const meta = await posDb.syncMeta.get("catalog");
  const since = meta?.catalogLastSync ?? null;
  const { products, serverTime } = await syncProductsAction(since);

  if (!since) {
    // full replace on first sync
    await posDb.products.clear();
  }

  if (products.length) {
    await posDb.products.bulkPut(products);
  }

  await posDb.syncMeta.put({ id: "catalog", catalogLastSync: serverTime });
  await hydrateCatalogFromDexie();
  return { count: products.length };
}

/** After admin create/update/bulk — push products into Dexie + memory immediately (no stale POS prices). */
export async function applyProductsToLocalCache(products: PosProduct[]): Promise<void> {
  if (!posDb || !products.length) {
    if (products.length) {
      const map = new Map(memoryProducts.map((p) => [p.id, p]));
      for (const p of products) map.set(p.id, p);
      rebuildMemory(Array.from(map.values()));
    }
    return;
  }
  await posDb.products.bulkPut(products);
  await hydrateCatalogFromDexie();
}

/** Force full catalog refresh from server (e.g. after bulk import). */
export async function forceFullCatalogSync(): Promise<{ count: number }> {
  if (!posDb) return { count: 0 };
  await posDb.syncMeta.put({ id: "catalog", catalogLastSync: null });
  return syncCatalogFromServer();
}

export function searchMemoryProducts(query: string, category?: string | null) {
  const q = query.trim().toLowerCase();
  return memoryProducts.filter((p) => {
    if (category && category !== "All" && p.category !== category) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      (p.nameAlt || "").toLowerCase().includes(q) ||
      p.sku.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q)
    );
  });
}

export function getCategories(): string[] {
  return Array.from(new Set(memoryProducts.map((p) => p.category))).sort();
}
