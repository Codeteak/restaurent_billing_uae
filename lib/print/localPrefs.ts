"use client";

import type { PaperWidth, PrintMode, ShopSettingsDTO } from "@/lib/types";
import { coercePrintModeForDevice } from "./capabilities";

const KEY = "uae-pos-printer-prefs";

export type PrinterLocalPrefs = {
  paperWidth?: PaperWidth;
  printMode?: PrintMode;
  /** Wi‑Fi / LAN printer IP (ESC/POS port usually 9100) */
  networkHost?: string;
  networkPort?: number;
  /** Local bridge URL on the counter PC */
  bridgeUrl?: string;
  /**
   * Delay (ms) after customer ticket cut before KOT — professional dual-print pacing.
   * Default 3000.
   */
  jobGapMs?: number;
};

export const DEFAULT_JOB_GAP_MS = 3000;

export function getJobGapMs(): number {
  const n = loadPrinterPrefs().jobGapMs;
  if (typeof n === "number" && Number.isFinite(n) && n >= 500 && n <= 15_000) return n;
  return DEFAULT_JOB_GAP_MS;
}

export function loadPrinterPrefs(): PrinterLocalPrefs {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}") as PrinterLocalPrefs;
  } catch {
    return {};
  }
}

export function savePrinterPrefs(prefs: PrinterLocalPrefs) {
  if (typeof window === "undefined") return;
  localStorage.setItem(KEY, JSON.stringify(prefs));
}

export function mergePrintSettings(settings: ShopSettingsDTO): ShopSettingsDTO {
  const prefs = loadPrinterPrefs();
  const preferred = prefs.printMode || settings.printMode;
  return {
    ...settings,
    paperWidth: prefs.paperWidth || settings.paperWidth,
    // iPhone / unsupported browsers → SYSTEM (AirPrint), never stuck on Bluetooth
    printMode: coercePrintModeForDevice(preferred),
  };
}
