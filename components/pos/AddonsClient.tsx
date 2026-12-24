"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  deleteModifierAction,
  deleteModifierGroupAction,
  upsertModifierAction,
  upsertModifierGroupAction,
} from "@/app/actions/modifiers";
import { applyModifierLocally, removeModifierLocally, replaceModifiersLocally } from "@/lib/catalog/modifiers";
import type { PosModifier, PosModifierGroup } from "@/lib/types";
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
  initialGroups,
  products,
}: {
  initialModifiers: PosModifier[];
  initialGroups: PosModifierGroup[];
  products: AddonProduct[];
}) {
  const [list, setList] = useState<PosModifier[]>(initialModifiers);
  const [groupList, setGroupList] = useState<PosModifierGroup[]>(initialGroups);
  const [editingGroup, setEditingGroup] = useState<PosModifierGroup | "new" | null>(null);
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
    // Groups without add-ons show too, unless a search or filter is on
    if (!needle && status === "all") for (const g of groupList) byGroup.set(g.name, []);
    for (const m of rows) byGroup.set(m.groupName, [...(byGroup.get(m.groupName) ?? []), m]);
    return [...byGroup.entries()]
      .map(([name, items]) => ({
        name,
        settings: groupList.find((g) => g.name === name) ?? null,
        first: Math.min(...items.map((i) => i.sortOrder)),
        items: items.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.first - b.first || a.name.localeCompare(b.name));
  }, [list, groupList, q, status]);

  const saved = (m: PosModifier, g: PosModifierGroup) => {
    setGroupList((prev) => [...prev.filter((x) => x.id !== g.id), g]);
    applyModifierLocally(m);
    setList((prev) => (prev.some((x) => x.id === m.id) ? prev.map((x) => (x.id === m.id ? m : x)) : [...prev, m]));
  };

  const toggleActive = (m: PosModifier) =>
    start(async () => {
      try {
        const res = await upsertModifierAction({ ...m, isActive: !m.isActive });
        if (!res.ok) return void toast.error(res.error);
        saved(res.modifier, res.group);
        toast.success(`${res.modifier.name} is now ${res.modifier.isActive ? "on" : "off"}`);
      } catch {
        toast.error("Connection problem — not saved");
      }
    });

  const openEditor = (m: PosModifier | "new") => {
    setEditorKey((k) => k + 1);
    setEditing(m);
  };

  const openGroup = (g: PosModifierGroup | "new") => {
    setEditorKey((k) => k + 1);
    setEditingGroup(g);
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
        <div className="flex gap-2">
          <Button variant="outline" className="h-11" onClick={() => openGroup("new")}>
            New group
          </Button>
          <Button className="h-11" onClick={() => openEditor("new")}>
            New add-on
          </Button>
        </div>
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
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="text-sm font-semibold text-muted-foreground">
              {g.name} <span className="font-normal">({g.items.length})</span>
            </h2>
            <div className="flex flex-wrap gap-1 text-[11px]">
              {g.settings?.askPopup && <Tag tone="green">Popup</Tag>}
              {g.settings?.required && <Tag tone="amber">Must choose</Tag>}
              {g.settings?.exclusive && <Tag>Pick one</Tag>}
            </div>
            {g.settings && (
              <Button
                variant="outline"
                className="ms-auto h-9"
                onClick={() => openGroup(g.settings!)}
                aria-label={`Edit group ${g.name}`}
              >
                Edit group
              </Button>
            )}
          </div>
          {g.items.length === 0 && (
            <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">No add-ons in this group yet.</p>
          )}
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
                    {m.isDefault && <Tag tone="green">Default</Tag>}
                    {m.maxQty > 1 && <Tag>Up to {m.maxQty} per item</Tag>}
                    {m.requiresGroup && <Tag>With any {m.requiresGroup}</Tag>}
                    {m.requiresCode && !m.requiresGroup && (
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
              groups={groupList}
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

      <Dialog open={editingGroup !== null} onOpenChange={(o) => !o && setEditingGroup(null)}>
        <DialogContent className="max-w-2xl max-h-[92dvh] overflow-y-auto">
          {editingGroup !== null && (
            <GroupEditor
              key={editorKey}
              initial={editingGroup === "new" ? null : editingGroup}
              all={list}
              onClose={() => setEditingGroup(null)}
              onSaved={(modifiers, saved) => {
                setList(modifiers);
                setGroupList(saved);
                replaceModifiersLocally(modifiers);
              }}
              onDeleted={(id) => setGroupList((prev) => prev.filter((g) => g.id !== id))}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function GroupEditor({
  initial,
  all,
  onClose,
  onSaved,
  onDeleted,
}: {
  initial: PosModifierGroup | null;
  all: PosModifier[];
  onClose: () => void;
  onSaved: (modifiers: PosModifier[], groups: PosModifierGroup[]) => void;
  onDeleted: (id: string) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [question, setQuestion] = useState(initial?.question ?? "");
  const [askPopup, setAskPopup] = useState(initial?.askPopup ?? true);
  const [required, setRequired] = useState(initial?.required ?? false);
  const [exclusive, setExclusive] = useState(initial?.exclusive ?? true);
  const inGroup = (m: PosModifier) => !!initial && m.groupName === initial.name;
  const [ids, setIds] = useState<string[]>(() => all.filter(inGroup).map((m) => m.id));
  const [defaults, setDefaults] = useState<string[]>(() => all.filter((m) => inGroup(m) && m.isDefault).map((m) => m.id));
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** Add-ons about to leave the group: shown and confirmed before saving. */
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [pending, start] = useTransition();
  /** The main group: add-ons leave it by joining another group. */
  const isBase = initial?.name === "Add-ons";
  // This group's add-ons first
  const rows = useMemo(
    () =>
      [...all].sort(
        (a, b) =>
          Number(b.groupName === initial?.name) - Number(a.groupName === initial?.name) ||
          a.sortOrder - b.sortOrder ||
          a.name.localeCompare(b.name)
      ),
    [all, initial]
  );

  const leaving = all.filter((m) => inGroup(m) && !ids.includes(m.id));

  const toggleIn = (id: string) => {
    setConfirmLeave(false);
    if (ids.includes(id)) setDefaults((d) => d.filter((x) => x !== id));
    setIds((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  };

  const save = () => {
    if (leaving.length && !confirmLeave) return void setConfirmLeave(true);
    start(async () => {
      try {
        const res = await upsertModifierGroupAction({
          id: initial?.id ?? null,
          name,
          question: question.trim() || null,
          askPopup,
          required,
          exclusive,
          addonIds: ids,
          defaultIds: defaults,
        });
        if (!res.ok) return void toast.error(res.error);
        onSaved(res.modifiers, res.groups);
        toast.success(`${initial ? "Saved" : "Added"} group ${name.trim()}`);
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
        const res = await deleteModifierGroupAction(initial.id);
        if (!res.ok) {
          setConfirmDelete(false);
          return void toast.error(res.error);
        }
        onDeleted(initial.id);
        toast.success(`Deleted group ${initial.name}`);
        onClose();
      } catch {
        toast.error("Connection problem — not deleted");
      }
    });

  return (
    <>
      <DialogHeader>
        <DialogTitle>{initial ? `Edit group ${initial.name}` : "New group"}</DialogTitle>
        <DialogDescription>These settings are for every add-on in the group.</DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Group name *">
            <Input className="h-11" value={name} disabled={isBase} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sauce" maxLength={40} />
          </Field>
          <Field label="Question in the popup (optional)" hint="Empty = the group name is shown.">
            <Input className="h-11" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. Which sauce?" maxLength={60} />
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Check
            checked={askPopup}
            onChange={setAskPopup}
            title="Open popup on tap"
            hint="On: staff are asked each time; the default is already chosen. Off: the default goes straight on the bill, and the Add-ons button opens the popup to change it."
          />
          <Check checked={required} onChange={setRequired} title="Must choose" hint="The item cannot be billed without a choice. With no default, the popup always opens." />
          <Check checked={exclusive} onChange={setExclusive} title="Pick only one" hint="Only one add-on from this group per item (e.g. one drink)." />
        </div>

        <fieldset className="space-y-2 rounded-lg border p-3">
          <legend className="px-1 text-xs font-medium">Add-ons in this group ({ids.length})</legend>
          <p className="text-[11px] text-muted-foreground">
            Tick the add-ons that belong here. “Default” = already chosen for the item; if it has a price, that is charged too.
          </p>
          <ul className="max-h-72 space-y-0.5 overflow-y-auto rounded-md border p-1">
            {rows.map((m) => {
              const on = ids.includes(m.id);
              const def = defaults.includes(m.id);
              return (
                <li key={m.id} className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-muted/50">
                  <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                    <input
                      aria-label={`${on ? "In this group" : "Not in this group"}: ${m.name}`}
                      type="checkbox"
                      className="size-5 shrink-0 cursor-pointer"
                      checked={on}
                      disabled={isBase && inGroup(m)}
                      onChange={() => toggleIn(m.id)}
                    />
                    <span className="min-w-0">
                      <span className="block leading-tight">
                        {m.name} {m.price > 0 ? `+${m.price.toFixed(2)}` : ""}
                        {!m.isActive && <span className="text-muted-foreground"> (off)</span>}
                      </span>
                      {!inGroup(m) && <span className="block text-[11px] text-muted-foreground">now in {m.groupName}</span>}
                      {inGroup(m) && !on && <span className="block text-[11px] font-medium text-red-700">will leave this group</span>}
                    </span>
                  </div>
                  {on && (
                    <button
                      type="button"
                      aria-pressed={def}
                      aria-label={`Default ${m.name}`}
                      onClick={() => setDefaults((d) => (def ? d.filter((x) => x !== m.id) : [...d, m.id]))}
                      className={cn("shrink-0 rounded-md border px-2 py-1.5 text-xs", def ? "border-emerald-700 bg-emerald-700 text-white" : "bg-white")}
                    >
                      {def ? "Default ✓" : "Default"}
                    </button>
                  )}
                </li>
              );
            })}
            {rows.length === 0 && <li className="p-2 text-xs text-muted-foreground">No add-ons yet. Save the group, then add them.</li>}
          </ul>
          {!isBase && initial && (
            <p className="text-[11px] text-muted-foreground">An add-on you untick goes back to the “Add-ons” group.</p>
          )}
        </fieldset>
      </div>

      {confirmLeave && leaving.length > 0 && (
        <div className="rounded-md border-2 border-red-300 bg-red-50 p-3 text-sm" role="alert">
          <p className="font-semibold text-red-800">
            {leaving.length === all.filter(inGroup).length
              ? `All add-ons will be taken out of ${initial?.name}. Staff will no longer be asked this.`
              : `${leaving.length} add-on${leaving.length === 1 ? "" : "s"} will be taken out of ${initial?.name}:`}
          </p>
          <p className="mt-1 text-red-800">{leaving.map((m) => m.name).join(", ")}</p>
          <p className="mt-1 text-xs text-red-700">Press Save again to do this, or tick them again to keep them.</p>
        </div>
      )}

      <DialogFooter className="gap-2 sm:justify-between">
        {initial && !isBase ? (
          confirmDelete ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-red-700">Delete group “{initial.name}”?</span>
              <Button variant="destructive" className="h-10" disabled={pending} onClick={remove}>
                Yes, delete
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
                const inside = all.filter(inGroup).length;
                if (inside) return void toast.error(`This group still has ${inside} add-on${inside === 1 ? "" : "s"} — move or delete them first`);
                setConfirmDelete(true);
              }}
            >
              Delete group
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
            {pending && !confirmDelete ? "Saving…" : confirmLeave ? "Yes, save" : initial ? "Save" : "Add group"}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

function Tag({ children, tone }: { children: React.ReactNode; tone?: "amber" | "red" | "green" }) {
  return (
    <span
      className={cn(
        "rounded-full border px-2 py-0.5",
        tone === "amber" && "border-amber-300 bg-amber-50 text-amber-900",
        tone === "green" && "border-emerald-300 bg-emerald-50 text-emerald-900",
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
  groups,
  products,
  onClose,
  onSaved,
  onDeleted,
}: {
  initial: PosModifier | null;
  all: PosModifier[];
  groups: PosModifierGroup[];
  products: AddonProduct[];
  onClose: () => void;
  onSaved: (m: PosModifier, g: PosModifierGroup) => void;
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
  const [isDefault, setIsDefault] = useState(initial?.isDefault ?? false);
  const group = groups.find((g) => g.name === groupName);
  const [maxQty, setMaxQty] = useState(String(initial?.maxQty ?? 1));
  /** "" | "group:<name>" | "code:<add-on code>" */
  const [needs, setNeeds] = useState(
    initial?.requiresGroup ? `group:${initial.requiresGroup}` : initial?.requiresCode ? `code:${initial.requiresCode}` : ""
  );
  const [sortOrder, setSortOrder] = useState(String(initial?.sortOrder ?? Math.max(0, ...all.map((m) => m.sortOrder)) + 10));
  const [isActive, setIsActive] = useState(initial?.isActive ?? true);
  const [pq, setPq] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, start] = useTransition();

  const allCategories = useMemo(
    () => [...new Set([...products.map((p) => p.category), ...categories])].filter(Boolean).sort(),
    [products, categories]
  );
  const groupNames = useMemo(
    () => [...new Set(["Add-ons", ...groups.map((g) => g.name), ...all.map((m) => m.groupName)])].sort(),
    [groups, all]
  );
  const parents = all.filter((m) => m.id !== initial?.id).sort((a, b) => a.name.localeCompare(b.name));
  const dependents = initial ? all.filter((m) => m.requiresCode === initial.code && !m.requiresGroup) : [];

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
          maxQty,
          isDefault,
          requiresGroup: needs.startsWith("group:") ? needs.slice(6) : null,
          requiresCode: needs.startsWith("code:") ? needs.slice(5) : null,
          sortOrder,
          isActive,
        });
        if (!res.ok) return void toast.error(res.error);
        onSaved(res.modifier, res.group);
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
          <Field
            label="Group"
            hint={
              group
                ? `Group rules: ${[group.askPopup && "opens the popup", group.required && "must choose", group.exclusive && "pick only one"].filter(Boolean).join(", ") || "none"}. Change them with “Edit group”.`
                : "Add-ons in a group show together on the bill screen."
            }
          >
            <select className={NATIVE_SELECT} value={groupName} onChange={(e) => setGroupName(e.target.value)}>
              {groupNames.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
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

        <Check
          checked={isDefault}
          onChange={setIsDefault}
          title="Default"
          hint="Already chosen when the item is tapped; staff can change it. If it has a price, that is charged too."
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Max per item" hint="e.g. 3 extra patties">
            <Input className="h-11" inputMode="numeric" value={maxQty} onChange={(e) => setMaxQty(e.target.value)} />
          </Field>
          <Field label="Only offered with" hint="Shows after this one is chosen (e.g. drinks with a meal).">
            <select className={NATIVE_SELECT} value={needs} onChange={(e) => setNeeds(e.target.value)}>
              <option value="">Nothing — always offered</option>
              <optgroup label="Any add-on of a group">
                {groupNames.filter((g) => g !== groupName).map((g) => (
                  <option key={g} value={`group:${g}`}>
                    Any {g}
                  </option>
                ))}
              </optgroup>
              <optgroup label="One add-on">
                {parents.map((m) => (
                  <option key={m.id} value={`code:${m.code}`}>
                    {m.name} +{m.price.toFixed(2)} ({m.groupName})
                  </option>
                ))}
              </optgroup>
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
