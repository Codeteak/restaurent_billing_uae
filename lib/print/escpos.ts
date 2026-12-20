/** Minimal ESC/POS text encoder with chunked BLE-friendly writes + paper cut. */

import { TOKEN_LINE_RE } from "./types";

const ESC = 0x1b;
const GS = 0x1d;

export type EscPosCut = "partial" | "full" | "none";

/** Symbols a code-page-437 thermal printer cannot print → plain ASCII look-alikes. */
const PRINTER_SAFE: Record<string, string> = {
  "↑": "^", "↓": "v", "→": "->", "←": "<-", "×": "x", "–": "-", "—": "-", "…": "...",
  "‘": "'", "’": "'", "“": '"', "”": '"', "\u00a0": " ", "•": "*",
};
const PRINTER_SAFE_RE = new RegExp(`[${Object.keys(PRINTER_SAFE).join("")}]`, "g");

/** Arabic letters/forms and direction marks — thermal printers print them as junk. */
const ARABIC_RE =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Thermal printers (code page 437) print Arabic as junk: drop it. A line that was only
 * Arabic (shop name, "فاتورة ضريبية") is removed; a mixed line ("Thank you / شكراً")
 * keeps its English, without the dangling "/", re-centred in the same width.
 * Browser / AirPrint printing keeps Arabic (HTML path, not this one).
 */
export function dropArabic(text: string): string {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (!/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(line)) {
      out.push(line);
      continue;
    }
    const rest = line
      .replace(ARABIC_RE, "")
      .trim()
      .replace(/^[\s/|:\-]+|[\s/|:\-]+$/g, "")
      .trim();
    if (!rest) continue; // the whole line was Arabic
    const width = line.length;
    const wasCentred = /^\s{2,}/.test(line);
    if (!wasCentred || rest.length >= width) out.push(rest);
    else {
      const left = Math.floor((width - rest.length) / 2);
      out.push(" ".repeat(left) + rest + " ".repeat(width - rest.length - left));
    }
  }
  return out.join("\n");
}

/** Text as a thermal printer can print it: symbols → ASCII look-alikes, Arabic removed. */
export function toPrinterText(text: string): string {
  return dropArabic(text.replace(PRINTER_SAFE_RE, (c) => PRINTER_SAFE[c] ?? c));
}

/** Number size: up to 4x the normal letters, smaller only if a long token would not fit. */
const TOKEN_SCALE = 4;
/** Paper lines the big token uses on top of its one text line: "TOKEN" 2 + number 4 - 1. */
const TOKEN_EXTRA_LINES = 5;

/**
 * "TOKEN" in bold double size, then the number 4x, white on black. ESC ! comes before
 * GS ! so a basic printer that ignores GS ! still prints the number in double size.
 */
function tokenBytes(token: string, width: number): number[] {
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const number = ` ${token} `;
  const scale = Math.max(1, Math.min(TOKEN_SCALE, Math.floor(width / number.length)));
  const n = scale - 1;
  return [
    ESC, 0x61, 0x01, // centre
    ESC, 0x21, 0x38, // bold, double height, double width
    ...ascii("TOKEN"), 0x0a,
    GS, 0x21, (n << 4) | n,
    GS, 0x42, 0x01, // white on black
    ...ascii(number),
    GS, 0x42, 0x00,
    0x0a,
    GS, 0x21, 0x00,
    ESC, 0x21, 0x00,
    ESC, 0x61, 0x00,
  ];
}

/** Ticket text as bytes, with the token line replaced by the big one. */
function encodeBody(text: string): Uint8Array {
  const enc = new TextEncoder();
  const m = TOKEN_LINE_RE.exec(text);
  if (!m) return enc.encode(text);
  const after = text.slice(m.index + m[0].length).replace(/^\n/, "");
  return Uint8Array.from([...enc.encode(text.slice(0, m.index)), ...tokenBytes(m[1]!, m[0].length), ...enc.encode(after)]);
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
  const body = encodeBody(toPrinterText(text));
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
  const lines = text.split("\n").length + feedLines + (TOKEN_LINE_RE.test(text) ? TOKEN_EXTRA_LINES : 0);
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
