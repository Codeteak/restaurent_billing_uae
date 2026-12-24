"use client";

import { toFils } from "@/lib/tax/vat";
import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  cashMoveAction,
  closeShiftAction,
  getCurrentShiftAction,
  getShiftReportAction,
  openShiftAction,
  type CurrentShift,
} from "@/app/actions/shifts";
import type { DrawerAnswer, DrawerQuestion, ShiftReportData } from "@/lib/shift/ledger";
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
  /** Opening cash is not what the last session closed with: ask once before starting. */
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const entered = parseAed(cash);
  const diff = lastClosed && !Number.isNaN(entered) ? Math.round((entered - lastClosed.countedCash) * 100) / 100 : 0;
  const change = (o: boolean) => {
    setConfirming(false);
    onOpenChange(o);
  };
  const submit = () =>
    start(async () => {
      const n = parseAed(cash);
      if (cash.trim() === "" || Number.isNaN(n)) {
        toast.error("Count the cash in the drawer and enter it (0 if empty)");
        return;
      }
      if (diff !== 0 && !confirming) {
        setConfirming(true);
        return;
      }
      const res = await openShiftAction({ openingCash: n, note: note || null });
      if (!res.ok) {
        setConfirming(false);
        toast.error(res.error);
        announceShiftChange();
        return;
      }
      toast.success(`Session started with ${formatCurrency(n)} in the drawer`);
      setCash("");
      setNote("");
      change(false);
      announceShiftChange();
    });
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && change(o)}>
      <DialogContent className="max-w-sm">
        {confirming && lastClosed ? (
          <>
            <DialogHeader>
              <DialogTitle>The cash is different from last time. Is it correct?</DialogTitle>
              <DialogDescription>
                There is {formatCurrency(Math.abs(diff))} {diff < 0 ? "less" : "more"} than when the last session closed.
              </DialogDescription>
            </DialogHeader>
            <div className="rounded-md border p-3 text-sm">
              <Row
                label={`Last closed ${formatDubai(new Date(lastClosed.closedAt), "dd MMM, h:mm a")}`}
                value={formatCurrency(lastClosed.countedCash)}
              />
              <Row label="You entered now" value={formatCurrency(entered)} strong />
            </div>
            <DialogFooter className="flex-row gap-2 sm:justify-end">
              <Button variant="outline" className="h-11 flex-1 sm:flex-none" disabled={pending} onClick={() => setConfirming(false)}>
                Count again
              </Button>
              <Button className="h-11 flex-1 sm:flex-none bg-emerald-700 hover:bg-emerald-800" disabled={pending} onClick={submit}>
                {pending ? "Starting…" : "Yes, start"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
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
                placeholder="Type the amount"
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
              <Button variant="outline" className="h-11 flex-1 sm:flex-none" disabled={pending} onClick={() => change(false)}>
                Cancel
              </Button>
              <Button className="h-11 flex-1 sm:flex-none bg-emerald-700 hover:bg-emerald-800" disabled={pending} onClick={submit}>
                {pending ? "Starting…" : "Start session"}
              </Button>
            </DialogFooter>
          </>
        )}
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

type CloseStep = "moves" | "count" | "recount" | "reason";

/**
 * Close in small steps: 1) is all cash taken out / put in entered? 2) count the drawer.
 * When it does not match: count again, then write why. The cashier is never told the
 * expected amount, only that it is different.
 */
export function CloseSessionDialog({
  open,
  onOpenChange,
  onClosed,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onClosed?: (r: ShiftReportData) => void;
}) {
  const [step, setStep] = useState<CloseStep>("moves");
  const [cash, setCash] = useState("");
  const [note, setNote] = useState("");
  const [move, setMove] = useState<"IN" | "OUT" | null>(null);
  const [moves, setMoves] = useState<ShiftReportData["movements"] | null>(null);
  /** Every count typed in this closing, from the server; and whether one must be chosen. */
  const [counts, setCounts] = useState<number[]>([]);
  const [mustChoose, setMustChoose] = useState(false);
  const [chosen, setChosen] = useState<number | null>(null);
  const [pending, start] = useTransition();

  // What is already entered in this session (again after each new entry)
  useEffect(() => {
    if (!open) return;
    let live = true;
    const load = async () => {
      try {
        const res = await getShiftReportAction();
        if (live && res.ok) setMoves(res.report?.movements ?? []);
      } catch {
        /* the list is only a help — closing still works without it */
      }
    };
    const first = setTimeout(() => void load(), 0);
    const on = () => void load();
    window.addEventListener(SHIFT_EVENT, on);
    return () => {
      live = false;
      clearTimeout(first);
      window.removeEventListener(SHIFT_EVENT, on);
    };
  }, [open]);

  const finish = () => {
    setStep("moves");
    setCash("");
    setNote("");
    setMoves(null);
    setCounts([]);
    setMustChoose(false);
    setChosen(null);
    onOpenChange(false);
  };

  const countAgain = () => {
    setCash("");
    setMustChoose(false);
    setChosen(null);
    setStep("recount");
  };

  const submit = () =>
    start(async () => {
      const n = parseAed(cash);
      if (cash.trim() === "" || Number.isNaN(n)) {
        toast.error("Count all the cash in the drawer and enter it");
        return;
      }
      if (step === "reason" && note.trim().length < 3) {
        toast.error("Write why the cash is different");
        return;
      }
      if (step === "reason" && mustChoose && chosen === null) {
        toast.error("Tap the amount that is in the drawer");
        return;
      }
      let res: Awaited<ReturnType<typeof closeShiftAction>>;
      try {
        res = await closeShiftAction({
          countedCash: step === "reason" && mustChoose && chosen !== null ? chosen : n,
          note: note || null,
          acceptDifference: step === "reason",
          confirmCount: step === "reason" && mustChoose && chosen !== null,
        });
      } catch {
        toast.error("Connection problem. Check the Session page to see if it closed.");
        return;
      }
      if (!res.ok) {
        if ("confirm" in res && res.confirm) {
          setCounts(res.counts);
          setMustChoose(true);
          setChosen(null);
          return;
        }
        if ("mismatch" in res && res.mismatch) {
          setCounts(res.counts);
          if (step === "recount") setStep("reason");
          else {
            setStep("recount");
            setCash("");
          }
          return;
        }
        toast.error(res.error);
        return;
      }
      finish();
      announceShiftChange();
      onClosed?.(res.report);
      toast.success(`Session closed — ${varianceLabel(res.report.variance ?? 0)}`);
    });

  const moveButtons = (
    <div className="grid grid-cols-2 gap-2">
      <Button type="button" variant="outline" className="h-11" disabled={pending} onClick={() => setMove("OUT")}>
        Cash taken out
      </Button>
      <Button type="button" variant="outline" className="h-11" disabled={pending} onClick={() => setMove("IN")}>
        Cash put in
      </Button>
    </div>
  );

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !pending && (o ? onOpenChange(true) : finish())}>
        <DialogContent className="max-w-sm">
          {step === "moves" ? (
            <>
              <DialogHeader>
                <DialogTitle>Was any cash taken out or put in?</DialogTitle>
                <DialogDescription>
                  Shopping, supplier, owner, bank or change. Enter it now. It cannot be added after closing.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div className="rounded-md border p-3 text-sm">
                  <div className="mb-1 font-medium">Already entered</div>
                  {moves === null ? (
                    <p className="text-muted-foreground">Loading…</p>
                  ) : moves.length === 0 ? (
                    <p className="text-muted-foreground">Nothing entered in this session.</p>
                  ) : (
                    <div className="max-h-40 overflow-y-auto">
                      {moves.map((m, i) => (
                        <Row
                          key={i}
                          label={`${formatDubai(new Date(m.at), "h:mm a")} · ${m.reason}`}
                          value={`${m.type === "IN" ? "+" : "−"}${formatCurrency(m.amount)}`}
                        />
                      ))}
                    </div>
                  )}
                </div>
                {moveButtons}
              </div>
              <DialogFooter className="flex-row gap-2 sm:justify-end">
                <Button variant="outline" className="h-11 flex-1 sm:flex-none" onClick={finish}>
                  Cancel
                </Button>
                <Button className="h-11 flex-1 sm:flex-none" onClick={() => setStep("count")}>
                  {moves?.length ? "All entered, next" : "No, next"}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>
                  {step === "count" ? "Count the drawer" : step === "recount" ? "The cash does not match. Count again." : "The cash is still different"}
                </DialogTitle>
                <DialogDescription>
                  {step === "count"
                    ? "Count ALL the notes and coins, with the money from the start of the day. Do not add card money."
                    : step === "recount"
                      ? "Count every note and coin again. If someone took cash out, enter it below first."
                      : "Write why it is different, then close. The owner will see your counts and your reason."}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                {step === "reason" ? (
                  <div className="space-y-2">
                    <div className="rounded-md border p-3 text-sm space-y-1">
                      {counts.length > 1 && (
                        <div className="text-muted-foreground">
                          Your counts:{" "}
                          {counts.map((c, i) => (
                            <b key={i} className="tabular-nums text-foreground">
                              {i ? " · " : ""}
                              {formatCurrency(c)}
                            </b>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          Last count <b className="text-lg tabular-nums">{formatCurrency(parseAed(cash))}</b>
                        </span>
                        <Button type="button" variant="outline" className="h-10" disabled={pending} onClick={countAgain}>
                          Count again
                        </Button>
                      </div>
                    </div>
                    {mustChoose && (
                      <div className="rounded-md border-2 border-amber-500 bg-amber-50 p-3 text-sm space-y-2" role="alert">
                        <p className="font-semibold text-amber-900">
                          {[...new Set(counts.map((c) => toFils(c)))].length > 1
                            ? "Your counts are different. Which amount is in the drawer?"
                            : "You entered 0. Is the drawer really empty?"}
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          {[...new Map(counts.map((c) => [toFils(c), c])).values()].map((c) => (
                            <Button
                              key={c}
                              type="button"
                              variant={chosen === c ? "default" : "outline"}
                              aria-pressed={chosen === c}
                              className="h-12 text-base tabular-nums"
                              disabled={pending}
                              onClick={() => setChosen(c)}
                            >
                              {toFils(c) === 0 ? "0.00 (empty)" : formatCurrency(c)}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="text-sm font-medium" htmlFor="close-cash">
                      All cash in the drawer (AED)
                    </label>
                    <Input
                      key={step}
                      id="close-cash"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      className="h-12 text-lg"
                      placeholder="Type the amount"
                      autoFocus
                      value={cash}
                      onChange={(e) => setCash(e.target.value)}
                    />
                  </div>
                )}
                {step === "recount" && moveButtons}
                <Input
                  key={`note-${step}`}
                  className="h-11"
                  placeholder={step === "reason" ? "Why is it different? (required)" : "Note (optional)"}
                  aria-label={step === "reason" ? "Why is it different?" : "Note"}
                  autoFocus={step === "reason"}
                  value={note}
                  maxLength={300}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
              <DialogFooter className="flex-row gap-2 sm:justify-end">
                <Button variant="outline" className="h-11 flex-1 sm:flex-none" disabled={pending} onClick={() => setStep("moves")}>
                  Back
                </Button>
                <Button className="h-11 flex-1 sm:flex-none bg-red-700 hover:bg-red-800" disabled={pending} onClick={submit}>
                  {pending ? "Closing…" : "Close session"}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      {move && <CashMoveDialog open type={move} onOpenChange={(o) => !o && setMove(null)} />}
    </>
  );
}

/** Asked when a bill from before this session changes its cash or card amount (see resolveLedgerShift). */
export function DrawerQuestionDialog({
  question,
  onAnswer,
  onCancel,
}: {
  question: DrawerQuestion | null;
  onAnswer: (a: DrawerAnswer) => void;
  onCancel: () => void;
}) {
  if (!question) return null;
  const amount = formatCurrency(Math.abs(question.amount));
  const into = question.amount > 0;
  const card = question.method === "CARD";
  const text = card
    ? {
        title: into ? `Are you charging ${amount} on the card machine now?` : `Are you refunding ${amount} on the card machine now?`,
        why: "The right answer keeps today's card total the same as the card machine.",
        no: "No, only correct the bill",
        noHint: "The card machine is not used now. Today's card total stays the same.",
        yes: into ? "Yes, charging the card now" : "Yes, refunding the card now",
        yesHint: into ? "The customer is paying this by card now." : "This money goes back to the customer's card now.",
      }
    : {
        title: into ? `Is ${amount} cash going into the drawer now?` : `Is ${amount} cash coming out of the drawer now?`,
        why: "The right answer keeps the drawer count correct.",
        no: "No, do not change the drawer",
        noHint: into
          ? "The customer paid before. This cash was already counted when the session started."
          : "No cash is being given back now. The count at the start was already right.",
        yes: into ? "Yes, cash is going in now" : "Yes, cash is coming out now",
        yesHint: into ? "The customer is paying this cash now." : "You are taking this cash out of the drawer now.",
      };
  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
          <DialogDescription>
            Bill {question.orderNumber} is older than this session, which started{" "}
            {formatDubai(new Date(question.sessionStartedAt), "dd MMM, h:mm a")}. {text.why}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Button variant="outline" className="h-auto min-h-14 justify-start whitespace-normal py-2 text-left" onClick={() => onAnswer("NO_CHANGE")}>
            <span>
              <b className="block">{text.no}</b>
              <span className="text-xs text-muted-foreground">{text.noHint}</span>
            </span>
          </Button>
          <Button variant="outline" className="h-auto min-h-14 justify-start whitespace-normal py-2 text-left" onClick={() => onAnswer("NOW")}>
            <span>
              <b className="block">{text.yes}</b>
              <span className="text-xs text-muted-foreground">{text.yesHint}</span>
            </span>
          </Button>
        </div>
        <DialogFooter>
          <Button variant="ghost" className="h-11" onClick={onCancel}>
            Cancel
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
                {r.earlierCounts?.map((n, i) => <Row key={i} label={`Count ${i + 1} (did not match)`} value={fc(n)} />)}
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
  if (shift.remindClose) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900 flex items-center justify-between gap-2">
        <span>No new bills for a while. Finished for the night? Count the cash and close the session.</span>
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
