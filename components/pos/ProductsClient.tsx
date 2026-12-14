"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { ModifiersAdmin } from "@/components/pos/ModifiersAdmin";
import {
  bulkUpsertProductsAction,
  previewBulkProductsAction,
  quickPatchProductAction,
  upsertProductAction,
} from "@/app/actions/products";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import {
  applyProductsToLocalCache,
  filterAdminCatalog,
  forceFullCatalogSync,
  getAdminCatalogSnapshot,
  loadAdminCatalogFromDexie,
  syncCatalogFromServer,
} from "@/lib/catalog/memory";
import { previewUnitPrice } from "@/lib/tax/vat";
import { canonicalCategory, cleanCategory } from "@/lib/products/category";
import type { PosProduct, ShopSettingsDTO } from "@/lib/types";
import { formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ListSkeleton } from "@/components/pos/PageSkeleton";
import { toast } from "sonner";
import * as XLSX from "xlsx";

const PAGE_SIZE = 50;

const emptyForm = (settings?: ShopSettingsDTO | null) => ({
  sku: "",
  name: "",
  nameAlt: "",
  category: "",
  price: 10,
  taxRate: settings?.defaultTaxRate ?? 5,
  taxInclusive: true,
  isActive: true,
  description: "",
});

export function ProductsClient() {
  const { settings } = useShopSettings();
  // Revisits paint from the in-memory catalog synchronously; IndexedDB + delta sync follow
  const [allProducts, setAllProducts] = useState<PosProduct[]>(
    () => getAdminCatalogSnapshot() ?? []
  );
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [activeFilter, setActiveFilter] = useState<"all" | "active" | "inactive">("all");
  const [page, setPage] = useState(1);
  const [hydrated, setHydrated] = useState(() => getAdminCatalogSnapshot() !== null);
  const [syncing, setSyncing] = useState(false);
  const [open, setOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [form, setForm] = useState(emptyForm());
  const [preview, setPreview] = useState<{
    create: unknown[];
    update: unknown[];
    errors: { row: number; error: string }[];
  } | null>(null);
  const [pendingRows, setPendingRows] = useState<unknown[]>([]);
  const [pending, start] = useTransition();
  const [modifiersOpen, setModifiersOpen] = useState(false);
  const [priceDraft, setPriceDraft] = useState<Record<string, string>>({});
  /** Existing categories (one spelling each) for the category suggestions. */
  const categories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const p of allProducts) {
      const k = cleanCategory(p.category).toLocaleLowerCase("en");
      if (k && !seen.has(k)) seen.set(k, p.category);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }, [allProducts]);
  const categoryWillBe = canonicalCategory(form.category, categories);

  const refreshFromDexie = useCallback(async () => {
    const list = await loadAdminCatalogFromDexie();
    setAllProducts(list);
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (settings) setForm((f) => ({ ...f, taxRate: f.taxRate || settings.defaultTaxRate }));
  }, [settings]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 150);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    setPage(1);
  }, [debouncedQ, activeFilter]);

  // Instant IndexedDB hydrate → background delta sync (no search roundtrips)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await refreshFromDexie();
      if (cancelled) return;
      setSyncing(true);
      try {
        await syncCatalogFromServer();
        if (!cancelled) await refreshFromDexie();
      } catch {
        if (!cancelled && !(await loadAdminCatalogFromDexie()).length) {
          toast.error("Catalog sync failed");
        }
      } finally {
        if (!cancelled) setSyncing(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshFromDexie]);

  const filtered = useMemo(
    () =>
      filterAdminCatalog(allProducts, {
        q: debouncedQ,
        activeOnly:
          activeFilter === "all" ? null : activeFilter === "active" ? true : false,
      }),
    [allProducts, debouncedQ, activeFilter]
  );

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageRows = useMemo(
    () => filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filtered, safePage]
  );

  const live = previewUnitPrice(form.price, form.taxRate, form.taxInclusive);

  const patchLocal = (product: PosProduct) => {
    setAllProducts((prev) => {
      const next = prev.slice();
      const i = next.findIndex((p) => p.id === product.id);
      if (i >= 0) next[i] = product;
      else next.push(product);
      return next.sort((a, b) => {
        const c = a.category.localeCompare(b.category);
        return c !== 0 ? c : a.name.localeCompare(b.name);
      });
    });
  };

  const toggleActive = (p: PosProduct) => {
    const nextActive = !p.isActive;
    const optimistic = { ...p, isActive: nextActive };
    patchLocal(optimistic);
    start(async () => {
      const res = await quickPatchProductAction({ id: p.id, isActive: nextActive });
      if (!res.ok) {
        patchLocal(p);
        toast.error(res.error);
        return;
      }
      await applyProductsToLocalCache([res.product]);
      patchLocal(res.product);
    });
  };

  const commitPrice = (p: PosProduct) => {
    const raw = priceDraft[p.id];
    if (raw === undefined) return;
    const price = Number(raw);
    if (!Number.isFinite(price) || price < 0) {
      toast.error("Invalid price");
      setPriceDraft((d) => {
        const n = { ...d };
        delete n[p.id];
        return n;
      });
      return;
    }
    if (price === p.price) {
      setPriceDraft((d) => {
        const n = { ...d };
        delete n[p.id];
        return n;
      });
      return;
    }
    const optimistic = { ...p, price };
    patchLocal(optimistic);
    setPriceDraft((d) => {
      const n = { ...d };
      delete n[p.id];
      return n;
    });
    start(async () => {
      const res = await quickPatchProductAction({ id: p.id, price });
      if (!res.ok) {
        patchLocal(p);
        toast.error(res.error);
        return;
      }
      await applyProductsToLocalCache([res.product]);
      patchLocal(res.product);
      toast.success("Price updated");
    });
  };

  const downloadTemplate = (type: "csv" | "xlsx") => {
    const rows = [
      {
        sku: "HD-999",
        name: "Sample Item",
        nameAlt: "عنصر تجريبي",
        category: "Drinks",
        price: 10,
        taxRate: 5,
        taxInclusive: true,
        isActive: true,
        description: "Sample",
      },
    ];
    const sheet = XLSX.utils.json_to_sheet(rows);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Products");
    if (type === "csv") XLSX.writeFile(book, "uae-pos-products-template.csv");
    else XLSX.writeFile(book, "uae-pos-products-template.xlsx");
  };

  const onFile = async (file: File) => {
    const buf = await file.arrayBuffer();
    let rows: unknown[] = [];
    if (file.name.endsWith(".json")) {
      rows = JSON.parse(new TextDecoder().decode(buf));
    } else {
      const wb = XLSX.read(buf);
      const sheet = wb.Sheets[wb.SheetNames[0]];
      rows = XLSX.utils.sheet_to_json(sheet);
    }
    if (!Array.isArray(rows)) return toast.error("Invalid file");
    setPendingRows(rows);
    const prev = await previewBulkProductsAction(rows);
    setPreview(prev);
    setImportOpen(true);
  };

  return (
    <div className="p-3 sm:p-4 space-y-4 overflow-y-auto min-h-0 flex-1">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <h1 className="text-xl font-semibold">
          Products{" "}
          {hydrated ? (
            <span className="text-muted-foreground font-normal text-base">
              ({filtered.length}
              {filtered.length !== allProducts.length ? ` / ${allProducts.length}` : ""})
            </span>
          ) : null}
          {syncing && (
            <span className="ms-2 text-xs font-normal text-muted-foreground">Syncing…</span>
          )}
        </h1>
        <div className="flex flex-wrap gap-2">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name / Arabic / SKU"
            className="h-11 w-full sm:w-[220px]"
          />
          <div className="flex gap-1">
            {(
              [
                ["all", "All"],
                ["active", "Active"],
                ["inactive", "Inactive"],
              ] as const
            ).map(([id, label]) => (
              <Button
                key={id}
                type="button"
                variant={activeFilter === id ? "default" : "outline"}
                className="h-11"
                onClick={() => setActiveFilter(id)}
              >
                {label}
              </Button>
            ))}
          </div>
          <Button variant="outline" className="h-11" onClick={() => setModifiersOpen(true)}>
            Add-ons
          </Button>
          <Button variant="outline" className="h-11" onClick={() => downloadTemplate("csv")}>
            CSV Template
          </Button>
          <Button variant="outline" className="h-11" onClick={() => downloadTemplate("xlsx")}>
            XLSX Template
          </Button>
          <label className="inline-flex h-11 items-center rounded-md bg-secondary px-4 text-sm font-medium cursor-pointer hover:bg-secondary/80">
            <input
              type="file"
              accept=".csv,.xlsx,.json"
              className="hidden"
              onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
            />
            Import
          </label>
          <Button
            className="h-11"
            onClick={() => {
              setForm(emptyForm(settings));
              setOpen(true);
            }}
          >
            Add Product
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        Instant local catalog — search & filters run on-device. Bulk import: SKU case-insensitive
        (stored UPPER). Missing taxRate → shop default. Max 500 rows/upload.
      </p>

      {!hydrated ? (
        <ListSkeleton rows={8} />
      ) : (
      <div className="rounded-xl border overflow-auto">
        <table className="w-full text-sm min-w-[900px]">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="p-3">SKU</th>
              <th className="p-3">Name</th>
              <th className="p-3">Category</th>
              <th className="p-3">Price</th>
              <th className="p-3">Tax</th>
              <th className="p-3">Active</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((p) => (
              <tr key={p.id} className="border-t">
                <td className="p-3 font-mono text-xs">{p.sku}</td>
                <td className="p-3">
                  <div>{p.name}</div>
                  {p.nameAlt && (
                    <div className="text-xs text-muted-foreground" dir="rtl">
                      {p.nameAlt}
                    </div>
                  )}
                </td>
                <td className="p-3">{p.category}</td>
                <td className="p-3">
                  <Input
                    type="number"
                    step="0.01"
                    min={0}
                    className="h-9 w-[6.5rem] text-sm"
                    value={priceDraft[p.id] ?? String(p.price)}
                    onChange={(e) =>
                      setPriceDraft((d) => ({ ...d, [p.id]: e.target.value }))
                    }
                    onBlur={() => commitPrice(p)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.currentTarget.blur();
                      }
                    }}
                  />
                </td>
                <td className="p-3">
                  {p.taxRate}% {p.taxInclusive ? "Incl" : "Excl"}
                </td>
                <td className="p-3">
                  <Button
                    type="button"
                    size="sm"
                    variant={p.isActive ? "default" : "outline"}
                    className="h-9"
                    disabled={pending}
                    onClick={() => toggleActive(p)}
                  >
                    {p.isActive ? "Active" : "Off"}
                  </Button>
                </td>
                <td className="p-3">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9"
                    onClick={() => {
                      setForm({
                        sku: p.sku,
                        name: p.name,
                        nameAlt: p.nameAlt || "",
                        category: p.category,
                        price: p.price,
                        taxRate: p.taxRate,
                        taxInclusive: p.taxInclusive,
                        isActive: p.isActive,
                        description: p.description || "",
                      });
                      setOpen(true);
                    }}
                  >
                    Edit
                  </Button>
                </td>
              </tr>
            ))}
            {pageRows.length === 0 && (
              <tr>
                <td colSpan={7} className="p-8 text-center text-muted-foreground">
                  No products match
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      )}

      {filtered.length > PAGE_SIZE && (
        <div className="flex flex-wrap items-center gap-2 justify-between">
          <p className="text-xs text-muted-foreground">
            Page {safePage} of {pageCount}
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="h-11"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              className="h-11"
              disabled={safePage >= pageCount}
              onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto overscroll-contain">
          <DialogHeader>
            <DialogTitle>{form.sku ? "Edit / Upsert Product" : "New Product"}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1">
              <Label>SKU</Label>
              <Input
                className="h-11"
                value={form.sku}
                onChange={(e) => setForm({ ...form, sku: e.target.value })}
              />
            </div>
            <div className="grid gap-1">
              <Label>Name (English)</Label>
              <Input
                className="h-11"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div className="grid gap-1">
              <Label>Arabic name</Label>
              <Input
                className="h-11"
                dir="rtl"
                value={form.nameAlt}
                onChange={(e) => setForm({ ...form, nameAlt: e.target.value })}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="product-category">Category</Label>
              <Input
                id="product-category"
                className="h-11"
                list="product-categories"
                placeholder="Pick or type a category"
                autoComplete="off"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
              />
              <datalist id="product-categories">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              {categoryWillBe && categoryWillBe !== form.category.trim() && (
                <p className="text-xs text-muted-foreground">
                  Will be saved in the existing category &ldquo;{categoryWillBe}&rdquo;
                </p>
              )}
              {cleanCategory(form.category) && !categories.includes(categoryWillBe) && (
                <p className="text-xs text-amber-700">New category &ldquo;{categoryWillBe}&rdquo;</p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="grid gap-1">
                <Label>Price (AED)</Label>
                <Input
                  type="number"
                  step="0.01"
                  className="h-11"
                  value={form.price}
                  onChange={(e) => setForm({ ...form, price: Number(e.target.value) })}
                />
              </div>
              <div className="grid gap-1">
                <Label>Tax %</Label>
                <Input
                  type="number"
                  step="0.01"
                  className="h-11"
                  value={form.taxRate}
                  onChange={(e) => setForm({ ...form, taxRate: Number(e.target.value) })}
                />
              </div>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant={form.taxInclusive ? "default" : "outline"}
                className="h-11 flex-1"
                onClick={() => setForm({ ...form, taxInclusive: true })}
              >
                Tax Inclusive
              </Button>
              <Button
                type="button"
                variant={!form.taxInclusive ? "default" : "outline"}
                className="h-11 flex-1"
                onClick={() => setForm({ ...form, taxInclusive: false })}
              >
                Tax Exclusive
              </Button>
            </div>
            <div className="rounded-lg bg-muted/50 p-3 text-sm space-y-1">
              <div className="font-medium">Live VAT preview</div>
              <div className="flex justify-between">
                <span>Base</span>
                <span>{formatCurrency(live.baseAed)}</span>
              </div>
              <div className="flex justify-between">
                <span>VAT</span>
                <span>{formatCurrency(live.vatAed)}</span>
              </div>
              <div className="flex justify-between font-semibold">
                <span>Shelf / receipt</span>
                <span>{formatCurrency(live.shelfOrReceiptAed)}</span>
              </div>
            </div>
            <div className="grid gap-1">
              <Label>Description</Label>
              <Textarea
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>
            <Button
              type="button"
              variant={form.isActive ? "secondary" : "outline"}
              className="h-11"
              onClick={() => setForm({ ...form, isActive: !form.isActive })}
            >
              {form.isActive ? "Active" : "Inactive"}
            </Button>
          </div>
          <DialogFooter>
            <Button
              className="h-11"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await upsertProductAction(form);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  await applyProductsToLocalCache([res.product]);
                  patchLocal(res.product);
                  toast.success(res.created ? "Product created" : "Product updated");
                  setOpen(false);
                })
              }
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto overscroll-contain">
          <DialogHeader>
            <DialogTitle>Import preview</DialogTitle>
          </DialogHeader>
          {preview && (
            <div className="space-y-3 text-sm">
              <div>
                Create: {preview.create.length} · Update: {preview.update.length} · Errors:{" "}
                {preview.errors.length}
              </div>
              {preview.errors.length > 0 && (
                <div className="rounded border border-destructive/40 p-2 text-destructive">
                  {preview.errors.slice(0, 10).map((e) => (
                    <div key={e.row}>
                      Row {e.row}: {e.error}
                    </div>
                  ))}
                </div>
              )}
              <div className="max-h-64 overflow-auto border rounded">
                <pre className="p-2 text-xs">
                  {JSON.stringify(
                    { create: preview.create.slice(0, 5), update: preview.update.slice(0, 5) },
                    null,
                    2
                  )}
                </pre>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button
              className="h-11"
              disabled={pending || !pendingRows.length}
              onClick={() =>
                start(async () => {
                  const res = await bulkUpsertProductsAction(pendingRows);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  if (res.products?.length) await applyProductsToLocalCache(res.products);
                  else await forceFullCatalogSync();
                  await refreshFromDexie();
                  const failed = "failed" in res ? Number(res.failed || 0) : 0;
                  if (failed > 0) {
                    toast.message(
                      `Imported — created ${res.created}, updated ${res.updated}, failed ${failed}`
                    );
                  } else {
                    toast.success(`Imported — created ${res.created}, updated ${res.updated}`);
                  }
                  setImportOpen(false);
                })
              }
            >
              Commit Upsert
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ModifiersAdmin open={modifiersOpen} onOpenChange={setModifiersOpen} />
    </div>
  );
}
