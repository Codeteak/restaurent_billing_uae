import type { ShopSettingsDTO } from "@/lib/types";
import { CHARS_PER_LINE } from "@/lib/print/types";
import { columns } from "@/lib/print/templates";
import { formatBusinessDate, formatDubai } from "@/lib/timezone";
import type { ShiftReportData } from "./ledger";

const m = (n: number) => n.toFixed(2);
const center = (w: number, t: string) => {
  const s = t.length > w ? t.slice(0, w) : t;
  const pad = Math.max(0, Math.floor((w - s.length) / 2));
  return " ".repeat(pad) + s;
};
const rule = (w: number, c = "-") => c.repeat(w);

/** "Over 2.00" / "Short 5.00" / "Exact". */
export function varianceLabel(v: number | null): string {
  if (v == null) return "—";
  if (Math.round(v * 100) === 0) return "Exact";
  return v > 0 ? `Over ${m(v)}` : `Short ${m(-v)}`;
}

/** Session (shift) closing slip for the receipt printer. */
export function renderShiftSlip(r: ShiftReportData, settings: ShopSettingsDTO): string {
  const w = CHARS_PER_LINE[settings.paperWidth];
  const L: string[] = [];
  const row = (label: string, v: number | string) => L.push(columns(w, label, typeof v === "number" ? m(v) : v));
  L.push(center(w, settings.shopName));
  L.push(center(w, r.status === "CLOSED" ? "SESSION CLOSING REPORT" : "SESSION REPORT (OPEN)"));
  L.push(center(w, formatBusinessDate(r.businessDate)));
  L.push(rule(w));
  L.push(`Opened: ${formatDubai(new Date(r.openedAt), "dd MMM HH:mm")} ${r.openedBy}`.slice(0, w));
  if (r.closedAt) L.push(`Closed: ${formatDubai(new Date(r.closedAt), "dd MMM HH:mm")} ${r.closedBy ?? ""}`.slice(0, w));
  L.push(rule(w));
  row("Bills", String(r.bills.count));
  if (r.bills.voided) row("Voided bills", String(r.bills.voided));
  row("Bills total", r.bills.total);
  row("  VAT incl.", r.bills.vat);
  if (r.bills.discount) row(`Discounts (${r.bills.discountBills})`, r.bills.discount);
  if (r.counts.refunds) row(`Returns (${r.counts.refunds})`, r.cash.refunds + r.card.refunds);
  L.push(rule(w));
  L.push("CASH DRAWER");
  row("Opening cash", r.openingCash);
  row("+ Cash sales", r.cash.sales);
  if (r.cash.edits) row("+/- Bill changes", r.cash.edits);
  if (r.cash.voids) row("- Voided", r.cash.voids);
  if (r.cash.refunds) row("- Refunds", r.cash.refunds);
  if (r.cash.cashIn) row("+ Cash in", r.cash.cashIn);
  if (r.cash.cashOut) row("- Cash out", -r.cash.cashOut);
  row("= Expected cash", r.cash.expected);
  if (r.countedCash != null) {
    row("Counted cash", r.countedCash);
    row("Difference", varianceLabel(r.variance));
  }
  L.push(rule(w));
  L.push("CARD");
  row("Card sales", r.card.sales);
  if (r.card.edits) row("+/- Bill changes", r.card.edits);
  if (r.card.voids) row("- Voided", r.card.voids);
  if (r.card.refunds) row("- Refunds", r.card.refunds);
  row("= Card total", r.card.net);
  if (r.movements.length) {
    L.push(rule(w));
    L.push("CASH IN / OUT");
    for (const mv of r.movements) {
      row(`${formatDubai(new Date(mv.at), "HH:mm")} ${mv.type === "IN" ? "In" : "Out"} ${mv.reason}`, mv.type === "IN" ? mv.amount : -mv.amount);
    }
  }
  if (r.closingNote) {
    L.push(rule(w));
    L.push(`Note: ${r.closingNote}`.slice(0, w * 2));
  }
  L.push(rule(w));
  L.push(center(w, `Printed ${formatDubai(new Date(), "dd MMM HH:mm")}`));
  L.push("", "");
  return L.join("\n");
}

export type DailyClosingPrint = {
  businessDate: string;
  sessions: ShiftReportData[];
  totals: { openingCash: number; expectedCash: number; countedCash: number; variance: number | null; cardNet: number; openSessions: number };
  outsideCash: number;
  outsideCard: number;
  check: { applicable: boolean; ok: boolean };
};

export type DaySummaryPrint = {
  grossSales: string;
  netSales: string;
  totalVat: string;
  orderCount: number;
  returnsTotal: string;
  returnsCount: number;
  discountTotal: string;
  discountCount: number;
  packagingGross: string;
  extraChargeGross: string;
  card: string;
  cash: string;
};

/** Daily closing (Z) report: the business day's sales + every session's drawer. */
export function renderDailyClosing(d: DailyClosingPrint, s: DaySummaryPrint, settings: ShopSettingsDTO): string {
  const w = CHARS_PER_LINE[settings.paperWidth];
  const L: string[] = [];
  const row = (label: string, v: number | string) => L.push(columns(w, label, typeof v === "number" ? m(v) : v));
  L.push(center(w, settings.shopName));
  if (settings.trn?.trim()) L.push(center(w, `TRN ${settings.trn.trim()}`));
  L.push(center(w, "DAILY CLOSING REPORT"));
  L.push(center(w, formatBusinessDate(d.businessDate)));
  L.push(center(w, "Business day 05:00 - 05:00"));
  L.push(rule(w));
  row("Bills", String(s.orderCount));
  row("Gross sales", s.grossSales);
  if (Number(s.discountTotal)) row(`  after discounts (${s.discountCount})`, s.discountTotal);
  row(`Returns (${s.returnsCount})`, s.returnsTotal ? `-${s.returnsTotal}` : "0.00");
  row("NET SALES", s.netSales);
  row("  VAT incl.", s.totalVat);
  if (Number(s.packagingGross)) row("  Packaging", s.packagingGross);
  if (Number(s.extraChargeGross)) row("  Extra charges", s.extraChargeGross);
  row("Card bills", s.card);
  row("Cash bills", s.cash);
  L.push(rule(w));
  L.push(`SESSIONS (${d.sessions.length})`);
  for (const r of d.sessions) {
    L.push(
      `${formatDubai(new Date(r.openedAt), "HH:mm")}-${r.closedAt ? formatDubai(new Date(r.closedAt), "HH:mm") : "open"} ${r.openedBy}`.slice(0, w)
    );
    row("  Opening cash", r.openingCash);
    row("  Expected cash", r.cash.expected);
    if (r.countedCash != null) {
      row("  Counted", r.countedCash);
      row("  Difference", varianceLabel(r.variance));
    } else {
      L.push("  NOT CLOSED YET");
    }
    row("  Card total", r.card.net);
  }
  L.push(rule(w));
  row("Total counted cash", d.totals.countedCash);
  row("Total difference", varianceLabel(d.totals.variance));
  row("Total card", d.totals.cardNet);
  if (d.outsideCash || d.outsideCard) {
    row("Outside sessions cash", d.outsideCash);
    row("Outside sessions card", d.outsideCard);
  }
  if (d.totals.openSessions) L.push(`! ${d.totals.openSessions} session(s) still open`.slice(0, w));
  if (d.check.applicable) L.push(d.check.ok ? "Ledger check: OK" : "Ledger check: MISMATCH");
  L.push(rule(w));
  L.push(center(w, `Printed ${formatDubai(new Date(), "dd MMM HH:mm")}`));
  L.push("", "");
  return L.join("\n");
}
