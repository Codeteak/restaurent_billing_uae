/** Minimal ESC/POS text encoder with chunked BLE-friendly writes + paper cut. */

const ESC = 0x1b;
const GS = 0x1d;

export type EscPosCut = "partial" | "full" | "none";

/** Symbols a code-page-437 thermal printer cannot print → plain ASCII look-alikes. */
const PRINTER_SAFE: Record<string, string> = {
  "↑": "^", "↓": "v", "→": "->", "←": "<-", "×": "x", "–": "-", "—": "-", "…": "...",
  "‘": "'", "’": "'", "“": '"', "”": '"', "\u00a0": " ", "•": "*",
};
const PRINTER_SAFE_RE = new RegExp(`[${Object.keys(PRINTER_SAFE).join("")}]`, "g");

/** Replace known symbols; other text (e.g. Arabic names) is passed through unchanged. */
export function toPrinterText(text: string): string {
  return text.replace(PRINTER_SAFE_RE, (c) => PRINTER_SAFE[c] ?? c);
}

/**
 * Encode receipt text as ESC/POS.
 * Professional POS: feed + partial cut between tickets; full cut optional on last.
 */
export function encodeEscPos(
  text: string,
  opts?: { cut?: EscPosCut; feedLines?: number }
): Uint8Array {
  const cut = opts?.cut ?? "partial";
  const feedLines = opts?.feedLines ?? 3;

  const init = [ESC, 0x40];
  const alignLeft = [ESC, 0x61, 0x00];
  const body = new TextEncoder().encode(toPrinterText(text));
  const feeds = new Array(Math.max(0, feedLines)).fill(0x0a);

  // GS V 66 n = feed n units then partial cut; GS V 65 n = full cut
  const cutBytes =
    cut === "none"
      ? []
      : cut === "full"
        ? [GS, 0x56, 0x41, 0x00]
        : [GS, 0x56, 0x42, 0x00];

  const out = new Uint8Array(
    init.length + alignLeft.length + body.length + feeds.length + cutBytes.length
  );
  let o = 0;
  out.set(init, o);
  o += init.length;
  out.set(alignLeft, o);
  o += alignLeft.length;
  out.set(body, o);
  o += body.length;
  out.set(feeds, o);
  o += feeds.length;
  if (cutBytes.length) out.set(cutBytes, o);
  return out;
}

export async function writeChunks(
  write: (chunk: BufferSource) => Promise<void>,
  data: Uint8Array,
  chunkSize = 80,
  delayMs = 30
) {
  for (let i = 0; i < data.length; i += chunkSize) {
    const chunk = data.slice(i, i + chunkSize);
    await write(chunk);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }
}

/**
 * Conservative print-time estimate for a text ticket on a BLE/USB thermal printer:
 * ~3.75 mm per text line at ~50 mm/s (slow end of cheap 58 mm printers) ≈ 75 ms/line.
 * Printers print while data still streams in, so the real finish is
 * max(send time, print time).
 */
export const PRINT_MS_PER_LINE = 75;

export function estimatePrintMs(text: string, feedLines = 3): number {
  const lines = text.split("\n").length + feedLines;
  return lines * PRINT_MS_PER_LINE;
}

/**
 * How long to wait after the last byte of a ticket was handed to the printer before
 * sending the next one, so the gap is measured from when the paper is actually done
 * (time to tear / cut), not from when the bytes were sent.
 */
export function waitBeforeNextTicketMs(text: string, sendElapsedMs: number, gapMs: number): number {
  const stillPrinting = Math.max(0, estimatePrintMs(text) - Math.max(0, sendElapsedMs));
  return stillPrinting + Math.max(0, gapMs);
}
