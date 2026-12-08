import type { OrderDTO } from "./types";

/** Optional: send completed POS order to Yaadro (non-blocking). */
export async function sendOrderToYaadro(order: OrderDTO): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch("/api/yaadro/order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(order),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const msg =
        (data as { error?: string }).error ||
        (data as { message?: string }).message ||
        res.statusText;
      return { ok: false, error: msg };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Request failed" };
  }
}
