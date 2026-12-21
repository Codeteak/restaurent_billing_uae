import type { KotLineDiff, LineModifier, OrderDTO, ShopSettingsDTO } from "@/lib/types";
import { formatModifier } from "@/lib/modifiers";
import { isSplitPayment, paymentLabel, paymentParts } from "@/lib/payments";
import { CHARS_PER_LINE, TOKEN_LINE_RE, isNarrowPaper, tokenText, type PrintJob } from "./types";
import { formatDubai } from "@/lib/timezone";

export const MONEY_WIDTH = 10; // e.g. " 99999.99"

function money(value: number | string): string {
  const n = Number(value);
  return (Number.isFinite(n) ? n : 0).toFixed(2).padStart(MONEY_WIDTH, " ");
}

function clip(text: string, max: number): string {
  const t = (text || "").trimEnd();
  if (max <= 0) return "";
  if (t.length <= max) return t;
  if (max <= 1) return t.slice(0, max);
  // ASCII "." — a "…" becomes "..." on thermal printers and would overflow the line
  return `${t.slice(0, max - 1)}.`;
}

/** Left/right columns that NEVER exceed `width` — right column reserved for prices. */
export function columns(width: number, left: string, right: string, rightWidth = MONEY_WIDTH): string {
  const r = right.trim();
  // Amounts are never clipped — the label gives way instead
  const rw = Math.min(Math.max(rightWidth, r.length), width - 2);
  const lw = Math.max(1, width - rw - 1);
  const L = clip(left, lw).padEnd(lw, " ");
  const R = clip(r, rw).padStart(rw, " ");
  return `${L} ${R}`;
}

function leftRoom(width: number): number {
  return Math.max(1, width - Math.min(MONEY_WIDTH, width - 2) - 1);
}

function center(width: number, text: string) {
  const t = clip(text, width);
  const pad = Math.max(0, Math.floor((width - t.length) / 2));
  return `${" ".repeat(pad)}${t}`.padEnd(width, " ");
}

function divider(width: number, char = "-") {
  return char.repeat(width);
}

/** Wrap without overflowing; prefers spaces, else hard-break. */
export function wrapText(text: string, width: number): string[] {
  const raw = (text || "").trim();
  if (!raw) return [];
  if (raw.length <= width) return [raw];

  const out: string[] = [];
  let rest = raw;
  while (rest.length > width) {
    let breakAt = rest.lastIndexOf(" ", width);
    if (breakAt < Math.floor(width / 3)) breakAt = width;
    out.push(rest.slice(0, breakAt).trimEnd());
    rest = rest.slice(breakAt).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

/** Wrap with a hanging indent so a wrapped word never looks like a new line item. */
function hangingWrap(text: string, width: number, firstIndent: string, restIndent: string): string[] {
  return wrapText(text, width - restIndent.length).map((part, i) => (i === 0 ? firstIndent : restIndent) + part);
}

/** Add-ons are per dish: with 2+ of the dish, say "(each)" so the kitchen makes every one. */
const eachLabel = (dishQty: number) => (dishQty > 1 ? " (each)" : "");

/** Pad every line to the paper width; only over-long lines are clipped (keeps centering/indent). */
function finishLines(lines: string[], width: number): string {
  return lines.map((l) => (l.length > width ? clip(l, width) : l).padEnd(width, " ")).join("\n");
}

function metaLine(width: number, label: string, value: string) {
  const prefix = `${label}: `;
  const room = Math.max(1, width - prefix.length);
  return `${prefix}${clip(value, room)}`;
}

type ReturnTotals = NonNullable<PrintJob["returnTotals"]>;
/** Invoice line or credit-note line (credit amounts are negative). */
type ReceiptItem = Pick<
  OrderDTO["items"][number],
  "name" | "qty" | "taxRate" | "lineBaseExclTax" | "lineTax" | "lineTotal"
> & { nameAlt?: string | null; modifiers?: LineModifier[]; discount?: string; discountTax?: string };

const fils = (v: string | number | undefined) => Math.round(Number(v || 0) * 100);
const filsStr = (f: number) => (f / 100).toFixed(2);

/**
 * Line amounts BEFORE the bill discount. Stored lines are after their share of the
 * discount; the receipt prints the normal price per item and one "Discount" line, so
 * items − discount + charges = total, and the VAT column adds up the same way.
 */
function beforeDiscount<T extends ReceiptItem>(item: T): T {
  const d = fils(item.discount);
  if (d === 0) return item;
  const dTax = fils(item.discountTax);
  return {
    ...item,
    lineTotal: filsStr(fils(item.lineTotal) + d),
    lineTax: filsStr(fils(item.lineTax) + dTax),
    lineBaseExclTax: filsStr(fils(item.lineBaseExclTax) + d - dTax),
  };
}

/** "Discount 10%" / "Discount" (AED amount). */
export function discountLabel(type: string | null | undefined, value: string | number | undefined): string {
  if (type === "PERCENT") return `Discount ${Number(value || 0).toString()}%`;
  return "Discount";
}

/** "+ Add On Chicken Patty x2 +10.00" — price per dish; included choices show no price. */
function modifierPriceLabel(m: LineModifier): string {
  return `+ ${formatModifier(m)}${m.price > 0 ? ` +${(m.price * m.qty).toFixed(2)}` : ""}`;
}

/**
 * Add-on lines under a dish. Wrapped text hangs under the add-on name, not under the "+".
 * - Receipt (withPrice): "  + Extra Patty x2 +10.00" — per dish; "2 x 63.00" below shows the
 *   dish price incl. add-ons, so no "(each)" needed and nothing extra lands in the amount column.
 * - KOT: no prices; "(each)" when the dish qty is 2+ so the kitchen makes every one.
 */
function modifierLines(
  width: number,
  mods: LineModifier[] | undefined,
  withPrice: boolean,
  dishQty = 1
): string[] {
  if (!mods?.length) return [];
  const out: string[] = [];
  for (const m of mods) {
    const label = withPrice ? modifierPriceLabel(m) : `+ ${formatModifier(m)}${eachLabel(dishQty)}`;
    out.push(...hangingWrap(label, width, "  ", "    "));
  }
  return out;
}

/** Dish price before add-ons, e.g. Smash Burg 39.00 when "2 x 63.00" includes +24 add-ons. */
function dishBasePrice(item: ReceiptItem): string | null {
  if (!item.modifiers?.length) return null;
  const addOnFils = item.modifiers.reduce((sum, m) => sum + Math.round(m.price * 100) * m.qty, 0);
  if (addOnFils <= 0) return null;
  const unitFils = Math.round((Math.abs(Number(item.lineTotal)) / Math.max(1, item.qty)) * 100);
  return ((unitFils - addOnFils) / 100).toFixed(2);
}

/**
 * Unit price printed VAT-inclusive (|lineTotal| / qty) so `qty × unit = line total`
 * for both modes; the VAT line below shows the net base and the VAT in the total.
 */
function lineUnitGross(item: ReceiptItem): string {
  return (Math.abs(Number(item.lineTotal)) / Math.max(1, item.qty)).toFixed(2);
}

function lineVatLabel(item: ReceiptItem): string {
  const rate = Number(item.taxRate);
  if (!(rate > 0)) return "VAT 0% (zero-rated)";
  return `VAT ${rate}% on net ${Number(item.lineBaseExclTax).toFixed(2)}`;
}

function itemBlock(width: number, item: ReceiptItem): string[] {
  const lines: string[] = [];
  const base = dishBasePrice(item);
  lines.push(...hangingWrap(base ? `${item.name} ${base}` : item.name, width, "", "  "));
  if (item.nameAlt) lines.push(...wrapText(item.nameAlt, width));
  lines.push(...modifierLines(width, item.modifiers, true, item.qty));
  lines.push(columns(width, `${item.qty} x ${lineUnitGross(item)}`, money(item.lineTotal)));
  const vat = `  ${lineVatLabel(item)}`;
  if (vat.length <= leftRoom(width)) {
    lines.push(columns(width, vat, money(item.lineTax)));
  } else if (Number(item.taxRate) === 0) {
    lines.push(columns(width, "  VAT 0% zero-rated", money(item.lineTax)));
  } else {
    // Narrow paper: keep the net amount whole on its own line instead of clipping it
    lines.push(columns(width, `  VAT ${Number(item.taxRate)}%`, money(item.lineTax)));
    lines.push(`    on net ${Number(item.lineBaseExclTax).toFixed(2)}`);
  }
  return lines;
}

export const TAX_INVOICE_TITLE = "TAX INVOICE";
export const TAX_INVOICE_TITLE_AR = "فاتورة ضريبية";
export const CREDIT_NOTE_TITLE = "TAX CREDIT NOTE";
export const CREDIT_NOTE_TITLE_AR = "إشعار دائن ضريبي";

/** Short, stable credit note reference from the Return id. */
export function creditNoteNumber(returnId: string | undefined): string | null {
  return returnId ? `CN-${returnId.slice(-8).toUpperCase()}` : null;
}

/** Under the total of a bill paid part cash, part card. */
function splitRows(order: OrderDTO): Array<[string, string]> {
  if (!isSplitPayment(order)) return [];
  const { cashFils, cardFils } = paymentParts(order);
  return [
    ["Paid in cash", filsStr(cashFils)],
    ["Paid by card", filsStr(cardFils)],
  ];
}

/** Under the refund of such a bill: only the parts that are given back. */
function refundRows(totals: ReturnTotals): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ["Back in cash", totals.refundCash ?? "0"],
    ["Back to card", totals.refundCard ?? "0"],
  ];
  return rows.filter(([, v]) => Number(v) > 0).map(([l, v]) => [l, filsStr(-fils(v))]);
}

const rowsHtml = (rows: Array<[string, string]>) =>
  rows.map(([l, v]) => `<div class="row"><span>${l}</span><span class="amt">${v}</span></div>`).join("");

export function renderCustomerReceipt(order: OrderDTO, settings: ShopSettingsDTO): string {
  const w = CHARS_PER_LINE[settings.paperWidth];
  const narrow = isNarrowPaper(settings.paperWidth);
  const lines: string[] = [];

  lines.push(center(w, settings.shopName));
  if (settings.shopNameAr) lines.push(center(w, settings.shopNameAr));
  if (settings.address) {
    for (const part of wrapText(settings.address, w)) lines.push(center(w, part));
  }
  if (settings.phone) lines.push(center(w, settings.phone));
  if (settings.trn?.trim()) lines.push(center(w, `TRN ${settings.trn.trim()}`));
  lines.push(center(w, TAX_INVOICE_TITLE));
  lines.push(center(w, TAX_INVOICE_TITLE_AR));
  lines.push(divider(w));

  lines.push(center(w, tokenText(order.tokenNumber)));
  lines.push(metaLine(w, "Invoice #", order.orderNumber));
  lines.push(metaLine(w, "Date", formatDubai(new Date(order.createdAt))));
  if (order.customerName) lines.push(metaLine(w, "Customer", order.customerName));
  if (order.customerPhone) lines.push(metaLine(w, "Phone", order.customerPhone));
  lines.push(metaLine(w, "Pay", paymentLabel(order)));
  lines.push(divider(w));

  for (const item of order.items) {
    lines.push(...itemBlock(w, beforeDiscount(item)));
  }

  if (fils(order.discountGross) > 0) {
    lines.push(columns(w, discountLabel(order.discountType, order.discountValue), money(-Number(order.discountGross))));
    lines.push(columns(w, "  VAT incl.", money(-Number(order.discountTax || 0))));
  }

  if (Number(order.packagingGross) > 0) {
    lines.push(columns(w, "Packaging", money(order.packagingGross)));
    lines.push(columns(w, "  VAT incl.", money(order.packagingTax)));
  }
  if (Number(order.extraChargeGross) > 0) {
    const label = (order.extraChargeLabel || "Extra charge").trim() || "Extra charge";
    lines.push(columns(w, clip(label, Math.max(8, w - 10)), money(order.extraChargeGross)));
    lines.push(columns(w, "  VAT incl.", money(order.extraChargeTax)));
  }

  lines.push(divider(w));
  lines.push(
    columns(w, narrow ? "Subtotal excl." : "Subtotal (Excl VAT)", money(order.subtotalExclTax))
  );
  lines.push(columns(w, narrow ? "VAT AED" : "Total VAT AED", money(order.totalTax)));
  lines.push(columns(w, narrow ? "TOTAL AED" : "GRAND TOTAL AED", money(order.grandTotal)));
  for (const [label, amount] of splitRows(order)) lines.push(columns(w, label, amount));
  lines.push(divider(w));
  lines.push(center(w, "Thank you / شكراً"));
  lines.push(center(w, "Powered by Codeteak"));
  lines.push("");
  lines.push("");
  return finishLines(lines, w);
}

/** A bill can store a name up to 120 characters; the kitchen ticket only has room for this many lines of it. */
export const KOT_NAME_MAX_LINES = 2;

/**
 * Customer name under the token, centred and wrapped to the paper (max KOT_NAME_MAX_LINES lines,
 * the rest is cut with a trailing "."). Nothing for no name, or the "Customer" placeholder a
 * phone-only bill is given. Thermal printers cannot print Arabic: that part is dropped later by
 * the ESC/POS encoder (a mixed name keeps its Latin part), system print keeps it.
 */
function kotCustomerLines(width: number, customerName: string | null | undefined): string[] {
  const name = (customerName || "").replace(/\s+/g, " ").trim();
  if (!name || name.toLowerCase() === "customer") return [];
  const parts = wrapText(name, width);
  if (parts.length > KOT_NAME_MAX_LINES) {
    const kept = parts.slice(0, KOT_NAME_MAX_LINES);
    const last = kept[KOT_NAME_MAX_LINES - 1]!;
    kept[KOT_NAME_MAX_LINES - 1] = last.length >= width ? `${last.slice(0, width - 1)}.` : `${last}.`;
    return kept.map((p) => center(width, p));
  }
  return parts.map((p) => center(width, p));
}

export function renderKot(
  order: OrderDTO,
  settings: ShopSettingsDTO,
  revised: boolean,
  diffs?: KotLineDiff[]
): string {
  const w = CHARS_PER_LINE[settings.paperWidth];
  const lines: string[] = [];
  lines.push(center(w, settings.shopName));
  lines.push(center(w, revised ? "*** REVISED KOT ***" : "NEW ORDER"));
  lines.push(center(w, tokenText(order.tokenNumber)));
  lines.push(...kotCustomerLines(w, order.customerName));
  lines.push(center(w, order.orderNumber));
  lines.push(center(w, formatDubai(new Date(order.updatedAt || order.createdAt))));
  lines.push(divider(w, "="));

  if (revised && diffs) {
    // Cancellations first: the kitchen stops those before making the new ones.
    const changed = diffs.filter((x) => x.change !== "UNCHANGED");
    const ordered = [
      ...changed.filter((x) => x.change === "REMOVED" || x.change === "DECREASED"),
      ...changed.filter((x) => x.change === "ADDED" || x.change === "INCREASED"),
    ];
    for (const d of ordered) {
      // Plain ASCII words: thermal printers (code page 437) cannot print arrows
      const tag =
        d.change === "ADDED"
          ? "[ADD]"
          : d.change === "REMOVED"
            ? "[CANCEL]"
            : d.change === "INCREASED"
              ? "[MORE]"
              : "[LESS]";
      const qtyLabel =
        d.change === "REMOVED"
          ? String(d.previousQty ?? d.qty) // how many to stop, never "0x"
          : d.previousQty != null && d.change !== "ADDED"
            ? `${d.previousQty}->${d.qty}`
            : String(d.qty);
      lines.push(...hangingWrap(`${tag} ${qtyLabel}x ${d.name}`, w, "", "    "));
      if (d.nameAlt) lines.push(...wrapText(`  ${d.nameAlt}`, w));
      lines.push(...modifierLines(w, d.modifiers, false, Math.max(d.qty, d.previousQty ?? 0)));
    }
  } else {
    for (const item of order.items) {
      lines.push(...hangingWrap(`${item.qty}x ${item.name}`, w, "", "    "));
      if (item.nameAlt) lines.push(...wrapText(`  ${item.nameAlt}`, w));
      lines.push(...modifierLines(w, item.modifiers, false, item.qty));
    }
  }

  if (order.kitchenNotes) {
    lines.push(divider(w));
    lines.push(clip("NOTES:", w));
    lines.push(...wrapText(order.kitchenNotes, w));
  }
  lines.push(divider(w, "="));
  lines.push("");
  lines.push("");
  return finishLines(lines, w);
}

export function renderReturnReceipt(
  order: OrderDTO,
  settings: ShopSettingsDTO,
  totals: ReturnTotals
): string {
  const w = CHARS_PER_LINE[settings.paperWidth];
  const narrow = isNarrowPaper(settings.paperWidth);
  const lines: string[] = [];
  lines.push(center(w, settings.shopName));
  if (settings.shopNameAr) lines.push(center(w, settings.shopNameAr));
  if (settings.address) {
    for (const part of wrapText(settings.address, w)) lines.push(center(w, part));
  }
  if (settings.phone) lines.push(center(w, settings.phone));
  if (settings.trn?.trim()) lines.push(center(w, `TRN ${settings.trn.trim()}`));
  lines.push(center(w, CREDIT_NOTE_TITLE));
  lines.push(center(w, CREDIT_NOTE_TITLE_AR));
  lines.push(divider(w));
  lines.push(center(w, tokenText(order.tokenNumber)));
  const cn = creditNoteNumber(totals.returnId);
  if (cn) lines.push(metaLine(w, "Credit Note #", cn));
  lines.push(metaLine(w, "Orig. Invoice", order.orderNumber));
  lines.push(metaLine(w, "Date", formatDubai(totals.returnedAt ? new Date(totals.returnedAt) : new Date())));
  if (totals.reason) lines.push(...wrapText(`Reason: ${totals.reason}`, w));
  lines.push(divider(w));
  for (const item of totals.lines ?? []) {
    lines.push(...itemBlock(w, beforeDiscount(item)));
  }
  const returnDiscountFils = (totals.lines ?? []).reduce((s, l) => s + fils(l.discount), 0);
  if (returnDiscountFils !== 0) {
    const returnDiscountTax = (totals.lines ?? []).reduce((s, l) => s + fils(l.discountTax), 0);
    lines.push(columns(w, "Less discount", money(filsStr(-returnDiscountFils))));
    lines.push(columns(w, "  VAT incl.", money(filsStr(-returnDiscountTax))));
  }
  if (totals.packagingGross && Math.abs(Number(totals.packagingGross)) > 0) {
    lines.push(columns(w, "Packaging", money(totals.packagingGross)));
  }
  if (totals.extraChargeGross && Math.abs(Number(totals.extraChargeGross)) > 0) {
    const label = (totals.extraChargeLabel || "Extra charge").trim() || "Extra charge";
    lines.push(columns(w, clip(label, Math.max(8, w - 10)), money(totals.extraChargeGross)));
  }
  lines.push(columns(w, narrow ? "Net excl." : "Net (Excl VAT)", money(totals.subtotalExclTax)));
  lines.push(columns(w, narrow ? "VAT AED" : "Total VAT AED", money(totals.totalTax)));
  lines.push(columns(w, "REFUND AED", money(totals.grandTotal)));
  for (const [label, amount] of refundRows(totals)) lines.push(columns(w, label, amount));
  lines.push(divider(w));
  lines.push("");
  return finishLines(lines, w);
}

export function renderPrintJob(job: PrintJob): string {
  if (job.kind === "Z_REPORT") return job.zReportText || "";
  if (!job.order) return "";
  if (job.kind === "CUSTOMER") return renderCustomerReceipt(job.order, job.settings);
  if (job.kind === "RETURN") {
    return renderReturnReceipt(
      job.order,
      job.settings,
      job.returnTotals || {
        subtotalExclTax: "0.00",
        totalTax: "0.00",
        grandTotal: "0.00",
      }
    );
  }
  return renderKot(job.order, job.settings, job.kind === "REVISED_KOT", job.kotDiffs);
}

/** Browser/system print: HTML layout so amounts never overlap (CSS columns). */
export function renderPrintJobHtml(job: PrintJob): string {
  const text = renderPrintJob(job);
  if (job.kind === "Z_REPORT" || !job.order) {
    return `<pre class="receipt-pre">${escapeHtml(text)}</pre>`;
  }

  if (job.kind === "CUSTOMER") return renderCustomerReceiptHtml(job.order, job.settings);
  if (job.kind === "RETURN") {
    return renderReturnReceiptHtml(
      job.order,
      job.settings,
      job.returnTotals || {
        subtotalExclTax: "0.00",
        totalTax: "0.00",
        grandTotal: "0.00",
      }
    );
  }
  // KOT: the ticket text as it is, with the token line swapped for the big one
  const pre = (t: string) => (t ? `<pre class="receipt-pre">${escapeHtml(t)}</pre>` : "");
  const m = TOKEN_LINE_RE.exec(text);
  if (!m) return pre(text);
  const after = text.slice(m.index + m[0].length).replace(/^\n/, "");
  return `<div class="ticket">${pre(text.slice(0, m.index))}${tokenHtml(m[1]!)}${pre(after)}</div>`;
}

/** Token on its own centred line, bold and larger than the rest. */
function tokenHtml(token: number | string): string {
  return `<div class="token">${escapeHtml(tokenText(token))}</div>`;
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function itemsHtml(items: ReceiptItem[]): string {
  return items
    .map(
      (item) => `
      <div class="item">
        <div class="item-name">${escapeHtml(item.name)}${
          dishBasePrice(item) ? ` <span class="muted">${dishBasePrice(item)}</span>` : ""
        }</div>
        ${item.nameAlt ? `<div class="item-alt" dir="rtl">${escapeHtml(item.nameAlt)}</div>` : ""}
        ${(item.modifiers ?? [])
          .map(
            (m) =>
              // Price inline (per dish), not in the amount column that adds up to the total
              `<div class="small">&nbsp;&nbsp;${escapeHtml(modifierPriceLabel(m))}</div>`
          )
          .join("")}
        <div class="row">
          <span class="muted">${item.qty}&nbsp;×&nbsp;${lineUnitGross(item)}</span>
          <span class="amt">${Number(item.lineTotal).toFixed(2)}</span>
        </div>
        <div class="row small muted">
          <span>${escapeHtml(lineVatLabel(item))}</span>
          <span class="amt">${Number(item.lineTax).toFixed(2)}</span>
        </div>
      </div>`
    )
    .join("");
}

function renderCustomerReceiptHtml(order: OrderDTO, settings: ShopSettingsDTO): string {
  const items = itemsHtml(order.items.map(beforeDiscount));

  return `
  <div class="receipt">
    <div class="center bold">${escapeHtml(settings.shopName)}</div>
    ${settings.shopNameAr ? `<div class="center" dir="rtl">${escapeHtml(settings.shopNameAr)}</div>` : ""}
    ${settings.address ? `<div class="center small">${escapeHtml(settings.address)}</div>` : ""}
    ${settings.phone ? `<div class="center small">${escapeHtml(settings.phone)}</div>` : ""}
    ${settings.trn?.trim() ? `<div class="center small">TRN ${escapeHtml(settings.trn.trim())}</div>` : ""}
    <div class="center title">${TAX_INVOICE_TITLE}</div>
    <div class="center" dir="rtl">${TAX_INVOICE_TITLE_AR}</div>
    <hr/>
    ${tokenHtml(order.tokenNumber)}
    <div class="row"><span>Invoice #</span><span class="mono">${escapeHtml(order.orderNumber)}</span></div>
    <div class="row"><span>Date</span><span class="small">${escapeHtml(formatDubai(new Date(order.createdAt)))}</span></div>
    ${order.customerName ? `<div class="row"><span>Customer</span><span>${escapeHtml(order.customerName)}</span></div>` : ""}
    ${order.customerPhone ? `<div class="row"><span>Phone</span><span>${escapeHtml(order.customerPhone)}</span></div>` : ""}
    <div class="row"><span>Pay</span><span>${escapeHtml(paymentLabel(order))}</span></div>
    <hr/>
    ${items}
    ${
      fils(order.discountGross) > 0
        ? `<div class="row"><span>${escapeHtml(discountLabel(order.discountType, order.discountValue))}</span><span class="amt">-${Number(order.discountGross).toFixed(2)}</span></div>
           <div class="row small muted"><span>VAT incl.</span><span class="amt">-${Number(order.discountTax || 0).toFixed(2)}</span></div>`
        : ""
    }
    ${
      Number(order.packagingGross) > 0
        ? `<div class="row"><span>Packaging</span><span class="amt">${Number(order.packagingGross).toFixed(2)}</span></div>
           <div class="row small muted"><span>VAT incl.</span><span class="amt">${Number(order.packagingTax).toFixed(2)}</span></div>`
        : ""
    }
    ${
      Number(order.extraChargeGross) > 0
        ? `<div class="row"><span>${escapeHtml(order.extraChargeLabel || "Extra charge")}</span><span class="amt">${Number(order.extraChargeGross).toFixed(2)}</span></div>
           <div class="row small muted"><span>VAT incl.</span><span class="amt">${Number(order.extraChargeTax).toFixed(2)}</span></div>`
        : ""
    }
    <hr/>
    <div class="row"><span>Subtotal excl. VAT</span><span class="amt">${Number(order.subtotalExclTax).toFixed(2)}</span></div>
    <div class="row"><span>Total VAT AED</span><span class="amt">${Number(order.totalTax).toFixed(2)}</span></div>
    <div class="row total"><span>GRAND TOTAL AED</span><span class="amt">${Number(order.grandTotal).toFixed(2)}</span></div>
    ${rowsHtml(splitRows(order))}
    <hr/>
    <div class="center small">Thank you / شكراً</div>
    <div class="center small">Powered by Codeteak</div>
  </div>`;
}

function renderReturnReceiptHtml(
  order: OrderDTO,
  settings: ShopSettingsDTO,
  totals: ReturnTotals
): string {
  const cn = creditNoteNumber(totals.returnId);
  const returnedAt = totals.returnedAt ? new Date(totals.returnedAt) : new Date();
  return `
  <div class="receipt">
    <div class="center bold">${escapeHtml(settings.shopName)}</div>
    ${settings.shopNameAr ? `<div class="center" dir="rtl">${escapeHtml(settings.shopNameAr)}</div>` : ""}
    ${settings.address ? `<div class="center small">${escapeHtml(settings.address)}</div>` : ""}
    ${settings.phone ? `<div class="center small">${escapeHtml(settings.phone)}</div>` : ""}
    ${settings.trn?.trim() ? `<div class="center small">TRN ${escapeHtml(settings.trn.trim())}</div>` : ""}
    <div class="center title">${CREDIT_NOTE_TITLE}</div>
    <div class="center" dir="rtl">${CREDIT_NOTE_TITLE_AR}</div>
    <hr/>
    ${tokenHtml(order.tokenNumber)}
    ${cn ? `<div class="row"><span>Credit Note #</span><span class="mono">${escapeHtml(cn)}</span></div>` : ""}
    <div class="row"><span>Orig. Invoice</span><span class="mono">${escapeHtml(order.orderNumber)}</span></div>
    <div class="row"><span>Date</span><span class="small">${escapeHtml(formatDubai(returnedAt))}</span></div>
    ${totals.reason ? `<div class="small">Reason: ${escapeHtml(totals.reason)}</div>` : ""}
    <hr/>
    ${itemsHtml((totals.lines ?? []).map(beforeDiscount))}
    ${
      (totals.lines ?? []).some((l) => fils(l.discount) !== 0)
        ? `<div class="row"><span>Less discount</span><span class="amt">${filsStr(-(totals.lines ?? []).reduce((s, l) => s + fils(l.discount), 0))}</span></div>`
        : ""
    }
    ${
      totals.packagingGross && Math.abs(Number(totals.packagingGross)) > 0
        ? `<div class="row"><span>Packaging</span><span class="amt">${Number(totals.packagingGross).toFixed(2)}</span></div>`
        : ""
    }
    ${
      totals.extraChargeGross && Math.abs(Number(totals.extraChargeGross)) > 0
        ? `<div class="row"><span>${escapeHtml(totals.extraChargeLabel || "Extra charge")}</span><span class="amt">${Number(totals.extraChargeGross).toFixed(2)}</span></div>`
        : ""
    }
    <div class="row"><span>Net excl. VAT</span><span class="amt">${escapeHtml(Number(totals.subtotalExclTax).toFixed(2))}</span></div>
    <div class="row"><span>Total VAT AED</span><span class="amt">${escapeHtml(Number(totals.totalTax).toFixed(2))}</span></div>
    <div class="row total"><span>REFUND AED</span><span class="amt">${escapeHtml(Number(totals.grandTotal).toFixed(2))}</span></div>
    ${rowsHtml(refundRows(totals))}
    <hr/>
  </div>`;
}
