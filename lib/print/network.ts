"use client";

import { encodeEscPos } from "./escpos";
import { loadPrinterPrefs } from "./localPrefs";

/**
 * Browsers cannot open raw TCP to LAN printers (security).
 * Network/Wi‑Fi ESC/POS works via a tiny local bridge on the counter PC:
 *   npm run print:bridge
 * Bridge listens on HTTP and forwards bytes to printerHost:9100.
 */
export function getNetworkStatus() {
  const prefs = loadPrinterPrefs();
  const host = prefs.networkHost?.trim() || "";
  const port = prefs.networkPort || 9100;
  const bridgeUrl = prefs.bridgeUrl?.trim() || "http://127.0.0.1:39100/print";
  return {
    configured: Boolean(host),
    host,
    port,
    bridgeUrl,
  };
}

export async function printViaNetwork(text: string): Promise<{ ok: boolean; error?: string }> {
  const { host, port, bridgeUrl, configured } = getNetworkStatus();
  if (!configured) {
    return {
      ok: false,
      error: "Set Wi‑Fi printer IP in printer settings (and run the local print bridge)",
    };
  }

  const bytes = encodeEscPos(text, { cut: "partial", feedLines: 3 });
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  const payload = {
    host,
    port,
    text,
    dataBase64: btoa(binary),
  };

  try {
    const res = await fetch(bridgeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const msg = await res.text().catch(() => res.statusText);
      return { ok: false, error: msg || `Bridge HTTP ${res.status}` };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      error:
        "Cannot reach local print bridge. On this PC run: npm run print:bridge — or use System Print for installed Wi‑Fi printers.",
    };
  }
}
