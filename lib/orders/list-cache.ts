"use client";

import { createSessionCache } from "@/lib/client-cache";
import { dubaiYmd } from "@/lib/timezone";
import type { OrderListDTO } from "@/lib/types";

export type OrdersListEntry = {
  from: string;
  to: string;
  q: string;
  orders: OrderListDTO[];
  nextCursor: string | null;
};

/**
 * Local mutations (create / edit / return / void) win over server responses for
 * this long — covers the HTTP `max-age` + replication window so a background
 * refresh can't flash an older status back in.
 */
const LOCAL_WINS_MS = 60_000;

const lists = createSessionCache<OrdersListEntry>("orders-list", 10);
const touched = new Map<string, { at: number; row: OrderListDTO | null }>();

export function ordersListKey(from: string, to: string, q: string): string {
  return `${from}|${to}|${q.trim().toLowerCase()}`;
}

function inRange(row: OrderListDTO, entry: Pick<OrdersListEntry, "from" | "to" | "q">) {
  if (entry.q) return false;
  const ymd = dubaiYmd(new Date(row.createdAt));
  return ymd >= entry.from && ymd <= entry.to;
}

function byNewest(a: OrderListDTO, b: OrderListDTO) {
  return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
}

/** Apply recent local writes on top of a (possibly stale) server page. */
function overlay(entry: OrdersListEntry): OrdersListEntry {
  const now = Date.now();
  let orders = entry.orders;
  let changed = false;
  for (const [id, t] of touched) {
    if (now - t.at > LOCAL_WINS_MS) {
      touched.delete(id);
      continue;
    }
    const idx = orders.findIndex((o) => o.id === id);
    if (t.row === null) {
      if (idx >= 0) {
        orders = orders.filter((o) => o.id !== id);
        changed = true;
      }
    } else if (idx >= 0) {
      if (orders[idx] !== t.row) {
        orders = orders.slice();
        orders[idx] = t.row;
        changed = true;
      }
    } else if (inRange(t.row, entry)) {
      orders = [t.row, ...orders];
      changed = true;
    }
  }
  if (!changed) return entry;
  return { ...entry, orders: orders.slice().sort(byNewest) };
}

export function getCachedOrdersList(key: string): OrdersListEntry | null {
  const hit = lists.get(key);
  return hit ? overlay(hit.value) : null;
}

/** Store a fresh server page; returns it with local writes overlaid. */
export function setCachedOrdersList(key: string, entry: OrdersListEntry): OrdersListEntry {
  const merged = overlay(entry);
  lists.set(key, merged);
  return merged;
}

/** Upsert one row into every cached list it belongs to (POS create, edit, return). */
export function noteLocalOrderRow(row: OrderListDTO): void {
  touched.set(row.id, { at: Date.now(), row });
  lists.update((_key, entry) => overlay(entry));
}

/** Voided orders are excluded from lists — drop everywhere. */
export function noteLocalOrderRemoved(id: string): void {
  touched.set(id, { at: Date.now(), row: null });
  lists.update((_key, entry) => overlay(entry));
}

export function clearOrdersListCache(): void {
  touched.clear();
  lists.clear();
}
