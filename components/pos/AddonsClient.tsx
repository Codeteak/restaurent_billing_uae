"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { deleteModifierAction, upsertModifierAction } from "@/app/actions/modifiers";
import { applyModifierLocally, removeModifierLocally } from "@/lib/catalog/modifiers";
import type { PosModifier } from "@/lib/types";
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
import { cn } from "@/lib/utils";

export type AddonProduct = { sku: string; name: string; category: string; isActive: boolean };

const NATIVE_SELECT =
  "h-11 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** "Extra patty!" → "EXTRA_PATTY" (same shape the server stores), unique among `taken`. */
function makeCode(name: string, taken: Set<string>): string {
  const base =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 36) || "ADDON";
  let code = base;
  for (let i = 2; taken.has(code); i++) code = `${base}_${i}`;
  return code;
}

function scopeText(m: PosModifier, nameBySku: Map<string, string>): string {
  const cats = m.categories ?? [];
  const skus = m.productSkus ?? [];
  if (!cats.length && !skus.length) return "All items";
  const parts: string[] = [];
  if (cats.length) parts.push(cats.join(", "));
  if (skus.length) {
    const names = skus.slice(0, 2).map((s) => nameBySku.get(s) ?? s);
    parts.push(skus.length > 2 ? `${names.join(", ")} +${skus.length - 2} more` : names.join(", "));
  }
  return parts.join(" · ");
}

export function AddonsClient({
  initialModifiers,
  products,
}: {
  initialModifiers: PosModifier[];
  products: AddonProduct[];
}) {
  const [list, setList] = useState<PosModifier[]>(initialModifiers);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "inactive">("all");
  const [editing, setEditing] = useState<PosModifier | "new" | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [pending, start] = useTransition();

  const nameBySku = useMemo(() => new Map(products.map((p) => [p.sku, p.name])), [products]);

  const groups = useMemo(() => {
    const needle = q.trim().toLocaleLowerCase();
    const rows = list.filter((m) => {
      if (status === "active" && !m.isActive) return false;
      if (status === "inactive" && m.isActive) return false;
      if (!needle) return true;
      return [m.name, m.nameAlt ?? "", m.code, m.groupName].some((s) => s.toLocaleLowerCase().includes(needle));
    });
    const byGroup = new Map<string, PosModifier[]>();
    for (const m of rows) byGroup.set(m.groupName, [...(byGroup.get(m.groupName) ?? []), m]);
    return [...byGroup.entries()]
      .map(([name, items]) => ({
        name,
        first: Math.min(...items.map((i) => i.sortOrder)),
        items: items.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.first - b.first || a.name.localeCompare(b.name));
  }, [list, q, status]);

  const saved = (m: PosModifier) => {
    applyModifierLocally(m);
    setList((prev) => (prev.some((x) => x.id === m.id) ? prev.map((x) => (x.id === m.id ? m : x)) : [...prev, m]));
  };

  const toggleActive = (m: PosModifier) =>
    start(async () => {
      try {
        const res = await upsertModifierAction({ ...m, isActive: !m.isActive });
        if (!res.ok) return void toast.error(res.error);
        saved(res.modifier);
        toast.success(`${res.modifier.name} is now ${res.modifier.isActive ? "on" : "off"}`);
      } catch {
        toast.error("Connection problem — not saved");
      }
    });

  const openEditor = (m: PosModifier | "new") => {
    setEditorKey((k) => k + 1);
    setEditing(m);
  };

  const activeCount = list.filter((m) => m.isActive).length;

  return (
    <div className="p-3 sm:p-4 space-y-4 overflow-y-auto min-h-0 flex-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Link href="/products" className="text-xs text-muted-foreground underline underline-offset-2">
            ← Products
          </Link>
          <h1 className="text-xl font-semibold">
            Add-ons{" "}
            <span className="text-base font-normal text-muted-foreground">
              ({activeCount} on{list.length !== activeCount ? `, ${list.length - activeCount} off` : ""})
            </span>
          </h1>
          <p className="text-xs text-muted-foreground max-w-xl">
            Extras the cashier can add to an item — extra patty, make it a meal, choose a drink. The price is added to
            each unit of the item and taxed like the item.
          </p>
        </div>
        <Button className="h-11" onClick={() => openEditor("new")}>
          New add-on
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name, group or code"
          aria-label="Search add-ons"
          className="h-11 w-full sm:w-[260px]"
        />
        <div className="flex gap-1">
          {(
            [
              ["all", "All"],
              ["active", "On"],
              ["inactive", "Off"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              type="button"
              variant={status === id ? "default" : "outline"}
              className="h-11"
              aria-pressed={status === id}
              onClick={() => setStatus(id)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      {groups.length === 0 && (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          {list.length === 0 ? "No add-ons yet. Tap “New add-on” to create the first one." : "No add-ons match."}
        </p>
      )}

      {groups.map((g) => (
        <section key={g.name} className="space-y-1.5">
          <h2 className="text-sm font-semibold text-muted-foreground">
            {g.name} <span className="font-normal">({g.items.length})</span>
          </h2>
          <ul className="space-y-1.5">
            {g.items.map((m) => (
              <li
                key={m.id}
                className={cn(
                  "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-white p-2.5",
                  !m.isActive && "bg-muted/40"
                )}
              >
                <div className={cn("min-w-0 flex-1 basis-56", !m.isActive && "opacity-60")}>
                  <p className="font-medium leading-tight">
                    {m.name}
                    {m.nameAlt ? <span className="ms-2 text-sm text-muted-foreground">{m.nameAlt}</span> : null}
                  </p>
                  <p className="text-xs text-muted-foreground">For: {scopeText(m, nameBySku)}</p>
                  <div className="mt-1 flex flex-wrap gap-1 text-[11px]">
                    {m.required && <Tag tone="amber">Must choose</Tag>}
                    {m.exclusive && <Tag>Pick one</Tag>}
                    {m.maxQty > 1 && <Tag>Up to {m.maxQty} per item</Tag>}
                    {m.requiresCode && (
                      <Tag>With {list.find((x) => x.code === m.requiresCode)?.name ?? m.requiresCode}</Tag>
                    )}
                    {!m.isActive && <Tag tone="red">Off</Tag>}
                  </div>
                </div>
                <p className={cn("w-20 text-end text-sm font-semibold tabular-nums", !m.isActive && "opacity-60")}>
                  {m.price > 0 ? `+${m.price.toFixed(2)}` : "Free"}
                </p>
                <div className="flex gap-1.5">
                  <Button
                    variant="outline"
                    className="h-10"
                    disabled={pending}
                    onClick={() => toggleActive(m)}
                    aria-label={`${m.isActive ? "Turn off" : "Turn on"} ${m.name}`}
                  >
                    {m.isActive ? "Turn off" : "Turn on"}
                  </Button>
                  <Button className="h-10" onClick={() => openEditor(m)} aria-label={`Edit ${m.name}`}>
                    Edit
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-w-2xl max-h-[92dvh] overflow-y-auto">
          {editing !== null && (
            <AddonEditor
              key={editorKey}
              initial={editing === "new" ? null : editing}
              all={list}
              products={products}
              onClose={() => setEditing(null)}
              onSaved={saved}
              onDeleted={(id) => {
                removeModifierLocally(id);
                setList((prev) => prev.filter((x) => x.id !== id));
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Tag({ children, tone }: { children: React.ReactNode; tone?: "amber" | "red" }) {
  return (
    <span
      className={cn(
        "rounded-full border px-2 py-0.5",
        tone === "amber" && "border-amber-300 bg-amber-50 text-amber-900",
        tone === "red" && "border-red-200 bg-red-50 text-red-800",
        !tone && "bg-muted/50 text-muted-foreground"
      )}
    >
      {children}
    </span>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

function Check({
  checked,
  onChange,
  title,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  title: string;
  hint: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 rounded-md border p-2">
      <input type="checkbox" className="mt-1 size-4" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-sm font-medium leading-tight">{title}</span>
        <span className="block text-[11px] text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}

function AddonEditor({
  initial,
  all,
  products,
  onClose,
  onSaved,
  onDeleted,
}: {
  initial: PosModifier | null;
  all: PosModifier[];
  products: AddonProduct[];
  onClose: () => void;
  onSaved: (m: PosModifier) => void;
  onDeleted: (id: string) => void;
}) {
  const isNew = !initial;
  const [name, setName] = useState(initial?.name ?? "");
  const [nameAlt, setNameAlt] = useState(initial?.nameAlt ?? "");
  const [price, setPrice] = useState(initial ? initial.price.toFixed(2) : "");
  const [groupName, setGroupName] = useState(initial?.groupName ?? "Add-ons");
  const [scopeAll, setScopeAll] = useState(!initial || (!initial.categories.length && !initial.productSkus.length));
  const [categories, setCategories] = useState<string[]>(initial?.categories ?? []);
  const [skus, setSkus] = useState<string[]>(initial?.productSkus ?? []);
  const [required, setRequired] = useState(initial?.required ?? false);
  const [exclusive, setExclusive] = useState(initial?.exclusive ?? false);
  const [maxQty, setMaxQty] = useState(String(initial?.maxQty ?? 1));
  const [requiresCode, setRequiresCode] = useState(initial?.requiresCode ?? "");
  const [sortOrder, setSortOrder] = useState(String(initial?.sortOrder ?? Math.max(0, ...all.map((m) => m.sortOrder)) + 10));
  const [isActive, setIsActive] = useState(initial?.isActive ?? true);
  const [pq, setPq] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, start] = useTransition();

  const allCategories = useMemo(
    () => [...new Set([...products.map((p) => p.category), ...categories])].filter(Boolean).sort(),
    [products, categories]
  );
  const groupNames = useMemo(() => [...new Set(all.map((m) => m.groupName))].sort(), [all]);
  const parents = all.filter((m) => m.id !== initial?.id).sort((a, b) => a.name.localeCompare(b.name));
  const dependents = initial ? all.filter((m) => m.requiresCode === initial.code) : [];

  const shownProducts = useMemo(() => {
    const n = pq.trim().toLocaleLowerCase();
    return products.filter(
      (p) =>
        !n ||
        p.sku.toLocaleLowerCase().includes(n) ||
        p.name.toLocaleLowerCase().includes(n) ||
        p.category.toLocaleLowerCase().includes(n)
    );
  }, [products, pq]);

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const save = () => {
    if (!name.trim()) return void toast.error("Enter a name");
    const priceNum = Number(price === "" ? 0 : price);
    if (!Number.isFinite(priceNum) || priceNum < 0) return void toast.error("Enter a valid price (0 for free)");
    if (!scopeAll && categories.length === 0 && skus.length === 0) {
      return void toast.error("Pick at least one category or item — or choose “Every item”");
    }
    start(async () => {
      try {
        const res = await upsertModifierAction({
          id: initial?.id ?? null,
          code: initial?.code ?? makeCode(name, new Set(all.map((m) => m.code))),
          name,
          nameAlt: nameAlt.trim() || null,
          groupName: groupName.trim() || "Add-ons",
          price: priceNum,
          categories: scopeAll ? [] : categories,
          productSkus: scopeAll ? [] : skus,
          required,
          maxQty,
          exclusive,
          requiresCode: requiresCode || null,
          sortOrder,
          isActive,
        });
        if (!res.ok) return void toast.error(res.error);
        onSaved(res.modifier);
        toast.success(`${isNew ? "Added" : "Saved"} ${res.modifier.name}`);
        onClose();
      } catch {
        toast.error("Connection problem — not saved");
      }
    });
  };

  const remove = () =>
    start(async () => {
      if (!initial) return;
      try {
        const res = await deleteModifierAction(initial.id);
        if (!res.ok) {
          setConfirmDelete(false);
          return void toast.error(res.error);
        }
        onDeleted(initial.id);
        toast.success(`Deleted ${initial.name}`);
        onClose();
      } catch {
        toast.error("Connection problem — not deleted");
      }
    });

  return (
    <>
      <DialogHeader>
        <DialogTitle>{isNew ? "New add-on" : `Edit ${initial.name}`}</DialogTitle>
        <DialogDescription>
          {isNew ? "Set the name, price and where it shows." : `Code ${initial.code} — past bills keep the price they were sold at.`}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Name *">
            <Input className="h-11" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Extra cheese" maxLength={80} />
          </Field>
          <Field label="Name in Arabic (optional)">
            <Input className="h-11" dir="rtl" value={nameAlt} onChange={(e) => setNameAlt(e.target.value)} maxLength={80} />
          </Field>
          <Field label="Price (AED)" hint="Added for every unit of the item. 0 = free.">
            <Input className="h-11" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Group" hint="Add-ons in a group show together on the bill screen.">
            <Input className="h-11" list="addon-groups" value={groupName} onChange={(e) => setGroupName(e.target.value)} maxLength={40} />
            <datalist id="addon-groups">
              {groupNames.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Field>
        </div>

        <fieldset className="space-y-2 rounded-lg border p-3">
          <legend className="px-1 text-xs font-medium">Which items can have it?</legend>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant={scopeAll ? "default" : "outline"} className="h-10" aria-pressed={scopeAll} onClick={() => setScopeAll(true)}>
              Every item
            </Button>
            <Button type="button" variant={!scopeAll ? "default" : "outline"} className="h-10" aria-pressed={!scopeAll} onClick={() => setScopeAll(false)}>
              Only selected
            </Button>
          </div>
          {!scopeAll && (
            <div className="space-y-2">
              <p className="text-[11px] text-muted-foreground">Whole categories:</p>
              <div className="flex flex-wrap gap-1">
                {allCategories.map((c) => {
                  const on = categories.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setCategories(toggle(categories, c))}
                      className={cn("rounded-md border px-2 py-1 text-xs", on ? "border-emerald-700 bg-emerald-700 text-white" : "bg-white")}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-muted-foreground">
                And/or single items ({skus.length} selected):
              </p>
              <Input className="h-10" value={pq} onChange={(e) => setPq(e.target.value)} placeholder="Search items" aria-label="Search items" />
              <ul className="max-h-48 space-y-0.5 overflow-y-auto rounded-md border p-1">
                {shownProducts.map((p) => (
                  <li key={p.sku}>
                    <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1.5 text-sm hover:bg-muted/50">
                      <input type="checkbox" className="size-4" checked={skus.includes(p.sku)} onChange={() => setSkus(toggle(skus, p.sku))} />
                      <span className="min-w-0 flex-1 truncate">
                        {p.name}
                        {!p.isActive && <span className="text-muted-foreground"> (off)</span>}
                      </span>
                      <span className="text-[11px] text-muted-foreground">{p.sku} · {p.category}</span>
                    </label>
                  </li>
                ))}
                {shownProducts.length === 0 && <li className="p-2 text-xs text-muted-foreground">No items match.</li>}
              </ul>
            </div>
          )}
        </fieldset>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Check checked={required} onChange={setRequired} title="Must choose" hint="The cashier has to pick one from this group before the item can be billed." />
          <Check checked={exclusive} onChange={setExclusive} title="Pick only one" hint="Only one add-on from this group per item (e.g. one drink)." />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Max per item" hint="e.g. 3 extra patties">
            <Input className="h-11" inputMode="numeric" value={maxQty} onChange={(e) => setMaxQty(e.target.value)} />
          </Field>
          <Field label="Only offered with" hint="Shows after this one is chosen (e.g. drinks with a meal).">
            <select className={NATIVE_SELECT} value={requiresCode} onChange={(e) => setRequiresCode(e.target.value)}>
              <option value="">Nothing — always offered</option>
              {parents.map((m) => (
                <option key={m.id} value={m.code}>
                  {m.name} ({m.groupName})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Order" hint="Lower numbers show first.">
            <Input className="h-11" inputMode="numeric" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} />
          </Field>
        </div>

        <Check checked={isActive} onChange={setIsActive} title="On" hint="Turn off to hide it from the bill screen without deleting it." />
      </div>

      <DialogFooter className="gap-2 sm:justify-between">
        {!isNew ? (
          confirmDelete ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-red-700">Delete “{initial.name}” for good?</span>
              <Button variant="destructive" className="h-10" disabled={pending} onClick={remove}>
                {pending ? "Deleting…" : "Yes, delete"}
              </Button>
              <Button variant="outline" className="h-10" disabled={pending} onClick={() => setConfirmDelete(false)}>
                Keep
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="h-11 border-red-200 text-red-700 hover:bg-red-50"
              disabled={pending}
              onClick={() => {
                if (dependents.length) {
                  toast.error(
                    `Needed by ${dependents.slice(0, 3).map((d) => d.name).join(", ")}${dependents.length > 3 ? "…" : ""} — delete or change those first, or just turn it off`
                  );
                  return;
                }
                setConfirmDelete(true);
              }}
            >
              Delete
            </Button>
          )
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button type="button" variant="outline" className="h-11" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button className="h-11 min-w-24" disabled={pending || !name.trim()} onClick={save}>
            {pending && !confirmDelete ? "Saving…" : isNew ? "Add" : "Save"}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}
