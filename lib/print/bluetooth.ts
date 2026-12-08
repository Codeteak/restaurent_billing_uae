"use client";

import { encodeEscPos, writeChunks } from "./escpos";

let device: BluetoothDevice | null = null;
let characteristic: BluetoothRemoteGATTCharacteristic | null = null;

// Common ESC/POS BLE service/characteristic UUIDs (printer-dependent; best-effort)
const SERVICE_UUIDS = [
  "000018f0-0000-1000-8000-00805f9b34fb",
  "49535343-fe7d-4ae5-8fa9-9fafd205e455",
];
const CHAR_UUIDS = [
  "00002af1-0000-1000-8000-00805f9b34fb",
  "49535343-8841-43f4-a8d4-ecbe34729bb3",
];

export function getBluetoothStatus() {
  return {
    supported: typeof navigator !== "undefined" && !!navigator.bluetooth,
    connected: !!(device?.gatt?.connected && characteristic),
    deviceName: device?.name || undefined,
  };
}

export async function connectBluetoothPrinter(): Promise<{ ok: boolean; error?: string; name?: string }> {
  if (!navigator.bluetooth) {
    return {
      ok: false,
      error:
        "Bluetooth printing needs Chrome/Edge on Android or desktop. On iPhone use System print (AirPrint).",
    };
  }
  try {
    device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: SERVICE_UUIDS,
    });
    const server = await device.gatt!.connect();
    let found: BluetoothRemoteGATTCharacteristic | null = null;
    for (const svc of SERVICE_UUIDS) {
      try {
        const service = await server.getPrimaryService(svc);
        for (const cu of CHAR_UUIDS) {
          try {
            found = await service.getCharacteristic(cu);
            break;
          } catch {
            /* try next */
          }
        }
        if (found) break;
      } catch {
        /* try next service */
      }
    }
    if (!found) {
      // Fallback: first writable characteristic
      const services = await server.getPrimaryServices();
      for (const service of services) {
        const chars = await service.getCharacteristics();
        for (const c of chars) {
          if (c.properties.write || c.properties.writeWithoutResponse) {
            found = c;
            break;
          }
        }
        if (found) break;
      }
    }
    if (!found) return { ok: false, error: "No writable BLE characteristic found" };
    characteristic = found;
    return { ok: true, name: device.name || "Bluetooth Printer" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Bluetooth connect failed" };
  }
}

export async function disconnectBluetoothPrinter() {
  try {
    device?.gatt?.disconnect();
  } catch {
    /* ignore */
  }
  device = null;
  characteristic = null;
}

export async function printViaBluetooth(
  text: string,
  opts?: { cut?: "partial" | "full" | "none" }
): Promise<{ ok: boolean; error?: string }> {
  if (!characteristic || !device?.gatt?.connected) {
    return { ok: false, error: "Printer not connected" };
  }
  try {
    const data = encodeEscPos(text, { cut: opts?.cut ?? "partial", feedLines: 3 });
    const write = async (chunk: BufferSource) => {
      if (characteristic!.properties.writeWithoutResponse) {
        await characteristic!.writeValueWithoutResponse(chunk);
      } else {
        await characteristic!.writeValue(chunk);
      }
    };
    await writeChunks(write, data, 80, 40);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Print failed" };
  }
}

/** Reconnect a previously permitted BLE printer (Chrome/Android) without picker. */
export async function tryReconnectBluetoothPrinter(): Promise<{
  ok: boolean;
  error?: string;
  name?: string;
}> {
  if (!navigator.bluetooth?.getDevices) {
    return { ok: false, error: "Auto-reconnect not available" };
  }
  if (characteristic && device?.gatt?.connected) {
    return { ok: true, name: device.name || "Bluetooth Printer" };
  }
  try {
    const devices = await navigator.bluetooth.getDevices();
    for (const d of devices) {
      try {
        device = d;
        const server = await d.gatt!.connect();
        let found: BluetoothRemoteGATTCharacteristic | null = null;
        for (const svc of SERVICE_UUIDS) {
          try {
            const service = await server.getPrimaryService(svc);
            for (const cu of CHAR_UUIDS) {
              try {
                found = await service.getCharacteristic(cu);
                break;
              } catch {
                /* next */
              }
            }
            if (found) break;
          } catch {
            /* next */
          }
        }
        if (!found) {
          const services = await server.getPrimaryServices();
          for (const service of services) {
            const chars = await service.getCharacteristics();
            for (const c of chars) {
              if (c.properties.write || c.properties.writeWithoutResponse) {
                found = c;
                break;
              }
            }
            if (found) break;
          }
        }
        if (found) {
          characteristic = found;
          return { ok: true, name: d.name || "Bluetooth Printer" };
        }
      } catch {
        /* try next permitted device */
      }
    }
    return { ok: false, error: "No previously paired printer — tap Connect" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Reconnect failed" };
  }
}
