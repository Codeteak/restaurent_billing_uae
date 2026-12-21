import { formatInTimeZone } from "date-fns-tz";
import { APP_TZ } from "@/lib/timezone";
import { formatModifier } from "@/lib/modifiers";
import { splitText } from "@/lib/payments";

/** Log types shown on the Activity page. */
export const ACTIVITY_ACTIONS = [
  "LOGIN",
  "LOGIN_FAILED",
  "USER_SWITCH",
  "LOGOUT",
  "ORDER_EDIT",
  "ORDER_VOID",
  "ORDER_RETURN",
  "ORDER_DISCOUNT",
  "SHIFT_OPEN",
  "SHIFT_CLOSE",
  "CASH_MOVE",
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export const ACTIVITY_FILTERS = {
  all: ACTIVITY_ACTIONS,
  logins: ["LOGIN", "LOGIN_FAILED", "USER_SWITCH", "LOGOUT"],
  edits: ["ORDER_EDIT"],
  voids: ["ORDER_VOID"],
  returns: ["ORDER_RETURN"],
  discounts: ["ORDER_DISCOUNT"],
  sessions: ["SHIFT_OPEN", "SHIFT_CLOSE", "CASH_MOVE"],
} as const satisfies Record<string, readonly ActivityAction[]>;
export type ActivityFilter = keyof typeof ACTIVITY_FILTERS;

export type ActivityKind =
  | "login"
  | "failed"
  | "switch"
  | "logout"
  | "edit"
  | "void"
  | "return"
  | "discount"
  | "session";

export interface ActivityEntry {
  id: string;
  at: string;
  /** Shop time, e.g. "13 Dec 2026, 2:15 PM" */
  timeLabel: string;
  kind: ActivityKind;
  /** Short label: "Logged in", "Bill changed"… */
  title: string;
  who: string;
  /** "Admin" / "Cashier" */
  role: string;
  /** One plain-English sentence. */
  summary: string;
  /** Extra lines: what changed, reason… */
  details: string[];
  orderNumber?: string | null;
}

export interface AuditRowInput {
  id: string;
  action: string;
  createdAt: Date;
  reason: string | null;
  beforeJson: unknown;
  afterJson: unknown;
  actorName: string | null;
  actorRole: string | null;
  /** Bill number looked up from the Order table for older log rows. */
  fallbackOrderNumber?: string | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

export function aed(v: unknown): string {
  const n = num(v);
  return `AED ${Math.abs(n ?? 0).toFixed(2)}`;
}

const payLabel = (v: unknown) => (v === "CARD" ? "Card" : v === "CASH" ? "Cash" : str(v) ?? "—");
/** "Card", "Cash" or "Cash 20.00 + Card 40.00" for a bill paid both ways. */
const paidBy = (j: Record<string, unknown>, lower = false) => {
  const text = j.cashPaid != null ? splitText({ paymentMethod: "CARD", cashPaid: String(j.cashPaid), grandTotal: String(j.grandTotal ?? 0) }) : null;
  const label = text ?? payLabel(j.paymentMethod);
  return lower && !text ? label.toLowerCase() : label;
};
const roleLabel = (r: string | null) => (r === "ADMIN" ? "Admin" : r === "CASHIER" ? "Cashier" : "");

export function shopTime(d: Date): string {
  return formatInTimeZone(d, APP_TZ, "dd MMM yyyy, h:mm a");
}

function withAddons(mods: unknown): string {
  if (!Array.isArray(mods) || !mods.length) return "";
  const names = mods
    .map((m) => obj(m))
    .filter((m) => str(m.name))
    .map((m) => formatModifier({ name: String(m.name), qty: num(m.qty) ?? 1 }));
  return names.length ? ` (with ${names.join(", ")})` : "";
}

/** "2 × Zinger Burger (with Add On Chicken Patty) — AED 44.00" (after any bill discount) */
function itemLine(i: Obj): string {
  const line = `${num(i.qty) ?? 1} × ${str(i.name) ?? "Item"}${withAddons(i.modifiers)}`;
  if (i.lineTotal == null) return line;
  const d = num(i.discount) ?? 0;
  return d > 0 ? `${line} — ${aed(i.lineTotal)} (after ${aed(d)} discount)` : `${line} — ${aed(i.lineTotal)}`;
}

/** "10% (AED 3.90 off)" / "AED 5.00 off"; null when there is no discount. */
export function discountText(v: unknown): string | null {
  const d = obj(v);
  const amount = num(d.amount);
  if (!amount || amount <= 0) return null;
  return d.type === "PERCENT" ? `${num(d.value) ?? 0}% (${aed(amount)} off)` : `${aed(amount)} off`;
}

function itemList(v: unknown): string | null {
  if (!Array.isArray(v) || !v.length) return null;
  return v.map((i) => itemLine(obj(i))).join("; ");
}

/** Device / IP lines for login rows. */
function whereLines(after: Obj): string[] {
  const out: string[] = [];
  if (str(after.device)) out.push(`Device: ${str(after.device)}`);
  if (str(after.ip)) out.push(`IP address: ${str(after.ip)}`);
  return out;
}

function madeLine(o: Obj): string | null {
  const by = str(o.billMadeBy);
  const atIso = str(o.billMadeAt);
  const at = atIso && !Number.isNaN(Date.parse(atIso)) ? shopTime(new Date(atIso)) : null;
  if (by && at) return `Bill was made by ${by} at ${at}`;
  if (by) return `Bill was made by ${by}`;
  if (at) return `Bill was made at ${at}`;
  return null;
}

function billRef(order: string | null, token: number | null): string {
  if (!order) return "a bill";
  return token != null ? `bill ${order} (token ${token})` : `bill ${order}`;
}

/** What changed on an edited bill, one short line each. */
export function describeEditChanges(before: Obj, after: Obj): string[] {
  const out: string[] = [];
  const diffs = Array.isArray(after.diffs) ? after.diffs.map(obj) : [];
  for (const d of diffs) {
    const name = `${str(d.name) ?? "Item"}${withAddons(d.modifiers)}`;
    const qty = num(d.qty) ?? 0;
    const prev = num(d.previousQty);
    switch (d.change) {
      case "ADDED":
        out.push(`Added ${qty} × ${name}`);
        break;
      case "REMOVED":
        out.push(`Removed ${prev ?? ""}${prev != null ? " × " : ""}${name}`);
        break;
      case "INCREASED":
      case "DECREASED":
        out.push(`${name}: quantity ${prev ?? "?"} → ${qty}`);
        break;
    }
  }

  if (before.paymentMethod && after.paymentMethod && paidBy(before) !== paidBy(after)) {
    out.push(`Payment: ${paidBy(before)} → ${paidBy(after)}`);
  }
  if ("customerName" in after && (str(before.customerName) ?? "") !== (str(after.customerName) ?? "")) {
    out.push(`Customer name: ${str(before.customerName) ?? "(empty)"} → ${str(after.customerName) ?? "(empty)"}`);
  }
  if ("customerPhone" in after && (str(before.customerPhone) ?? "") !== (str(after.customerPhone) ?? "")) {
    out.push(`Phone: ${str(before.customerPhone) ?? "(empty)"} → ${str(after.customerPhone) ?? "(empty)"}`);
  }
  if ("kitchenNotes" in after && (str(before.kitchenNotes) ?? "") !== (str(after.kitchenNotes) ?? "")) {
    out.push("Kitchen note changed");
  }
  for (const [key, label] of [
    ["packagingGross", "Packaging charge"],
    ["extraChargeGross", "Extra charge"],
  ] as const) {
    if (key in after && (num(before[key]) ?? 0) !== (num(after[key]) ?? 0)) {
      out.push(`${label}: ${aed(before[key])} → ${aed(after[key])}`);
    }
  }
  if ("discount" in after || "discount" in before) {
    const was = discountText(before.discount);
    const now = discountText(after.discount);
    if (was !== now) {
      out.push(
        !was ? `Discount added: ${now}` : !now ? `Discount removed (was ${was})` : `Discount: ${was} → ${now}`
      );
    }
  }
  const bt = num(before.grandTotal);
  const at = num(after.grandTotal);
  if (bt != null && at != null && bt !== at) {
    out.push(`Bill total: ${aed(bt)} → ${aed(at)}`);
  }
  if (!out.length) out.push("Saved again with no changes");
  return out;
}

/** Turn one AuditLog row into a plain-English activity entry. */
export function describeAuditRow(row: AuditRowInput): ActivityEntry {
  const before = obj(row.beforeJson);
  const after = obj(row.afterJson);
  const who = row.actorName || "Someone";
  const role = roleLabel(row.actorRole);
  const base = {
    id: row.id,
    at: row.createdAt.toISOString(),
    timeLabel: shopTime(row.createdAt),
    who,
    role,
  };
  const orderNumber = str(after.orderNumber) ?? str(before.orderNumber) ?? row.fallbackOrderNumber ?? null;
  const token = num(after.tokenNumber) ?? num(before.tokenNumber);
  const bill = billRef(orderNumber, token);
  const reason = str(row.reason);

  switch (row.action) {
    case "LOGIN":
      return {
        ...base,
        kind: "login",
        title: "Logged in",
        summary:
          row.reason === "shop_login"
            ? `${who} logged in with email and password.`
            : `${who} logged in with PIN.`,
        details: whereLines(after),
      };
    case "LOGIN_FAILED": {
      const method = str(after.method);
      const email = str(after.email);
      const summary =
        method === "password"
          ? `Wrong password entered for shop login${email ? ` (${email})` : ""}. Nobody was logged in.`
          : method === "switch"
            ? `A wrong PIN was entered to change cashier while ${who} was on the till. Nobody was switched.`
            : "A wrong cashier PIN was entered on the login screen. Nobody was logged in.";
      const details = whereLines(after);
      if (reason) details.unshift(reason);
      return {
        ...base,
        who: method === "switch" ? who : "Unknown person",
        role: method === "switch" ? role : "",
        kind: "failed",
        title: "Wrong PIN or password",
        summary,
        details,
      };
    }
    case "USER_SWITCH": {
      const from = str(after.from);
      return {
        ...base,
        kind: "switch",
        title: "Took over the till",
        summary:
          from && from !== who
            ? `${who} took over the till from ${from} using PIN.`
            : `${who} took over the till using PIN.`,
        details: whereLines(after),
      };
    }
    case "LOGOUT":
      return {
        ...base,
        kind: "logout",
        title: "Logged out",
        summary: `${who} logged out.`,
        details: whereLines(after),
      };
    case "ORDER_EDIT": {
      const details: string[] = [];
      const made = madeLine(before);
      if (made) details.push(made);
      details.push(...describeEditChanges(before, after));
      if (after.drawerUnchanged === true) details.push("Earlier bill: the open session's cash and card totals were not changed");
      const was = itemList(before.items);
      const now = itemList(after.items);
      if (was && now && was !== now) details.push(`Items before: ${was}`);
      if (now) details.push(`Items now: ${now}`);
      return {
        ...base,
        kind: "edit",
        title: "Bill changed",
        summary: `${who} changed ${bill}.`,
        details,
        orderNumber,
      };
    }
    case "ORDER_VOID": {
      const total = num(before.grandTotal);
      const details: string[] = [];
      if (reason) details.push(`Reason: ${reason}`);
      const items = itemList(before.items);
      if (items) details.push(`Items: ${items}`);
      for (const [key, label] of [
        ["packagingGross", "Packaging charge"],
        ["extraChargeGross", "Extra charge"],
      ] as const) {
        if ((num(before[key]) ?? 0) > 0) details.push(`${label}: ${aed(before[key])}`);
      }
      if (discountText(before.discount)) details.push(`Discount on this bill: ${discountText(before.discount)}`);
      if (before.paymentMethod) details.push(`Was paid by ${paidBy(before, true)}`);
      if (after.drawerUnchanged === true) details.push("Earlier bill: the open session's cash and card totals were not changed");
      const made = madeLine(before);
      if (made) details.push(made);
      if (str(before.customerName)) details.push(`Customer: ${str(before.customerName)}`);
      if (str(before.customerPhone)) details.push(`Phone: ${str(before.customerPhone)}`);
      return {
        ...base,
        kind: "void",
        title: "Bill cancelled (void)",
        summary:
          total != null
            ? `${who} cancelled ${bill}. ${aed(total)} was removed from sales.`
            : `${who} cancelled ${bill}.`,
        details,
        orderNumber,
      };
    }
    case "ORDER_RETURN": {
      const items = Array.isArray(after.items) ? after.items.map(obj) : [];
      const details = items.map(itemLine);
      if ((num(after.chargesRefunded) ?? 0) > 0) {
        details.push(`Packaging / extra charges refunded: ${aed(after.chargesRefunded)}`);
      }
      if ((num(after.discountShare) ?? 0) > 0) {
        details.push(
          `Bill had a discount${discountText(after.billDiscount) ? ` of ${discountText(after.billDiscount)}` : ""}; ` +
            `${aed(after.discountShare)} of it was on these items, so the refund is that much lower`
        );
      }
      if (after.refundCash != null) {
        const back = [
          (num(after.refundCash) ?? 0) > 0 && `${aed(after.refundCash)} in cash`,
          (num(after.refundCard) ?? 0) > 0 && `${aed(after.refundCard)} to the card`,
        ].filter(Boolean);
        if (back.length) details.push(`Refund paid back: ${back.join(" and ")}`);
      } else if (after.paymentMethod) details.push(`Refund paid back by ${payLabel(after.paymentMethod).toLowerCase()}`);
      if (after.fullReturn === true) details.push("The whole bill is now returned");
      else if (after.billTotal != null) details.push(`Bill total was ${aed(after.billTotal)}; the rest stays sold`);
      const made = madeLine(after);
      if (made) details.push(made);
      if (str(after.customerName)) details.push(`Customer: ${str(after.customerName)}`);
      if (reason && reason !== "No reason provided") details.push(`Reason: ${reason}`);
      else details.push("No reason given");
      return {
        ...base,
        kind: "return",
        title: "Items returned",
        summary: `${who} returned items from ${bill}. Refund ${aed(after.grandTotal)}.`,
        details,
        orderNumber,
      };
    }
    case "SHIFT_OPEN": {
      const details: string[] = [];
      if (str(after.note)) details.push(`Note: ${str(after.note)}`);
      return {
        ...base,
        kind: "session",
        title: "Session started",
        summary: `${who} started a session with ${aed(after.openingCash)} cash in the drawer.`,
        details,
      };
    }
    case "SHIFT_CLOSE": {
      if (after.countOnly === true) {
        return {
          ...base,
          kind: "session",
          title: "Cash counted, did not match",
          summary: `${who} counted ${aed(after.countedCash)} at closing. It did not match, so the app asked to count again.`,
          details: [],
        };
      }
      const v = num(after.variance) ?? 0;
      const result =
        v === 0 ? "Cash matched exactly." : `Cash was ${aed(Math.abs(v))} ${v > 0 ? "more" : "less"} than expected.`;
      const details = [
        `Opening cash: ${aed(after.openingCash)}`,
        `Expected in drawer: ${aed(after.expectedCash)}`,
        `Counted: ${aed(after.countedCash)}`,
        `Bills: ${num(after.bills) ?? 0} · total ${aed(after.billsTotal)} · card ${aed(after.cardTotal)}`,
      ];
      if (str(after.openedBy)) details.push(`Session was started by ${str(after.openedBy)}`);
      if (str(after.note)) details.push(`Note: ${str(after.note)}`);
      return { ...base, kind: "session", title: "Session closed", summary: `${who} closed the session. ${result}`, details };
    }
    case "CASH_MOVE": {
      const out = after.type === "OUT";
      return {
        ...base,
        kind: "session",
        title: out ? "Cash taken out" : "Cash put in",
        summary: `${who} ${out ? "took" : "put"} ${aed(after.amount)} ${out ? "out of" : "into"} the drawer.`,
        details: reason ? [`Reason: ${reason}`] : [],
      };
    }
    case "ORDER_DISCOUNT": {
      const now = discountText(after.discount);
      const was = discountText(before.discount);
      const details: string[] = [];
      if (after.itemsBeforeDiscount != null) details.push(`Items at menu price: ${aed(after.itemsBeforeDiscount)}`);
      if (after.grandTotal != null) details.push(`Bill total now: ${aed(after.grandTotal)}`);
      if (was && now) details.push(`Before: ${was}`);
      const items = itemList(after.items);
      if (items) details.push(`Items: ${items}`);
      if (after.paymentMethod) details.push(`Paid by ${paidBy(after, true)}`);
      if (str(after.customerName)) details.push(`Customer: ${str(after.customerName)}`);
      const title = !now ? "Discount removed" : was ? "Discount changed" : "Discount given";
      const summary = !now
        ? `${who} removed the discount${was ? ` of ${was}` : ""} from ${bill}.`
        : was
          ? `${who} changed the discount on ${bill} to ${now}.`
          : `${who} gave a discount of ${now} on ${bill}${after.onEdit === true ? " while changing it" : ""}.`;
      return { ...base, kind: "discount", title, summary, details, orderNumber };
    }
    default:
      return { ...base, kind: "edit", title: row.action, summary: `${who}: ${row.action}`, details: [] };
  }
}
