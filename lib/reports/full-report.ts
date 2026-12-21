import type { Prisma, PrismaClient } from "@prisma/client";
import { isSplitPayment, paymentParts, splitText, type PaymentParts } from "@/lib/payments";
import { toFils } from "@/lib/tax/vat";
import { dubaiDateKey, formatBusinessDate, formatDubai, parseDubaiDateInput } from "@/lib/timezone";
import type { ShiftReportData } from "@/lib/shift/ledger";

/**
 * Everything that happened in one business day (05:00 → 05:00) or one session, in plain
 * numbers (AED, 2 dp) — the data behind the downloadable closing PDF.
 *
 * Bills = bills MADE in the day / session, as they stand now (edits applied, voids listed
 * separately). Returns = returns made in the day / session. Same rules as Reports:
 *   Gross sales  = menu price of everything sold (before discounts)
 *   Net sales    = Gross − Discounts − Returns   (= money kept, VAT included)
 */

type Db = PrismaClient | Prisma.TransactionClient;
type Dec = Prisma.Decimal | number | string;

const F = (v: Dec | null | undefined) => toFils(Number(v ?? 0));
const A = (fils: number) => Math.round(fils) / 100;

export type ReportScope =
  | { kind: "DAY"; businessDate: string }
  | { kind: "SESSION"; shiftId: string }
  /** Several business days (keys YYYYMMDD, inclusive) — Reports > Overview. */
  | { kind: "RANGE"; from: string; to: string };

/** Longest range the PDF covers (a month); longer ranges are refused. */
export const MAX_PDF_DAYS = 31;

/** SPLIT = part cash, part card. */
export type ReportPay = "CASH" | "CARD" | "SPLIT";

export type FullReportBill = {
  number: string;
  token: number;
  at: string;
  by: string;
  method: ReportPay;
  /** AED paid each way (a split bill has both). */
  cash: number;
  card: number;
  status: string;
  customer: string | null;
  items: Array<{ name: string; qty: number; addons: string; amount: number }>;
  /** Items at menu price (before discount). */
  itemsTotal: number;
  discount: number;
  discountLabel: string | null;
  packaging: number;
  extra: number;
  extraLabel: string | null;
  vat: number;
  total: number;
  returned: number;
};

export type FullReport = {
  kind: "DAY" | "SESSION" | "RANGE";
  title: string;
  shop: { name: string; address: string; phone: string; trn: string };
  businessDate: string;
  /** Last business day covered (same as businessDate except for a range). */
  businessDateTo: string;
  businessDateLabel: string;
  periodLabel: string;
  generatedAt: string;
  generatedBy: string;
  notes: string[];
  sales: {
    bills: number;
    gross: number;
    discounts: number;
    discountBills: number;
    billed: number;
    returns: number;
    returnsCount: number;
    net: number;
    vat: number;
    netExclVat: number;
    packaging: number;
    extra: number;
    voidCount: number;
    voidTotal: number;
    editedBills: number;
    /** Bills paid part cash, part card (in both payment rows, once in the total). */
    splitBills: number;
    averageBill: number;
  };
  payments: Record<"cash" | "card", { bills: number; billed: number; refunds: number; refundsCount: number; net: number }>;
  sessions: ShiftReportData[];
  drawer: {
    opening: number;
    expected: number;
    counted: number | null;
    variance: number | null;
    cardTotal: number;
    openSessions: number;
  };
  bills: FullReportBill[];
  /** earlier = business day of a bill made before this period (changed / cancelled during it). */
  voids: Array<{ number: string; madeAt: string; madeBy: string; voidedAt: string | null; voidedBy: string | null; method: string; cash: number; card: number; total: number; reason: string; earlier: string | null }>;
  edits: Array<{ number: string; at: string; by: string; before: number; after: number; methodBefore: string; methodAfter: string; splitBefore: string | null; splitAfter: string | null; earlier: string | null }>;
  returns: Array<{ number: string; at: string; by: string; reason: string; method: string; cash: number; card: number; items: Array<{ name: string; qty: number; amount: number }>; amount: number }>;
  cashMoves: Array<{ at: string; type: "IN" | "OUT"; amount: number; reason: string; by: string }>;
  products: Array<{ name: string; category: string; qty: number; amount: number }>;
  addons: Array<{ name: string; qty: number; amount: number }>;
  /** RANGE only: one row per business day that had sales or returns. */
  days: Array<{ label: string; bills: number; gross: number; discounts: number; returns: number; net: number; cash: number; card: number }>;
};

type Mod = { code?: string; name?: string; price?: number | string; qty?: number | string };
const mods = (j: Prisma.JsonValue | null): Mod[] => (Array.isArray(j) ? (j as unknown as Mod[]) : []);

/** Business-day key (YYYYMMDD) → its 05:00 → 05:00 Dubai window in UTC. */
function dayWindow(key: string) {
  const start = parseDubaiDateInput(`${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1);
  return { start, end };
}

export async function loadFullReport(
  db: Db,
  scope: ReportScope,
  ctx: { generatedBy: string; sessions: ShiftReportData[] }
): Promise<FullReport | null> {
  const settings = await db.shopSettings.findUnique({ where: { id: "default" } });
  const shop = {
    name: settings?.shopName ?? "Shop",
    address: settings?.address ?? "",
    phone: settings?.phone ?? "",
    trn: settings?.trn?.trim() ?? "",
  };

  let businessDate: string;
  let periodLabel: string;
  let orderWhere: Prisma.OrderWhereInput;
  let returnWhere: Prisma.ReturnWhereInput;
  let moveWhere: Prisma.ShiftEntryWhereInput;
  /** When the period ran — changes made in it to earlier bills are listed too. */
  let win: { start: Date; end: Date };

  if (scope.kind === "DAY") {
    businessDate = scope.businessDate;
    const { start, end } = dayWindow(businessDate);
    periodLabel = `${formatDubai(start, "EEE dd MMM yyyy, h:mm a")} to ${formatDubai(new Date(end.getTime() + 1), "EEE dd MMM yyyy, h:mm a")}`;
    orderWhere = { createdAt: { gte: start, lte: end } };
    returnWhere = { createdAt: { gte: start, lte: end } };
    moveWhere = { businessDate, kind: { in: ["CASH_IN", "CASH_OUT"] } };
    win = { start, end };
  } else if (scope.kind === "RANGE") {
    businessDate = scope.from;
    const start = dayWindow(scope.from).start;
    const end = dayWindow(scope.to).end;
    periodLabel = `${formatDubai(start, "EEE dd MMM yyyy, h:mm a")} to ${formatDubai(new Date(end.getTime() + 1), "EEE dd MMM yyyy, h:mm a")}`;
    orderWhere = { createdAt: { gte: start, lte: end } };
    returnWhere = { createdAt: { gte: start, lte: end } };
    moveWhere = { businessDate: { gte: scope.from, lte: scope.to }, kind: { in: ["CASH_IN", "CASH_OUT"] } };
    win = { start, end };
  } else {
    const s = ctx.sessions[0];
    if (!s) return null;
    businessDate = s.businessDate;
    periodLabel = `${formatDubai(new Date(s.openedAt), "EEE dd MMM yyyy, h:mm a")} to ${
      s.closedAt ? formatDubai(new Date(s.closedAt), "EEE dd MMM yyyy, h:mm a") : "now (session still open)"
    }`;
    orderWhere = { shiftId: scope.shiftId };
    const refundRows = await db.shiftEntry.findMany({
      where: { shiftId: scope.shiftId, kind: "REFUND", returnId: { not: null } },
      select: { returnId: true },
    });
    returnWhere = { id: { in: refundRows.map((r) => r.returnId!) } };
    moveWhere = { shiftId: scope.shiftId, kind: { in: ["CASH_IN", "CASH_OUT"] } };
    win = { start: new Date(s.openedAt), end: s.closedAt ? new Date(s.closedAt) : new Date() };
  }

  const [orders, returns, moves] = await Promise.all([
    db.order.findMany({
      where: orderWhere,
      orderBy: { createdAt: "asc" },
      include: {
        items: { orderBy: { id: "asc" } },
        createdBy: { select: { name: true } },
        returns: { select: { grandTotal: true } },
      },
    }),
    db.return.findMany({
      where: returnWhere,
      orderBy: { createdAt: "asc" },
      include: {
        items: { orderBy: { id: "asc" } },
        createdBy: { select: { name: true } },
        order: { select: { orderNumber: true, paymentMethod: true, status: true } },
      },
    }),
    db.shiftEntry.findMany({
      where: moveWhere,
      orderBy: { createdAt: "asc" },
      include: { createdBy: { select: { name: true } } },
    }),
  ]);

  const orderIds = orders.map((o) => o.id);
  const [audits, refundEntries] = await Promise.all([
    db.auditLog.findMany({
      where: {
        entityType: "Order",
        action: { in: ["ORDER_EDIT", "ORDER_VOID"] },
        OR: [{ entityId: { in: orderIds } }, { createdAt: { gte: win.start, lte: win.end } }],
      },
      orderBy: { createdAt: "asc" },
      include: { actor: { select: { name: true } } },
    }),
    returns.length
      ? db.shiftEntry.findMany({
          where: { kind: "REFUND", returnId: { in: returns.map((r) => r.id) } },
          select: { returnId: true, method: true, amount: true },
        })
      : Promise.resolve([]),
  ]);
  // Earlier bills that were changed / cancelled during this period
  const ownIds = new Set(orderIds);
  const otherIds = [...new Set(audits.map((a) => a.entityId!).filter((id) => !ownIds.has(id)))];
  const others = otherIds.length
    ? await db.order.findMany({
        where: { id: { in: otherIds } },
        select: { id: true, orderNumber: true, createdAt: true, paymentMethod: true, cashPaid: true, grandTotal: true, status: true, createdBy: { select: { name: true } } },
      })
    : [];
  const otherById = new Map(others.map((o) => [o.id, o]));
  const numberOf = new Map([...orders, ...others].map((o) => [o.id, o.orderNumber]));
  const earlierLabel = (id: string) => {
    const o = otherById.get(id);
    if (!o) return null;
    const k = dubaiDateKey(o.createdAt);
    return formatDubai(parseDubaiDateInput(`${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}`), "dd MMM");
  };
  const refundParts = new Map<string, PaymentParts>();
  for (const e of refundEntries) {
    const p = refundParts.get(e.returnId!) ?? { cashFils: 0, cardFils: 0 };
    p[e.method === "CASH" ? "cashFils" : "cardFils"] += Math.abs(F(e.amount));
    refundParts.set(e.returnId!, p);
  }
  const partsOfReturn = (r: (typeof returns)[number]): PaymentParts =>
    refundParts.get(r.id) ??
    paymentParts({ paymentMethod: r.order.paymentMethod, grandTotal: Math.abs(Number(r.grandTotal)) });
  const payOf = (p: PaymentParts): { method: ReportPay; cash: number; card: number } => ({
    method: p.cashFils && p.cardFils ? "SPLIT" : p.cashFils ? "CASH" : "CARD",
    cash: A(p.cashFils),
    card: A(p.cardFils),
  });
  // A bill of 0.00 has no money parts: keep the payment type that was chosen
  const payOfBill = (o: { paymentMethod: "CASH" | "CARD"; cashPaid: Dec | null; grandTotal: Dec }) => ({
    ...payOf(paymentParts(o)),
    method: (isSplitPayment(o) ? "SPLIT" : o.paymentMethod) as ReportPay,
  });
  const auditPay = (j: Record<string, unknown>) => ({
    method: j.cashPaid != null ? "SPLIT" : String(j.paymentMethod ?? ""),
    split:
      j.cashPaid != null
        ? splitText({ paymentMethod: "CARD", cashPaid: String(j.cashPaid), grandTotal: String(j.grandTotal ?? 0) })
        : null,
  });

  // ─── Bills ────────────────────────────────────────────────────────────────
  const live = orders.filter((o) => o.status !== "VOID");
  const bills: FullReportBill[] = live.map((o) => {
    const items = o.items.map((i) => {
      const ms = mods(i.modifiers);
      return {
        name: i.name,
        qty: i.qty,
        addons: ms.map((m) => `${Number(m.qty ?? 1) > 1 ? `${m.qty}x ` : ""}${m.name ?? m.code ?? ""}`).join(", "),
        // menu price of the line (line total is stored after its share of the discount)
        amount: A(F(i.lineTotal) + F(i.discount)),
      };
    });
    const discountFils = F(o.discountGross);
    return {
      number: o.orderNumber,
      token: o.tokenNumber,
      at: o.createdAt.toISOString(),
      by: o.createdBy.name,
      ...payOfBill(o),
      status: o.status,
      customer: [o.customerName, o.customerPhone].filter(Boolean).join(" · ") || null,
      items,
      itemsTotal: A(items.reduce((s, i) => s + toFils(i.amount), 0)),
      discount: A(discountFils),
      discountLabel:
        discountFils > 0
          ? o.discountType === "PERCENT"
            ? `${Number(o.discountValue)}% off`
            : `AED ${Number(o.discountValue).toFixed(2)} off`
          : null,
      packaging: A(F(o.packagingGross)),
      extra: A(F(o.extraChargeGross)),
      extraLabel: o.extraChargeLabel,
      vat: A(F(o.totalTax)),
      total: A(F(o.grandTotal)),
      returned: A(o.returns.reduce((s, r) => s + Math.abs(F(r.grandTotal)), 0)),
    };
  });

  // ─── Voids / edits (from the audit trail: who, when, why) ────────────────────
  const voidAudit = new Map<string, { at: Date; by: string | null; reason: string | null }>();
  const edits: FullReport["edits"] = [];
  for (const a of audits) {
    if (a.action === "ORDER_VOID") {
      voidAudit.set(a.entityId!, { at: a.createdAt, by: a.actor?.name ?? null, reason: a.reason });
    } else {
      const before = (a.beforeJson ?? {}) as Record<string, unknown>;
      const after = (a.afterJson ?? {}) as Record<string, unknown>;
      edits.push({
        number: numberOf.get(a.entityId!) ?? (String(after.orderNumber ?? "") || "Bill deleted"),
        at: a.createdAt.toISOString(),
        by: a.actor?.name ?? "",
        before: Number(before.grandTotal ?? 0),
        after: Number(after.grandTotal ?? 0),
        methodBefore: auditPay(before).method,
        methodAfter: auditPay(after).method,
        splitBefore: auditPay(before).split,
        splitAfter: auditPay(after).split,
        earlier: earlierLabel(a.entityId!),
      });
    }
  }
  const voided = orders.filter((o) => o.status === "VOID");
  const voids: FullReport["voids"] = voided.map((o) => {
    const v = voidAudit.get(o.id);
    return {
      number: o.orderNumber,
      madeAt: o.createdAt.toISOString(),
      madeBy: o.createdBy.name,
      voidedAt: v?.at.toISOString() ?? null,
      voidedBy: v?.by ?? null,
      ...payOfBill(o),
      total: A(F(o.grandTotal)),
      reason: v?.reason || "No reason recorded",
      earlier: null,
    };
  });
  for (const [id, v] of voidAudit) {
    const o = otherById.get(id);
    if (!o || o.status !== "VOID") continue;
    voids.push({
      number: o.orderNumber,
      madeAt: o.createdAt.toISOString(),
      madeBy: o.createdBy.name,
      voidedAt: v.at.toISOString(),
      voidedBy: v.by,
      ...payOfBill(o),
      total: A(F(o.grandTotal)),
      reason: v.reason || "No reason recorded",
      earlier: earlierLabel(id),
    });
  }

  // ─── Returns (of bills not voided — same rule as Reports) ───────────────────
  const liveReturns = returns.filter((r) => r.order.status !== "VOID");
  const returnRows: FullReport["returns"] = liveReturns.map((r) => ({
    number: r.order.orderNumber,
    at: r.createdAt.toISOString(),
    by: r.createdBy.name,
    reason: r.returnReason,
    ...payOf(partsOfReturn(r)),
    items: r.items.map((i) => ({ name: i.name, qty: i.qty, amount: A(Math.abs(F(i.lineTotal))) })),
    amount: A(Math.abs(F(r.grandTotal))),
  }));

  // ─── Totals ──────────────────────────────────────────────────────────────
  const sumF = (rows: typeof live, k: "grandTotal" | "totalTax" | "discountGross" | "packagingGross" | "extraChargeGross") =>
    rows.reduce((s, o) => s + F(o[k]), 0);
  const billedF = sumF(live, "grandTotal");
  const discountF = sumF(live, "discountGross");
  const returnsF = liveReturns.reduce((s, r) => s + Math.abs(F(r.grandTotal)), 0);
  const returnsVatF = liveReturns.reduce((s, r) => s + Math.abs(F(r.totalTax)), 0);
  const vatF = sumF(live, "totalTax") - returnsVatF;
  const netF = billedF - returnsF;
  const pay = (m: "CASH" | "CARD") => {
    // A split bill counts in both rows, each with its own part
    const key = m === "CASH" ? "cashFils" : "cardFils";
    const b = live.filter((o) => o.paymentMethod === m || isSplitPayment(o));
    const rr = returnRows.filter((r) => r.method === m || r.method === "SPLIT");
    const billed = b.reduce((s, o) => s + paymentParts(o)[key], 0);
    const refunds = rr.reduce((s, r) => s + toFils(m === "CASH" ? r.cash : r.card), 0);
    return { bills: b.length, billed: A(billed), refunds: A(refunds), refundsCount: rr.length, net: A(billed - refunds) };
  };

  // ─── Products and add-ons (sold − returned) ─────────────────────────────────
  const prodMap = new Map<string, { name: string; category: string; qty: number; fils: number }>();
  const addonMap = new Map<string, { name: string; qty: number; fils: number }>();
  const itemById = new Map(live.flatMap((o) => o.items).map((i) => [i.id, i]));
  const productIds = [...new Set(live.flatMap((o) => o.items.map((i) => i.sku)))];
  const cats = productIds.length
    ? await db.product.findMany({ where: { sku: { in: productIds } }, select: { sku: true, category: true } })
    : [];
  const catOf = new Map(cats.map((c) => [c.sku, c.category]));
  const addProd = (sku: string, name: string, qty: number, fils: number) => {
    const p = prodMap.get(sku) ?? { name, category: catOf.get(sku) ?? "Other", qty: 0, fils: 0 };
    p.qty += qty;
    p.fils += fils;
    prodMap.set(sku, p);
  };
  const addAddons = (j: Prisma.JsonValue | null, lineQty: number, sign: 1 | -1) => {
    for (const m of mods(j)) {
      const key = String(m.code ?? m.name ?? "");
      const units = Number(m.qty ?? 1) * lineQty;
      const a = addonMap.get(key) ?? { name: String(m.name ?? key), qty: 0, fils: 0 };
      a.qty += sign * units;
      a.fils += sign * toFils(Number(m.price ?? 0) * units);
      addonMap.set(key, a);
    }
  };
  for (const o of live) {
    for (const i of o.items) {
      // menu price (line total is stored after its share of the bill discount)
      addProd(i.sku, i.name, i.qty, F(i.lineTotal) + Math.abs(F(i.discount)));
      addAddons(i.modifiers, i.qty, 1);
    }
  }
  for (const r of liveReturns) {
    for (const i of r.items) {
      addProd(i.sku, i.name, -i.qty, -(Math.abs(F(i.lineTotal)) + Math.abs(F(i.discount))));
      const src = itemById.get(i.orderItemId);
      if (src) addAddons(src.modifiers, i.qty, -1);
    }
  }
  const products = [...prodMap.values()]
    .filter((p) => p.qty !== 0 || p.fils !== 0)
    .sort((a, b) => b.qty - a.qty || b.fils - a.fils || a.name.localeCompare(b.name))
    .map((p) => ({ name: p.name, category: p.category, qty: p.qty, amount: A(p.fils) }));
  const addons = [...addonMap.values()]
    .filter((a) => a.qty !== 0)
    .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name))
    .map((a) => ({ name: a.name, qty: a.qty, amount: A(a.fils) }));

  // ─── Drawer (sessions) ──────────────────────────────────────────────────────
  const sessions = ctx.sessions;
  const closed = sessions.filter((s) => s.status === "CLOSED");
  const drawer = {
    opening: A(sessions.reduce((s, r) => s + toFils(r.openingCash), 0)),
    expected: A(sessions.reduce((s, r) => s + toFils(r.cash.expected), 0)),
    counted: closed.length ? A(closed.reduce((s, r) => s + toFils(r.countedCash ?? 0), 0)) : null,
    variance: closed.some((r) => r.variance != null) ? A(closed.reduce((s, r) => s + toFils(r.variance ?? 0), 0)) : null,
    cardTotal: A(sessions.reduce((s, r) => s + toFils(r.card.net), 0)),
    openSessions: sessions.length - closed.length,
  };

  const notes: string[] = [];
  if (drawer.openSessions > 0) {
    notes.push(
      scope.kind === "SESSION"
        ? "This session is still open, so these figures are not final."
        : scope.kind === "RANGE"
          ? `${drawer.openSessions} session(s) still open, so the last day is not finished yet.`
          : `${drawer.openSessions} session(s) still open, so this day is not finished yet.`
    );
  }

  // ─── Day by day (ranges) ─────────────────────────────────────────────────────
  const dayMap = new Map<string, { bills: number; gross: number; discounts: number; returns: number; cash: number; card: number }>();
  if (scope.kind === "RANGE") {
    const day = (k: string) => {
      const d = dayMap.get(k) ?? { bills: 0, gross: 0, discounts: 0, returns: 0, cash: 0, card: 0 };
      dayMap.set(k, d);
      return d;
    };
    for (const o of live) {
      const d = day(dubaiDateKey(o.createdAt));
      const total = F(o.grandTotal);
      d.bills++;
      d.discounts += F(o.discountGross);
      d.gross += total + F(o.discountGross);
      const paid = paymentParts(o);
      d.cash += paid.cashFils;
      d.card += paid.cardFils;
    }
    for (const r of liveReturns) {
      const d = day(dubaiDateKey(r.createdAt));
      const amt = Math.abs(F(r.grandTotal));
      d.returns += amt;
      const back = partsOfReturn(r);
      d.cash -= back.cashFils;
      d.card -= back.cardFils;
    }
  }
  const days = [...dayMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, d]) => ({
      label: formatDubai(dayWindow(k).start, "EEE dd MMM"),
      bills: d.bills,
      gross: A(d.gross),
      discounts: A(d.discounts),
      returns: A(d.returns),
      net: A(d.gross - d.discounts - d.returns),
      cash: A(d.cash),
      card: A(d.card),
    }));
  if (scope.kind === "DAY" && sessions.length === 0 && orders.length > 0) {
    notes.push("No cash session was opened on this day, so there is no drawer count.");
  }

  return {
    kind: scope.kind,
    title: scope.kind === "DAY" ? "Daily Closing Report" : scope.kind === "RANGE" ? "Sales Report" : "Session Closing Report",
    shop,
    businessDate,
    businessDateTo: scope.kind === "RANGE" ? scope.to : businessDate,
    businessDateLabel:
      scope.kind === "RANGE" ? `${formatBusinessDate(scope.from)} to ${formatBusinessDate(scope.to)}` : formatBusinessDate(businessDate),
    periodLabel,
    generatedAt: new Date().toISOString(),
    generatedBy: ctx.generatedBy,
    notes,
    sales: {
      bills: live.length,
      gross: A(billedF + discountF),
      discounts: A(discountF),
      discountBills: live.filter((o) => F(o.discountGross) > 0).length,
      billed: A(billedF),
      returns: A(returnsF),
      returnsCount: liveReturns.length,
      net: A(netF),
      vat: A(vatF),
      netExclVat: A(netF - vatF),
      packaging: A(sumF(live, "packagingGross")),
      extra: A(sumF(live, "extraChargeGross")),
      voidCount: voided.length,
      voidTotal: A(voided.reduce((s, o) => s + F(o.grandTotal), 0)),
      editedBills: new Set(edits.filter((e) => !e.earlier).map((e) => e.number)).size,
      splitBills: live.filter(isSplitPayment).length,
      averageBill: live.length ? A(Math.round(netF / live.length)) : 0,
    },
    payments: { cash: pay("CASH"), card: pay("CARD") },
    sessions,
    drawer,
    bills,
    voids,
    edits,
    returns: returnRows,
    cashMoves: moves.map((e) => ({
      at: e.createdAt.toISOString(),
      type: e.kind === "CASH_IN" ? ("IN" as const) : ("OUT" as const),
      amount: A(Math.abs(F(e.amount))),
      reason: e.reason ?? "",
      by: e.createdBy.name,
    })),
    products,
    addons,
    days,
  };
}
