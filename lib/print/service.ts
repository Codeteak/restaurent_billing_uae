"use client";

import type { PrintJob } from "./types";
import { renderPrintJob } from "./templates";
import { getBluetoothStatus, printViaBluetooth } from "./bluetooth";
import { toast } from "sonner";

export async function printJobsSequential(jobs: PrintJob[]): Promise<{ ok: boolean; error?: string }> {
  for (const job of jobs) {
    const text = renderPrintJob(job);
    if (!text.trim()) continue;

    const mode = job.settings.printMode;
    if (mode === "BLUETOOTH") {
      const status = getBluetoothStatus();
      if (!status.connected) {
        toast.message("Printer not connected — using system print");
        await systemPrint(text, job.settings.paperWidth);
      } else {
        const res = await printViaBluetooth(text);
        if (!res.ok) {
          toast.message(res.error || "Bluetooth print failed — using system print");
          await systemPrint(text, job.settings.paperWidth);
        }
      }
    } else {
      await systemPrint(text, job.settings.paperWidth);
    }
    // small gap between jobs for BLE buffer / print dialogs
    await new Promise((r) => setTimeout(r, 250));
  }
  return { ok: true };
}

/**
 * Print via a hidden iframe (avoids about:blank popups from window.open + noopener).
 */
export function systemPrint(text: string, paperWidth: "MM_58" | "MM_80") {
  return new Promise<void>((resolve) => {
    if (typeof document === "undefined") {
      resolve();
      return;
    }

    const widthMm = paperWidth === "MM_58" ? 58 : 80;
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
    doc.write(`<!doctype html><html><head><title>Print</title>
      <style>
        @page { size: ${widthMm}mm auto; margin: 2mm; }
        html, body { margin: 0; padding: 0; }
        body {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 12px;
          white-space: pre-wrap;
          width: ${widthMm}mm;
          color: #000;
          background: #fff;
        }
      </style></head><body>${escapeHtml(text)}</body></html>`);
    doc.close();

    const win = iframe.contentWindow;
    // Wait for layout, then print; remove iframe after dialog closes (or timeout)
    const runPrint = () => {
      try {
        win?.focus();
        win?.print();
      } catch {
        /* ignore */
      }
      // Browsers fire afterprint when dialog closes; also timeout fallback
      const done = () => {
        win?.removeEventListener("afterprint", done);
        cleanup();
      };
      win?.addEventListener("afterprint", done);
      setTimeout(done, 1500);
    };

    // Some browsers need a tick after document.write
    setTimeout(runPrint, 200);
  });
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
