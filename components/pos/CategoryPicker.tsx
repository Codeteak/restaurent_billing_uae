"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, FolderOpen, Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { canonicalCategory, cleanCategory } from "@/lib/products/category";
import { cn } from "@/lib/utils";

export type CategoryOption = { name: string; count: number };

const norm = (s: string) => cleanCategory(s).toLocaleLowerCase("en");
const plural = (n: number) => `${n} product${n === 1 ? "" : "s"}`;

/**
 * Category field: pick an existing category from a clear list (with product counts) or
 * create a new one. Matching ignores upper/lower case, so "drinks" picks "Drinks".
 */
export function CategoryPicker({
  id,
  value,
  onChange,
  categories,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  categories: CategoryOption[];
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const typed = cleanCategory(value);
  const exact = categories.find((c) => norm(c.name) === norm(value)) ?? null;

  type Opt = { kind: "existing"; cat: CategoryOption } | { kind: "new"; name: string };
  const options = useMemo<Opt[]>(() => {
    const q = norm(value);
    // While the field shows an existing category, list them all (the user may want to switch)
    const showAll = !q || !!exact;
    const rank = (c: CategoryOption) => (norm(c.name) === q ? 0 : norm(c.name).startsWith(q) ? 1 : 2);
    const list = categories
      .filter((c) => showAll || norm(c.name).includes(q))
      .sort((a, b) => (showAll ? 0 : rank(a) - rank(b)) || a.name.localeCompare(b.name))
      .map((cat) => ({ kind: "existing" as const, cat }));
    return typed && !exact ? [...list, { kind: "new" as const, name: typed }] : list;
  }, [categories, value, typed, exact]);

  const choose = (o: Opt) => {
    onChange(o.kind === "existing" ? o.cat.name : o.name);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const n = options.length;
      if (n) setActive((i) => (e.key === "ArrowDown" ? (i + 1) % n : (i - 1 + n) % n));
    } else if (e.key === "Enter" && open && options[active]) {
      e.preventDefault(); // do not submit the form
      choose(options[active]!);
    } else if (e.key === "Escape" && open) {
      e.stopPropagation(); // close the list, not the dialog
      setOpen(false);
    }
  };

  // Leaving the field: snap to the existing spelling so what you see is what is saved
  const onBlur = () => {
    setOpen(false);
    if (exact && exact.name !== value) onChange(exact.name);
    else if (!exact && typed && typed !== value) onChange(canonicalCategory(value, []));
  };

  return (
    <div className="grid gap-1.5">
      <div className="relative">
        <Input
          ref={inputRef}
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
          className="h-11 pr-10"
          placeholder="Choose or type a category"
          autoComplete="off"
          value={value}
          onFocus={() => {
            setOpen(true);
            setActive(0);
          }}
          onClick={() => setOpen(true)}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
            setActive(0);
          }}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={open ? "Hide categories" : "Show categories"}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
          onMouseDown={(e) => {
            e.preventDefault(); // keep focus in the field
            setOpen((o) => !o);
            inputRef.current?.focus();
          }}
        >
          <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
        </button>
      </div>

      {open && (
        <div id={listId} role="listbox" aria-label="Categories" className="rounded-lg border bg-popover shadow-sm">
          <div className="flex items-center justify-between border-b px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            <span>
              {!typed || exact
                ? "Existing categories"
                : options.some((o) => o.kind === "existing")
                  ? "Matching categories"
                  : "No matching category"}
            </span>
            <span>{categories.length} total</span>
          </div>
          <div className="max-h-56 overflow-y-auto py-1">
            {options.length === 0 && (
              <div className="px-3 py-2 text-sm text-muted-foreground">No categories yet — type a name to create one</div>
            )}
            {options.map((o, i) => {
              const selected = o.kind === "existing" && exact?.name === o.cat.name;
              return (
                <div
                  key={o.kind === "existing" ? o.cat.name : "__new"}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={cn(
                    "mx-1 flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm",
                    i === active && "bg-muted",
                    o.kind === "new" && "mt-1 border-t pt-2"
                  )}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => {
                    e.preventDefault(); // pick before the field loses focus
                    choose(o);
                  }}
                >
                  {o.kind === "existing" ? (
                    <>
                      <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
                      <span className={cn("flex-1 truncate", selected && "font-semibold")}>{o.cat.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{plural(o.cat.count)}</span>
                      <Check className={cn("size-4 shrink-0 text-emerald-700", !selected && "invisible")} />
                    </>
                  ) : (
                    <>
                      <Plus className="size-4 shrink-0 text-amber-700" />
                      <span className="flex-1 truncate">
                        Create new category <span className="font-semibold">&ldquo;{o.name}&rdquo;</span>
                      </span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {exact ? (
        <p className="flex items-center gap-1 text-xs text-emerald-800">
          <Check className="size-3.5" /> Existing category &ldquo;{exact.name}&rdquo; · {plural(exact.count)}
        </p>
      ) : typed && options.some((o) => o.kind === "existing") ? (
        <p className="text-xs text-muted-foreground">
          Select a category from the list, or choose &ldquo;Create new category&rdquo;
        </p>
      ) : typed ? (
        <p className="flex items-center gap-1 text-xs text-amber-800">
          <Plus className="size-3.5" /> New category &ldquo;{typed}&rdquo; — it is created when you save
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">Choose from the list, or type a new category name</p>
      )}
    </div>
  );
}
