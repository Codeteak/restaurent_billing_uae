"use client";

import { encodeEscPos, writeChunks } from "./escpos";

let device: USBDevice | null = null;

/** USB printer class + common ESC/POS vendor IDs (best-effort). */
const FILTERS: USBDeviceFilter[] = [
  { classCode: 7 }, // Printer
  { vendorId: 0x04b8 }, // Epson
  { vendorId: 0x0519 }, // Star
  { vendorId: 0x154f }, // SNBC / common Chinese
  { vendorId: 0x0483 }, // STMicro (many clones)
  { vendorId: 0x0416 }, // Winbond / clones
  { vendorId: 0x1a86 }, // QinHeng (CH340 boards)
  { vendorId: 0x067b }, // Prolific
];

export function getUsbStatus() {
  return {
    supported: typeof navigator !== "undefined" && !!navigator.usb,
    connected: !!(device && device.opened),
    deviceName: device?.productName || (device ? `USB ${device.vendorId.toString(16)}` : undefined),
  };
}

export async function connectUsbPrinter(): Promise<{ ok: boolean; error?: string; name?: string }> {
  if (!navigator.usb) {
    return { ok: false, error: "WebUSB not supported — use Chrome/Edge on HTTPS, or System Print" };
  }
  try {
    device = await navigator.usb.requestDevice({ filters: FILTERS });
    await device.open();
    if (device.configuration === null) {
      await device.selectConfiguration(1);
    }
    // Claim first interface that looks usable
    const iface =
      device.configuration?.interfaces.find((i) =>
        i.alternates.some((a) => a.interfaceClass === 7 || a.endpoints.some((e) => e.direction === "out"))
      ) || device.configuration?.interfaces[0];
    if (!iface) {
      return { ok: false, error: "No USB interface found on printer" };
    }
    await device.claimInterface(iface.interfaceNumber);
    return {
      ok: true,
      name: device.productName || `USB 0x${device.vendorId.toString(16)}`,
    };
  } catch (e) {
    device = null;
    return { ok: false, error: e instanceof Error ? e.message : "USB connect cancelled/failed" };
  }
}

export async function disconnectUsbPrinter() {
  try {
    if (device?.opened) await device.close();
  } catch {
    /* ignore */
  }
  device = null;
}

function findOutEndpoint(dev: USBDevice): { interfaceNumber: number; endpointNumber: number } | null {
  const cfg = dev.configuration;
  if (!cfg) return null;
  for (const iface of cfg.interfaces) {
    for (const alt of iface.alternates) {
      const ep = alt.endpoints.find((e) => e.direction === "out" && e.type === "bulk");
      if (ep) {
        return { interfaceNumber: iface.interfaceNumber, endpointNumber: ep.endpointNumber };
      }
    }
  }
  return null;
}

export async function printViaUsb(
  text: string,
  opts?: { cut?: "partial" | "full" | "none" }
): Promise<{ ok: boolean; error?: string }> {
  if (!device?.opened) {
    return { ok: false, error: "USB printer not connected" };
  }
  const ep = findOutEndpoint(device);
  if (!ep) return { ok: false, error: "No USB OUT endpoint on printer" };

  try {
    // Ensure interface claimed (reconnect after sleep)
    try {
      await device.claimInterface(ep.interfaceNumber);
    } catch {
      /* may already be claimed */
    }
    const data = encodeEscPos(text, { cut: opts?.cut ?? "partial", feedLines: 3 });
    await writeChunks(
      async (chunk) => {
        await device!.transferOut(ep.endpointNumber, chunk);
      },
      data,
      64,
      20
    );
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "USB print failed" };
  }
}
