/** "Chrome on Windows", "Safari on iPhone"… from a User-Agent header (plain words for the log). */
export function describeDevice(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const os = /iPad/.test(ua)
    ? "iPad"
    : /iPhone/.test(ua)
      ? "iPhone"
      : /Android/.test(ua)
        ? /Mobile/.test(ua)
          ? "Android phone"
          : "Android tablet"
        : /Windows/.test(ua)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(ua)
            ? "Mac"
            : /CrOS/.test(ua)
              ? "Chromebook"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser/.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS/.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS/.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "Unknown device";
}

/** Who/where details for a login row: { ip, device }. */
export function clientInfo(h: { get(name: string): string | null }): { ip: string | null; device: string | null } {
  // The site sits behind Cloudflare: x-forwarded-for is Cloudflare's edge, the visitor is cf-connecting-ip.
  // Display only (rate limits key on the proxy-set address, which a client cannot choose).
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = h.get("cf-connecting-ip")?.trim() || forwarded || h.get("x-real-ip") || null;
  return { ip: ip ? ip.slice(0, 64) : null, device: describeDevice(h.get("user-agent")) };
}
