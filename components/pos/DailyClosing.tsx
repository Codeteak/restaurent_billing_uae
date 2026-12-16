"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { getDailyClosingAction } from "@/app/actions/shifts";
import type { getSalesSummaryAction } from "@/app/actions/reports";
import { getJson } from "@/lib/api/client";
import { renderDailyClosing, varianceLabel } from "@/lib/shift/print";
import { printJobsSequential } from "@/lib/print/service";
import { mergePrintSettings } from "@/lib/print/localPrefs";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import { ShiftReportView } from "@/components/pos/SessionParts";
import { addDubaiDays, dubaiYmd, formatBusinessDate, formatDubai } from "@/lib/timezone";
import { cn, formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { downloadClosingPdf } from "@/lib/reports/download";

type Closing = Awaited<ReturnType<typeof getDailyClosingAction>>;
type Summary = Awaited<ReturnType<typeof getSalesSummaryAction>>;

const KIND_LABEL: Record<string, string> = {
  SALE: "Sale",
  EDIT: "Bill change",
  VOID: "Voided bill",
  REFUND: "Refund",
  CASH_IN: "Cash in",
  CASH_OUT: "Cash out",
};

/** Daily closing for one business day (05:00 → 05:00): sales + every session's drawer. */
export function DailyClosing() {
  const { settings } = useShopSettings();
  const [date, setDate] = useState(() => dubaiYmd());
  const [data, setData] = useState<Closing | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);

  const load = useCallback(async (d: string) => {
    setLoading(true);
    try {
      const [c, s] = await Promise.all([
        getDailyClosingAction({ date: d }),
        getJson<Summary>("/api/reports/summary", { preset: "custom", from: d, to: d }, { fresh: true }),
      ]);
      setData(c);
      setSummary(s);
    } catch {
      toast.error("Daily closing not loaded — check the connection");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(date);
  }, [date, load]);

  const printIt = () => {
    if (!data || !summary || !settings) return;
    const s = mergePrintSettings(settings);
    const k = summary.kpis;
    printJobsSequential([
      {
        kind: "Z_REPORT",
        settings: s,
        zReportText: renderDailyClosing(
          data,
          {
            grossSales: k.grossSales,
            netSales: k.netSales,
            totalVat: k.totalVat,
            orderCount: k.orderCount,
            returnsTotal: k.returnsTotal,
            returnsCount: k.returnsCount,
            discountTotal: k.discountTotal,
            discountCount: k.discountCount,
            packagingGross: k.packagingGross,
            extraChargeGross: k.extraChargeGross,
            card: summary.payments.card.total,
            cash: summary.payments.cash.total,
          },
          s
        ),
      },
    ]);
  };

  const k = summary?.kpis;
  const fc = (n: number | string) => formatCurrency(Number(n));
  const shift = (days: number) => setDate(dubaiYmd(addDubaiDays(new Date(`${date}T12:00:00+04:00`), days)));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <div className="text-xs mb-1 text-muted-foreground">Business day (5:00 AM → 5:00 AM)</div>
          <div className="flex gap-1">
            <Button variant="outline" className="h-11 px-3" onClick={() => shift(-1)} aria-label="Previous day">
              ‹
            </Button>
            <Input type="date" className="h-11 w-44" value={date} max={dubaiYmd()} onChange={(e) => e.target.value && setDate(e.target.value)} />
            <Button variant="outline" className="h-11 px-3" disabled={date >= dubaiYmd()} onClick={() => shift(1)} aria-label="Next day">
              ›
            </Button>
          </div>
        </div>
        <Button className="h-11" disabled={!data || !summary || loading} onClick={printIt}>
          Print daily closing
        </Button>
        <Button
          variant="outline"
          className="h-11"
          disabled={pdfBusy}
          onClick={async () => {
            setPdfBusy(true);
            await downloadClosingPdf({ date });
            setPdfBusy(false);
          }}
        >
          {pdfBusy ? "Making PDF…" : "Download PDF (full report)"}
        </Button>
        {loading && <span className="text-sm text-muted-foreground">Loading…</span>}
      </div>

      {data && k && summary && (
        <>
          <div className="text-sm font-medium">
            {formatBusinessDate(data.businessDate)} · 5:00 AM to next day 5:00 AM
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
            {[
              ["Bills", String(k.orderCount)],
              ["Gross sales (menu price)", fc(k.grossSales)],
              [`Discounts given (${k.discountCount})`, `− ${fc(k.discountTotal)}`],
              [`Returns (${k.returnsCount})`, `− ${fc(k.returnsTotal)}`],
              ["Net sales", fc(k.netSales)],
              ["VAT (in net sales)", fc(k.totalVat)],
              ["Cash bills", fc(summary.payments.cash.total)],
              ["Card bills", fc(summary.payments.card.total)],
              ["Cash difference", data.totals.variance == null ? "Not counted yet" : varianceLabel(data.totals.variance)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border p-2">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div
                  className={cn(
                    "font-semibold tabular-nums",
                    label === "Cash difference" && Math.round((data.totals.variance ?? 0) * 100) !== 0 && "text-red-700"
                  )}
                >
                  {value}
                </div>
              </div>
            ))}
          </div>

          {data.totals.openSessions > 0 && (
            <p className="rounded-md bg-amber-50 px-2 py-1.5 text-sm text-amber-900">
              {data.totals.openSessions} session(s) still open — close them on the Session page to finish this day.
            </p>
          )}
          {data.check.applicable ? (
            <p className={cn("text-xs", data.check.ok ? "text-emerald-800" : "text-red-700")}>
              {data.check.ok
                ? `Check ✓ — bills of this day (${fc(data.check.billsTotal)}) match the drawer/card ledger exactly.`
                : `Check ✗ — bills ${fc(data.check.billsTotal)} vs ledger ${fc(data.check.ledgerTotal)}. Use "Recalculate" on the Overview tab and tell support.`}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              This day has bills from before sessions were introduced, so the drawer check is not available.
            </p>
          )}

          <div className="rounded-xl border overflow-auto">
            <div className="px-3 pt-3 pb-1 font-semibold">Sessions ({data.sessions.length})</div>
            {data.sessions.length === 0 ? (
              <p className="px-3 pb-3 text-sm text-muted-foreground">No session on this day.</p>
            ) : (
              <table className="w-full text-sm min-w-[640px]">
                <thead className="bg-muted/50 text-left">
                  <tr>
                    <th className="p-2">Time · by</th>
                    <th className="p-2">Opening</th>
                    <th className="p-2">Expected cash</th>
                    <th className="p-2">Counted</th>
                    <th className="p-2">Difference</th>
                    <th className="p-2">Card</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sessions.map((r) => (
                    <Fragment key={r.id}>
                      <tr className="border-t cursor-pointer hover:bg-muted/40" onClick={() => setOpenId(openId === r.id ? null : r.id)}>
                        <td className="p-2 text-xs">
                          {formatDubai(new Date(r.openedAt), "HH:mm")}–{r.closedAt ? formatDubai(new Date(r.closedAt), "HH:mm") : "open"} · {r.openedBy}
                        </td>
                        <td className="p-2 tabular-nums">{fc(r.openingCash)}</td>
                        <td className="p-2 tabular-nums">{fc(r.cash.expected)}</td>
                        <td className="p-2 tabular-nums">{r.countedCash == null ? "—" : fc(r.countedCash)}</td>
                        <td
                          className={cn(
                            "p-2 font-medium",
                            r.variance != null && Math.round(r.variance * 100) !== 0 ? "text-red-700" : "text-emerald-700"
                          )}
                        >
                          {r.status === "OPEN" ? "open" : varianceLabel(r.variance)}
                        </td>
                        <td className="p-2 tabular-nums">{fc(r.card.net)}</td>
                      </tr>
                      {openId === r.id && (
                        <tr className="border-t bg-muted/20">
                          <td colSpan={6} className="p-3">
                            <ShiftReportView r={r} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                  <tr className="border-t font-semibold">
                    <td className="p-2">Total</td>
                    <td className="p-2 tabular-nums">{fc(data.totals.openingCash)}</td>
                    <td className="p-2 tabular-nums">{fc(data.totals.expectedCash)}</td>
                    <td className="p-2 tabular-nums">{fc(data.totals.countedCash)}</td>
                    <td className="p-2">{varianceLabel(data.totals.variance)}</td>
                    <td className="p-2 tabular-nums">{fc(data.totals.cardNet)}</td>
                  </tr>
                </tbody>
              </table>
            )}
          </div>

          {data.outside.length > 0 && (
            <div className="rounded-xl border p-3 text-sm">
              <div className="font-semibold">Changes outside the session counts</div>
              <p className="text-xs text-muted-foreground mb-2">
                No session was open, or an earlier bill was corrected. Not in any count above. Cash {fc(data.outsideCash)} · Card {fc(data.outsideCard)}
              </p>
              {data.outside.map((e, i) => (
                <div key={i} className="flex justify-between gap-2 py-0.5">
                  <span>
                    {formatDubai(new Date(e.at), "HH:mm")} · {KIND_LABEL[e.kind] ?? e.kind} · {e.method === "CASH" ? "Cash" : "Card"} · {e.by}
                    {e.reason ? ` · ${e.reason}` : ""}
                  </span>
                  <span className="tabular-nums">{fc(e.amount)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
