"use client";

import type { OrderDTO } from "@/lib/types";

const TTL_MS = 30_000;
const cache = new Map<string, { at: number; order: OrderDTO }>();

export function getCachedOrderDetail(id: string): OrderDTO | null {
  const hit = cache.get(id);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(id);
    return null;
  }
  return hit.order;
}

export function setCachedOrderDetail(order: OrderDTO): void {
  cache.set(order.id, { at: Date.now(), order });
}

export function invalidateCachedOrderDetail(id: string): void {
  cache.delete(id);
}

export function clearOrderDetailCache(): void {
  cache.clear();
}
