export function sanitizeText(input: unknown, maxLen = 200): string {
  let s = String(input ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/<[^>]*>/g, "")
    .trim();
  if (s.length > maxLen) s = s.slice(0, maxLen);
  return s;
}

export function sanitizeMultiline(input: unknown, maxLen = 500): string {
  let s = String(input ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/<[^>]*>/g, "")
    .trim();
  if (s.length > maxLen) s = s.slice(0, maxLen);
  return s;
}

export function sanitizePhone(input: unknown): string {
  const raw = String(input ?? "").trim();
  // E.164 max 15 digits + leading + ; allow a little slack for typing
  return raw.replace(/[^\d+]/g, "").slice(0, 22);
}

export function sanitizeSku(input: unknown): string {
  return String(input ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-_]/g, "")
    .slice(0, 64);
}

/**
 * Excel / CSV boolean coercion for bulk import.
 * Missing/blank → `fallback`. Recognizes yes/y/true/1 and no/n/false/0 (any case).
 */
export function coerceExcelBoolean(input: unknown, fallback: boolean): boolean {
  if (input === undefined || input === null || input === "") return fallback;
  if (typeof input === "boolean") return input;
  if (typeof input === "number") return input !== 0;
  const s = String(input).trim().toLowerCase();
  if (["true", "yes", "y", "1"].includes(s)) return true;
  if (["false", "no", "n", "0"].includes(s)) return false;
  return fallback;
}

/** Accept `5`, `"5"`, `"5%"` from spreadsheets → number or null if empty/invalid. */
export function coerceTaxRate(input: unknown): number | null {
  if (input === undefined || input === null || input === "") return null;
  if (typeof input === "number" && Number.isFinite(input)) return input;
  const s = String(input).trim().replace(/%/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
