"use client";

import { useMemo, useState } from "react";
import type { CartLine, LineModifier, PosModifier } from "@/lib/types";
import {
  modifiersUnitFils,
  parentPicked,
  pickedParents,
  resolveLineModifiers,
  unitPriceWithModifiers,
  withDefaults,
  type ModifierTarget,
} from "@/lib/modifiers";
import { fromFils, toFils } from "@/lib/tax/vat";
import { cn, formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Check, Minus, Plus } from "lucide-react";

type Props = {
  line: CartLine | null;
  /** The item on the line (category + SKU) — decides which add-ons apply. */
  target: ModifierTarget;
  /** Add-ons that apply to this item. */
  options: PosModifier[];
  /** Just tapped and needs a choice: button says "Add to bill". */
  fresh?: boolean;
  /** Closed without applying. */
  onClose: () => void;
  onApply: (key: string, modifiers: LineModifier[]) => void;
};

/** Pick add-ons for one bill line. Prices are per unit of the line. */
export function ModifierDialog({ line, target, options, fresh, onClose, onApply }: Props) {
  return (
    <Dialog open={!!line} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-w-md p-0 gap-0 max-h-[90dvh] flex flex-col"
        // A stray tap beside the popup must not drop the item just tapped
        onInteractOutside={(e) => fresh && e.preventDefault()}
      >
        {line && (
          <ModifierPicker
            key={line.key}
            line={line}
            target={target}
            options={options}
            fresh={fresh}
            onClose={onClose}
            onApply={onApply}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ModifierPicker({
  line,
  target,
  options,
  fresh,
  onClose,
  onApply,
}: Props & { line: CartLine }) {
  const [qty, setQty] = useState<Record<string, number>>(() => {
    const onLine = Object.fromEntries((line.modifiers ?? []).map((m) => [m.id, m.qty]));
    return fresh ? withDefaults(options, onLine) : onLine;
  });

  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options]);
  const groups = useMemo(() => {
    const map = new Map<string, PosModifier[]>();
    for (const o of options) {
      const list = map.get(o.groupName) ?? [];
      list.push(o);
      map.set(o.groupName, list);
    }
    // The questions first (chips, meal and its drink), plain extras after
    const asks = (mods: PosModifier[]) => mods.some((m) => m.askPopup || m.required);
    return [...map.entries()].sort((a, b) => Number(asks(b[1])) - Number(asks(a[1])));
  }, [options]);

  const picked = pickedParents(options, new Set(Object.keys(qty).filter((id) => qty[id]! > 0)));

  const setCount = (mod: PosModifier, next: number) => {
    setQty((prev) => {
      const out = { ...prev };
      const n = Math.max(0, Math.min(Math.max(1, mod.maxQty), next));
      if (mod.exclusive && n > 0) {
        // Single choice within the group
        for (const o of options) if (o.groupName === mod.groupName) delete out[o.id];
      }
      if (n > 0) out[mod.id] = n;
      else delete out[mod.id];
      // Dropping a parent (e.g. Meal) drops options that need it (meal drink)
      const parents = pickedParents(options, new Set(Object.keys(out)));
      for (const id of Object.keys(out)) {
        const rule = byId.get(id);
        if (rule && !parentPicked(rule, parents)) delete out[id];
      }
      return withDefaults(options, out, prev);
    });
  };

  const clearGroup = (mods: PosModifier[]) => {
    const first = mods.find((m) => qty[m.id]);
    if (first) setCount(first, 0);
  };

  const chosen = Object.entries(qty)
    .filter(([, n]) => n > 0)
    .map(([id, n]) => ({ id, qty: n }));
  // Same rules the server enforces (requires / pick-one / max per unit)
  const check = resolveLineModifiers(target, chosen, byId);
  const ruleError = check.ok ? null : check.error;

  const baseAed = fromFils(toFils(line.unitPrice) - modifiersUnitFils(line.modifiers));
  const result: LineModifier[] = chosen.flatMap((c) => {
    const m = byId.get(c.id);
    return m ? [{ id: m.id, code: m.code, name: m.name, price: m.price, qty: c.qty }] : [];
  });
  const unit = unitPriceWithModifiers(baseAed, result);

  return (
    <>
      <DialogHeader className="px-4 pt-4 pb-2 border-b">
        <DialogTitle className="text-base">
          {fresh ? "Choose" : "Add-ons"} · {line.name}
          {line.qty > 1 && <span className="text-muted-foreground font-normal"> × {line.qty}</span>}
        </DialogTitle>
        <p className="text-xs text-muted-foreground">
          Applies to every unit on this line. For different add-ons, tap the item again to add a separate line.
        </p>
      </DialogHeader>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
        {groups.map(([group, mods]) => {
          const visible = mods.filter((m) => parentPicked(m, picked));
          if (!visible.length) return null;
          const question = visible.find((m) => m.question)?.question;
          const required = visible.some((m) => m.required);
          // An optional question gets a clear "No" row
          const canSayNo = !required && visible.some((m) => m.askPopup) && visible.every((m) => m.exclusive);
          const saidNo = canSayNo && !visible.some((m) => qty[m.id]);
          return (
            <section key={group} className="space-y-1.5">
              <h3
                className={cn(
                  "font-semibold",
                  question ? "text-sm" : "text-xs uppercase tracking-wide text-muted-foreground"
                )}
              >
                {question || group}
                {visible.some((m) => m.exclusive) && (
                  <span className="text-xs text-muted-foreground normal-case font-normal"> · pick one</span>
                )}
                {required && (
                  <span className="text-xs normal-case font-semibold text-amber-700"> · required</span>
                )}
              </h3>
              <div className="grid gap-1.5">
                {canSayNo && (
                  <button
                    type="button"
                    aria-pressed={saidNo}
                    onClick={() => clearGroup(visible)}
                    className={cn(
                      "flex items-center gap-2 rounded-lg border px-2.5 py-1.5 min-h-[52px] text-left text-sm font-medium",
                      saidNo ? "border-emerald-600 bg-emerald-50" : "border-slate-200 bg-white"
                    )}
                  >
                    <span className="flex-1">No, only the item</span>
                    <span
                      className={cn(
                        "size-6 shrink-0 rounded-md border flex items-center justify-center",
                        saidNo ? "bg-emerald-700 border-emerald-700 text-white" : "border-slate-300"
                      )}
                      aria-hidden
                    >
                      {saidNo && <Check className="size-4" />}
                    </span>
                  </button>
                )}
                {visible.map((m) => {
                  const n = qty[m.id] || 0;
                  const multi = m.maxQty > 1;
                  return (
                    <div
                      key={m.id}
                      className={cn(
                        "flex items-center gap-2 rounded-lg border px-2.5 py-1.5",
                        n > 0 ? "border-emerald-600 bg-emerald-50" : "border-slate-200 bg-white"
                      )}
                    >
                      <button
                        type="button"
                        className="flex-1 min-w-0 text-left min-h-10"
                        aria-pressed={n > 0}
                        onClick={() => setCount(m, n > 0 && !multi ? 0 : n + 1)}
                      >
                        <div className="text-sm font-medium leading-tight">{m.name}</div>
                        <div className="text-xs text-emerald-800 tabular-nums">
                          {m.price > 0 ? `+ ${formatCurrency(m.price)}` : "Included"}
                          {multi && <span className="text-muted-foreground"> · up to {m.maxQty}</span>}
                        </div>
                      </button>
                      {multi ? (
                        <div className="flex items-center gap-0.5 shrink-0">
                          <Button
                            type="button"
                            size="icon"
                            variant="outline"
                            className="size-10"
                            disabled={n === 0}
                            onClick={() => setCount(m, n - 1)}
                            aria-label={`Less ${m.name}`}
                          >
                            <Minus className="size-3.5" />
                          </Button>
                          <span className="w-6 text-center text-sm font-semibold tabular-nums">{n}</span>
                          <Button
                            type="button"
                            size="icon"
                            variant="outline"
                            className="size-10"
                            disabled={n >= m.maxQty}
                            onClick={() => setCount(m, n + 1)}
                            aria-label={`More ${m.name}`}
                          >
                            <Plus className="size-3.5" />
                          </Button>
                        </div>
                      ) : (
                        <span
                          className={cn(
                            "size-6 shrink-0 rounded-md border flex items-center justify-center",
                            n > 0 ? "bg-emerald-700 border-emerald-700 text-white" : "border-slate-300"
                          )}
                          aria-hidden
                        >
                          {n > 0 && <Check className="size-4" />}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
        {ruleError && (
          <p className="text-xs text-destructive" role="alert">
            {ruleError}
          </p>
        )}
      </div>

      <DialogFooter className="px-4 py-3 border-t flex-row items-center gap-2 sm:justify-between">
        <div className="text-sm tabular-nums mr-auto">
          <span className="text-muted-foreground text-xs">Each </span>
          <span className="font-semibold">{formatCurrency(unit)}</span>
        </div>
        <Button type="button" variant="outline" className="h-11" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          className="h-11 bg-emerald-700 hover:bg-emerald-800"
          disabled={!!ruleError}
          onClick={() => onApply(line.key, result)}
        >
          {fresh ? "Add to bill" : "Apply"}
        </Button>
      </DialogFooter>
    </>
  );
}
