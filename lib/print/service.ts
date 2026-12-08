"use client";

import type { PrintJob } from "./types";
import { CHARS_PER_LINE } from "./types";
import { renderPrintJob, renderPrintJobHtml } from "./templates";
import { getBluetoothStatus, printViaBluetooth } from "./bluetooth";
import { getUsbStatus, printViaUsb } from "./usb";
import { printViaNetwork } from "./network";
import { toast } from "sonner";

export async function printJobsSequential(jobs: PrintJob[]): Promise<{ ok: boolean; error?: string }> {
  for (const job of jobs) {
    const text = renderPrintJob(job);
    if (!text.trim()) continue;

    const mode = job.settings.printMode;
    let handled = false;

    if (mode === "BLUETOOTH") {
      const status = getBluetoothStatus();
      if (status.connected) {
        const res = await printViaBluetooth(text);
        if (res.ok) handled = true;
        else toast.message(res.error || "Bluetooth print failed — trying fallback");
      } else {
        toast.message("Bluetooth printer not connected — trying fallback");
      }
    } else if (mode === "USB") {
      const status = getUsbStatus();
      if (status.connected) {
        const res = await printViaUsb(text);
        if (res.ok) handled = true;
        else toast.message(res.error || "USB print failed — trying fallback");
      } else {
        toast.message("USB printer not connected — trying fallback");
      }
    } else if (mode === "NETWORK") {
      const res = await printViaNetwork(text);
      if (res.ok) handled = true;
      else toast.message(res.error || "Network print failed — trying system print");
    }

    if (!handled) {
      // SYSTEM mode, or fallback for any failed direct channel
      await systemPrint(job);
    }

    await new Promise((r) => setTimeout(r, 250));
  }
  return { ok: true };
}

/**
 * Browser / OS print dialog — covers USB & Wi‑Fi printers installed on the device.
 */
export function systemPrint(job: PrintJob) {
  return new Promise<void>((resolve) => {
    if (typeof document === "undefined") {
      resolve();
      return;
    }

    const paperWidth = job.settings.paperWidth;
    const widthMm = paperWidth === "MM_58" ? 58 : 80;
    const chars = CHARS_PER_LINE[paperWidth];
    const htmlBody = renderPrintJobHtml(job);

    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.setAttribute("title", "Print receipt");
    iframe.style.cssText =
      "position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none;";
    document.body.appendChild(iframe);

    const cleanup = () => {
      try {
        iframe.remove();
      } catch {
        /* ignore */
      }
      resolve();
    };

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) {
      cleanup();
      return;
    }

    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"/><title>Print</title>
      <style>
        @page { size: ${widthMm}mm auto; margin: 1.5mm; }
        * { box-sizing: border-box; }
        html, body { margin: 0; padding: 0; background: #fff; color: #000; }
        body {
          width: ${widthMm}mm;
          max-width: ${widthMm}mm;
          overflow: hidden;
          font-family: "Courier New", ui-monospace, Menlo, Consolas, monospace;
        }
        .receipt { width: 100%; font-size: 11px; line-height: 1.35; padding: 0; }
        .receipt-pre {
          margin: 0; padding: 0; width: 100%;
          font-size: calc((${widthMm}mm - 3mm) / ${chars});
          line-height: 1.3; white-space: pre; overflow: hidden;
          font-variant-ligatures: none;
        }
        .center { text-align: center; word-break: break-word; }
        .bold { font-weight: 700; }
        .title { font-weight: 700; margin: 2px 0 4px; letter-spacing: 0.04em; }
        .small { font-size: 10px; }
        .muted { color: #222; }
        .mono { font-variant-numeric: tabular-nums; }
        hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
        .row {
          display: flex; justify-content: space-between; align-items: flex-start;
          gap: 8px; width: 100%;
        }
        .row > span:first-child {
          flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; word-break: break-word;
        }
        .row > .amt, .row > span:last-child {
          flex: 0 0 auto; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap;
        }
        .item { margin: 0 0 6px; }
        .item-name { font-weight: 600; overflow-wrap: anywhere; word-break: break-word; }
        .item-alt { font-size: 10px; overflow-wrap: anywhere; }
        .total { font-weight: 700; font-size: 12px; margin-top: 2px; }
      </style></head><body>${htmlBody}</body></html>`);
    doc.close();

    const win = iframe.contentWindow;
    const runPrint = () => {
      try {
        win?.focus();
        win?.print();
      } catch {
        /* ignore */
      }
      const done = () => {
        win?.removeEventListener("afterprint", done);
        cleanup();
      };
      win?.addEventListener("afterprint", done);
      setTimeout(done, 1500);
    };

    setTimeout(runPrint, 200);
  });
}
