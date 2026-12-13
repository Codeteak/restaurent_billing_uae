"use client";

import type { PosProduct } from "@/lib/types";
import { posDb } from "@/lib/db";
import { getJson } from "@/lib/api/client";

const SYNC_THROTTLE_MS = 60_000;

type SyncPage = {
  products: PosProduct[];
  serverTime: string;
  nextCursor: string | null;
  totalCount?: number;
};

let memoryProducts: PosProduct[] = [];
/** Active + inactive, admin sort — lets /products paint synchronously on revisit. */
let adminSnapshot: PosProduct[] | null = null;
let syncInflight: Promise<{ count: number; skipped?: boolean }> | null = null;
const byId = new Map<string, PosProduct>();
const listeners = new Set<() => void>();

export type CatalogSyncProgress = {
  syncing: boolean;
  pagesLoaded: number;
  productsLoaded: number;
  categoriesSeen: number;
};

let syncProgress: CatalogSyncProgress = {
  syncing: false,
  pagesLoaded: 0,
  productsLoaded: 0,
  categoriesSeen: 0,
};
const syncListeners = new Set<(p: CatalogSyncProgress) => void>();

function emit() {
  listeners.forEach((l) => l());
}

function emitSync() {
  const snap = { ...syncProgress };
  syncListeners.forEach((l) => l(snap));
}

function setSyncProgress(partial: Partial<CatalogSyncProgress>) {
  syncProgress = { ...syncProgress, ...partial };
  emitSync();
}

export function subscribeCatalog(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCatalogSyncProgress(): CatalogSyncProgress {
  return syncProgress;
}

export function subscribeCatalogSync(listener: (p: CatalogSyncProgress) => void) {
  syncListeners.add(listener);
  listener({ ...syncProgress });
  return () => {
    syncListeners.delete(listener);
  };
}

export function getMemoryProducts(): PosProduct[] {
  return memoryProducts;
}

export function getProductById(id: string) {
  return byId.get(id);
}

function adminSort(list: PosProduct[]): PosProduct[] {
  return list.slice().sort((a, b) => {
    const c = a.category.localeCompare(b.category);
    if (c !== 0) return c;
    return a.name.localeCompare(b.name);
  });
}

function rebuildMemory(list: PosProduct[]) {
  // Menu order = SKU order (CB-01, CB-02, … then add-ons CB-A1), name as tie-break
  memoryProducts = list
    .filter((p) => p.isActive)
    .sort(
      (a, b) =>
        a.sku.localeCompare(b.sku, undefined, { numeric: true }) || a.name.localeCompare(b.name)
    );
  byId.clear();
  for (const p of memoryProducts) byId.set(p.id, p);
  adminSnapshot = adminSort(list);
  emit();
}

export async function hydrateCatalogFromDexie() {
  if (!posDb) return;
  const all = await posDb.products.toArray();
  rebuildMemory(all);
}

/** Synchronous admin list from memory (null until first IndexedDB read this session). */
export function getAdminCatalogSnapshot(): PosProduct[] | null {
  return adminSnapshot;
}

/** Admin catalog: active + inactive, sorted for management UI (instant from IndexedDB). */
export async function loadAdminCatalogFromDexie(): Promise<PosProduct[]> {
  if (!posDb) return [];
  const all = await posDb.products.toArray();
  adminSnapshot = adminSort(all);
  return adminSnapshot;
}

export function filterAdminCatalog(
  products: PosProduct[],
  opts: { q?: string; activeOnly?: boolean | null }
): PosProduct[] {
  const q = (opts.q || "").trim().toLowerCase();
  return products.filter((p) => {
    if (opts.activeOnly === true && !p.isActive) return false;
    if (opts.activeOnly === false && p.isActive) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      (p.nameAlt || "").toLowerCase().includes(q) ||
      p.sku.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q)
    );
  });
}

/**
 * Chunked incremental sync. Skips network if last sync &lt; 60s (Dexie already hydrated).
 * Emits catalog + sync progress after each page so POS can paint progressively.
 */
export function syncCatalogFromServer(opts?: {
  force?: boolean;
}): Promise<{ count: number; skipped?: boolean }> {
  // POS and /products both trigger sync — share one in-flight run; forced runs queue behind it
  if (syncInflight && !opts?.force) return syncInflight;
  const prior = syncInflight ?? Promise.resolve({ count: 0 });
  const run = prior
    .catch(() => ({ count: 0 }))
    .then(() => runCatalogSync(opts))
    .finally(() => {
      if (syncInflight === run) syncInflight = null;
    });
  syncInflight = run;
  return run;
}

async function runCatalogSync(opts?: {
  force?: boolean;
  /** Internal: second pass after a deletion was detected. */
  full?: boolean;
}): Promise<{ count: number; skipped?: boolean }> {
  if (!posDb) return { count: 0 };

  const meta = await posDb.syncMeta.get("catalog");
  const since = opts?.full ? null : meta?.catalogLastSync ?? null;

  if (!opts?.force && since) {
    const age = Date.now() - new Date(since).getTime();
    if (Number.isFinite(age) && age >= 0 && age < SYNC_THROTTLE_MS) {
      return { count: 0, skipped: true };
    }
  }

  let cursor: string | null = null;
  let total = 0;
  let serverTime = new Date().toISOString();
  let pages = 0;
  let serverTotal: number | undefined;

  setSyncProgress({
    syncing: true,
    pagesLoaded: 0,
    productsLoaded: 0,
    categoriesSeen: getCategories().length,
  });

  // Full replace only when cold (no since) — clear once before first page
  if (!since) {
    await posDb.products.clear();
    rebuildMemory([]);
  }

  try {
    for (;;) {
      const page: SyncPage = await getJson<SyncPage>(
        "/api/products",
        { since, cursor },
        { fresh: true }
      );
      serverTime = page.serverTime;
      pages += 1;
      if (pages === 1) serverTotal = page.totalCount;

      if (page.products.length) {
        await posDb.products.bulkPut(page.products);
        total += page.products.length;
      }

      await hydrateCatalogFromDexie();
      setSyncProgress({
        syncing: true,
        pagesLoaded: pages,
        productsLoaded: total || memoryProducts.length,
        categoriesSeen: getCategories().length,
      });

      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }

    await posDb.syncMeta.put({ id: "catalog", catalogLastSync: serverTime });
    // Delta sync can't see hard-deleted products: if the local copy has more rows
    // than the server, rebuild it from scratch once.
    if (since && serverTotal !== undefined && (await posDb.products.count()) !== serverTotal) {
      return runCatalogSync({ force: true, full: true });
    }
    await hydrateCatalogFromDexie();
    return { count: total };
  } finally {
    setSyncProgress({
      syncing: false,
      pagesLoaded: pages,
      productsLoaded: total || memoryProducts.length,
      categoriesSeen: getCategories().length,
    });
  }
}

/** After admin create/update/bulk — push products into Dexie + memory immediately. */
export async function applyProductsToLocalCache(products: PosProduct[]): Promise<void> {
  if (!products.length) return;
  if (!posDb) {
    const map = new Map(memoryProducts.map((p) => [p.id, p]));
    for (const p of products) map.set(p.id, p);
    rebuildMemory(Array.from(map.values()));
    return;
  }
  await posDb.products.bulkPut(products);
  await hydrateCatalogFromDexie();
}

/** Force full catalog refresh from server (e.g. after bulk import). */
export async function forceFullCatalogSync(): Promise<{ count: number }> {
  if (!posDb) return { count: 0 };
  await posDb.syncMeta.put({ id: "catalog", catalogLastSync: null });
  return syncCatalogFromServer({ force: true });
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

export function categoryHasProducts(category: string): boolean {
  if (category === "All") return memoryProducts.length > 0;
  return memoryProducts.some((p) => p.category === category);
}
