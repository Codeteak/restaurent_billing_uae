"use client";

import type { PaperWidth, PrintMode, ShopSettingsDTO } from "@/lib/types";

const KEY = "uae-pos-printer-prefs";

export type PrinterLocalPrefs = {
  paperWidth?: PaperWidth;
  printMode?: PrintMode;
};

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
  return {
    ...settings,
    paperWidth: prefs.paperWidth || settings.paperWidth,
    printMode: prefs.printMode || settings.printMode,
  };
}
