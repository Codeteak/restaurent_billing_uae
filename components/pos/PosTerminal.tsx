"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { usePosStore } from "@/store/usePosStore";
import {
  categoryHasProducts,
  getCatalogSyncProgress,
  getCategories,
  getMemoryProducts,
  getProductById,
  hydrateCatalogFromDexie,
  searchMemoryProducts,
  subscribeCatalog,
  subscribeCatalogSync,
  syncCatalogFromServer,
  type CatalogSyncProgress,
} from "@/lib/catalog/memory";
import { listActiveCategoriesAction } from "@/app/actions/products";
import {
  getModifiers,
  getModifiersForProduct,
  refreshModifiers,
  subscribeModifiers,
} from "@/lib/catalog/modifiers";
import {
  defaultModifiers,
  formatModifierList,
  missingRequiredGroups,
  modifierKey,
  needsChoiceOnAdd,
  unitPriceWithModifiers,
  type ModifierTarget,
} from "@/lib/modifiers";
import { ModifierDialog } from "@/components/pos/ModifierDialog";
import {
  DrawerQuestionDialog,
  SessionBar,
  StartSessionDialog,
  announceShiftChange,
  useCurrentShift,
} from "@/components/pos/SessionParts";
import type { DrawerAnswer, DrawerQuestion } from "@/lib/shift/ledger";
import type { CartLine, PosModifier } from "@/lib/types";
import { createOrderAction, editOrderAction } from "@/app/actions/orders";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import { setCachedOrderDetail, invalidateCachedOrderDetail } from "@/lib/orders/detail-cache";
import { printJobsSequential } from "@/lib/print/service";
import { mergePrintSettings } from "@/lib/print/localPrefs";
import { CUSTOMER_HELPER, validateCustomerCheckout } from "@/lib/validation";
import { cn, formatCurrency } from "@/lib/utils";
import { calcLineTax, fromFils } from "@/lib/tax/vat";
import { useOrdersStore } from "@/store/useOrdersStore";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { toast } from "sonner";
import { ChevronDown, ChevronUp, Loader2, Minus, Plus, Search, SlidersHorizontal, Trash2, X } from "lucide-react";

const GRID_PAGE = 60;
const EXTRA_LABEL_TAGS = ["Delivery", "Service", "Tip", "Packing"] as const;

/** Quick percentages for the bill discount. */
const DISCOUNT_PRESETS = [5, 10, 15, 20] as const;

export function PosTerminal() {
  const searchRef = useRef<HTMLInputElement>(null);
  // Bring back the open cart before paint, once per page load (first render must match the server)
  useLayoutEffect(() => {
    // (persist is missing when the browser blocks storage)
    if (usePosStore.persist?.hasHydrated() === false) void usePosStore.persist.rehydrate();
  }, []);
  const { settings: shopSettings } = useShopSettings();
  const settings = shopSettings ? mergePrintSettings(shopSettings) : null;
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [products, setProducts] = useState(getMemoryProducts());
  const [catalogReady, setCatalogReady] = useState(() => getMemoryProducts().length > 0);
  const [categories, setCategories] = useState<string[]>(["All"]);
  const [syncProgress, setSyncProgress] = useState<CatalogSyncProgress>(() => getCatalogSyncProgress());
  const [visibleLimit, setVisibleLimit] = useState(GRID_PAGE);
  const [cartOpen, setCartOpen] = useState(false);
  const [billDetailsOpen, setBillDetailsOpen] = useState(false);
  /** % or AED for the next discount typed (the store keeps the active one). */
  const [discountMode, setDiscountMode] = useState<"PERCENT" | "AMOUNT">("PERCENT");
  const [pending, start] = useTransition();
  const defaultCategorySet = useRef(false);
  /** Set synchronously on submit — blocks a second Ctrl+Enter / tap before `pending` renders. */
  const submittingRef = useRef(false);
  /** Older bill, cash or card amount changed: is the money moving now? (asked by the server) */
  const [drawerQuestion, setDrawerQuestion] = useState<DrawerQuestion | null>(null);
  /** Latest submitBill for the Ctrl+Enter listener (registered once). */
  const submitRef = useRef<() => void>(() => {});
  const [modifierCatalog, setModifierCatalog] = useState<PosModifier[]>(() => getModifiers());
  const [modLineKey, setModLineKey] = useState<string | null>(null);
  /** Line just added for an item that needs a choice — Cancel takes it back off the bill. */
  const [freshLineKey, setFreshLineKey] = useState<string | null>(null);

  /** Required choice groups this bill line still needs ("Chips", "Meal drink"…). */
  function lineMissingChoices(line: CartLine) {
    // A saved bill keeps its lines as they were sold, even if the choices were added later
    if (store.editingOrderId && line.savedModifiers === modifierKey(line.modifiers)) return [];
    const p = getProductById(line.productId);
    if (!p || !modifierCatalog.length) return [];
    return missingRequiredGroups({ category: p.category, sku: p.sku }, line.modifiers, modifierCatalog);
  }

  const store = usePosStore();
  const chargeTaxRate = settings?.defaultTaxRate ?? 5;
  const totals = store.getTotals(chargeTaxRate);
  const { state: shiftState, shift, error: shiftError } = useCurrentShift();
  const [startSessionOpen, setStartSessionOpen] = useState(false);
  // New bills need today's open session; editing a saved bill does not
  const sessionBlock =
    !shiftState || store.editingOrderId
      ? null
      : !shift
        ? "Start a session first (count the drawer cash)"
        : !shift.isToday
          ? "Close the earlier day's session first"
          : null;
  // Only once there is something to pay: an empty bill just says "add items"
  const splitError = store.lines.length > 0 ? totals.splitError : null;
  const canCheckout = store.canCheckout() && !sessionBlock && !splitError;
  const extraLabel = store.extraChargeLabel.trim() || "Extra charge";
  // New bills start with nothing chosen; point at the buttons once there is something to pay
  const choosePayment = store.lines.length > 0 && !store.paymentMethod;
  const checkoutBlockReason = store.getCheckoutBlockReason() ?? sessionBlock ?? splitError;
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
    const t = setTimeout(() => setDebouncedQuery(query), 150);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    setVisibleLimit(GRID_PAGE);
  }, [debouncedQuery, category]);

  const applyCatalog = () => {
    const list = getMemoryProducts();
    setProducts(list);
    setCatalogReady(true);
    // Keep open-cart VAT/totals aligned with catalog (server also re-prices on checkout)
    usePosStore.getState().syncLinesFromCatalog(getProductById);
    const cats = getCategories();
    setCategories(["All", ...cats]);
    // Phones: default to first real category to cut DOM; desktop keeps All
    if (!defaultCategorySet.current && cats.length) {
      defaultCategorySet.current = true;
      const narrow =
        typeof window !== "undefined" &&
        window.matchMedia("(max-width: 1023px)").matches;
      if (narrow) setCategory(cats[0]!);
    }
  };

  useEffect(() => {
    let cancelled = false;
    hydrateCatalogFromDexie().then(() => {
      if (cancelled) return;
      applyCatalog();
      // Cold cache: pull category pills early so cashier can start navigating
      if (getCategories().length === 0) {
        listActiveCategoriesAction()
          .then((cats) => {
            if (cancelled || !cats.length) return;
            setCategories(["All", ...cats]);
            setCatalogReady(true);
            if (!defaultCategorySet.current) {
              defaultCategorySet.current = true;
              const narrow =
                typeof window !== "undefined" &&
                window.matchMedia("(max-width: 1023px)").matches;
              if (narrow) setCategory(cats[0]!);
            }
          })
          .catch(() => {
            /* sync will still populate */
          });
      }
    });
    syncCatalogFromServer()
      .then(() => {
        if (!cancelled) applyCatalog();
      })
      .catch(() => toast.error("Catalog sync failed — using local cache if available"));

    const unsub = subscribeCatalog(applyCatalog);
    const unsubSync = subscribeCatalogSync(setSyncProgress);
    const unsubMods = subscribeModifiers(() => setModifierCatalog(getModifiers()));
    setModifierCatalog(getModifiers());
    refreshModifiers().catch(() => {
      /* keep the last cached add-ons */
    });
    return () => {
      cancelled = true;
      unsub();
      unsubSync();
      unsubMods();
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
        if (usePosStore.getState().canCheckout()) submitRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const filtered = useMemo(
    () => searchMemoryProducts(debouncedQuery, category),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [debouncedQuery, category, products]
  );
  const visible = filtered.slice(0, visibleLimit);
  const hasMoreProducts = filtered.length > visibleLimit;
  const categoryPending =
    syncProgress.syncing &&
    !debouncedQuery.trim() &&
    category !== "All" &&
    !categoryHasProducts(category);
  const showGridSkeleton = !catalogReady || categoryPending;

  const submitBill = (drawer?: DrawerAnswer) => {
    if (submittingRef.current) return;
    // Every line needs its required choices (which chips, meal drink…) before the kitchen gets it
    for (const line of usePosStore.getState().lines) {
      const missing = lineMissingChoices(line);
      if (missing.length) {
        toast.error(`${line.name}: choose ${missing.join(" and ")}`);
        setFreshLineKey(null);
        setModLineKey(line.key);
        return;
      }
    }
    const cart = usePosStore.getState();
    if (sessionBlock) {
      toast.error(sessionBlock);
      if (!shift) setStartSessionOpen(true);
      return;
    }
    const { discountError, splitError: badSplit } = cart.getTotals(chargeTaxRate);
    if (discountError) {
      toast.error(discountError);
      setBillDetailsOpen(true);
      return;
    }
    if (badSplit) {
      toast.error(badSplit);
      return;
    }
    const payload = store.getCreatePayload();
    if (!payload.ok) {
      toast.error(payload.error);
      return;
    }
    submittingRef.current = true;
    start(async () => {
      const editingId = usePosStore.getState().editingOrderId;
      let res: Awaited<ReturnType<typeof createOrderAction>> | Awaited<ReturnType<typeof editOrderAction>>;
      try {
        res = editingId
          ? await editOrderAction({ ...(payload.payload as object), orderId: editingId, drawer })
          : await createOrderAction(payload.payload);
      } catch {
        // Network drop / server timeout: the bill may or may not be saved. The cart and its
        // checkout id are kept, so pressing Create Bill again returns the saved bill, never a copy.
        toast.error("Connection problem — bill not confirmed. Press Create Bill again to retry.", {
          duration: 8000,
        });
        return;
      } finally {
        submittingRef.current = false;
      }

      if (!res.ok) {
        if ("drawerQuestion" in res && res.drawerQuestion) {
          setDrawerQuestion(res.drawerQuestion);
          return;
        }
        toast.error(res.error);
        if ("noSession" in res && res.noSession) announceShiftChange();
        return;
      }

      // Unblock UI immediately — print runs after cart reset (non-blocking for cashier)
      invalidateCachedOrderDetail(res.order.id);
      setCachedOrderDetail(res.order);
      useOrdersStore.getState().upsertFromOrder(res.order);
      store.resetCart();
      setCartOpen(false);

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
      } else if ("replay" in res && res.replay) {
        toast.success(
          `Bill ${res.order.orderNumber} was already saved · Token #${res.order.tokenNumber}`
        );
      } else {
        toast.success(`Bill ${res.order.orderNumber} · Token #${res.order.tokenNumber}`);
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
          void printJobsSequential(jobs).then((printRes) => {
            if (!printRes.ok) toast.error(printRes.error || "Print issue");
          });
        }
      }
    });
  };

  // Keyboard shortcut always calls the latest submit (fresh settings / store)
  submitRef.current = () => {
    if (!drawerQuestion) submitBill();
  };

  const modLine = modLineKey ? store.lines.find((l) => l.key === modLineKey) ?? null : null;
  const modTarget: ModifierTarget = (() => {
    const p = modLine ? getProductById(modLine.productId) : undefined;
    return { category: p?.category ?? "", sku: p?.sku ?? modLine?.sku ?? "" };
  })();
  const lineModifierOptions = (productId: string) => {
    const p = getProductById(productId);
    if (!p || !modifierCatalog.length) return [];
    return getModifiersForProduct({ category: p.category, sku: p.sku });
  };

  const addToBill = (p: (typeof visible)[number]) => {
    const target = { category: p.category, sku: p.sku };
    if (needsChoiceOnAdd(modifierCatalog, target)) {
      // e.g. Loaded Chips: pick chips + chicken/beef before it goes on the bill
      const key = store.addProductLine(p);
      setFreshLineKey(key);
      setModLineKey(key);
      return;
    }
    // Defaults go on straight away; the line's Add-ons button changes them
    const defaults = defaultModifiers(modifierCatalog, target);
    store.addProduct(p, defaults);
    toast.message(p.name, {
      description: [formatCurrency(unitPriceWithModifiers(p.price, defaults)), formatModifierList(defaults)]
        .filter(Boolean)
        .join(" · "),
    });
  };

  const closeModifierDialog = () => {
    setFreshLineKey(null);
    setModLineKey(null);
  };
  /** Cancel on an item just tapped takes it back off the bill. */
  const cancelModifierDialog = () => {
    if (modLineKey && modLineKey === freshLineKey) store.removeLine(modLineKey);
    closeModifierDialog();
  };

  const cartPanel = (opts?: { showClose?: boolean }) => (
    <div className="flex flex-col h-full min-h-0">
      {/* Payment — one compact row */}
      <div className="shrink-0 px-2.5 py-2 border-b bg-white flex items-center gap-2">
        {opts?.showClose && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-10 shrink-0 -ms-1"
            aria-label="Close bill"
            onClick={() => setCartOpen(false)}
          >
            <X className="size-5" />
          </Button>
        )}
        <h2 className="font-semibold text-sm sm:text-base truncate flex-1 min-w-0">
          {store.editingOrderId ? "Edit Order" : "Bill"}
          {store.lines.length > 0 && (
            <span className="ms-1.5 text-muted-foreground font-normal">
              · {totals.itemCount}
            </span>
          )}
        </h2>
        <div
          className={cn("flex gap-1 shrink-0 rounded-lg", choosePayment && "ring-2 ring-amber-500 ring-offset-2")}
          role="group"
          aria-label="Payment"
        >
          <Button
            type="button"
            variant={store.paymentMethod === "CARD" && !store.splitPayment ? "default" : "outline"}
            aria-pressed={store.paymentMethod === "CARD" && !store.splitPayment}
            className="min-h-11 h-11 px-2.5 text-xs"
            onClick={() => store.setPaymentMethod("CARD")}
          >
            CARD
          </Button>
          <Button
            type="button"
            variant={store.paymentMethod === "CASH" ? "default" : "outline"}
            aria-pressed={store.paymentMethod === "CASH"}
            className="min-h-11 h-11 px-2.5 text-xs"
            onClick={() => store.setPaymentMethod("CASH")}
          >
            CASH
          </Button>
          <Button
            type="button"
            variant={store.splitPayment ? "default" : "outline"}
            aria-pressed={store.splitPayment}
            className="min-h-11 h-11 px-2.5 text-xs"
            onClick={() => store.setSplitPayment()}
          >
            CASH + CARD
          </Button>
        </div>
      </div>

      {/* Line items — dense single rows */}
      <div className="flex-1 min-h-[7rem] overflow-y-auto overscroll-contain px-2 py-1.5 space-y-1 bg-slate-50/70">
        {store.lines.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-8">Tap products to add</p>
        )}
        {store.lines.map((line) => {
          const tax = calcLineTax({
            unitPriceAed: line.unitPrice,
            qty: line.qty,
            taxRate: line.taxRate,
            taxInclusive: line.taxInclusive,
          });
          const lineGross = fromFils(tax.lineTotalFils);
          return (
            <div
              key={line.key}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 flex items-center gap-1.5"
            >
              <div className="min-w-0 flex-1">
                <div className="font-medium text-sm leading-tight line-clamp-1">{line.name}</div>
                {line.nameAlt ? (
                  <div dir="rtl" lang="ar" className="text-[11px] text-muted-foreground leading-tight line-clamp-1">
                    {line.nameAlt}
                  </div>
                ) : null}
                {line.modifiers?.length ? (
                  <div className="text-[11px] text-emerald-800 leading-tight line-clamp-2">
                    {formatModifierList(line.modifiers)}
                  </div>
                ) : null}
                {lineMissingChoices(line).length > 0 && (
                  <div className="text-[11px] font-semibold text-amber-700 leading-tight">
                    Choose {lineMissingChoices(line).join(" and ")}
                  </div>
                )}
                {lineModifierOptions(line.productId).length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setFreshLineKey(null);
                      setModLineKey(line.key);
                    }}
                    className="mt-0.5 inline-flex items-center gap-1 rounded border border-emerald-600/40 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-50"
                  >
                    <SlidersHorizontal className="size-3" />
                    {line.modifiers?.length ? "Change add-ons" : "Add-ons"}
                  </button>
                )}
                <div className="text-[11px] text-muted-foreground tabular-nums">
                  {formatCurrency(fromFils(tax.unitBaseFils + tax.unitTaxFils))}
                  {!line.taxInclusive && line.taxRate > 0 && (
                    <span> ({formatCurrency(line.unitPrice)} + {line.taxRate}% VAT)</span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <Button
                  size="icon"
                  variant="outline"
                  className="size-11 min-h-11 min-w-11"
                  onClick={() => store.setQty(line.key, line.qty - 1)}
                >
                  <Minus className="size-3.5" />
                </Button>
                <span className="w-7 text-center text-sm font-semibold tabular-nums">
                  {line.qty}
                </span>
                <Button
                  size="icon"
                  variant="outline"
                  className="size-11 min-h-11 min-w-11"
                  onClick={() => store.setQty(line.key, line.qty + 1)}
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>
              <div className="w-[4.25rem] text-right text-sm font-semibold text-emerald-800 tabular-nums shrink-0">
                {formatCurrency(lineGross)}
              </div>
              <Button
                size="icon"
                variant="ghost"
                className="size-11 min-h-11 min-w-11 text-destructive shrink-0"
                onClick={() => store.removeLine(line.key)}
                aria-label={`Remove ${line.name}`}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          );
        })}
      </div>

      {/* Customer always visible; notes/charges collapsed by default */}
      <div className="shrink-0 border-t bg-white">
        <div className="px-2.5 pt-2 pb-1.5 space-y-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <Input
              placeholder="Customer name"
              className="h-11"
              autoComplete="name"
              enterKeyHint="next"
              value={store.customerName}
              onChange={(e) => store.setCustomerName(e.target.value)}
              onFocus={(e) => {
                const el = e.currentTarget;
                requestAnimationFrame(() =>
                  el.scrollIntoView({ block: "nearest", behavior: "smooth" })
                );
              }}
              aria-invalid={!!liveCustomerError && !store.customerName.trim()}
            />
            <Input
              placeholder="Phone"
              className="h-11"
              inputMode="tel"
              autoComplete="tel"
              enterKeyHint="done"
              value={store.customerPhone}
              onChange={(e) => store.setCustomerPhone(e.target.value)}
              onFocus={(e) => {
                const el = e.currentTarget;
                requestAnimationFrame(() =>
                  el.scrollIntoView({ block: "nearest", behavior: "smooth" })
                );
              }}
              aria-invalid={!!liveCustomerError && !!store.customerPhone.trim()}
            />
          </div>
          {(showCustomerHelper || liveCustomerError || checkoutHint) && (
            <p
              className={cn(
                "text-[11px] rounded-md px-2 py-1",
                liveCustomerError
                  ? "text-destructive"
                  : "text-amber-800 bg-amber-50"
              )}
              role={liveCustomerError ? "alert" : "status"}
            >
              {liveCustomerError || checkoutHint || CUSTOMER_HELPER}
            </p>
          )}
          <Button
            type="button"
            variant="ghost"
            className="h-8 w-full justify-between px-2 text-xs text-muted-foreground"
            onClick={() => setBillDetailsOpen((o) => !o)}
          >
            <span>
              Notes, charges &amp; discount
              {(store.packagingChargeAed > 0 ||
                store.extraChargeAed > 0 ||
                store.discount ||
                store.kitchenNotes.trim()) &&
                " · set"}
            </span>
            {billDetailsOpen ? (
              <ChevronUp className="size-4" />
            ) : (
              <ChevronDown className="size-4" />
            )}
          </Button>
          {billDetailsOpen && (
            <div className="space-y-1.5 pb-1">
              <Textarea
                placeholder="Kitchen notes (optional)"
                value={store.kitchenNotes}
                onChange={(e) => store.setKitchenNotes(e.target.value)}
                rows={2}
                className="min-h-11 resize-none"
                enterKeyHint="done"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  type="number"
                  min={0}
                  max={500}
                  step="0.01"
                  inputMode="decimal"
                  className="h-11"
                  placeholder="Packaging AED"
                  enterKeyHint="next"
                  value={store.packagingChargeAed || ""}
                  onChange={(e) => store.setPackagingChargeAed(Number(e.target.value) || 0)}
                />
                <Input
                  type="number"
                  min={0}
                  max={500}
                  step="0.01"
                  inputMode="decimal"
                  className="h-11"
                  placeholder="Extra AED"
                  enterKeyHint="done"
                  value={store.extraChargeAed || ""}
                  onChange={(e) => store.setExtraChargeAed(Number(e.target.value) || 0)}
                />
              </div>
              {store.extraChargeAed > 0 && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap gap-1">
                    {EXTRA_LABEL_TAGS.map((tag) => {
                      const active =
                        store.extraChargeLabel.trim().toLowerCase() === tag.toLowerCase();
                      return (
                        <Button
                          key={tag}
                          type="button"
                          size="sm"
                          variant={active ? "default" : "outline"}
                          className={cn(
                            "h-9 px-2.5 text-xs",
                            active && "bg-emerald-700 hover:bg-emerald-800"
                          )}
                          onClick={() => store.setExtraChargeLabel(tag)}
                        >
                          {tag}
                        </Button>
                      );
                    })}
                  </div>
                  <Input
                    className="h-11"
                    placeholder="Or type custom label"
                    enterKeyHint="done"
                    value={store.extraChargeLabel}
                    onChange={(e) => store.setExtraChargeLabel(e.target.value)}
                  />
                </div>
              )}
              <div className="space-y-1.5 rounded-md border border-dashed p-1.5">
                  <div className="flex items-center justify-between text-xs font-medium">
                    <span>Discount</span>
                    {store.discount && (
                      <button
                        type="button"
                        className="text-[11px] text-red-700 underline underline-offset-2"
                        onClick={() => store.setDiscount(null)}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <div className="flex gap-1.5">
                    <div className="flex shrink-0 rounded-md border overflow-hidden" role="group" aria-label="Discount type">
                      {(["PERCENT", "AMOUNT"] as const).map((t) => {
                        const active = (store.discount?.type ?? discountMode) === t;
                        return (
                          <button
                            key={t}
                            type="button"
                            aria-pressed={active}
                            className={cn(
                              "h-11 px-3 text-sm font-medium",
                              active ? "bg-emerald-700 text-white" : "bg-white hover:bg-muted"
                            )}
                            onClick={() => {
                              setDiscountMode(t);
                              if (store.discount) store.setDiscount({ type: t, value: store.discount.value });
                            }}
                          >
                            {t === "PERCENT" ? "%" : "AED"}
                          </button>
                        );
                      })}
                    </div>
                    <Input
                      type="number"
                      min={0}
                      max={(store.discount?.type ?? discountMode) === "PERCENT" ? 100 : undefined}
                      step="0.01"
                      inputMode="decimal"
                      className="h-11"
                      aria-label="Discount value"
                      placeholder={(store.discount?.type ?? discountMode) === "PERCENT" ? "Discount %" : "Discount AED"}
                      enterKeyHint="done"
                      value={store.discount?.value ?? ""}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        const type = store.discount?.type ?? discountMode;
                        store.setDiscount(
                          Number.isFinite(v) && v > 0 ? { type, value: type === "PERCENT" ? Math.min(100, v) : v } : null
                        );
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {DISCOUNT_PRESETS.map((pct) => {
                      const active = store.discount?.type === "PERCENT" && store.discount.value === pct;
                      return (
                        <Button
                          key={pct}
                          type="button"
                          size="sm"
                          variant={active ? "default" : "outline"}
                          className={cn("h-9 px-2.5 text-xs", active && "bg-emerald-700 hover:bg-emerald-800")}
                          onClick={() => {
                            setDiscountMode("PERCENT");
                            store.setDiscount(active ? null : { type: "PERCENT", value: pct });
                          }}
                        >
                          {pct}%
                        </Button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    On items only — packaging and extra charges are not discounted.
                  </p>
                </div>
            </div>
          )}
        </div>
      </div>

      {/* Totals + actions — compact sticky footer */}
      <div className="shrink-0 border-t px-2.5 py-2 space-y-1.5 bg-muted/40">
        <SessionBar
          shift={shift}
          state={shiftState}
          error={shiftError}
          onStart={() => setStartSessionOpen(true)}
        />
        <StartSessionDialog
          open={startSessionOpen}
          onOpenChange={setStartSessionOpen}
          lastClosed={shiftState?.lastClosed}
        />
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>
            Excl. VAT {formatCurrency(totals.subtotalExclTax)} · VAT{" "}
            {formatCurrency(totals.totalTax)}
          </span>
          {(totals.packagingGross > 0 || totals.extraGross > 0) && totals.discountGross <= 0 && (
            <span>
              {totals.packagingGross > 0 && `Pkg ${formatCurrency(totals.packagingGross)}`}
              {totals.packagingGross > 0 && totals.extraGross > 0 && " · "}
              {totals.extraGross > 0 && `${extraLabel} ${formatCurrency(totals.extraGross)}`}
            </span>
          )}
        </div>
        {totals.discountGross > 0 && (
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">
              Items {formatCurrency(totals.itemsGross)}
              {totals.packagingGross > 0 && ` · Pkg ${formatCurrency(totals.packagingGross)}`}
              {totals.extraGross > 0 && ` · ${extraLabel} ${formatCurrency(totals.extraGross)}`}
            </span>
            <span className="font-medium text-emerald-800 tabular-nums">
              {store.discount?.type === "PERCENT" ? `Discount ${store.discount.value}%` : "Discount"} −
              {formatCurrency(totals.discountGross)}
            </span>
          </div>
        )}
        {totals.discountError && (
          <p className="text-[11px] text-destructive" role="alert">
            {totals.discountError}
          </p>
        )}
        {store.splitPayment && (
          <div className="flex items-end gap-3 rounded-md border bg-background p-2">
            <label className="flex-1 min-w-0 text-xs font-medium">
              Paid in cash
              <Input
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                enterKeyHint="done"
                className="mt-1 h-11"
                placeholder="Cash AED"
                value={store.cashPaidAed ?? ""}
                onChange={(e) => store.setCashPaidAed(e.target.value === "" ? null : Number(e.target.value))}
              />
            </label>
            <div className="flex-1 min-w-0 text-xs font-medium">
              Take by card
              <div className="mt-1 flex h-11 items-center text-lg font-semibold tabular-nums">
                {totals.splitError ? "—" : formatCurrency(totals.cardPart)}
              </div>
            </div>
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[11px] text-muted-foreground leading-none">Grand total</div>
            <div className="text-lg font-semibold tabular-nums leading-tight">
              {formatCurrency(totals.grandTotal)}
            </div>
          </div>
          <div className="flex gap-1.5">
            <Button
              variant="outline"
              className="min-h-11 h-11 px-3"
              onClick={() => store.resetCart()}
            >
              Clear
            </Button>
            <Button
              className="min-h-11 h-11 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60"
              disabled={pending || !canCheckout}
              title={checkoutBlockReason || undefined}
              onClick={() => submitBill()}
            >
              {pending ? "Saving…" : store.editingOrderId ? "Save" : "Create Bill"}
            </Button>
          </div>
        </div>
        {!canCheckout && checkoutBlockReason && (
          <p className="text-[11px] text-amber-800 bg-amber-50 rounded-md px-2 py-1" role="status">
            {checkoutBlockReason}
          </p>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex-1 min-h-0 h-full flex flex-col xl:flex-row">
      {/* Catalog — full width until xl so ~13–14" laptops use cart sheet */}
      <section className="flex-1 xl:min-w-0 xl:flex-[1.35] flex flex-col min-h-0 border-r">
        <div className="p-2 border-b space-y-1.5 shrink-0 bg-background z-10">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
              <Input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && query) {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuery("");
                  }
                }}
                placeholder="Search name, Arabic, SKU"
                className="h-11 pl-9 pr-11 [&::-webkit-search-cancel-button]:hidden"
                enterKeyHint="search"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
            {syncProgress.syncing && (
              <span
                className="hidden sm:inline-flex items-center gap-1.5 shrink-0 rounded-md border bg-amber-50 text-amber-900 px-2 py-1.5 text-[11px] font-medium"
                role="status"
              >
                <Loader2 className="size-3.5 animate-spin" />
                Syncing menu
                {syncProgress.categoriesSeen > 0
                  ? ` (${syncProgress.categoriesSeen} cat${syncProgress.categoriesSeen === 1 ? "" : "s"})`
                  : "…"}
              </span>
            )}
          </div>
          <div className="relative">
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 pe-6 scrollbar-hide">
              {!catalogReady && categories.length <= 1 ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-10 w-20 shrink-0 rounded-md bg-muted animate-pulse xl:h-8"
                    aria-hidden
                  />
                ))
              ) : (
                categories.map((c) => (
                  <Button
                    key={c}
                    type="button"
                    variant={category === c ? "default" : "outline"}
                    className="h-10 shrink-0 px-3.5 text-sm xl:h-8 xl:px-2.5 xl:text-xs"
                    onClick={() => setCategory(c)}
                  >
                    {c}
                  </Button>
                ))
              )}
            </div>
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background to-transparent"
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto p-2 pb-[calc(7.25rem+env(safe-area-inset-bottom))] lg:pb-14 xl:pb-2">
          {showGridSkeleton ? (
            <div
              className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5 gap-2 xl:gap-1.5 animate-pulse"
              role="status"
              aria-busy="true"
              aria-label={categoryPending ? `Loading ${category}` : "Loading products"}
            >
              {Array.from({ length: 18 }).map((_, i) => (
                <div
                  key={i}
                  className="min-h-[92px] sm:min-h-[104px] xl:min-h-[58px] rounded-lg xl:rounded-md border border-slate-200 bg-muted/50"
                  aria-hidden
                />
              ))}
            </div>
          ) : (
            <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5 gap-2 xl:gap-1.5">
            {visible.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => addToBill(p)}
                className={cn(
                  "text-left rounded-lg xl:rounded-md border border-slate-200 bg-white px-3 py-3 xl:px-2 xl:py-2 shadow-sm xl:shadow-none",
                  "hover:border-emerald-600 hover:bg-emerald-50/60 active:scale-[0.98] transition-colors",
                  "flex flex-col justify-between gap-2 xl:gap-1 min-h-[92px] sm:min-h-[104px] xl:min-h-[58px]"
                )}
              >
                <div className="min-w-0">
                  <div className="font-semibold xl:font-medium leading-snug line-clamp-2 text-[15px] sm:text-base xl:text-sm">
                    {p.name}
                  </div>
                  {p.nameAlt ? (
                    <div
                      dir="rtl"
                      lang="ar"
                      className="text-xs sm:text-[13px] xl:text-[11px] text-muted-foreground leading-snug line-clamp-1 mt-0.5"
                    >
                      {p.nameAlt}
                    </div>
                  ) : null}
                </div>
                <div className="font-bold xl:font-semibold text-emerald-800 text-[15px] sm:text-base xl:text-sm tabular-nums">
                  {formatCurrency(p.price)}
                  {!p.taxInclusive && p.taxRate > 0 && (
                    <span className="font-normal text-[10px] text-muted-foreground"> +VAT</span>
                  )}
                </div>
              </button>
            ))}
          </div>
          {hasMoreProducts && (
            <div className="flex justify-center pt-3">
              <Button
                type="button"
                variant="outline"
                className="h-11"
                onClick={() => setVisibleLimit((n) => n + GRID_PAGE)}
              >
                Show more ({filtered.length - visibleLimit} left)
              </Button>
            </div>
          )}
          {visible.length === 0 && (
            <p className="text-center text-muted-foreground py-16">No products match</p>
          )}
            </>
          )}
        </div>
      </section>

      {/* Wide screens: side cart. Smaller laptops use bottom sheet for usable height */}
      <aside className="hidden xl:flex xl:w-[min(420px,38%)] xl:min-w-[340px] flex-col min-h-0 bg-white border-l">
        {cartPanel()}
      </aside>

      {/* Cart bar — phones + smaller laptops */}
      <div className="xl:hidden fixed inset-x-0 z-40 border-t bg-white/95 backdrop-blur p-2 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] lg:bottom-0">
        <Button
          className="w-full h-11 text-sm font-semibold bg-emerald-700 hover:bg-emerald-800"
          onClick={() => setCartOpen(true)}
        >
          Bill · {totals.itemCount} items · {formatCurrency(totals.grandTotal)}
        </Button>
      </div>

      <ModifierDialog
        line={modLine}
        target={modTarget}
        options={modLine ? getModifiersForProduct(modTarget) : []}
        fresh={!!modLineKey && modLineKey === freshLineKey}
        onClose={cancelModifierDialog}
        onApply={(key, mods) => {
          store.setLineModifiers(key, mods);
          closeModifierDialog();
        }}
      />

      <Sheet open={cartOpen} onOpenChange={setCartOpen}>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          className="h-[min(88dvh,760px)] p-0 flex flex-col rounded-t-2xl gap-0"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Cart</SheetTitle>
          </SheetHeader>
          {cartPanel({ showClose: true })}
        </SheetContent>
      </Sheet>
      <DrawerQuestionDialog
        question={drawerQuestion}
        onCancel={() => setDrawerQuestion(null)}
        onAnswer={(a) => {
          setDrawerQuestion(null);
          submitBill(a);
        }}
      />
    </div>
  );
}
