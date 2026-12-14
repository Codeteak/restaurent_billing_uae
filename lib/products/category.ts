import { sanitizeText } from "@/lib/sanitize";

/** Trimmed, single-spaced, safe category text ("" if nothing usable). */
export function cleanCategory(input: unknown): string {
  return sanitizeText(input, 80).replace(/\s+/g, " ").trim();
}

const key = (s: string) => cleanCategory(s).toLocaleLowerCase("en");

/**
 * The category as it should be saved: if a category with the same name already exists
 * (ignoring upper/lower case and extra spaces) its existing spelling is used, so
 * "drinks", "DRINKS " and "Drinks" all land in one "Drinks" category. A new category
 * keeps the spelling as typed. Returns "" when the input is empty.
 */
export function canonicalCategory(input: unknown, existing: Iterable<string>): string {
  const clean = cleanCategory(input);
  if (!clean) return "";
  const want = key(clean);
  for (const c of existing) if (key(c) === want) return c;
  return clean;
}

/** Case-insensitive category lookup that also learns new categories (for imports). */
export function categoryResolver(existing: Iterable<string>) {
  const known = new Map<string, string>();
  for (const c of existing) {
    const k = key(c);
    if (k && !known.has(k)) known.set(k, c);
  }
  return (input: unknown): string => {
    const clean = cleanCategory(input);
    if (!clean) return "";
    const k = key(clean);
    const hit = known.get(k);
    if (hit) return hit;
    known.set(k, clean);
    return clean;
  };
}
