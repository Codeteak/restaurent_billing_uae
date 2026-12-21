import type { KotLineDiff, LineModifier, OrderDTO, PaperWidth, PrintMode, ShopSettingsDTO } from "@/lib/types";

export type PrintJobKind = "CUSTOMER" | "KOT" | "REVISED_KOT" | "RETURN" | "Z_REPORT";

/** One returned line on a credit note (amounts negative, as stored). */
export interface ReturnPrintLine {
  name: string;
  nameAlt?: string | null;
  modifiers?: LineModifier[];
  qty: number;
  taxRate: string;
  lineBaseExclTax: string;
  lineTax: string;
  lineTotal: string;
  /** Share of the bill discount on these units (≤ 0); lineTotal is already after it. */
  discount?: string;
  discountTax?: string;
}

export interface PrintJob {
  kind: PrintJobKind;
  order?: OrderDTO;
  settings: ShopSettingsDTO;
  kotDiffs?: KotLineDiff[];
  returnTotals?: {
    subtotalExclTax: string;
    totalTax: string;
    grandTotal: string;
    reason?: string;
    packagingGross?: string;
    extraChargeGross?: string;
    extraChargeLabel?: string | null;
    /** Discount share on the returned items (≤ 0); the refund is already after it. */
    discountGross?: string;
    fullReturn?: boolean;
    /** Split bill only: how much of the refund is cash and how much goes back to the card. */
    refundCash?: string;
    refundCard?: string;
    /** Return row id → printed as the credit note number. */
    returnId?: string;
    returnedAt?: string;
    lines?: ReturnPrintLine[];
  };
  zReportText?: string;
}

export interface PrinterStatus {
  mode: PrintMode;
  paperWidth: PaperWidth;
  connected: boolean;
  deviceName?: string;
}

/**
 * The token's own line on every ticket. Printed larger: the ESC/POS encoder and the HTML
 * print both look for the first line like this (nothing above it is typed by staff).
 */
export const tokenText = (token: number | string) => `TOKEN #${token}`;
export const TOKEN_LINE_RE = /^ *TOKEN #(\d+) *$/m;

export const CHARS_PER_LINE: Record<PaperWidth, number> = {
  MM_56: 30,
  MM_58: 32,
  MM_80: 48,
};

export const PAPER_WIDTH_MM: Record<PaperWidth, number> = {
  MM_56: 56,
  MM_58: 58,
  MM_80: 80,
};

export const PAPER_WIDTH_OPTIONS: ReadonlyArray<readonly [PaperWidth, string]> = [
  ["MM_56", "56mm"],
  ["MM_58", "58mm"],
  ["MM_80", "80mm"],
];

export const isNarrowPaper = (w: PaperWidth) => w !== "MM_80";
