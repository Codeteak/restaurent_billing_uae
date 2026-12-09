import type { KotLineDiff, OrderDTO, PaperWidth, PrintMode, ShopSettingsDTO } from "@/lib/types";

export type PrintJobKind = "CUSTOMER" | "KOT" | "REVISED_KOT" | "RETURN" | "Z_REPORT";

/** One returned line on a credit note (amounts negative, as stored). */
export interface ReturnPrintLine {
  name: string;
  nameAlt?: string | null;
  qty: number;
  taxRate: string;
  lineBaseExclTax: string;
  lineTax: string;
  lineTotal: string;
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
    fullReturn?: boolean;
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

export const CHARS_PER_LINE: Record<PaperWidth, number> = {
  MM_58: 32,
  MM_80: 48,
};
