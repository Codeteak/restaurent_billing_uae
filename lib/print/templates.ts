import type { KotLineDiff, OrderDTO, ShopSettingsDTO } from "@/lib/types";
import { CHARS_PER_LINE, type PrintJob } from "./types";
import { formatDubai } from "@/lib/timezone";

function padLine(width: number, left: string, right: string) {
  const space = Math.max(1, width - left.length - right.length);
  return left + " ".repeat(space) + right;
}

function center(width: number, text: string) {
  const t = text.slice(0, width);
  const pad = Math.max(0, Math.floor((width - t.length) / 2));
  return " ".repeat(pad) + t;
}

function divider(width: number, char = "-") {
  return char.repeat(width);
}

function wrapRtlSafe(text: string, width: number): string[] {
  const t = (text || "").trim();
  if (!t) return [];
  if (t.length <= width) return [t];
  const lines: string[] = [];
  let rest = t;
  while (rest.length > width) {
    lines.push(rest.slice(0, width));
    rest = rest.slice(width);
  }
  if (rest) lines.push(rest);
  return lines;
}

export function renderCustomerReceipt(order: OrderDTO, settings: ShopSettingsDTO): string {
  const w = CHARS_PER_LINE[settings.paperWidth];
  const lines: string[] = [];
  lines.push(center(w, settings.shopName));
  if (settings.shopNameAr) lines.push(center(w, settings.shopNameAr));
  lines.push(center(w, "TAX INVOICE"));
  if (settings.address) {
    for (const part of wrapRtlSafe(settings.address, w)) lines.push(center(w, part));
  }
  if (settings.phone) lines.push(center(w, settings.phone));
  lines.push(center(w, `TRN: ${settings.trn}`));
  lines.push(divider(w));
  lines.push(`Invoice #: ${order.orderNumber}`);
  lines.push(`Token: ${order.tokenNumber}`);
  lines.push(`Date: ${formatDubai(new Date(order.createdAt))}`);
  if (order.customerName) lines.push(`Customer: ${order.customerName}`);
  if (order.customerPhone) lines.push(`Phone: ${order.customerPhone}`);
  lines.push(`Payment: ${order.paymentMethod}`);
  lines.push(divider(w));

  for (const item of order.items) {
    lines.push(...wrapRtlSafe(item.name, w));
    if (item.nameAlt) lines.push(...wrapRtlSafe(item.nameAlt, w));
    lines.push(
      padLine(
        w,
        `${item.qty} x ${Number(item.unitPrice).toFixed(2)}`,
        Number(item.lineTotal).toFixed(2)
      )
    );
  }

  lines.push(divider(w));
  lines.push(padLine(w, "Subtotal (Excl VAT)", Number(order.subtotalExclTax).toFixed(2)));
  lines.push(padLine(w, "VAT", Number(order.totalTax).toFixed(2)));
  lines.push(padLine(w, "GRAND TOTAL AED", Number(order.grandTotal).toFixed(2)));
  lines.push(divider(w));
  lines.push(center(w, "Thank you / شكراً"));
  lines.push("");
  lines.push("");
  return lines.join("\n");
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
  lines.push(center(w, `TOKEN #${order.tokenNumber}`));
  lines.push(center(w, order.orderNumber));
  lines.push(center(w, formatDubai(new Date(order.updatedAt || order.createdAt))));
  lines.push(divider(w, "="));

  if (revised && diffs) {
    for (const d of diffs.filter((x) => x.change !== "UNCHANGED")) {
      const tag =
        d.change === "ADDED"
          ? "[+]"
          : d.change === "REMOVED"
            ? "[-]"
            : d.change === "INCREASED"
              ? "[↑]"
              : "[↓]";
      const qtyLabel =
        d.previousQty != null && d.change !== "ADDED" && d.change !== "REMOVED"
          ? `${d.previousQty}->${d.qty}`
          : String(d.qty);
      lines.push(`${tag} ${qtyLabel}x ${d.name}`);
      if (d.nameAlt) lines.push(`    ${d.nameAlt}`);
    }
  } else {
    for (const item of order.items) {
      lines.push(`${item.qty}x ${item.name}`);
      if (item.nameAlt) lines.push(`    ${item.nameAlt}`);
    }
  }

  if (order.kitchenNotes) {
    lines.push(divider(w));
    lines.push("NOTES:");
    lines.push(...wrapRtlSafe(order.kitchenNotes, w));
  }
  lines.push(divider(w, "="));
  lines.push("");
  lines.push("");
  return lines.join("\n");
}

export function renderReturnReceipt(
  order: OrderDTO,
  settings: ShopSettingsDTO,
  totals: { subtotalExclTax: string; totalTax: string; grandTotal: string; reason?: string }
): string {
  const w = CHARS_PER_LINE[settings.paperWidth];
  const lines: string[] = [];
  lines.push(center(w, settings.shopName));
  lines.push(center(w, "RETURN / REFUND"));
  lines.push(center(w, `TRN: ${settings.trn}`));
  lines.push(divider(w));
  lines.push(`Order: ${order.orderNumber}`);
  lines.push(`Date: ${formatDubai(new Date())}`);
  if (totals.reason) lines.push(...wrapRtlSafe(`Reason: ${totals.reason}`, w));
  lines.push(divider(w));
  lines.push(padLine(w, "Net (Excl VAT)", totals.subtotalExclTax));
  lines.push(padLine(w, "VAT", totals.totalTax));
  lines.push(padLine(w, "REFUND AED", totals.grandTotal));
  lines.push(divider(w));
  lines.push("");
  return lines.join("\n");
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
