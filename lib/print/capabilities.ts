"use client";

import type { PrintMode } from "@/lib/types";

export type PrintCapabilities = {
  bluetooth: boolean;
  usb: boolean;
  ios: boolean;
  android: boolean;
  desktop: boolean;
  /** Silent ESC/POS possible when a direct channel is available + connected */
  canSilentEscPos: boolean;
  /** Best mode for this device (shop default may still override if supported) */
  recommendedMode: PrintMode;
  systemOnly: boolean;
  summary: string;
};

/** Browser / device print capabilities — drives mode coercion & UX. */
export function getPrintCapabilities(): PrintCapabilities {
  if (typeof navigator === "undefined") {
    return {
      bluetooth: false,
      usb: false,
      ios: false,
      android: false,
      desktop: true,
      canSilentEscPos: false,
      recommendedMode: "SYSTEM",
      systemOnly: true,
      summary: "Server",
    };
  }

  const ua = navigator.userAgent || "";
  const ios =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  const bluetooth = !!navigator.bluetooth;
  const usb = !!(navigator as Navigator & { usb?: unknown }).usb;
  const desktop = !ios && !android;

  let recommendedMode: PrintMode = "SYSTEM";
  if (ios) recommendedMode = "SYSTEM";
  else if (android && bluetooth) recommendedMode = "BLUETOOTH";
  else if (desktop && usb) recommendedMode = "USB";
  else if (desktop) recommendedMode = "NETWORK";
  else if (bluetooth) recommendedMode = "BLUETOOTH";

  const systemOnly = ios || (!bluetooth && !usb && android);
  const canSilentEscPos = bluetooth || usb || desktop;

  let summary = "System / AirPrint";
  if (ios) summary = "iPhone: AirPrint (Safari print sheet)";
  else if (android && bluetooth) summary = "Android: Bluetooth ESC/POS (silent)";
  else if (desktop) summary = "Desktop: USB / Wi‑Fi bridge / System";

  return {
    bluetooth,
    usb,
    ios,
    android,
    desktop,
    canSilentEscPos,
    recommendedMode,
    systemOnly,
    summary,
  };
}

export function coercePrintModeForDevice(mode: PrintMode): PrintMode {
  const caps = getPrintCapabilities();
  if (mode === "BLUETOOTH" && !caps.bluetooth) return "SYSTEM";
  if (mode === "USB" && !caps.usb) return "SYSTEM";
  if (mode === "NETWORK" && caps.ios) return "SYSTEM";
  return mode;
}

/** True when this mode can print without a browser print dialog (once connected). */
export function isSilentPrintMode(mode: PrintMode): boolean {
  const caps = getPrintCapabilities();
  const m = coercePrintModeForDevice(mode);
  if (m === "SYSTEM") return false;
  if (m === "BLUETOOTH") return caps.bluetooth;
  if (m === "USB") return caps.usb;
  if (m === "NETWORK") return !caps.ios;
  return false;
}
