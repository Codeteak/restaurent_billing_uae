"use client";

import { getJson } from "@/lib/api/client";
import type { OrderDTO } from "@/lib/types";

/** Order snapshots are immutable apart from edit/return/void, which write through here. */
const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 200;
const cache = new Map<string, { at: number; order: OrderDTO }>();
const inflight = new Map<string, Promise<OrderDTO | null>>();

function isNewer(next: OrderDTO, prev: OrderDTO | undefined): boolean {
  if (!prev) return true;
  return new Date(next.updatedAt).getTime() >= new Date(prev.updatedAt).getTime();
}

export function getCachedOrderDetail(id: string): OrderDTO | null {
  const hit = cache.get(id);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(id);
    return null;
  }
  return hit.order;
}

/** Write-through; ignores responses older than what we already hold. */
export function setCachedOrderDetail(order: OrderDTO): OrderDTO {
  const prev = cache.get(order.id)?.order;
  const winner = isNewer(order, prev) ? order : prev!;
  cache.delete(order.id);
  cache.set(order.id, { at: Date.now(), order: winner });
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  return winner;
}

export function invalidateCachedOrderDetail(id: string): void {
  cache.delete(id);
}

export function clearOrderDetailCache(): void {
  cache.clear();
  inflight.clear();
}

/** Deduped GET /api/orders/:id — concurrent callers share one request. */
export function fetchOrderDetail(id: string, opts?: { fresh?: boolean }): Promise<OrderDTO | null> {
  const pending = inflight.get(id);
  if (pending) return pending;
  const p = getJson<OrderDTO>(`/api/orders/${encodeURIComponent(id)}`, undefined, {
    fresh: opts?.fresh,
  })
    .then((order) => setCachedOrderDetail(order))
    .catch((e: unknown) => {
      if (e && typeof e === "object" && "status" in e && (e as { status: number }).status === 404) {
        return null;
      }
      throw e;
    })
    .finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

/** Hover / focus / visible-row warmup so click opens with line items already cached. */
export function prefetchOrderDetail(id: string): void {
  if (getCachedOrderDetail(id) || inflight.has(id)) return;
  void fetchOrderDetail(id).catch(() => {});
}
