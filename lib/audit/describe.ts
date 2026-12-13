import { formatInTimeZone } from "date-fns-tz";
import { APP_TZ } from "@/lib/timezone";
import { formatModifier } from "@/lib/modifiers";

/** Log types shown on the Activity page. */
export const ACTIVITY_ACTIONS = [
  "LOGIN",
  "USER_SWITCH",
  "LOGOUT",
  "ORDER_EDIT",
  "ORDER_VOID",
  "ORDER_RETURN",
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export const ACTIVITY_FILTERS = {
  all: ACTIVITY_ACTIONS,
  logins: ["LOGIN", "USER_SWITCH", "LOGOUT"],
  edits: ["ORDER_EDIT"],
  voids: ["ORDER_VOID"],
  returns: ["ORDER_RETURN"],
} as const satisfies Record<string, readonly ActivityAction[]>;
export type ActivityFilter = keyof typeof ACTIVITY_FILTERS;

export type ActivityKind = "login" | "switch" | "logout" | "edit" | "void" | "return";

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

  if (before.paymentMethod && after.paymentMethod && before.paymentMethod !== after.paymentMethod) {
    out.push(`Payment: ${payLabel(before.paymentMethod)} → ${payLabel(after.paymentMethod)}`);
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
        details: [],
      };
    case "USER_SWITCH":
      return {
        ...base,
        kind: "switch",
        title: "Took over the till",
        summary: `${who} took over the till using PIN.`,
        details: [],
      };
    case "LOGOUT":
      return { ...base, kind: "logout", title: "Logged out", summary: `${who} logged out.`, details: [] };
    case "ORDER_EDIT":
      return {
        ...base,
        kind: "edit",
        title: "Bill changed",
        summary: `${who} changed ${bill}.`,
        details: describeEditChanges(before, after),
        orderNumber,
      };
    case "ORDER_VOID": {
      const total = num(before.grandTotal);
      const details: string[] = [];
      if (reason) details.push(`Reason: ${reason}`);
      if (before.paymentMethod) details.push(`Was paid by ${payLabel(before.paymentMethod).toLowerCase()}`);
      if (str(before.customerName)) details.push(`Customer: ${str(before.customerName)}`);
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
      const details = items.map((i) => `${num(i.qty) ?? 1} × ${str(i.name) ?? "Item"}${withAddons(i.modifiers)}`);
      if (after.fullReturn === true) details.push("The whole bill is now returned");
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
    default:
      return { ...base, kind: "edit", title: row.action, summary: `${who}: ${row.action}`, details: [] };
  }
}
