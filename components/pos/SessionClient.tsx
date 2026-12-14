"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { getShiftReportAction, listShiftsAction } from "@/app/actions/shifts";
import type { ShiftReportData } from "@/lib/shift/ledger";
import { varianceLabel } from "@/lib/shift/print";
import { formatBusinessDate, formatDubai } from "@/lib/timezone";
import { cn, formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { downloadClosingPdf } from "@/lib/reports/download";
import {
  CashMoveDialog,
  CloseSessionDialog,
  SHIFT_EVENT,
  ShiftReportView,
  StartSessionDialog,
  useCurrentShift,
  usePrintShiftSlip,
} from "@/components/pos/SessionParts";

type ShiftRow = Awaited<ReturnType<typeof listShiftsAction>>[number];

/** Session page: start / cash in-out / close with a cash count; admin sees past sessions. */
export function SessionClient({ isAdmin }: { isAdmin: boolean }) {
  const { state, shift, error: shiftError } = useCurrentShift();
  const [report, setReport] = useState<ShiftReportData | null>(null);
  const [justClosed, setJustClosed] = useState<ShiftReportData | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [move, setMove] = useState<"IN" | "OUT" | null>(null);
  const [history, setHistory] = useState<ShiftRow[]>([]);
  const [viewing, setViewing] = useState<ShiftReportData | null>(null);
  const print = usePrintShiftSlip();
  const [pdfBusy, setPdfBusy] = useState(false);
  const pdf = async (id: string) => {
    setPdfBusy(true);
    await downloadClosingPdf({ session: id });
    setPdfBusy(false);
  };

  const load = useCallback(async () => {
    const res = await getShiftReportAction();
    if (res.ok) setReport(res.report);
    if (isAdmin) setHistory(await listShiftsAction({ limit: 30 }));
  }, [isAdmin]);

  useEffect(() => {
    // first load after paint (not synchronously inside the effect)
    const first = setTimeout(() => void load(), 0);
    const on = () => void load();
    window.addEventListener(SHIFT_EVENT, on);
    return () => {
      clearTimeout(first);
      window.removeEventListener(SHIFT_EVENT, on);
    };
  }, [load]);

  const openReport = async (id: string) => {
    const res = await getShiftReportAction(id);
    if (!res.ok) toast.error(res.error);
    else if (res.report) setViewing(res.report);
  };

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4 p-3 sm:p-4 overflow-y-auto">
      <div>
        <h1 className="text-xl font-semibold">Session</h1>
        <p className="text-sm text-muted-foreground">
          Business day runs 5:00 AM to 5:00 AM. Start a session with the cash in the drawer, close it by counting the
          cash. The report shows what should be in the drawer and any difference.
        </p>
      </div>

      {justClosed && (
        <div className="rounded-xl border-2 border-emerald-300 bg-emerald-50/40 p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold">Session closed — {varianceLabel(justClosed.variance)}</div>
            <div className="flex gap-2">
              <Button variant="outline" className="h-10" onClick={() => print(justClosed)}>
                Print closing report
              </Button>
              <Button variant="outline" className="h-10" disabled={pdfBusy} onClick={() => void pdf(justClosed.id)}>
                {pdfBusy ? "Making PDF…" : "Download PDF"}
              </Button>
              <Button variant="ghost" className="h-10" onClick={() => setJustClosed(null)}>
                Hide
              </Button>
            </div>
          </div>
          <ShiftReportView r={justClosed} />
        </div>
      )}

      {shiftError && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          Could not load the session status — refresh the page. If it keeps happening, check the internet
          connection.
        </div>
      )}

      {state && !shift && (
        <div className="rounded-xl border p-4 space-y-3">
          <div className="font-semibold">No session open</div>
          <p className="text-sm text-muted-foreground">
            Bills cannot be made until a session is started. Count the cash in the drawer first.
          </p>
          <Button className="h-11 bg-emerald-700 hover:bg-emerald-800" onClick={() => setStartOpen(true)}>
            Start session
          </Button>
        </div>
      )}

      {shift && (
        <div className={cn("rounded-xl border p-3 space-y-3", !shift.isToday && "border-red-300 bg-red-50/40")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold">
                Session open · {formatBusinessDate(shift.businessDate)}
              </div>
              {!shift.isToday && (
                <div className="text-sm text-red-800">
                  This session is from an earlier business day. Count the cash and close it, then start today&apos;s
                  session.
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className="h-10" onClick={() => setMove("IN")}>
                Cash in
              </Button>
              <Button variant="outline" className="h-10" onClick={() => setMove("OUT")}>
                Cash out
              </Button>
              {isAdmin && report && (
                <Button variant="outline" className="h-10" onClick={() => print(report)}>
                  Print (X report)
                </Button>
              )}
              <Button className="h-10 bg-red-700 hover:bg-red-800" onClick={() => setCloseOpen(true)}>
                Close session
              </Button>
            </div>
          </div>
          {report && <ShiftReportView r={report} />}
        </div>
      )}

      {isAdmin && history.length > 0 && (
        <div className="rounded-xl border overflow-auto">
          <div className="px-3 pt-3 pb-1 font-semibold">Recent sessions</div>
          <table className="w-full text-sm min-w-[640px]">
            <thead className="bg-muted/50 text-left">
              <tr>
                <th className="p-2">Business day</th>
                <th className="p-2">Open → close</th>
                <th className="p-2">Opening</th>
                <th className="p-2">Expected</th>
                <th className="p-2">Counted</th>
                <th className="p-2">Difference</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr
                  key={h.id}
                  className="border-t cursor-pointer hover:bg-muted/40"
                  onClick={() => void openReport(h.id)}
                >
                  <td className="p-2">{formatBusinessDate(h.businessDate)}</td>
                  <td className="p-2 text-xs">
                    {formatDubai(new Date(h.openedAt), "HH:mm")} {h.openedBy} →{" "}
                    {h.closedAt ? `${formatDubai(new Date(h.closedAt), "HH:mm")} ${h.closedBy ?? ""}` : "open"}
                  </td>
                  <td className="p-2 tabular-nums">{formatCurrency(h.openingCash)}</td>
                  <td className="p-2 tabular-nums">{h.expectedCash == null ? "—" : formatCurrency(h.expectedCash)}</td>
                  <td className="p-2 tabular-nums">{h.countedCash == null ? "—" : formatCurrency(h.countedCash)}</td>
                  <td
                    className={cn(
                      "p-2 tabular-nums font-medium",
                      h.variance != null && Math.round(h.variance * 100) !== 0 ? "text-red-700" : "text-emerald-700"
                    )}
                  >
                    {h.status === "OPEN" ? "open" : varianceLabel(h.variance)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <StartSessionDialog open={startOpen} onOpenChange={setStartOpen} lastClosed={state?.lastClosed} />
      <CloseSessionDialog open={closeOpen} onOpenChange={setCloseOpen} onClosed={(r) => setJustClosed(r)} />
      {move && <CashMoveDialog open={!!move} type={move} onOpenChange={(o) => !o && setMove(null)} />}

      <Dialog open={!!viewing} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Session report{viewing?.status === "CLOSED" ? ` — ${varianceLabel(viewing.variance)}` : " (open)"}
            </DialogTitle>
          </DialogHeader>
          {viewing && (
            <>
              <ShiftReportView r={viewing} />
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" className="h-10" onClick={() => print(viewing)}>
                  Print
                </Button>
                <Button variant="outline" className="h-10" disabled={pdfBusy} onClick={() => void pdf(viewing.id)}>
                  {pdfBusy ? "Making PDF…" : "Download PDF (full report)"}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
