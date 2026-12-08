"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { getSalesReportAction, type ReportPreset } from "@/app/actions/reports";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import { printJobsSequential } from "@/lib/print/service";
import { formatCurrency } from "@/lib/utils";
import { dubaiYmd, formatDubai } from "@/lib/timezone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";

type Report = Awaited<ReturnType<typeof getSalesReportAction>>;

const presets: { id: ReportPreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "last7", label: "Last 7 Days" },
  { id: "month", label: "This Month" },
  { id: "custom", label: "Custom" },
];

export function ReportsClient() {
  const { settings } = useShopSettings();
  const [preset, setPreset] = useState<ReportPreset>("today");
  const [from, setFrom] = useState(() => dubaiYmd());
  const [to, setTo] = useState(() => dubaiYmd());
  const [mode, setMode] = useState<"top" | "slow">("top");
  const [report, setReport] = useState<Report | null>(null);
  const [pending, start] = useTransition();
  const reqSeq = useRef(0);

  const load = (p: ReportPreset, range?: { from?: string; to?: string }) => {
    const seq = ++reqSeq.current;
    start(async () => {
      try {
        const data = await getSalesReportAction({
          preset: p,
          from: range?.from ?? (from || undefined),
          to: range?.to ?? (to || undefined),
        });
        if (seq !== reqSeq.current) return;
        setReport(data);
      } catch {
        if (seq === reqSeq.current) {
          toast.error("Failed to load report (check login/DB)");
        }
      }
    });
  };

  useEffect(() => {
    load("today");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exportCsv = () => {
    if (!report) return;
    const rows = [
      ["Metric", "Value"],
      ["Gross Sales", report.kpis.grossSales],
      ["Net Sales", report.kpis.netSales],
      ["VAT", report.kpis.totalVat],
      ["Packaging Gross", report.kpis.packagingGross],
      ["Packaging VAT", report.kpis.packagingVat],
      ["Extra Gross", report.kpis.extraChargeGross],
      ["Extra VAT", report.kpis.extraChargeVat],
      [],
      ["SKU", "Name", "Name AR", "Category", "Units", "Gross", "VAT", "Net", "Share %"],
      ...report.products.map((p) => [
        p.sku,
        p.name,
        p.nameAlt || "",
        p.category,
        p.units,
        p.gross.toFixed(2),
        p.vat.toFixed(2),
        p.net.toFixed(2),
        p.sharePct.toFixed(2),
      ]),
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sales-report-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const printZ = () => {
    if (!report || !settings) return;
    const lines = [
      settings.shopName,
      settings.shopNameAr,
      "END OF DAY Z-REPORT",
      ...(settings.trn?.trim() ? [`TRN: ${settings.trn.trim()}`] : []),
      `${formatDubai(new Date(report.range.start))} → ${formatDubai(new Date(report.range.end))}`,
      "Returns by return date",
      "--------------------------------",
      `Gross Sales: ${report.kpis.grossSales}`,
      `Net Sales:   ${report.kpis.netSales}`,
      `VAT:         ${report.kpis.totalVat}`,
      `Orders:      ${report.kpis.orderCount}`,
      `AOV:         ${report.kpis.aov}`,
      `Returns:     ${report.kpis.returnsTotal} (${report.kpis.returnsCount})`,
      `Packaging:   ${report.kpis.packagingGross} (VAT ${report.kpis.packagingVat})`,
      `Extra:       ${report.kpis.extraChargeGross} (VAT ${report.kpis.extraChargeVat})`,
      "--------------------------------",
      `CARD  ${report.payments.card.count}  ${report.payments.card.total}`,
      `CASH  ${report.payments.cash.count}  ${report.payments.cash.total}`,
      `RETS  ${report.payments.returns.count}  ${report.payments.returns.total}`,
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

  const productRows = mode === "top" ? report?.products || [] : report?.slowMovers || [];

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
              disabled={pending}
              onClick={() => {
                setPreset(p.id);
                if (p.id !== "custom") load(p.id);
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
            <div className="text-xs mb-1 text-muted-foreground">From (Dubai)</div>
            <Input type="date" className="h-11" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="flex-1 min-w-[140px]">
            <div className="text-xs mb-1 text-muted-foreground">To (Dubai)</div>
            <Input type="date" className="h-11" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <Button
            className="h-11"
            onClick={() => load("custom", { from, to })}
            disabled={pending}
          >
            Apply
          </Button>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Returns counted by return date (Asia/Dubai). Order sales by order date.
        {pending ? " · Loading…" : ""}
      </p>

      {report && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
            {[
              ["Gross Sales", report.kpis.grossSales],
              ["Net Sales", report.kpis.netSales],
              ["VAT Collected", report.kpis.totalVat],
              ["Orders", String(report.kpis.orderCount)],
              ["Avg Order", report.kpis.aov],
              ["Returns", report.kpis.returnsTotal],
              ["Packaging", report.kpis.packagingGross],
              ["Extra charges", report.kpis.extraChargeGross],
            ].map(([label, value]) => (
              <Card key={label}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm text-muted-foreground font-medium">{label}</CardTitle>
                </CardHeader>
                <CardContent className="text-xl font-semibold">
                  {label === "Orders" ? value : formatCurrency(Number(value))}
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Payment mode breakdown</CardTitle>
            </CardHeader>
            <CardContent className="overflow-auto">
              <table className="w-full text-sm">
                <thead className="text-left bg-muted/40">
                  <tr>
                    <th className="p-2">Mode</th>
                    <th className="p-2">Count</th>
                    <th className="p-2">VAT</th>
                    <th className="p-2">Total</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t">
                    <td className="p-2">Card</td>
                    <td className="p-2">{report.payments.card.count}</td>
                    <td className="p-2">{formatCurrency(Number(report.payments.card.vat))}</td>
                    <td className="p-2">{formatCurrency(Number(report.payments.card.total))}</td>
                  </tr>
                  <tr className="border-t">
                    <td className="p-2">Cash</td>
                    <td className="p-2">{report.payments.cash.count}</td>
                    <td className="p-2">{formatCurrency(Number(report.payments.cash.vat))}</td>
                    <td className="p-2">{formatCurrency(Number(report.payments.cash.total))}</td>
                  </tr>
                  <tr className="border-t">
                    <td className="p-2">Returns</td>
                    <td className="p-2">{report.payments.returns.count}</td>
                    <td className="p-2">{formatCurrency(Number(report.payments.returns.vat))}</td>
                    <td className="p-2">{formatCurrency(Number(report.payments.returns.total))}</td>
                  </tr>
                </tbody>
              </table>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                <div className="rounded-lg bg-blue-50 p-3">
                  Card
                  <div className="text-lg font-semibold">
                    {formatCurrency(Number(report.payments.card.total))}
                  </div>
                </div>
                <div className="rounded-lg bg-amber-50 p-3">
                  Cash
                  <div className="text-lg font-semibold">
                    {formatCurrency(Number(report.payments.cash.total))}
                  </div>
                </div>
                <div className="rounded-lg bg-rose-50 p-3">
                  Returns
                  <div className="text-lg font-semibold">
                    {formatCurrency(Number(report.payments.returns.total))}
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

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
            <Button variant="secondary" className="h-11" onClick={exportCsv}>
              Export CSV
            </Button>
            <Button variant="outline" className="h-11" onClick={printZ} disabled={!settings}>
              Print 80mm Z-Report
            </Button>
          </div>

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
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
