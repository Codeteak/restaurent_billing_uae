"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  cashMoveAction,
  closeShiftAction,
  getCurrentShiftAction,
  openShiftAction,
  type CurrentShift,
} from "@/app/actions/shifts";
import type { ShiftReportData } from "@/lib/shift/ledger";
import { renderShiftSlip, varianceLabel } from "@/lib/shift/print";
import { printJobsSequential } from "@/lib/print/service";
import { mergePrintSettings } from "@/lib/print/localPrefs";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import { formatBusinessDate, formatDubai } from "@/lib/timezone";
import { cn, formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Fired after a session starts / closes / cash moves so every view refreshes. */
export const SHIFT_EVENT = "pos-shift-changed";
export const announceShiftChange = () => window.dispatchEvent(new Event(SHIFT_EVENT));

type ShiftState = Awaited<ReturnType<typeof getCurrentShiftAction>>;

export function useCurrentShift() {
  const [state, setState] = useState<ShiftState | null>(null);
  const [error, setError] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setState(await getCurrentShiftAction());
      setError(false);
    } catch {
      setError(true);
    }
  }, []);
  useEffect(() => {
    // first load after paint (not synchronously inside the effect)
    const first = setTimeout(() => void refresh(), 0);
    const on = () => void refresh();
    window.addEventListener(SHIFT_EVENT, on);
    // Another device may open / close the session — re-check when the tab comes back
    const vis = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", vis);
    const t = setInterval(() => void refresh(), 60_000);
    return () => {
      window.removeEventListener(SHIFT_EVENT, on);
      document.removeEventListener("visibilitychange", vis);
      clearInterval(t);
      clearTimeout(first);
    };
  }, [refresh]);
  return { state, error, refresh, shift: state?.shift ?? null };
}

export function usePrintShiftSlip() {
  const { settings } = useShopSettings();
  return (report: ShiftReportData) => {
    if (!settings) return;
    const s = mergePrintSettings(settings);
    void printJobsSequential([{ kind: "Z_REPORT", settings: s, zReportText: renderShiftSlip(report, s) }]);
  };
}

const parseAed = (v: string) => {
  const n = Number(v.replace(/,/g, "."));
  return Number.isFinite(n) ? n : NaN;
};

export function StartSessionDialog({
  open,
  onOpenChange,
  lastClosed,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  lastClosed?: ShiftState["lastClosed"];
}) {
  const [cash, setCash] = useState("");
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const n = parseAed(cash);
      if (cash.trim() === "" || Number.isNaN(n)) {
        toast.error("Count the cash in the drawer and enter it (0 if empty)");
        return;
      }
      const res = await openShiftAction({ openingCash: n, note: note || null });
      if (!res.ok) {
        toast.error(res.error);
        announceShiftChange();
        return;
      }
      toast.success(`Session started with ${formatCurrency(n)} in the drawer`);
      setCash("");
      setNote("");
      onOpenChange(false);
      announceShiftChange();
    });
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Start session</DialogTitle>
          <DialogDescription>
            Count the cash in the drawer before the first bill. Bills can only be made while a session is open.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <label className="text-sm font-medium" htmlFor="open-cash">
            Opening cash in drawer (AED)
          </label>
          <Input
            id="open-cash"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            className="h-12 text-lg"
            placeholder="0.00"
            autoFocus
            value={cash}
            onChange={(e) => setCash(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
          {lastClosed && (
            <p className="text-xs text-muted-foreground">
              Last session closed {formatDubai(new Date(lastClosed.closedAt), "dd MMM HH:mm")} with{" "}
              {formatCurrency(lastClosed.countedCash)} counted.
            </p>
          )}
          <Input
            className="h-11"
            placeholder="Note (optional)"
            value={note}
            maxLength={300}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <DialogFooter className="flex-row gap-2 sm:justify-end">
          <Button variant="outline" className="h-11 flex-1 sm:flex-none" disabled={pending} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button className="h-11 flex-1 sm:flex-none bg-emerald-700 hover:bg-emerald-800" disabled={pending} onClick={submit}>
            {pending ? "Starting…" : "Start session"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CashMoveDialog({
  open,
  onOpenChange,
  type,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  type: "IN" | "OUT";
}) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const res = await cashMoveAction({ type, amount: parseAed(amount), reason });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(type === "IN" ? "Cash in saved" : "Cash out saved");
      setAmount("");
      setReason("");
      onOpenChange(false);
      announceShiftChange();
    });
  const tags = type === "IN" ? ["Change float", "Owner added cash"] : ["Supplier paid", "Bank deposit", "Owner took cash", "Shop expense"];
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{type === "IN" ? "Cash in" : "Cash out"}</DialogTitle>
          <DialogDescription>
            {type === "IN"
              ? "Cash put into the drawer that is not from a bill."
              : "Cash taken out of the drawer that is not a refund (supplier, expenses, bank)."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Input
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            className="h-12 text-lg"
            placeholder="Amount AED"
            autoFocus
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <div className="flex flex-wrap gap-1">
            {tags.map((t) => (
              <Button key={t} type="button" size="sm" variant="outline" className="h-9 text-xs" onClick={() => setReason(t)}>
                {t}
              </Button>
            ))}
          </div>
          <Input className="h-11" placeholder="What is it for? (required)" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        </div>
        <DialogFooter className="flex-row gap-2 sm:justify-end">
          <Button variant="outline" className="h-11 flex-1 sm:flex-none" disabled={pending} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button className="h-11 flex-1 sm:flex-none" disabled={pending} onClick={submit}>
            {pending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CloseSessionDialog({
  open,
  onOpenChange,
  onClosed,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onClosed?: (r: ShiftReportData) => void;
}) {
  const [cash, setCash] = useState("");
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const n = parseAed(cash);
      if (cash.trim() === "" || Number.isNaN(n)) {
        toast.error("Count all the cash in the drawer and enter it");
        return;
      }
      const res = await closeShiftAction({ countedCash: n, note: note || null });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setCash("");
      setNote("");
      onOpenChange(false);
      announceShiftChange();
      onClosed?.(res.report);
      const v = res.report.variance ?? 0;
      toast.success(`Session closed — ${varianceLabel(v)}`);
    });
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Close session</DialogTitle>
          <DialogDescription>
            Count ALL the cash in the drawer (notes and coins) and enter the total. The report then shows what
            was expected and any difference.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <label className="text-sm font-medium" htmlFor="close-cash">
            Cash counted in drawer (AED)
          </label>
          <Input
            id="close-cash"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            className="h-12 text-lg"
            placeholder="0.00"
            autoFocus
            value={cash}
            onChange={(e) => setCash(e.target.value)}
          />
          <Input className="h-11" placeholder="Note (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </div>
        <DialogFooter className="flex-row gap-2 sm:justify-end">
          <Button variant="outline" className="h-11 flex-1 sm:flex-none" disabled={pending} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button className="h-11 flex-1 sm:flex-none bg-red-700 hover:bg-red-800" disabled={pending} onClick={submit}>
            {pending ? "Closing…" : "Close session"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: "good" | "bad" }) {
  return (
    <div className={cn("flex justify-between gap-3 py-0.5", strong && "font-semibold")}>
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("tabular-nums", tone === "good" && "text-emerald-700", tone === "bad" && "text-red-700")}>{value}</span>
    </div>
  );
}

/** Readable session report (live or closed). */
export function ShiftReportView({ r }: { r: ShiftReportData }) {
  const fc = (n: number) => formatCurrency(n);
  const v = r.variance;
  return (
    <div className="space-y-3 text-sm">
      <div className="text-xs text-muted-foreground">
        {formatBusinessDate(r.businessDate)} · started {formatDubai(new Date(r.openedAt), "dd MMM HH:mm")} by {r.openedBy}
        {r.closedAt && ` · closed ${formatDubai(new Date(r.closedAt), "dd MMM HH:mm")} by ${r.closedBy ?? ""}`}
      </div>
      {r.blind ? (
        <div className="rounded-md border p-3">
          <Row label="Bills made" value={String(r.bills.count)} />
          <Row label="Opening cash" value={fc(r.openingCash)} />
          <p className="mt-2 text-xs text-muted-foreground">
            Cash totals are shown after the session is closed and the cash is counted.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-md border p-3">
            <div className="mb-1 font-semibold">Cash drawer</div>
            <Row label="Opening cash" value={fc(r.openingCash)} />
            <Row label="+ Cash sales" value={fc(r.cash.sales)} />
            {r.cash.edits !== 0 && <Row label="± Bill changes" value={fc(r.cash.edits)} />}
            {r.cash.voids !== 0 && <Row label="− Voided bills" value={fc(r.cash.voids)} />}
            {r.cash.refunds !== 0 && <Row label="− Refunds" value={fc(r.cash.refunds)} />}
            {r.cash.cashIn !== 0 && <Row label="+ Cash in" value={fc(r.cash.cashIn)} />}
            {r.cash.cashOut !== 0 && <Row label="− Cash out" value={fc(-r.cash.cashOut)} />}
            <Row label="= Expected in drawer" value={fc(r.cash.expected)} strong />
            {r.countedCash != null && (
              <>
                <Row label="Counted" value={fc(r.countedCash)} strong />
                <Row
                  label="Difference"
                  value={varianceLabel(v)}
                  strong
                  tone={v == null || Math.round(v * 100) === 0 ? "good" : "bad"}
                />
              </>
            )}
          </div>
          <div className="rounded-md border p-3">
            <div className="mb-1 font-semibold">Card &amp; bills</div>
            <Row label="Card sales" value={fc(r.card.sales)} />
            {r.card.edits !== 0 && <Row label="± Bill changes" value={fc(r.card.edits)} />}
            {r.card.voids !== 0 && <Row label="− Voided bills" value={fc(r.card.voids)} />}
            {r.card.refunds !== 0 && <Row label="− Refunds" value={fc(r.card.refunds)} />}
            <Row label="= Card total (machine)" value={fc(r.card.net)} strong />
            <div className="my-2 border-t" />
            <Row label="Bills made" value={`${r.bills.count}${r.bills.voided ? ` (+${r.bills.voided} voided)` : ""}`} />
            <Row label="Bills total" value={fc(r.bills.total)} />
            <Row label="VAT included" value={fc(r.bills.vat)} />
            {r.bills.discount > 0 && <Row label={`Discounts (${r.bills.discountBills} bill${r.bills.discountBills === 1 ? "" : "s"})`} value={fc(r.bills.discount)} />}
            {r.counts.refunds > 0 && <Row label="Returns made" value={String(r.counts.refunds)} />}
          </div>
        </div>
      )}
      {r.movements.length > 0 && (
        <div className="rounded-md border p-3">
          <div className="mb-1 font-semibold">Cash in / out</div>
          {r.movements.map((m, i) => (
            <Row
              key={i}
              label={`${formatDubai(new Date(m.at), "HH:mm")} · ${m.type === "IN" ? "In" : "Out"} · ${m.reason} (${m.by})`}
              value={`${m.type === "IN" ? "+" : "−"}${fc(m.amount)}`}
            />
          ))}
        </div>
      )}
      {(r.openingNote || r.closingNote) && (
        <div className="text-xs text-muted-foreground">
          {r.openingNote && <div>Opening note: {r.openingNote}</div>}
          {r.closingNote && <div>Closing note: {r.closingNote}</div>}
        </div>
      )}
    </div>
  );
}

/** Compact session strip for the till. */
export function SessionBar({
  shift,
  state,
  onStart,
  error,
}: {
  shift: CurrentShift | null;
  state: ShiftState | null;
  onStart: () => void;
  error?: boolean;
}) {
  if (error) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
        Could not load session status — refresh the page.
      </div>
    );
  }
  if (!state) return null;
  if (!shift) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900 flex items-center justify-between gap-2">
        <span>No session open. Count the drawer cash to start billing.</span>
        <Button size="sm" className="h-9 shrink-0 bg-emerald-700 hover:bg-emerald-800" onClick={onStart}>
          Start session
        </Button>
      </div>
    );
  }
  if (!shift.isToday) {
    return (
      <div className="rounded-md border border-red-300 bg-red-50 px-2 py-1.5 text-xs text-red-900 flex items-center justify-between gap-2">
        <span>
          Session from {formatBusinessDate(shift.businessDate)} is still open.{" "}
          Close it before billing today.
        </span>
        <a href="/session" className="shrink-0 font-semibold underline underline-offset-2">
          Close it
        </a>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
      <span className="truncate">
        Session open since {formatDubai(new Date(shift.openedAt), "HH:mm")} · {shift.openedBy}
      </span>
      <a href="/session" className="shrink-0 font-medium text-emerald-800 underline underline-offset-2">
        Cash in/out · Close
      </a>
    </div>
  );
}
