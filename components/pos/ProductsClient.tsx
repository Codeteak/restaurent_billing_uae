"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import {
  bulkUpsertProductsAction,
  listProductsAction,
  previewBulkProductsAction,
  upsertProductAction,
} from "@/app/actions/products";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import { applyProductsToLocalCache, forceFullCatalogSync } from "@/lib/catalog/memory";
import { previewUnitPrice } from "@/lib/tax/vat";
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
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import * as XLSX from "xlsx";

const emptyForm = (settings?: ShopSettingsDTO | null) => ({
  sku: "",
  name: "",
  nameAlt: "",
  category: "Hot Drinks",
  price: 10,
  taxRate: settings?.defaultTaxRate ?? 5,
  taxInclusive: true,
  isActive: true,
  description: "",
});

export function ProductsClient() {
  const { settings } = useShopSettings();
  const [products, setProducts] = useState<PosProduct[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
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
  const reqSeq = useRef(0);

  useEffect(() => {
    if (settings) setForm((f) => ({ ...f, taxRate: f.taxRate || settings.defaultTaxRate }));
  }, [settings]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(
    (opts?: { reset?: boolean; cursor?: string | null }) => {
      const seq = ++reqSeq.current;
      const reset = !!opts?.reset;
      start(async () => {
        try {
          const res = await listProductsAction({
            includeInactive: true,
            q: debouncedQ || undefined,
            cursor: reset ? null : opts?.cursor,
            limit: 50,
          });
          if (seq !== reqSeq.current) return;
          setProducts((prev) =>
            reset || !opts?.cursor ? res.products : [...prev, ...res.products]
          );
          setNextCursor(res.nextCursor);
        } catch {
          if (seq === reqSeq.current) toast.error("Load failed");
        }
      });
    },
    [debouncedQ, start]
  );

  useEffect(() => {
    load({ reset: true });
  }, [load]);

  const reload = () => load({ reset: true });

  const live = previewUnitPrice(form.price, form.taxRate, form.taxInclusive);

  const downloadTemplate = (type: "csv" | "xlsx") => {
    const rows = [
      {
        sku: "HD-999",
        name: "Sample Item",
        nameAlt: "عنصر تجريبي",
        category: "Hot Drinks",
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
          Products {products.length ? `(${products.length}${nextCursor ? "+" : ""})` : ""}
        </h1>
        <div className="flex flex-wrap gap-2">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search catalog"
            className="h-11 w-full sm:w-[200px]"
          />
          <p className="text-xs text-muted-foreground w-full order-last basis-full">
            Bulk import: SKU matched case-insensitive (stored UPPER). Missing{" "}
            <code>taxRate</code> → shop default (5%). Missing <code>taxInclusive</code> → true.
            Max <strong>500</strong> rows per upload (Supabase/Vercel-safe batches).
          </p>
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
            Import CSV/XLSX/JSON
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
            {products.map((p) => (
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
                <td className="p-3">{formatCurrency(p.price)}</td>
                <td className="p-3">
                  {p.taxRate}% {p.taxInclusive ? "Incl" : "Excl"}
                </td>
                <td className="p-3">
                  <Badge variant={p.isActive ? "default" : "outline"}>
                    {p.isActive ? "Yes" : "No"}
                  </Badge>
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
            {!pending && products.length === 0 && (
              <tr>
                <td colSpan={7} className="p-8 text-center text-muted-foreground">
                  No products
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {nextCursor && (
        <Button
          variant="outline"
          className="h-11"
          disabled={pending}
          onClick={() => load({ cursor: nextCursor })}
        >
          Load more
        </Button>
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
              <Label>Category</Label>
              <Input
                className="h-11"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
              />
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
                  toast.success(res.created ? "Product created" : "Product updated");
                  setOpen(false);
                  reload();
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
              <div>Create: {preview.create.length} · Update: {preview.update.length} · Errors: {preview.errors.length}</div>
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
                  {JSON.stringify({ create: preview.create.slice(0, 5), update: preview.update.slice(0, 5) }, null, 2)}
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
                  const failed = "failed" in res ? Number(res.failed || 0) : 0;
                  if (failed > 0) {
                    toast.message(
                      `Imported — created ${res.created}, updated ${res.updated}, failed ${failed}`
                    );
                  } else {
                    toast.success(`Imported — created ${res.created}, updated ${res.updated}`);
                  }
                  setImportOpen(false);
                  reload();
                })
              }
            >
              Commit Upsert
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
