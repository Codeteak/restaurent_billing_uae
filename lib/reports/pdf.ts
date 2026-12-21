import PDFDocument from "@react-pdf/pdfkit";
import { formatDubai } from "@/lib/timezone";
import type { FullReport } from "@/lib/reports/full-report";
import type { ShiftReportData } from "@/lib/shift/ledger";

/**
 * Closing report PDF (A4), drawn directly with pdfkit: a busy day (hundreds of bills)
 * renders in well under a second. Built-in Helvetica only — text is folded to Latin-1
 * so nothing prints as boxes.
 */

const C = { ink: "#111827", mute: "#6b7280", line: "#d1d5db", head: "#f3f4f6", green: "#065f46", red: "#991b1b", amber: "#92400e" };
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 34;
const W = PAGE_W - 2 * M;
const BOTTOM = PAGE_H - 46;
const BASE = 8.5;
const SMALL = 7.2;

/** Fold to what the built-in PDF fonts can draw. */
export function pdfText(v: unknown): string {
  return String(v ?? "")
    .replace(/[−–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, "...")
    .replace(/→/g, "->")
    .replace(/[^\x20-\x7e\xa0-\xff\n]/g, "");
}

const money = (n: number) => {
  const v = Math.round(n * 100) / 100;
  const str = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return v < 0 ? `-${str}` : str;
};
const aed = (n: number) => `AED ${money(n)}`;
const less = (n: number) => (Math.round(n * 100) === 0 ? "AED 0.00" : `- AED ${money(n)}`);
const time = (iso: string | null | undefined, p = "h:mm a") => (iso ? formatDubai(new Date(iso), p) : "-");
const dayTime = (iso: string | null | undefined) => time(iso, "dd MMM, h:mm a");
const payName = (m: string) =>
  m === "CASH" ? "Cash" : m === "CARD" ? "Card" : m === "SPLIT" ? "Cash + Card" : pdfText(m);
/** Payment cell; a bill paid both ways shows the two amounts. */
const payCell = (x: { method: string; cash: number; card: number }): string | Line[] =>
  x.method === "SPLIT"
    ? [{ text: "Cash" }, { text: money(x.cash), small: true }, { text: "Card" }, { text: money(x.card), small: true }]
    : payName(x.method);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function differenceText(v: number | null): { text: string; color: string } {
  if (v == null) return { text: "Not counted", color: C.mute };
  const f = Math.round(v * 100);
  if (f === 0) return { text: "Exact - no difference", color: C.green };
  return f > 0
    ? { text: `${aed(v)} more than expected`, color: C.amber }
    : { text: `${aed(-v)} less than expected`, color: C.red };
}

/** One line inside a table cell; `amount` is drawn right-aligned at the cell's end. */
type Line = { text: string; amount?: string; small?: boolean; bold?: boolean; color?: string };
type Cell = string | Line[];
type Col = { title: string; width: number; right?: boolean };

const AMOUNT_W = 40;
const PAD = 3;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;

class Writer {
  doc: Doc;
  y = M;
  private repeatHeader: (() => void) | null = null;

  constructor(doc: Doc) {
    this.doc = doc;
  }

  private font(bold?: boolean, size = BASE, color = C.ink) {
    this.doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color);
  }

  height(text: string, width: number, opts: { bold?: boolean; size?: number } = {}) {
    this.font(opts.bold, opts.size);
    return this.doc.heightOfString(pdfText(text) || " ", { width, lineGap: 0.6 });
  }

  write(text: string, x: number, y: number, width: number, o: { bold?: boolean; size?: number; color?: string; align?: "left" | "right" } = {}) {
    this.font(o.bold, o.size, o.color);
    this.doc.text(pdfText(text) || " ", x, y, { width, align: o.align ?? "left", lineGap: 0.6 });
  }

  newPage() {
    this.doc.addPage({ size: "A4", margin: 0 });
    this.y = M;
    this.repeatHeader?.();
  }

  ensure(h: number) {
    if (this.y + h > BOTTOM) this.newPage();
  }

  gap(h: number) {
    this.y += h;
  }

  rule(y = this.y, color = C.line, width = 0.5) {
    this.doc.moveTo(M, y).lineTo(M + W, y).lineWidth(width).strokeColor(color).stroke();
  }

  heading(text: string) {
    this.ensure(48);
    this.gap(10);
    this.write(text, M, this.y, W, { bold: true, size: 11 });
    this.y += 14;
    this.rule(this.y, C.ink, 1);
    this.y += 4;
  }

  explain(text: string) {
    const h = this.height(text, W, { size: SMALL });
    this.ensure(h + 2);
    this.write(text, M, this.y, W, { size: SMALL, color: C.mute });
    this.y += h + 3;
  }

  note(text: string) {
    const h = this.height(text, W - 12) + 10;
    this.ensure(h + 4);
    this.doc.rect(M, this.y, W, h).fillAndStroke("#fffbeb", "#fcd34d");
    this.write(text, M + 6, this.y + 5, W - 12, { color: C.amber });
    this.y += h + 6;
  }

  /** Label (+ grey hint) on the left, value on the right. */
  kv(label: string, value: string, o: { hint?: string; strong?: boolean; color?: string } = {}) {
    const VW = 130;
    const lw = W - VW - 8;
    const h = Math.max(this.height(label, lw, { bold: o.strong }) + (o.hint ? this.height(o.hint, lw, { size: SMALL }) : 0), this.height(value, VW)) + 5;
    this.ensure(h);
    if (o.strong) this.doc.rect(M, this.y, W, h).fill(C.head);
    let ly = this.y + 2.5;
    this.write(label, M + 2, ly, lw, { bold: o.strong });
    ly += this.height(label, lw, { bold: o.strong });
    if (o.hint) this.write(o.hint, M + 2, ly, lw, { size: SMALL, color: C.mute });
    this.write(value, M + W - VW - 2, this.y + 2.5, VW, { bold: true, align: "right", color: o.color });
    this.y += h;
    this.rule();
  }

  private cellHeight(c: Cell, width: number) {
    const lines: Line[] = typeof c === "string" ? [{ text: c }] : c;
    return lines.reduce(
      (s, l) => s + this.height(l.text, width - (l.amount ? AMOUNT_W + 2 : 0), { bold: l.bold, size: l.small ? SMALL : BASE }),
      0
    );
  }

  private drawCell(c: Cell, x: number, y: number, width: number, right?: boolean) {
    const lines: Line[] = typeof c === "string" ? [{ text: c }] : c;
    let cy = y;
    for (const l of lines) {
      const tw = width - (l.amount ? AMOUNT_W + 2 : 0);
      const size = l.small ? SMALL : BASE;
      this.write(l.text, x, cy, tw, { bold: l.bold, size, color: l.color ?? (l.small ? C.mute : C.ink), align: right ? "right" : "left" });
      if (l.amount) this.write(l.amount, x + width - AMOUNT_W, cy, AMOUNT_W, { size, align: "right" });
      cy += this.height(l.text, tw, { bold: l.bold, size });
    }
  }

  table(cols: Col[], rows: Cell[][], empty: string) {
    const total = cols.reduce((s, c) => s + c.width, 0);
    const widths = cols.map((c) => (c.width / total) * W);
    const xs = widths.map((_, i) => M + widths.slice(0, i).reduce((a, b) => a + b, 0));
    const header = () => {
      const h = Math.max(...cols.map((c, i) => this.height(c.title, widths[i] - 2 * PAD, { bold: true }))) + 6;
      this.doc.rect(M, this.y, W, h).fill(C.head);
      cols.forEach((c, i) => this.write(c.title, xs[i] + PAD, this.y + 3, widths[i] - 2 * PAD, { bold: true, align: c.right ? "right" : "left" }));
      this.y += h;
      this.rule(this.y, C.ink, 0.8);
    };
    this.ensure(40);
    header();
    if (rows.length === 0) {
      this.write(empty, M + PAD, this.y + 3, W, { color: C.mute, size: BASE });
      this.y += 15;
      return;
    }
    this.repeatHeader = header;
    for (const r of rows) {
      const h = Math.max(...r.map((c, i) => this.cellHeight(c, widths[i] - 2 * PAD))) + 5;
      this.ensure(h);
      r.forEach((c, i) => this.drawCell(c, xs[i] + PAD, this.y + 2.5, widths[i] - 2 * PAD, cols[i].right));
      this.y += h;
      this.rule();
    }
    this.repeatHeader = null;
  }
}

function sessionBlock(w: Writer, r: ShiftReportData, index: number) {
  const d = differenceText(r.status === "CLOSED" ? r.variance : null);
  const cashBills = r.cash.sales + r.cash.edits + r.cash.voids;
  w.ensure(200);
  const title = `Session ${index + 1}: opened ${dayTime(r.openedAt)} by ${r.openedBy}${
    r.closedAt ? ` - closed ${dayTime(r.closedAt)}${r.closedBy ? ` by ${r.closedBy}` : ""}` : " - STILL OPEN"
  }`;
  w.gap(4);
  w.write(title, M, w.y, W, { bold: true });
  w.y += w.height(title, W, { bold: true }) + 2;
  w.kv("Cash in the drawer at the start", aed(r.openingCash));
  w.kv("+ Cash bills", aed(cashBills), { hint: "Cash sales, including bill changes and cancellations" });
  w.kv("- Cash refunds (returns)", less(-r.cash.refunds));
  w.kv("+ Cash put in", aed(r.cash.cashIn));
  w.kv("- Cash taken out", less(r.cash.cashOut));
  w.kv("= Cash that should be in the drawer", aed(r.cash.expected), { strong: true });
  w.kv("Cash counted at close", r.countedCash == null ? "Not counted yet" : aed(r.countedCash));
  if (r.earlierCounts?.length) w.kv("Earlier counts that did not match", r.earlierCounts.map(aed).join(", "));
  w.kv("Difference", d.text, { strong: true, color: d.color });
  w.kv("Card total (should match the card machine)", aed(r.card.net), {
    hint: "Card bills, plus changes and cancellations of card bills, minus card refunds",
  });
  if (r.openingNote) w.kv("Note at start", r.openingNote);
  if (r.closingNote) w.kv("Note at close", r.closingNote);
  w.gap(6);
}

function draw(doc: Doc, r: FullReport) {
  const w = new Writer(doc);
  const sl = r.sales;

  // Header
  w.write(r.shop.name, M, w.y, W, { bold: true, size: 16 });
  w.y += 20;
  const contact = [r.shop.address, [r.shop.phone && `Phone ${r.shop.phone}`, r.shop.trn && `TRN ${r.shop.trn}`].filter(Boolean).join("   ")]
    .filter(Boolean)
    .join("\n");
  if (contact) {
    w.write(contact, M, w.y, W, { size: SMALL, color: C.mute });
    w.y += w.height(contact, W, { size: SMALL }) + 6;
  }
  w.write(r.title, M, w.y, W, { bold: true, size: 13 });
  w.y += 17;
  w.write(`${r.kind === "RANGE" ? "Business days" : "Business day"}: ${r.businessDateLabel}`, M, w.y, W, { bold: true });
  w.y += 12;
  w.write(`Covers: ${r.periodLabel}`, M, w.y, W, { size: SMALL, color: C.mute });
  w.y += 10;
  w.write(`Downloaded: ${formatDubai(new Date(r.generatedAt), "dd MMM yyyy, h:mm a")} by ${r.generatedBy}`, M, w.y, W, { size: SMALL, color: C.mute });
  w.y += 14;
  for (const n of r.notes) w.note(n);

  // Headline boxes
  const boxes: Array<[string, string]> = [
    ["Net sales", aed(sl.net)],
    ["Cash (net)", aed(r.payments.cash.net)],
    ["Card (net)", aed(r.payments.card.net)],
    ["Bills", String(sl.bills)],
  ];
  const bw = (W - 18) / 4;
  boxes.forEach(([l, v], i) => {
    const x = M + i * (bw + 6);
    doc.rect(x, w.y, bw, 38).lineWidth(0.8).strokeColor(C.line).stroke();
    w.write(l, x + 6, w.y + 5, bw - 12, { size: SMALL, color: C.mute });
    w.write(v, x + 6, w.y + 17, bw - 12, { bold: true, size: 12 });
  });
  w.y += 44;

  // 1. Sales summary
  w.heading("1. Sales summary");
  w.explain("All amounts include 5% VAT unless it says otherwise. Cancelled (voided) bills are not counted.");
  w.kv("Number of bills", String(sl.bills));
  w.kv("Gross sales", aed(sl.gross), { hint: "Menu price of everything sold, before discounts and returns" });
  w.kv(`Less: discounts given (${plural(sl.discountBills, "bill")})`, less(sl.discounts));
  w.kv("= Total charged on bills", aed(sl.billed), { hint: "What customers were charged (cash + card)" });
  w.kv(`Less: returns / refunds (${plural(sl.returnsCount, "return")})`, less(sl.returns));
  w.kv("= Net sales", aed(sl.net), { strong: true, hint: "Gross sales - discounts - returns. This is the money the shop kept." });
  w.kv("VAT included in net sales (5%)", aed(sl.vat));
  w.kv("Net sales without VAT", aed(sl.netExclVat));
  if (sl.packaging) w.kv("Packaging charges (included above)", aed(sl.packaging));
  if (sl.extra) w.kv("Extra charges (included above)", aed(sl.extra));
  w.kv("Average bill (net sales / bills)", aed(sl.averageBill));
  w.kv(`Cancelled (voided) bills: ${sl.voidCount}`, aed(sl.voidTotal), { hint: "Not included in any total above - see section 5" });
  w.kv("Bills of this period changed after printing (edited)", String(sl.editedBills), { hint: "Every change is listed in section 6" });

  // 2. Cash and card
  w.heading("2. Cash and card");
  const refundCell = (n: number, c: number) => (n ? `-${money(n)} (${c})` : "0.00");
  w.table(
    [
      { title: "Payment", width: 20 },
      { title: "Bills", width: 12, right: true },
      { title: "Charged on bills", width: 24, right: true },
      { title: "Refunds", width: 22, right: true },
      { title: "Net", width: 22, right: true },
    ],
    [
      ...(["cash", "card"] as const).map((k) => [
        k === "cash" ? "Cash" : "Card",
        String(r.payments[k].bills),
        money(r.payments[k].billed),
        refundCell(r.payments[k].refunds, r.payments[k].refundsCount),
        money(r.payments[k].net),
      ]),
      [
        [{ text: "Total", bold: true }],
        [{ text: String(sl.bills), bold: true }],
        [{ text: money(r.payments.cash.billed + r.payments.card.billed), bold: true }],
        [{ text: refundCell(r.payments.cash.refunds + r.payments.card.refunds, sl.returnsCount), bold: true }],
        [{ text: money(r.payments.cash.net + r.payments.card.net), bold: true }],
      ],
    ],
    ""
  );
  if (sl.splitBills) {
    w.explain(`${plural(sl.splitBills, "bill")} paid part in cash and part by card: counted in both rows, but only once in the total.`);
  }

  // Ranges: one row per business day
  if (r.kind === "RANGE") {
    w.gap(8);
    w.ensure(40);
    w.write(`Day by day (${plural(r.days.length, "day")} with sales)`, M, w.y, W, { bold: true });
    w.y += 13;
    w.explain("Net = gross - discounts - returns. Cash and card are after refunds.");
    w.table(
      [
        { title: "Business day", width: 17 },
        { title: "Bills", width: 8, right: true },
        { title: "Gross", width: 13, right: true },
        { title: "Discounts", width: 12, right: true },
        { title: "Returns", width: 12, right: true },
        { title: "Net", width: 14, right: true },
        { title: "Cash", width: 12, right: true },
        { title: "Card", width: 12, right: true },
      ],
      [
        ...r.days.map((d) => [
          d.label,
          String(d.bills),
          money(d.gross),
          d.discounts ? `-${money(d.discounts)}` : "0.00",
          d.returns ? `-${money(d.returns)}` : "0.00",
          [{ text: money(d.net), bold: true }],
          money(d.cash),
          money(d.card),
        ]),
        ...(r.days.length > 1
          ? [
              [
                [{ text: "Total", bold: true }],
                [{ text: String(sl.bills), bold: true }],
                [{ text: money(sl.gross), bold: true }],
                [{ text: sl.discounts ? `-${money(sl.discounts)}` : "0.00", bold: true }],
                [{ text: sl.returns ? `-${money(sl.returns)}` : "0.00", bold: true }],
                [{ text: money(sl.net), bold: true }],
                [{ text: money(r.payments.cash.net), bold: true }],
                [{ text: money(r.payments.card.net), bold: true }],
              ] as Cell[],
            ]
          : []),
      ],
      "No sales in this period."
    );
  }

  // 3. Cash drawer
  w.heading(`3. Cash drawer${r.kind !== "SESSION" ? ` (${plural(r.sessions.length, "session")})` : ""}`);
  w.explain(
    "The drawer counts money when it actually moved, so a bill changed or returned later is counted in the session where the money was paid in or out."
  );
  if (r.sessions.length === 0) {
    w.write("No session was opened.", M, w.y, W, { color: C.mute });
    w.y += 14;
  }
  r.sessions.forEach((x, i) => sessionBlock(w, x, i));
  if (r.kind !== "SESSION" && r.sessions.length > 1) {
    const dv = differenceText(r.drawer.variance);
    w.kv("All sessions: cash that should be in the drawer", aed(r.drawer.expected), { strong: true });
    w.kv("All sessions: cash counted", r.drawer.counted == null ? "Not counted yet" : aed(r.drawer.counted));
    w.kv("All sessions: difference", dv.text, { color: dv.color });
    w.kv("All sessions: card total", aed(r.drawer.cardTotal));
  }

  // 4. All bills
  w.heading(`4. All bills (${r.bills.length})`);
  w.explain("Item prices are menu prices (with add-ons). Bill total = items - discount + charges.");
  w.table(
    [
      { title: "Bill no.", width: 15 },
      { title: "Time", width: 9 },
      { title: "By", width: 11 },
      { title: "Pay", width: 6 },
      { title: "Items", width: 39 },
      { title: "Discount", width: 9, right: true },
      { title: "Total", width: 11, right: true },
    ],
    r.bills.map((b) => [
      [
        { text: b.number },
        { text: `Token ${b.token}${b.status === "EDITED" ? " - edited" : ""}`, small: true },
        ...(b.returned ? [{ text: `Returned ${money(b.returned)}`, small: true, color: C.red }] : []),
      ],
      time(b.at),
      b.by,
      payCell(b),
      [
        ...b.items.flatMap((it): Line[] => [
          { text: `${it.qty} x ${it.name}`, amount: money(it.amount) },
          ...(it.addons ? [{ text: `   + ${it.addons}`, small: true }] : []),
        ]),
        ...(b.packaging ? [{ text: "Packaging", amount: money(b.packaging) }] : []),
        ...(b.extra ? [{ text: b.extraLabel || "Extra charge", amount: money(b.extra) }] : []),
        ...(b.customer ? [{ text: `Customer: ${b.customer}`, small: true }] : []),
      ],
      b.discount ? [{ text: `-${money(b.discount)}` }, { text: b.discountLabel ?? "", small: true }] : "-",
      [{ text: money(b.total), bold: true }],
    ]),
    "No bills."
  );
  if (r.bills.length) {
    w.kv(`Total of ${plural(r.bills.length, "bill")} (cash + card, before returns)`, aed(r.bills.reduce((a, b) => a + b.total, 0)), { strong: true });
  }

  // 5. Voids
  w.heading(`5. Cancelled (voided) bills (${r.voids.length})`);
  w.explain('Cancelled bills are not counted in sales. "Earlier bill" = made before this period but cancelled during it.');
  w.table(
    [
      { title: "Bill no.", width: 16 },
      { title: "Made", width: 18 },
      { title: "Cancelled", width: 22 },
      { title: "Pay", width: 7 },
      { title: "Amount", width: 11, right: true },
      { title: "Reason", width: 26 },
    ],
    r.voids.map((v) => [
      [{ text: v.number }, ...(v.earlier ? [{ text: `Earlier bill (${v.earlier})`, small: true, color: C.amber }] : [])],
      [{ text: time(v.madeAt) }, { text: v.madeBy, small: true }],
      v.voidedAt ? [{ text: dayTime(v.voidedAt) }, { text: v.voidedBy ?? "", small: true }] : "-",
      payCell(v),
      money(v.total),
      v.reason,
    ]),
    "No bills were cancelled."
  );

  // 6. Edits
  w.heading(`6. Bills changed after printing (${plural(r.edits.length, "change")} on ${plural(new Set(r.edits.map((e) => e.number)).size, "bill")})`);
  w.explain(
    'Each row is one change. "0.00" means items or the payment type changed but the total did not. "Earlier bill" = a bill from before this period that was changed during it.'
  );
  w.table(
    [
      { title: "Bill no.", width: 17 },
      { title: "Changed at", width: 17 },
      { title: "By", width: 16 },
      { title: "Before", width: 17, right: true },
      { title: "After", width: 17, right: true },
      { title: "Change", width: 16, right: true },
    ],
    r.edits.map((e) => [
      [{ text: e.number }, ...(e.earlier ? [{ text: `Earlier bill (${e.earlier})`, small: true, color: C.amber }] : [])],
      dayTime(e.at),
      e.by,
      e.splitBefore ? [{ text: money(e.before) }, { text: e.splitBefore, small: true }] : `${money(e.before)} ${payName(e.methodBefore)}`,
      e.splitAfter ? [{ text: money(e.after) }, { text: e.splitAfter, small: true }] : `${money(e.after)} ${payName(e.methodAfter)}`,
      `${e.after - e.before > 0 ? "+" : ""}${money(e.after - e.before)}`,
    ]),
    "No bills were changed."
  );

  // 7. Returns
  w.heading(`7. Returns / refunds (${r.returns.length})`);
  w.table(
    [
      { title: "Bill no.", width: 15 },
      { title: "Time", width: 15 },
      { title: "By", width: 11 },
      { title: "Items returned", width: 28 },
      { title: "Paid by", width: 7 },
      { title: "Refund", width: 9, right: true },
      { title: "Reason", width: 15 },
    ],
    r.returns.map((x) => [
      x.number,
      dayTime(x.at),
      x.by,
      x.items.map((i) => ({ text: `${i.qty} x ${i.name}`, amount: money(i.amount) })),
      payCell(x),
      [{ text: money(x.amount), bold: true }],
      x.reason,
    ]),
    "No returns."
  );

  // 8. Cash in / out
  w.heading(`8. Cash put in / taken out (${r.cashMoves.length})`);
  w.table(
    [
      { title: "Time", width: 18 },
      { title: "Type", width: 14 },
      { title: "By", width: 18 },
      { title: "Amount", width: 15, right: true },
      { title: "What for", width: 35 },
    ],
    r.cashMoves.map((m) => [dayTime(m.at), m.type === "IN" ? "Put in" : "Taken out", m.by, money(m.amount), m.reason]),
    "No cash was put in or taken out."
  );

  // 9. Items sold
  w.heading(`9. Items sold (${r.products.length})`);
  w.explain("Quantity sold minus returned, at menu price (with add-ons). Discounts are shown in section 1.");
  w.table(
    [
      { title: "Item", width: 48 },
      { title: "Category", width: 26 },
      { title: "Qty", width: 10, right: true },
      { title: "Amount", width: 16, right: true },
    ],
    r.products.map((p) => [p.name, p.category, String(p.qty), money(p.amount)]),
    "No items sold."
  );
  if (r.products.length) {
    w.kv(
      `Items total at menu price${sl.packaging || sl.extra ? " (packaging and extra charges not included)" : ""}`,
      aed(r.products.reduce((a, p) => a + p.amount, 0)),
      { strong: true }
    );
  }

  // 10. Add-ons
  if (r.addons.length) {
    w.heading(`10. Add-ons sold (${r.addons.length})`);
    w.explain("Already included in the item amounts above. 0.00 = a free choice.");
    w.table(
      [
        { title: "Add-on", width: 64 },
        { title: "Qty", width: 16, right: true },
        { title: "Menu price", width: 20, right: true },
      ],
      r.addons.map((a) => [a.name, String(a.qty), money(a.amount)]),
      ""
    );
  }

  w.ensure(20);
  w.gap(12);
  w.write("End of report. Business day runs 5:00 AM to 5:00 AM (Dubai time).", M, w.y, W, { size: SMALL, color: C.mute });

  // Footer on every page
  const range = doc.bufferedPageRange();
  const footer = `${r.shop.name} - ${r.title} - ${r.businessDateLabel}`;
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    w.write(footer, M, PAGE_H - 28, W * 0.75, { size: SMALL, color: C.mute });
    w.write(`Page ${i + 1} of ${range.count}`, M + W * 0.75, PAGE_H - 28, W * 0.25, { size: SMALL, color: C.mute, align: "right" });
  }
}

export async function renderClosingReportPdf(r: FullReport): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    margin: 0,
    bufferPages: true,
    info: { Title: pdfText(`${r.title} - ${r.businessDateLabel}`), Author: pdfText(r.shop.name), Creator: "Billing" },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(Buffer.from(c)));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  draw(doc, r);
  doc.flushPages?.();
  doc.end();
  return done;
}

export function closingReportFileName(r: FullReport): string {
  const shop = pdfText(r.shop.name).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "shop";
  if (r.kind === "DAY") return `${shop}-daily-closing-${r.businessDate}.pdf`;
  if (r.kind === "RANGE") return `${shop}-sales-${r.businessDate}-to-${r.businessDateTo}.pdf`;
  const at = r.sessions[0]?.openedAt ? formatDubai(new Date(r.sessions[0].openedAt), "HHmm") : "";
  return `${shop}-session-${r.businessDate}-${at}.pdf`;
}
