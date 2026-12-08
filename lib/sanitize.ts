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
