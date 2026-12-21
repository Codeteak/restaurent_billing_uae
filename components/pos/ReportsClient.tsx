"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  recalculateSalesSummaryAction,
  type getProductAnalyticsAction,
  type getSalesSummaryAction,
  type ReportPreset,
} from "@/app/actions/reports";
import { getJson } from "@/lib/api/client";
import { createSessionCache } from "@/lib/client-cache";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import { printJobsSequential } from "@/lib/print/service";
import { formatCurrency } from "@/lib/utils";
import { dubaiYmd, formatDubai } from "@/lib/timezone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ListSkeleton } from "@/components/pos/PageSkeleton";
import { DailyClosing } from "@/components/pos/DailyClosing";
import { toast } from "sonner";
import { downloadClosingPdf } from "@/lib/reports/download";

/** Longest range the PDF covers (same limit as the server). */
const PDF_MAX_DAYS = 31;

type Summary = Awaited<ReturnType<typeof getSalesSummaryAction>>;
type Analytics = Awaited<ReturnType<typeof getProductAnalyticsAction>>;

const presets: { id: ReportPreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "last7", label: "Last 7 Days" },
  { id: "month", label: "This Month" },
  { id: "custom", label: "Custom" },
];

type Tab = "overview" | "products" | "closing";

/** Analytics GROUP BY is heavier — reuse a cached result this long before revalidating. */
const ANALYTICS_FRESH_MS = 30_000;

const summaryCache = createSessionCache<Summary>("reports-summary-v2", 12);

const PAYMENT_ROWS = [
  { key: "card", label: "Card" },
  { key: "cash", label: "Cash" },
  { key: "returns", label: "Returns" },
] as const;
const analyticsCache = createSessionCache<Analytics>("reports-products-v2", 8);

/** Relative presets are keyed by today's Dubai date so caches roll over at midnight. */
function rangeKey(p: ReportPreset, from: string, to: string) {
  return p === "custom" ? `custom:${from}:${to}` : `${p}:${dubaiYmd()}`;
}

function rangeParams(p: ReportPreset, from: string, to: string) {
  return p === "custom" ? { preset: p, from, to } : { preset: p };
}

export function ReportsClient() {
  const { settings } = useShopSettings();
  const [preset, setPreset] = useState<ReportPreset>("today");
  const [from, setFrom] = useState(() => dubaiYmd());
  const [to, setTo] = useState(() => dubaiYmd());
  const [tab, setTab] = useState<Tab>("overview");
  const [mode, setMode] = useState<"top" | "slow">("top");
  // Instant paint from the last response for this preset; network refresh runs behind it
  const [summaryState, setSummaryState] = useState<{ key: string; data: Summary } | null>(() => {
    const key = rangeKey("today", "", "");
    const hit = summaryCache.get(key);
    return hit ? { key, data: hit.value } : null;
  });
  const summary = summaryState?.data ?? null;
  const [refreshingSummary, setRefreshingSummary] = useState(false);
  const [analyticsByRange, setAnalyticsByRange] = useState<Record<string, Analytics>>({});
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [recalculating, startRecalc] = useTransition();
  const [pdfBusy, setPdfBusy] = useState(false);
  const summarySeq = useRef(0);
  const analyticsSeq = useRef(0);
  const activeKey = useMemo(() => rangeKey(preset, from, to), [preset, from, to]);
  const analytics = analyticsByRange[activeKey] ?? null;
  const summaryIsStale = !!summaryState && summaryState.key !== activeKey;

  const loadSummary = async (
    p: ReportPreset,
    range?: { from?: string; to?: string },
    opts?: { fresh?: boolean }
  ) => {
    const seq = ++summarySeq.current;
    const nextFrom = range?.from ?? from;
    const nextTo = range?.to ?? to;
    const key = rangeKey(p, nextFrom, nextTo);
    const hit = summaryCache.get(key);
    if (hit) setSummaryState({ key, data: hit.value });
    setRefreshingSummary(true);
    try {
      const data = await getJson<Summary>(
        "/api/reports/summary",
        rangeParams(p, nextFrom, nextTo),
        { fresh: opts?.fresh }
      );
      summaryCache.set(key, data);
      if (seq !== summarySeq.current) return;
      setSummaryState({ key, data });
    } catch {
      if (seq === summarySeq.current && !hit) {
        toast.error("Failed to load report (check login/DB)");
      }
    } finally {
      if (seq === summarySeq.current) setRefreshingSummary(false);
    }
  };

  const loadAnalytics = async (p: ReportPreset, range?: { from?: string; to?: string }) => {
    const nextFrom = range?.from ?? from;
    const nextTo = range?.to ?? to;
    const key = rangeKey(p, nextFrom, nextTo);
    const hit = analyticsCache.get(key);
    if (hit) {
      setAnalyticsByRange((prev) => (prev[key] ? prev : { ...prev, [key]: hit.value }));
      if (Date.now() - hit.at < ANALYTICS_FRESH_MS) return;
    }
    const seq = ++analyticsSeq.current;
    if (!hit) setLoadingAnalytics(true);
    try {
      const data = await getJson<Analytics>("/api/reports/products", rangeParams(p, nextFrom, nextTo));
      analyticsCache.set(key, data);
      setAnalyticsByRange((prev) => ({ ...prev, [key]: data }));
    } catch {
      if (seq === analyticsSeq.current && !hit) {
        toast.error("Failed to load product analytics");
      }
    } finally {
      if (seq === analyticsSeq.current) setLoadingAnalytics(false);
    }
  };

  useEffect(() => {
    void loadSummary("today");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab === "products") {
      void loadAnalytics(preset, { from, to });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, activeKey]);

  const exportCsv = () => {
    if (!summary) return;
    const rows: (string | number)[][] = [
      ["Metric", "Value"],
      ["Gross Sales (menu price, before discounts and returns)", summary.kpis.grossSales],
      ["Discounts given", summary.kpis.discountTotal],
      ["Discounted bills", summary.kpis.discountCount],
      ["Returns", summary.kpis.returnsTotal],
      ["Net Sales (Gross - Discounts - Returns)", summary.kpis.netSales],
      ["VAT (in Net Sales)", summary.kpis.totalVat],
      ["Net Sales excl. VAT", summary.kpis.netSalesExclVat],
      ["Bills", summary.kpis.orderCount],
      ["Packaging Gross", summary.kpis.packagingGross],
      ["Packaging VAT", summary.kpis.packagingVat],
      ["Extra Gross", summary.kpis.extraChargeGross],
      ["Extra VAT", summary.kpis.extraChargeVat],
      [],
      ["Mode", "Count", "Excl. VAT", "VAT", "Total"],
      ...(["card", "cash", "returns", "total"] as const).map((k) => [
        k === "total" ? "Net Total" : k[0].toUpperCase() + k.slice(1),
        summary.payments[k].count,
        summary.payments[k].net,
        summary.payments[k].vat,
        summary.payments[k].total,
      ]),
    ];
    if (analytics) {
      rows.push(
        [],
        ["SKU", "Name", "Name AR", "Category", "Units", "Gross", "VAT", "Net", "Share %"],
        ...analytics.products.map((p) => [
          p.sku,
          p.name,
          p.nameAlt || "",
          p.category,
          p.units,
          p.gross.toFixed(2),
          p.vat.toFixed(2),
          p.net.toFixed(2),
          p.sharePct.toFixed(2),
        ])
      );
      if (analytics.addons?.length) {
        rows.push(
          [],
          ["Add-on", "Units", "Value at menu price (incl. VAT)"],
          ...analytics.addons.map((a) => [a.name, a.units, a.gross.toFixed(2)])
        );
      }
    }
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    // BOM so Excel opens the file as UTF-8 (Arabic names stay readable)
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sales-report-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const printZ = () => {
    if (!summary || !settings) return;
    const lines = [
      settings.shopName,
      settings.shopNameAr,
      "END OF DAY Z-REPORT",
      ...(settings.trn?.trim() ? [`TRN: ${settings.trn.trim()}`] : []),
      `${formatDubai(new Date(summary.range.start))} → ${formatDubai(new Date(summary.range.end))}`,
      "Returns by return date",
      "--------------------------------",
      `Gross Sales: ${summary.kpis.grossSales}`,
      `Discounts:  -${summary.kpis.discountTotal} (${summary.kpis.discountCount} bills)`,
      `Returns:    -${summary.kpis.returnsTotal} (${summary.kpis.returnsCount})`,
      `Net Sales:   ${summary.kpis.netSales}`,
      `VAT:         ${summary.kpis.totalVat}`,
      `Excl. VAT:   ${summary.kpis.netSalesExclVat}`,
      `Orders:      ${summary.kpis.orderCount}`,
      `AOV:         ${summary.kpis.aov}`,
      `Packaging:   ${summary.kpis.packagingGross} (VAT ${summary.kpis.packagingVat})`,
      `Extra:       ${summary.kpis.extraChargeGross} (VAT ${summary.kpis.extraChargeVat})`,
      "--------------------------------",
      "MODE  CNT        VAT      TOTAL",
      ...(["card", "cash", "returns", "total"] as const).map((k) => {
        const p = summary.payments[k];
        const label = { card: "CARD", cash: "CASH", returns: "RETS", total: "NET" }[k];
        return `${label.padEnd(5)} ${String(p.count).padStart(3)} ${p.vat.padStart(10)} ${p.total.padStart(10)}`;
      }),
      "--------------------------------",
      "Thank you",
    ];
    printJobsSequential([
      {
        kind: "Z_REPORT",
        settings: { ...settings, paperWidth: "MM_80" },
        zReportText: lines.join("\n"),
      },
    ]);
  };

  // PDF covers exactly the business days the summary on screen is for
  const pdfRange = summary
    ? { from: dubaiYmd(new Date(summary.range.start)), to: dubaiYmd(new Date(summary.range.end)) }
    : null;
  const pdfDays = pdfRange
    ? Math.round((Date.parse(`${pdfRange.to}T00:00:00Z`) - Date.parse(`${pdfRange.from}T00:00:00Z`)) / 86_400_000) + 1
    : 0;
  const downloadPdf = async () => {
    if (!pdfRange) return;
    setPdfBusy(true);
    await downloadClosingPdf(pdfRange.from === pdfRange.to ? { date: pdfRange.from } : pdfRange);
    setPdfBusy(false);
  };

  const productRows = mode === "top" ? analytics?.products || [] : analytics?.slowMovers || [];

  return (
    <div className="p-3 sm:p-4 space-y-4 overflow-y-auto min-h-0 flex-1 pb-4">
      <div className="flex flex-col sm:flex-row flex-wrap gap-2 items-start sm:items-center justify-between">
        <h1 className="text-lg sm:text-xl font-semibold">Sales Reports</h1>
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <Button
              key={p.id}
              variant={preset === p.id ? "default" : "outline"}
              className="h-11"
              onClick={() => {
                setPreset(p.id);
                setTab("overview");
                if (p.id !== "custom") void loadSummary(p.id);
              }}
            >
              {p.label}
            </Button>
          ))}
        </div>
      </div>

      {preset === "custom" && (
        <div className="flex flex-col sm:flex-row flex-wrap gap-2 items-stretch sm:items-end">
          <div className="flex-1 min-w-[140px]">
            <div className="text-xs mb-1 text-muted-foreground">From (business day)</div>
            <Input type="date" className="h-11" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="flex-1 min-w-[140px]">
            <div className="text-xs mb-1 text-muted-foreground">To (business day)</div>
            <Input type="date" className="h-11" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <Button
            className="h-11"
            onClick={() => {
              setTab("overview");
              void loadSummary("custom", { from, to });
            }}
          >
            Apply
          </Button>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Each business day runs 5:00 AM to the next day 5:00 AM (Dubai), so late-night bills count on the
        evening they belong to. Sales by bill date, returns by return date.
      </p>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={tab === "overview" ? "default" : "outline"}
          className="h-11"
          onClick={() => setTab("overview")}
        >
          Overview & Payments
        </Button>
        <Button
          type="button"
          variant={tab === "products" ? "default" : "outline"}
          className="h-11"
          onClick={() => setTab("products")}
        >
          Product Sales & Detailed Analytics
        </Button>
        <Button
          type="button"
          variant={tab === "closing" ? "default" : "outline"}
          className="h-11"
          onClick={() => setTab("closing")}
        >
          Daily closing & sessions
        </Button>
      </div>

      {tab === "closing" && <DailyClosing />}

      {!summary && tab !== "closing" ? (
        <div className="space-y-4 animate-pulse" role="status" aria-busy="true" aria-label="Loading report">
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-24 rounded-xl border bg-muted/50" aria-hidden />
            ))}
          </div>
          <ListSkeleton rows={4} />
        </div>
      ) : null}

      {summary && tab === "overview" && (
        <>
          <div
            aria-busy={refreshingSummary}
            className={
              summaryIsStale && refreshingSummary
                ? "opacity-60 pointer-events-none transition-opacity grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3"
                : "grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3"
            }
          >
            {(
              [
                ["Gross Sales", formatCurrency(Number(summary.kpis.grossSales)), "Menu price · before discounts & returns"],
                [
                  "Discounts given",
                  `− ${formatCurrency(Number(summary.kpis.discountTotal))}`,
                  `${summary.kpis.discountCount} ${summary.kpis.discountCount === 1 ? "bill" : "bills"}`,
                ],
                [
                  "Returns",
                  `− ${formatCurrency(Number(summary.kpis.returnsTotal))}`,
                  `${summary.kpis.returnsCount} ${summary.kpis.returnsCount === 1 ? "return" : "returns"} · VAT ${formatCurrency(Math.abs(Number(summary.payments.returns.vat)))}`,
                ],
                ["Net Sales", formatCurrency(Number(summary.kpis.netSales)), "Gross − discounts − returns"],
                ["VAT Collected", formatCurrency(Number(summary.kpis.totalVat)), "Included in Net Sales"],
                ["Net Sales excl. VAT", formatCurrency(Number(summary.kpis.netSalesExclVat)), "Net Sales − VAT"],
                ["Orders", String(summary.kpis.orderCount), null],
                ["Avg Order", formatCurrency(Number(summary.kpis.aov)), "Net Sales ÷ orders"],
                [
                  "Packaging",
                  formatCurrency(Number(summary.kpis.packagingGross)),
                  `VAT ${formatCurrency(Number(summary.kpis.packagingVat))}`,
                ],
                [
                  "Extra charges",
                  formatCurrency(Number(summary.kpis.extraChargeGross)),
                  `VAT ${formatCurrency(Number(summary.kpis.extraChargeVat))}`,
                ],
              ] as const
            ).map(([label, value, hint]) => (
              <Card key={label}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm text-muted-foreground font-medium">{label}</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-xl font-semibold">{value}</div>
                  {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Payment mode breakdown</CardTitle>
            </CardHeader>
            <CardContent className="overflow-auto">
              <table className="w-full text-sm min-w-[480px]">
                <thead className="text-left bg-muted/40">
                  <tr>
                    <th className="p-2">Mode</th>
                    <th className="p-2">Count</th>
                    <th className="p-2">Excl. VAT</th>
                    <th className="p-2">VAT</th>
                    <th className="p-2">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {PAYMENT_ROWS.map(({ key, label }) => (
                    <tr key={key} className="border-t">
                      <td className="p-2">{label}</td>
                      <td className="p-2">{summary.payments[key].count}</td>
                      <td className="p-2">{formatCurrency(Number(summary.payments[key].net))}</td>
                      <td className="p-2">{formatCurrency(Number(summary.payments[key].vat))}</td>
                      <td className="p-2">{formatCurrency(Number(summary.payments[key].total))}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 font-semibold bg-muted/30">
                    <td className="p-2">Net Total</td>
                    <td className="p-2">{summary.payments.total.count}</td>
                    <td className="p-2">{formatCurrency(Number(summary.payments.total.net))}</td>
                    <td className="p-2">{formatCurrency(Number(summary.payments.total.vat))}</td>
                    <td className="p-2">{formatCurrency(Number(summary.payments.total.total))}</td>
                  </tr>
                </tfoot>
              </table>
              {summary.splitCount > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {summary.splitCount} {summary.splitCount === 1 ? "bill was" : "bills were"} paid part in cash and part by
                  card. Each is in both the Card and Cash count, and only once in the total.
                </p>
              )}
              {!(summary.reconcile.equalsNetSales && summary.reconcile.equalsVat) && (
                <p className="mt-2 text-xs text-amber-700">
                  Payment totals differ from the daily summary — run “Recalculate / Verify Totals”.
                </p>
              )}
              <div className="mt-3 grid grid-cols-2 md:grid-cols-4 gap-2 text-center text-xs">
                <div className="rounded-lg bg-blue-50 p-3">
                  Card
                  <div className="text-lg font-semibold">
                    {formatCurrency(Number(summary.payments.card.total))}
                  </div>
                  <div className="text-muted-foreground">VAT {formatCurrency(Number(summary.payments.card.vat))}</div>
                </div>
                <div className="rounded-lg bg-amber-50 p-3">
                  Cash
                  <div className="text-lg font-semibold">
                    {formatCurrency(Number(summary.payments.cash.total))}
                  </div>
                  <div className="text-muted-foreground">VAT {formatCurrency(Number(summary.payments.cash.vat))}</div>
                </div>
                <div className="rounded-lg bg-rose-50 p-3">
                  Returns
                  <div className="text-lg font-semibold">
                    {formatCurrency(Number(summary.payments.returns.total))}
                  </div>
                  <div className="text-muted-foreground">VAT {formatCurrency(Number(summary.payments.returns.vat))}</div>
                </div>
                <div className="rounded-lg bg-emerald-50 p-3">
                  Net Total
                  <div className="text-lg font-semibold">
                    {formatCurrency(Number(summary.payments.total.total))}
                  </div>
                  <div className="text-muted-foreground">VAT {formatCurrency(Number(summary.payments.total.vat))}</div>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" className="h-11" onClick={exportCsv}>
              Export CSV
            </Button>
            <Button
              variant="secondary"
              className="h-11"
              disabled={pdfBusy || summaryIsStale || pdfDays > PDF_MAX_DAYS}
              title={pdfDays > PDF_MAX_DAYS ? `The PDF can cover up to ${PDF_MAX_DAYS} days - choose a shorter range` : undefined}
              onClick={() => void downloadPdf()}
            >
              {pdfBusy ? "Making PDF…" : pdfDays > 1 ? `Download PDF (${pdfDays} days)` : "Download PDF"}
            </Button>
            <Button variant="outline" className="h-11" onClick={printZ} disabled={!settings}>
              Print 80mm Z-Report
            </Button>
            <Button type="button" className="h-11" variant="outline" onClick={() => setTab("products")}>
              View Product Sales & Detailed Analytics
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              disabled={recalculating}
              onClick={() =>
                startRecalc(async () => {
                  try {
                    const res = await recalculateSalesSummaryAction({
                      preset,
                      from: from || undefined,
                      to: to || undefined,
                    });
                    toast.success(`Recalculated ${res.days} day(s)`);
                    await loadSummary(preset, { from, to }, { fresh: true });
                  } catch {
                    toast.error("Recalculate failed");
                  }
                })
              }
            >
              Recalculate / Verify Totals
            </Button>
          </div>
          {pdfDays > PDF_MAX_DAYS && (
            <p className="text-xs text-muted-foreground">
              The PDF can cover up to {PDF_MAX_DAYS} days. Choose a shorter custom range to download it.
            </p>
          )}
        </>
      )}

      {summary && tab === "products" && (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              variant={mode === "top" ? "default" : "outline"}
              className="h-11"
              onClick={() => setMode("top")}
            >
              Top Selling
            </Button>
            <Button
              variant={mode === "slow" ? "default" : "outline"}
              className="h-11"
              onClick={() => setMode("slow")}
            >
              Zero / Slow Movers
            </Button>
            <Button variant="secondary" className="h-11" onClick={exportCsv} disabled={!analytics}>
              Export CSV
            </Button>
          </div>

          {!analytics || loadingAnalytics ? (
            <ListSkeleton rows={8} />
          ) : (
            <div className="rounded-xl border overflow-auto">
              <table className="w-full text-sm min-w-[800px]">
                <thead className="bg-muted/50 text-left">
                  <tr>
                    <th className="p-3">Product</th>
                    <th className="p-3">Category</th>
                    <th className="p-3">Units</th>
                    <th className="p-3">Gross</th>
                    <th className="p-3">VAT</th>
                    <th className="p-3">Net</th>
                    <th className="p-3">Share %</th>
                  </tr>
                </thead>
                <tbody>
                  {productRows.map((p) => (
                    <tr key={p.sku} className="border-t">
                      <td className="p-3">
                        <div>{p.name}</div>
                        {p.nameAlt && (
                          <div className="text-xs text-muted-foreground" dir="rtl">
                            {p.nameAlt}
                          </div>
                        )}
                      </td>
                      <td className="p-3">{p.category}</td>
                      <td className="p-3">{p.units}</td>
                      <td className="p-3">{formatCurrency(p.gross)}</td>
                      <td className="p-3">{formatCurrency(p.vat)}</td>
                      <td className="p-3">{formatCurrency(p.net)}</td>
                      <td className="p-3">{p.sharePct.toFixed(1)}%</td>
                    </tr>
                  ))}
                  {productRows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-muted-foreground">
                        No product rows for this range
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {analytics && !loadingAnalytics && mode === "top" && (analytics.addons?.length ?? 0) > 0 && (
            <div className="rounded-xl border overflow-auto">
              <div className="px-3 pt-3 pb-1">
                <h3 className="font-semibold text-sm">Add-ons sold</h3>
                <p className="text-xs text-muted-foreground">
                  At menu price (incl. VAT, net of returns). Product totals above are after any
                  bill discount, so they can be a little lower.
                </p>
              </div>
              <table className="w-full text-sm min-w-[420px]">
                <thead className="bg-muted/50 text-left">
                  <tr>
                    <th className="p-3">Add-on</th>
                    <th className="p-3">Units</th>
                    <th className="p-3">Value (menu price)</th>
                  </tr>
                </thead>
                <tbody>
                  {analytics.addons.map((a) => (
                    <tr key={a.code} className="border-t">
                      <td className="p-3">{a.name}</td>
                      <td className="p-3">{a.units}</td>
                      <td className="p-3">{formatCurrency(a.gross)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
