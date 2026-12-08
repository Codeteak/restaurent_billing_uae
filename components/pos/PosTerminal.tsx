"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { usePosStore } from "@/store/usePosStore";
import {
  getCategories,
  getMemoryProducts,
  hydrateCatalogFromDexie,
  searchMemoryProducts,
  subscribeCatalog,
  syncCatalogFromServer,
} from "@/lib/catalog/memory";
import { createOrderAction, editOrderAction } from "@/app/actions/orders";
import { getShopSettingsAction } from "@/app/actions/settings";
import { printJobsSequential } from "@/lib/print/service";
import { mergePrintSettings } from "@/lib/print/localPrefs";
import type { ShopSettingsDTO } from "@/lib/types";
import { CUSTOMER_HELPER, validateCustomerCheckout } from "@/lib/validation";
import { cn, formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { toast } from "sonner";
import { Minus, Plus, Search, Trash2 } from "lucide-react";

export function PosTerminal() {
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [products, setProducts] = useState(getMemoryProducts());
  const [categories, setCategories] = useState<string[]>(["All"]);
  const [cartOpen, setCartOpen] = useState(false);
  const [settings, setSettings] = useState<ShopSettingsDTO | null>(null);
  const [pending, start] = useTransition();

  const store = usePosStore();
  const chargeTaxRate = settings?.defaultTaxRate ?? 5;
  const totals = store.getTotals(chargeTaxRate);
  const canCheckout = store.canCheckout();
  const extraLabel = store.extraChargeLabel.trim() || "Extra charge";
  const checkoutBlockReason = store.getCheckoutBlockReason();
  const checkoutHint = store.getCheckoutHint();
  const customerLive = validateCustomerCheckout({
    name: store.customerName,
    phone: store.customerPhone,
  });
  const showCustomerHelper =
    !store.customerName.trim() && !store.customerPhone.trim();
  const liveCustomerError =
    store.customerError ||
    (!customerLive.valid && (store.customerName.trim() || store.customerPhone.trim())
      ? customerLive.message
      : null);

  useEffect(() => {
    hydrateCatalogFromDexie().then(() => {
      setProducts(getMemoryProducts());
      setCategories(["All", ...getCategories()]);
    });
    syncCatalogFromServer()
      .then(() => {
        setProducts(getMemoryProducts());
        setCategories(["All", ...getCategories()]);
      })
      .catch(() => toast.error("Catalog sync failed — using local cache if available"));
    getShopSettingsAction()
      .then((s) => {
        if (s) setSettings(mergePrintSettings(s));
      })
      .catch(() => null);

    const unsub = subscribeCatalog(() => {
      setProducts(getMemoryProducts());
      setCategories(["All", ...getCategories()]);
    });
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === "Escape") setCartOpen(false);
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (usePosStore.getState().canCheckout()) submitBill();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = useMemo(
    () => searchMemoryProducts(query, category),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, category, products]
  );

  const submitBill = () => {
    const payload = store.getCreatePayload();
    if (!payload.ok) {
      toast.error(payload.error);
      return;
    }
    start(async () => {
      const editingId = store.editingOrderId;
      const res = editingId
        ? await editOrderAction({ ...(payload.payload as object), orderId: editingId })
        : await createOrderAction(payload.payload);

      if (!res.ok) {
        toast.error(res.error);
        return;
      }

      if (settings) {
        const jobs = [];
        if (res.print.customer) {
          jobs.push({ kind: "CUSTOMER" as const, order: res.order, settings });
        }
        if (res.print.kot) {
          jobs.push({
            kind: (res.print.kotMode === "REVISED" ? "REVISED_KOT" : "KOT") as "KOT" | "REVISED_KOT",
            order: res.order,
            settings,
            kotDiffs: "kotDiffs" in res ? res.kotDiffs : undefined,
          });
        }
        if (jobs.length) {
          const printRes = await printJobsSequential(jobs);
          if (!printRes.ok) toast.error(printRes.error || "Print issue");
        }
      }

      if (editingId) {
        toast.success(`Order ${res.order.orderNumber} updated`, {
          action: settings
            ? {
                label: "Print Customer Copy",
                onClick: () => {
                  printJobsSequential([
                    { kind: "CUSTOMER", order: res.order, settings },
                  ]);
                },
              }
            : undefined,
        });
      } else {
        toast.success(`Bill ${res.order.orderNumber} · Token #${res.order.tokenNumber}`);
      }

      store.resetCart();
      setCartOpen(false);
    });
  };

  const cartPanel = (
    <div className="flex flex-col h-full min-h-0">
      <div className="p-3 border-b space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold text-lg">
            {store.editingOrderId ? "Edit Order" : "Current Bill"}
          </h2>
          <Badge variant="secondary">{store.paymentMethod}</Badge>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant={store.paymentMethod === "CARD" ? "default" : "outline"}
            className="h-11"
            onClick={() => store.setPaymentMethod("CARD")}
          >
            CARD
          </Button>
          <Button
            type="button"
            variant={store.paymentMethod === "CASH" ? "default" : "outline"}
            className="h-11"
            onClick={() => store.setPaymentMethod("CASH")}
          >
            CASH
          </Button>
        </div>
        <Input
          placeholder="Customer name"
          className="h-11"
          value={store.customerName}
          onChange={(e) => store.setCustomerName(e.target.value)}
          aria-invalid={!!liveCustomerError && !store.customerName.trim()}
        />
        <Input
          placeholder="Phone (UAE / India / +country)"
          className="h-11"
          inputMode="tel"
          autoComplete="tel"
          value={store.customerPhone}
          onChange={(e) => store.setCustomerPhone(e.target.value)}
          aria-invalid={!!liveCustomerError && !!store.customerPhone.trim()}
        />
        {showCustomerHelper && (
          <p className="text-xs text-amber-700 bg-amber-50 rounded-md px-2 py-1.5">
            {CUSTOMER_HELPER}
          </p>
        )}
        {liveCustomerError && (
          <p className="text-xs text-destructive" role="alert">
            {liveCustomerError}
          </p>
        )}
        {!liveCustomerError && checkoutHint && (
          <p className="text-xs text-amber-700 bg-amber-50 rounded-md px-2 py-1.5">
            {checkoutHint}
          </p>
        )}
        <Textarea
          placeholder="Kitchen notes (optional)"
          value={store.kitchenNotes}
          onChange={(e) => store.setKitchenNotes(e.target.value)}
          rows={2}
        />
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Packaging (incl. VAT)</label>
            <Input
              type="number"
              min={0}
              max={500}
              step="0.01"
              inputMode="decimal"
              className="h-11"
              placeholder="0.00"
              value={store.packagingChargeAed || ""}
              onChange={(e) => store.setPackagingChargeAed(Number(e.target.value) || 0)}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Extra (incl. VAT)</label>
            <Input
              type="number"
              min={0}
              max={500}
              step="0.01"
              inputMode="decimal"
              className="h-11"
              placeholder="0.00"
              value={store.extraChargeAed || ""}
              onChange={(e) => store.setExtraChargeAed(Number(e.target.value) || 0)}
            />
          </div>
        </div>
        {store.extraChargeAed > 0 && (
          <Input
            className="h-11"
            placeholder="Extra label (e.g. Delivery)"
            value={store.extraChargeLabel}
            onChange={(e) => store.setExtraChargeLabel(e.target.value)}
          />
        )}
      </div>

      <div className="flex-1 overflow-auto p-3 space-y-2">
        {store.lines.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-8">Tap products to add</p>
        )}
        {store.lines.map((line) => (
          <div key={line.key} className="rounded-lg border p-2 flex gap-2 items-start">
            <div className="flex-1 min-w-0">
              <div className="font-medium truncate">{line.name}</div>
              {line.nameAlt && (
                <div className="text-xs text-muted-foreground truncate" dir="rtl">
                  {line.nameAlt}
                </div>
              )}
              <div className="text-xs text-muted-foreground">
                {formatCurrency(line.unitPrice)} · {line.taxInclusive ? "Incl." : "Excl."} VAT{" "}
                {line.taxRate}%
              </div>
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="icon"
                variant="outline"
                className="size-11"
                onClick={() => store.setQty(line.key, line.qty - 1)}
              >
                <Minus className="size-4" />
              </Button>
              <span className="w-8 text-center font-semibold">{line.qty}</span>
              <Button
                size="icon"
                variant="outline"
                className="size-11"
                onClick={() => store.setQty(line.key, line.qty + 1)}
              >
                <Plus className="size-4" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="size-11 text-destructive"
                onClick={() => store.removeLine(line.key)}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          </div>
        ))}
      </div>

      <div className="border-t p-3 space-y-2 bg-muted/30">
        {totals.packagingGross > 0 && (
          <div className="flex justify-between text-sm">
            <span>Packaging</span>
            <span>{formatCurrency(totals.packagingGross)}</span>
          </div>
        )}
        {totals.extraGross > 0 && (
          <div className="flex justify-between text-sm">
            <span>{extraLabel}</span>
            <span>{formatCurrency(totals.extraGross)}</span>
          </div>
        )}
        <div className="flex justify-between text-sm">
          <span>Subtotal (Excl. VAT)</span>
          <span>{formatCurrency(totals.subtotalExclTax)}</span>
        </div>
        <div className="flex justify-between text-sm">
          <span>VAT</span>
          <span>{formatCurrency(totals.totalTax)}</span>
        </div>
        <div className="flex justify-between font-semibold text-lg">
          <span>Grand Total</span>
          <span>{formatCurrency(totals.grandTotal)}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" className="h-11" onClick={() => store.resetCart()}>
            Clear
          </Button>
          <Button
            className="h-11 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60"
            disabled={pending || !canCheckout}
            title={checkoutBlockReason || undefined}
            onClick={submitBill}
          >
            {pending ? "Saving…" : store.editingOrderId ? "Save Edit" : "Create Bill"}
          </Button>
        </div>
        {!canCheckout && checkoutBlockReason && (
          <p className="text-xs text-amber-800 bg-amber-50 rounded-md px-2 py-1.5" role="status">
            {checkoutBlockReason}
          </p>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex-1 min-h-0 h-full flex flex-col lg:flex-row">
      {/* Catalog */}
      <section className="flex-1 lg:w-[65%] flex flex-col min-h-0 border-r">
        <div className="p-2 sm:p-3 border-b space-y-2 shrink-0 bg-background z-10">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, Arabic, SKU"
              className="h-11 pl-9"
            />
          </div>
          <div className="relative">
            <div className="flex gap-2 overflow-x-auto pb-1 pe-6 scrollbar-hide">
              {categories.map((c) => (
                <Button
                  key={c}
                  type="button"
                  variant={category === c ? "default" : "outline"}
                  className="h-10 sm:h-11 shrink-0"
                  onClick={() => setCategory(c)}
                >
                  {c}
                </Button>
              ))}
            </div>
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background to-transparent"
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto p-2 sm:p-3 pb-20 lg:pb-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2">
            {visible.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  store.addProduct(p);
                  toast.message(p.name, { description: formatCurrency(p.price) });
                }}
                className={cn(
                  "text-left rounded-xl border p-2.5 sm:p-3 min-h-[84px] sm:min-h-[88px] hover:border-emerald-600 hover:bg-emerald-50/50 transition-colors active:scale-[0.98]"
                )}
              >
                <div className="font-medium leading-snug line-clamp-2 text-sm sm:text-base">
                  {p.name}
                </div>
                {p.nameAlt && (
                  <div className="text-xs text-muted-foreground line-clamp-1" dir="rtl">
                    {p.nameAlt}
                  </div>
                )}
                <div className="mt-2 flex items-center justify-between gap-1">
                  <span className="font-semibold text-emerald-800 text-sm sm:text-base">
                    {formatCurrency(p.price)}
                  </span>
                  <Badge variant="outline" className="text-[10px] shrink-0">
                    {p.taxInclusive ? "Incl" : "Excl"} {p.taxRate}%
                  </Badge>
                </div>
              </button>
            ))}
          </div>
          {visible.length === 0 && (
            <p className="text-center text-muted-foreground py-16">No products match</p>
          )}
        </div>
      </section>

      {/* Desktop cart */}
      <aside className="hidden lg:flex lg:w-[35%] flex-col min-h-0 bg-white border-l">
        {cartPanel}
      </aside>

      {/* Mobile / tablet cart bar — sits above bottom app nav */}
      <div className="lg:hidden fixed inset-x-0 z-40 border-t bg-white p-2 sm:p-3 bottom-[calc(3.5rem+env(safe-area-inset-bottom))]">
        <Button className="w-full h-12 text-sm sm:text-base" onClick={() => setCartOpen(true)}>
          Cart · {totals.itemCount} · AED {totals.grandTotal.toFixed(2)}
        </Button>
      </div>

      <Sheet open={cartOpen} onOpenChange={setCartOpen}>
        <SheetContent
          side="bottom"
          className="h-[min(92dvh,900px)] p-0 flex flex-col rounded-t-2xl"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Cart</SheetTitle>
          </SheetHeader>
          {cartPanel}
        </SheetContent>
      </Sheet>
    </div>
  );
}
