"use client";

import type { PrintJob } from "./types";
import { CHARS_PER_LINE, PAPER_WIDTH_MM } from "./types";
import type { PaperWidth } from "@/lib/types";
import { renderPrintJob, renderPrintJobHtml } from "./templates";
import {
  getBluetoothStatus,
  printViaBluetooth,
  tryReconnectBluetoothPrinter,
} from "./bluetooth";
import { getUsbStatus, printViaUsb } from "./usb";
import { printViaNetwork } from "./network";
import {
  coercePrintModeForDevice,
  getPrintCapabilities,
  isSilentPrintMode,
} from "./capabilities";
import { getJobGapMs } from "./localPrefs";
import { waitBeforeNextTicketMs } from "./escpos";
import { toast } from "sonner";

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

type Channel = "BLUETOOTH" | "USB" | "NETWORK" | "SYSTEM";

async function ensureSilentChannel(mode: Channel): Promise<Channel | null> {
  const caps = getPrintCapabilities();
  if (mode === "BLUETOOTH" && caps.bluetooth) {
    if (getBluetoothStatus().connected) return "BLUETOOTH";
    const re = await tryReconnectBluetoothPrinter();
    if (re.ok) return "BLUETOOTH";
    return null;
  }
  if (mode === "USB" && caps.usb) {
    return getUsbStatus().connected ? "USB" : null;
  }
  if (mode === "NETWORK" && !caps.ios) {
    return "NETWORK";
  }
  return null;
}

async function printSilent(
  channel: "BLUETOOTH" | "USB" | "NETWORK",
  text: string,
  isLast: boolean
): Promise<{ ok: boolean; error?: string }> {
  // Partial cut after each ticket; last can still partial (safer on small printers)
  const cut = isLast ? "partial" : "partial";
  if (channel === "BLUETOOTH") return printViaBluetooth(text, { cut });
  if (channel === "USB") return printViaUsb(text, { cut });
  return printViaNetwork(text);
}

/**
 * Professional POS print sequence:
 * 1) Customer bill → ESC/POS feed + cut (silent on BT/USB/Network)
 * 2) Wait jobGapMs (default 3s) for cut/eject
 * 3) Kitchen KOT → cut
 *
 * No app “confirm again” prompts. Silent channels need zero OS dialogs.
 * SYSTEM/AirPrint (iPhone): one Safari sheet per ticket, sequenced with the same delay
 * (Apple does not allow silent print).
 */
/**
 * One printer, one queue: bills created back to back (or a reprint during a gap) wait
 * for the previous batch instead of interleaving BLE writes, which garbles tickets or
 * fails with "GATT operation already in progress".
 */
let printQueue: Promise<unknown> = Promise.resolve();
/** Silent printers: earliest time the next ticket may be sent (previous paper done + gap). */
let silentReadyAt = 0;

export function printJobsSequential(jobs: PrintJob[]): Promise<{ ok: boolean; error?: string }> {
  const run = printQueue.then(
    () => runPrintJobs(jobs),
    () => runPrintJobs(jobs)
  );
  printQueue = run.catch(() => undefined);
  return run;
}

async function runPrintJobs(jobs: PrintJob[]): Promise<{ ok: boolean; error?: string }> {
  const printable = jobs.filter((j) => renderPrintJob(j).trim());
  if (!printable.length) return { ok: true };

  const preferred = coercePrintModeForDevice(printable[0]!.settings.printMode);
  const gap = getJobGapMs();
  const caps = getPrintCapabilities();

  // Prefer silent ESC/POS path when mode supports it
  let channel: Channel = preferred;
  if (isSilentPrintMode(preferred)) {
    const ready = await ensureSilentChannel(preferred as "BLUETOOTH" | "USB" | "NETWORK");
    if (ready) channel = ready;
    else {
      // Not connected — try SYSTEM only after a clear toast (once)
      if (preferred === "BLUETOOTH" || preferred === "USB") {
        toast.message("Printer not connected — using system print. Connect in header for silent POS printing.");
      }
      channel = "SYSTEM";
    }
  } else {
    channel = "SYSTEM";
  }

  if (channel !== "SYSTEM") {
    for (let i = 0; i < printable.length; i += 1) {
      const job = printable[i]!;
      const text = renderPrintJob(job);
      // Previous ticket (this bill's or the last bill's) still printing / in its tear gap
      const wait = silentReadyAt - Date.now();
      if (wait > 0) await sleep(wait);
      const sendStarted = Date.now();
      const res = await printSilent(
        channel as "BLUETOOTH" | "USB" | "NETWORK",
        text,
        i === printable.length - 1
      );
      if (!res.ok) {
        toast.error(res.error || "Print failed");
        // Fall through remaining jobs via system if silent failed mid-way
        const rest = printable.slice(i);
        for (let j = 0; j < rest.length; j += 1) {
          await systemPrint(rest[j]!);
          if (j < rest.length - 1) await sleep(gap);
        }
        return { ok: false, error: res.error };
      }
      // Gap counts from when the paper is done, not when the bytes were sent:
      // the printer is usually still printing when the last BLE chunk is accepted.
      silentReadyAt = Date.now() + waitBeforeNextTicketMs(text, Date.now() - sendStarted, gap);
    }
    return { ok: true };
  }

  // SYSTEM / AirPrint — sequential tickets with delay (not merged; separate cuts at printer)
  for (let i = 0; i < printable.length; i += 1) {
    await systemPrint(printable[i]!);
    if (i < printable.length - 1) {
      if (caps.ios) {
        // Brief pause so first sheet can finish before second print() (still one confirm per ticket)
        await sleep(Math.max(gap, 2000));
      } else {
        await sleep(gap);
      }
    }
  }
  return { ok: true };
}

function printStyles(widthMm: number, chars: number) {
  return `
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
    .ticket { width: fit-content; max-width: 100%; } /* token centred over the KOT text */
    .token {
      margin: 4px auto 6px; padding: 2px 10px 4px; width: fit-content; max-width: 100%;
      border: 3px solid #000; text-align: center; font-weight: 700; page-break-inside: avoid;
    }
    .token-label { display: block; font-size: 14px; line-height: 1.2; letter-spacing: 0.15em; }
    .token-no { display: block; font-size: 48px; line-height: 1; }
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
  `;
}

function openPrintFrame(htmlBody: string, paperWidth: PaperWidth) {
  return new Promise<void>((resolve) => {
    if (typeof document === "undefined") {
      resolve();
      return;
    }

    const widthMm = PAPER_WIDTH_MM[paperWidth];
    const chars = CHARS_PER_LINE[paperWidth];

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
      <style>${printStyles(widthMm, chars)}</style></head><body>${htmlBody}</body></html>`);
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
      setTimeout(done, getPrintCapabilities().ios ? 2800 : 1600);
    };

    setTimeout(runPrint, 180);
  });
}

/** Browser / OS print dialog — AirPrint / installed printers. */
export function systemPrint(job: PrintJob) {
  return openPrintFrame(renderPrintJobHtml(job), job.settings.paperWidth);
}
