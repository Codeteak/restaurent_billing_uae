"use client";

import { useEffect, useState, useTransition } from "react";
import type { PosModifier } from "@/lib/types";
import { getJson } from "@/lib/api/client";
import { upsertModifierAction } from "@/app/actions/modifiers";
import { applyModifierLocally } from "@/lib/catalog/modifiers";
import { getCategories } from "@/lib/catalog/memory";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

type Draft = {
  id: string | null;
  code: string;
  name: string;
  groupName: string;
  price: string;
  categories: string[];
  /** Item codes, comma separated, e.g. "TR-01" */
  productSkus: string;
  required: boolean;
  maxQty: string;
  exclusive: boolean;
  requiresCode: string;
  sortOrder: string;
  isActive: boolean;
};

const toDraft = (m: PosModifier): Draft => ({
  id: m.id,
  code: m.code,
  name: m.name,
  groupName: m.groupName,
  price: m.price.toFixed(2),
  categories: m.categories,
  productSkus: (m.productSkus ?? []).join(", "),
  required: !!m.required,
  maxQty: String(m.maxQty),
  exclusive: m.exclusive,
  requiresCode: m.requiresCode || "",
  sortOrder: String(m.sortOrder),
  isActive: m.isActive,
});

const emptyDraft = (sortOrder: number): Draft => ({
  id: null,
  code: "",
  name: "",
  groupName: "Add-ons",
  price: "",
  categories: [],
  productSkus: "",
  required: false,
  maxQty: "1",
  exclusive: false,
  requiresCode: "",
  sortOrder: String(sortOrder),
  isActive: true,
});

/** Admin: add-ons / modifiers (price, which categories, limits, active). */
export function ModifiersAdmin({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add-ons &amp; modifiers</DialogTitle>
          <p className="text-xs text-muted-foreground">
            Price is added to each unit of the item and taxed like that item. Pick categories and/or type
            item codes (e.g. TR-01) to choose where it shows; leave both empty to offer it on every item.
            &quot;Required&quot; makes the cashier pick one from the group before the item goes on the bill.
          </p>
        </DialogHeader>
        {open && <ModifierList />}
      </DialogContent>
    </Dialog>
  );
}

function ModifierList() {
  const [rows, setRows] = useState<Draft[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getJson<{ modifiers: PosModifier[] }>("/api/modifiers", { all: 1 }, { fresh: true })
      .then((r) => setRows(r.modifiers.map(toDraft)))
      .catch(() => toast.error("Could not load add-ons"))
      .finally(() => setLoading(false));
  }, []);

  const categories = getCategories();

  return (
    <>
      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}
      <div className="space-y-2">
        {rows.map((r, i) => (
          <ModifierRow
            key={r.id ?? `new-${i}`}
            draft={r}
            categories={categories}
            onSaved={(m) => setRows((prev) => prev.map((x, j) => (j === i ? toDraft(m) : x)))}
          />
        ))}
      </div>
      <Button
        variant="outline"
        className="h-11"
        onClick={() => setRows((prev) => [...prev, emptyDraft((prev.length + 1) * 10)])}
      >
        New add-on
      </Button>
    </>
  );
}

function ModifierRow({
  draft,
  categories,
  onSaved,
}: {
  draft: Draft;
  categories: string[];
  onSaved: (m: PosModifier) => void;
}) {
  const [d, setD] = useState(draft);
  const [pending, start] = useTransition();
  const set = (patch: Partial<Draft>) => setD((prev) => ({ ...prev, ...patch }));
  const allCats = [...new Set([...categories, ...d.categories])].sort();

  const save = () =>
    start(async () => {
      try {
        const res = await upsertModifierAction({
          id: d.id,
          code: d.code || d.name,
          name: d.name,
          groupName: d.groupName,
          price: d.price,
          categories: d.categories,
          productSkus: d.productSkus
            .split(/[\s,]+/)
            .map((x) => x.trim().toUpperCase())
            .filter(Boolean),
          required: d.required,
          maxQty: d.maxQty,
          exclusive: d.exclusive,
          requiresCode: d.requiresCode || null,
          sortOrder: d.sortOrder,
          isActive: d.isActive,
        });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        applyModifierLocally(res.modifier);
        onSaved(res.modifier);
        toast.success(`Saved ${res.modifier.name}`);
      } catch {
        toast.error("Connection problem — not saved");
      }
    });

  return (
    <div className={cn("rounded-lg border p-2.5 space-y-2", !d.isActive && "opacity-60")}>
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5">
        <Input className="h-10 col-span-2" placeholder="Name" value={d.name} onChange={(e) => set({ name: e.target.value })} />
        <Input className="h-10" placeholder="Price" inputMode="decimal" value={d.price} onChange={(e) => set({ price: e.target.value })} />
        <Input className="h-10" placeholder="Group" value={d.groupName} onChange={(e) => set({ groupName: e.target.value })} />
        <Input className="h-10" placeholder="Max per item" inputMode="numeric" value={d.maxQty} onChange={(e) => set({ maxQty: e.target.value })} />
        <Input className="h-10" placeholder="Code" value={d.code} onChange={(e) => set({ code: e.target.value })} disabled={!!d.id} />
      </div>
      <div className="flex flex-wrap gap-1">
        {allCats.map((c) => {
          const on = d.categories.includes(c);
          return (
            <button
              key={c}
              type="button"
              onClick={() => set({ categories: on ? d.categories.filter((x) => x !== c) : [...d.categories, c] })}
              className={cn(
                "rounded-md border px-2 py-1 text-xs",
                on ? "bg-emerald-700 text-white border-emerald-700" : "bg-white"
              )}
            >
              {c}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" checked={d.isActive} onChange={(e) => set({ isActive: e.target.checked })} />
          Active
        </label>
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" checked={d.exclusive} onChange={(e) => set({ exclusive: e.target.checked })} />
          Pick one in group
        </label>
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" checked={d.required} onChange={(e) => set({ required: e.target.checked })} />
          Required
        </label>
        <label className="inline-flex items-center gap-1.5">
          Only items
          <Input
            className="h-8 w-32"
            placeholder="e.g. TR-01"
            value={d.productSkus}
            onChange={(e) => set({ productSkus: e.target.value })}
          />
        </label>
        <label className="inline-flex items-center gap-1.5">
          Needs code
          <Input className="h-8 w-28" value={d.requiresCode} onChange={(e) => set({ requiresCode: e.target.value })} />
        </label>
        <label className="inline-flex items-center gap-1.5">
          Order
          <Input className="h-8 w-16" inputMode="numeric" value={d.sortOrder} onChange={(e) => set({ sortOrder: e.target.value })} />
        </label>
        <Button className="h-9 ms-auto" disabled={pending || !d.name.trim()} onClick={save}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}
