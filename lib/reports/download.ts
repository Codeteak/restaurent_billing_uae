"use client";

import { toast } from "sonner";

/**
 * Download a closing report PDF from /api/reports/pdf (date=YYYY-MM-DD or session=id).
 * Fetch first so a refusal shows as a message instead of a broken file.
 */
export async function downloadClosingPdf(params: {
  date?: string;
  session?: string;
  from?: string;
  to?: string;
}): Promise<boolean> {
  const qs = new URLSearchParams();
  if (params.date) qs.set("date", params.date);
  if (params.from) qs.set("from", params.from);
  if (params.to) qs.set("to", params.to);
  if (params.session) qs.set("session", params.session);
  try {
    const res = await fetch(`/api/reports/pdf?${qs}`, { cache: "no-store" });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      toast.error(body?.error || "The PDF could not be made - try again");
      return false;
    }
    const blob = await res.blob();
    const name =
      /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ??
      `report-${params.date ?? params.session ?? `${params.from}-${params.to}`}.pdf`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast.success(`Downloaded ${name}`);
    return true;
  } catch {
    toast.error("The PDF could not be downloaded - check the internet connection");
    return false;
  }
}
