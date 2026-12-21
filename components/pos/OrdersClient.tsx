"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { formatModifierList, modifierKey } from "@/lib/modifiers";
import { EDIT_WINDOW_HOURS, isWithinEditWindow } from "@/lib/orders/return-policy";
import { useRouter } from "next/navigation";
import { getCurrentUser } from "@/app/actions/auth";
import { DrawerQuestionDialog } from "@/components/pos/SessionParts";
import type { DrawerAnswer, DrawerQuestion } from "@/lib/shift/ledger";
import { processReturnAction, voidOrderAction } from "@/app/actions/orders";
import { getJson } from "@/lib/api/client";
import type { SessionUser } from "@/lib/types";
import {
  getCachedOrdersList,
  ordersListKey,
  setCachedOrdersList,
} from "@/lib/orders/list-cache";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import { printJobsSequential } from "@/lib/print/service";
import type { OrderDTO, OrderListDTO } from "@/lib/types";
import { usePosStore } from "@/store/usePosStore";
import { formatCurrency } from "@/lib/utils";
import {
  addDubaiDays,
  dubaiYmd,
  formatDubai,
  startOfDubaiMonth,
} from "@/lib/timezone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ListSkeleton } from "@/components/pos/PageSkeleton";
import {
  fetchOrderDetail,
  getCachedOrderDetail,
  invalidateCachedOrderDetail,
  prefetchOrderDetail,
  setCachedOrderDetail,
} from "@/lib/orders/detail-cache";
import { isSplitPayment, paymentLabel, paymentParts } from "@/lib/payments";
import { useOrdersStore } from "@/store/useOrdersStore";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

function summaryToPartialOrder(row: OrderListDTO): OrderDTO {
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    tokenNumber: row.tokenNumber,
    status: row.status,
    paymentMethod: row.paymentMethod,
    cashPaid: row.cashPaid ?? null,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    kitchenNotes: null,
    packagingGross: row.packagingGross,
    packagingBaseExclTax: "0.00",
    packagingTax: "0.00",
    extraChargeGross: row.extraChargeGross,
    extraChargeLabel: row.extraChargeLabel,
    extraChargeBaseExclTax: "0.00",
    extraChargeTax: "0.00",
    discountGross: row.discountGross ?? "0.00",
    subtotalExclTax: "0.00",
    totalTax: row.totalTax,
    grandTotal: row.grandTotal,
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
    items: [],
  };
}

type DatePreset = "today" | "yesterday" | "last7" | "month" | "custom";

const DATE_PRESETS: { id: DatePreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "last7", label: "Last 7" },
  { id: "month", label: "This month" },
  { id: "custom", label: "Custom" },
];

function rangeForPreset(preset: DatePreset): { from: string; to: string } {
  const today = dubaiYmd();
  if (preset === "today") return { from: today, to: today };
  if (preset === "yesterday") {
    const y = dubaiYmd(addDubaiDays(new Date(), -1));
    return { from: y, to: y };
  }
  if (preset === "last7") {
    return { from: dubaiYmd(addDubaiDays(new Date(), -6)), to: today };
  }
  if (preset === "month") {
    return { from: dubaiYmd(startOfDubaiMonth(new Date())), to: today };
  }
  return { from: today, to: today };
}

type OrdersPage = { orders: OrderListDTO[]; nextCursor: string | null };

const PREFETCH_TOP_ROWS = 3;

export function OrdersClient() {
  const router = useRouter();
  const loadForEdit = usePosStore((s) => s.loadForEdit);
  const upsertFromOrder = useOrdersStore((s) => s.upsertFromOrder);
  const removeRecent = useOrdersStore((s) => s.remove);
  const { settings } = useShopSettings();

  // Paint the last-known "today" page synchronously on mount (0ms), refresh behind it
  const [initialList] = useState(() => {
    const today = dubaiYmd();
    return getCachedOrdersList(ordersListKey(today, today, ""));
  });
  const [orders, setOrders] = useState<OrderListDTO[]>(() => initialList?.orders ?? []);
  const [nextCursor, setNextCursor] = useState<string | null>(
    () => initialList?.nextCursor ?? null
  );
  const [preset, setPreset] = useState<DatePreset>("today");
  const [from, setFrom] = useState(() => dubaiYmd());
  const [to, setTo] = useState(() => dubaiYmd());
  const [customFrom, setCustomFrom] = useState(() => dubaiYmd());
  const [customTo, setCustomTo] = useState(() => dubaiYmd());
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [selected, setSelected] = useState<OrderDTO | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [returnOpen, setReturnOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  /** Void of a bill from before this session: is the money given back now? */
  const [drawerQuestion, setDrawerQuestion] = useState<DrawerQuestion | null>(null);
  const [reason, setReason] = useState("");
  const [returnQty, setReturnQty] = useState<Record<string, number>>({});
  /** Split bill, part return: give back from the cash part or the card part first. */
  const [refundFirst, setRefundFirst] = useState<"CASH" | "CARD">("CASH");
  const [pending, start] = useTransition();
  const [loadingMore, setLoadingMore] = useState(false);
  const [listLoading, setListLoading] = useState(() => !initialList);
  const [refreshing, setRefreshing] = useState(false);
  const [user, setUser] = useState<SessionUser | null>(null);
  const canVoid = user?.role === "ADMIN";
  const detailReqSeq = useRef(0);

  useEffect(() => {
    getCurrentUser().then(setUser);
  }, []);

  const reqSeq = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const nextCursorRef = useRef<string | null>(null);
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    nextCursorRef.current = nextCursor;
  }, [nextCursor]);

  // Plain async (not useTransition): background refreshes must not mark Return/Void "pending"
  const load = useCallback(
    async (opts?: { reset?: boolean; cursor?: string | null }) => {
      const seq = ++reqSeq.current;
      const reset = !!opts?.reset;
      const key = ordersListKey(from, to, debouncedQ);
      if (reset) {
        const cached = getCachedOrdersList(key);
        if (cached) {
          setOrders(cached.orders);
          setNextCursor(cached.nextCursor);
          nextCursorRef.current = cached.nextCursor;
          setListLoading(false);
          setRefreshing(true);
        } else {
          const recent = useOrdersStore.getState().recent;
          const today = dubaiYmd();
          const fallback =
            !debouncedQ && from === today && to === today
              ? recent.filter((o) => dubaiYmd(new Date(o.createdAt)) === today)
              : [];
          setOrders(fallback.slice(0, 25));
          setNextCursor(null);
          nextCursorRef.current = null;
          setListLoading(fallback.length === 0);
          setRefreshing(fallback.length > 0);
        }
      } else if (opts?.cursor) {
        setLoadingMore(true);
        loadingMoreRef.current = true;
      }
      try {
        const res = await getJson<OrdersPage>("/api/orders", {
          q: debouncedQ || undefined,
          from,
          to,
          cursor: reset ? null : opts?.cursor,
        });
        if (seq !== reqSeq.current) return;
        if (reset || !opts?.cursor) {
          const merged = setCachedOrdersList(key, {
            from,
            to,
            q: debouncedQ,
            orders: res.orders,
            nextCursor: res.nextCursor,
          });
          setOrders(merged.orders);
          for (const row of merged.orders.slice(0, PREFETCH_TOP_ROWS)) prefetchOrderDetail(row.id);
        } else {
          setOrders((prev) => {
            const seen = new Set(prev.map((o) => o.id));
            return [...prev, ...res.orders.filter((o) => !seen.has(o.id))];
          });
        }
        setNextCursor(res.nextCursor);
        nextCursorRef.current = res.nextCursor;
      } catch {
        if (seq === reqSeq.current) toast.error("Failed to load orders");
      } finally {
        if (seq === reqSeq.current) {
          setListLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
          loadingMoreRef.current = false;
        }
      }
    },
    [debouncedQ, from, to]
  );

  useEffect(() => {
    void load({ reset: true });
  }, [load]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        const hit = entries.some((e) => e.isIntersecting);
        if (!hit) return;
        const cursor = nextCursorRef.current;
        if (!cursor || loadingMoreRef.current) return;
        void load({ cursor });
      },
      { root: null, rootMargin: "200px", threshold: 0 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [load]);

  const applyPreset = (p: DatePreset) => {
    setPreset(p);
    if (p === "custom") return;
    const r = rangeForPreset(p);
    setFrom(r.from);
    setTo(r.to);
  };

  const applyCustom = () => {
    if (!customFrom || !customTo) {
      toast.error("Pick from and to dates");
      return;
    }
    if (customFrom > customTo) {
      toast.error("From date must be on or before To");
      return;
    }
    setPreset("custom");
    setFrom(customFrom);
    setTo(customTo);
  };

  const fetchDetail = useCallback(async (id: string, opts?: { force?: boolean; background?: boolean }) => {
    const seq = ++detailReqSeq.current;
    const cached = !opts?.force ? getCachedOrderDetail(id) : null;
    if (cached && opts?.background) {
      setSelected(cached);
      const qty: Record<string, number> = {};
      cached.items.forEach((i) => {
        qty[i.id] = 0;
      });
      setReturnQty(qty);
      setDetailLoading(false);
      setDetailError(null);
      setOpeningId(null);
    } else if (cached && !opts?.force) {
      setSelected(cached);
      const qty: Record<string, number> = {};
      cached.items.forEach((i) => {
        qty[i.id] = 0;
      });
      setReturnQty(qty);
      setDetailLoading(false);
      setDetailError(null);
      setOpeningId(null);
      // Stale-while-revalidate: refresh in background without loading flash
      void fetchDetail(id, { background: true, force: true });
      return;
    } else if (!opts?.background) {
      setDetailLoading(true);
      setDetailError(null);
      setOpeningId(id);
    }
    try {
      const order = await fetchOrderDetail(id, { fresh: opts?.force });
      if (seq !== detailReqSeq.current) return;
      if (!order) {
        if (!opts?.background) setDetailError("Order not found");
        return;
      }
      setSelected(order);
      const qty: Record<string, number> = {};
      order.items.forEach((i) => {
        qty[i.id] = 0;
      });
      setReturnQty(qty);
      setDetailError(null);
    } catch {
      if (seq === detailReqSeq.current && !opts?.background) {
        setDetailError("Failed to load order details");
      }
    } finally {
      if (seq === detailReqSeq.current) {
        setDetailLoading(false);
        setOpeningId(null);
      }
    }
  }, []);

  const openDetail = (row: OrderListDTO) => {
    const cached = getCachedOrderDetail(row.id);
    setSelected(cached ?? summaryToPartialOrder(row));
    if (cached) {
      const qty: Record<string, number> = {};
      cached.items.forEach((i) => {
        qty[i.id] = 0;
      });
      setReturnQty(qty);
      setDetailLoading(false);
      setDetailError(null);
      setOpeningId(null);
      // Instant paint from cache, then revalidate
      void fetchDetail(row.id, { background: true, force: true });
      return;
    }
    setReturnQty({});
    setDetailError(null);
    setOpeningId(row.id);
    void fetchDetail(row.id);
  };

  const confirmVoid = (drawer?: DrawerAnswer) =>
    start(async () => {
      if (!selected) return;
      let res: Awaited<ReturnType<typeof voidOrderAction>>;
      try {
        res = await voidOrderAction({ orderId: selected.id, reason, drawer });
      } catch {
        toast.error("Connection problem — void not confirmed. Reopen the order to check.");
        return;
      }
      if (!res.ok) {
        if ("drawerQuestion" in res && res.drawerQuestion) {
          setDrawerQuestion(res.drawerQuestion);
          return;
        }
        toast.error(res.error);
        return;
      }
      toast.success("Order voided");
      setVoidOpen(false);
      invalidateCachedOrderDetail(res.order.id);
      removeRecent(res.order.id);
      setSelected(res.order);
      setReason("");
      // Voids are excluded from list — drop row immediately
      setOrders((prev) => prev.filter((o) => o.id !== res.order.id));
    });

  return (
    <div className="p-3 sm:p-4 space-y-4 overflow-y-auto min-h-0 flex-1 pb-4">
      <div className="flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row flex-wrap gap-2 items-stretch sm:items-center justify-between">
          <h1 className="text-lg sm:text-xl font-semibold">Order History</h1>
          <div className="flex gap-2 w-full sm:w-auto">
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search order # / customer"
              className="h-11 flex-1 sm:w-[240px]"
            />
            {q && (
              <Button
                type="button"
                variant="outline"
                className="h-11 shrink-0"
                onClick={() => setQ("")}
              >
                Clear
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {DATE_PRESETS.map((p) => (
            <Button
              key={p.id}
              type="button"
              variant={preset === p.id ? "default" : "outline"}
              className="h-11"
              onClick={() => applyPreset(p.id)}
            >
              {p.label}
            </Button>
          ))}
        </div>

        {preset === "custom" && (
          <div className="flex flex-col sm:flex-row flex-wrap gap-2 items-stretch sm:items-end">
            <div className="flex-1 min-w-[140px]">
              <div className="text-xs mb-1 text-muted-foreground">From (Dubai)</div>
              <Input
                type="date"
                className="h-11"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
              />
            </div>
            <div className="flex-1 min-w-[140px]">
              <div className="text-xs mb-1 text-muted-foreground">To (Dubai)</div>
              <Input
                type="date"
                className="h-11"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
              />
            </div>
            <Button type="button" className="h-11" onClick={applyCustom} disabled={pending}>
              Apply
            </Button>
          </div>
        )}
      </div>

      {listLoading ? (
        <ListSkeleton rows={8} />
      ) : (
        <>
      {/* Mobile cards */}
      <div className="md:hidden space-y-2">
        {orders.map((o) => (
          <button
            key={o.id}
            type="button"
            onClick={() => openDetail(o)}
            onPointerEnter={() => prefetchOrderDetail(o.id)}
            onTouchStart={() => prefetchOrderDetail(o.id)}
            onFocus={() => prefetchOrderDetail(o.id)}
            className="w-full text-left rounded-xl border p-3 hover:bg-emerald-50/40 active:scale-[0.99] transition"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium truncate flex items-center gap-2">
                  {o.orderNumber}
                  {openingId === o.id && (
                    <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" />
                      Opening…
                    </span>
                  )}
                </div>
                <div className="text-xs text-muted-foreground">Token #{o.tokenNumber}</div>
              </div>
              <div className="text-right shrink-0">
                <div className="font-semibold">{formatCurrency(Number(o.grandTotal))}</div>
                <Badge variant="outline" className="mt-1">
                  {o.status}
                </Badge>
              </div>
            </div>
            <div className="mt-2 flex justify-between text-xs text-muted-foreground gap-2">
              <span className="truncate">
                {o.customerName || o.customerPhone || "—"} · {paymentLabel(o)}
              </span>
              <span className="whitespace-nowrap">{formatDubai(new Date(o.createdAt))}</span>
            </div>
          </button>
        ))}
        {!refreshing && orders.length === 0 && (
          <p className="text-center text-muted-foreground py-10 text-sm">No orders in this range</p>
        )}
      </div>

      {/* Desktop table */}
      <div className="hidden md:block rounded-xl border overflow-x-auto">
        <table className="w-full text-sm min-w-[640px]">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="p-3">Order</th>
              <th className="p-3">Customer</th>
              <th className="p-3">Pay</th>
              <th className="p-3">Total</th>
              <th className="p-3">Status</th>
              <th className="p-3">When</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr
                key={o.id}
                tabIndex={0}
                className="border-t hover:bg-emerald-50/40 cursor-pointer focus-visible:outline-none focus-visible:bg-emerald-50/60"
                onClick={() => openDetail(o)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openDetail(o);
                  }
                }}
                onPointerEnter={() => prefetchOrderDetail(o.id)}
                onFocus={() => prefetchOrderDetail(o.id)}
              >
                <td className="p-3 font-medium">
                  <div className="flex items-center gap-2">
                    {o.orderNumber}
                    {openingId === o.id && (
                      <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                        <Loader2 className="size-3.5 animate-spin" />
                        Opening…
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">Token #{o.tokenNumber}</div>
                </td>
                <td className="p-3">
                  {o.customerName || "—"}
                  <div className="text-xs text-muted-foreground">{o.customerPhone}</div>
                </td>
                <td className="p-3">{paymentLabel(o)}</td>
                <td className="p-3">{formatCurrency(Number(o.grandTotal))}</td>
                <td className="p-3">
                  <Badge variant="outline">{o.status}</Badge>
                </td>
                <td className="p-3 whitespace-nowrap">{formatDubai(new Date(o.createdAt))}</td>
              </tr>
            ))}
            {!refreshing && orders.length === 0 && (
              <tr>
                <td colSpan={6} className="p-8 text-center text-muted-foreground">
                  No orders in this range
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div ref={sentinelRef} className="h-8 flex items-center justify-center text-xs text-muted-foreground">
        {loadingMore || (refreshing && orders.length > 0)
          ? "Loading…"
          : nextCursor
            ? "Scroll for more"
            : orders.length
              ? "End of list"
              : null}
      </div>
        </>
      )}

      <Dialog
        open={!!selected}
        onOpenChange={(o) => {
          if (!o) {
            detailReqSeq.current += 1;
            setSelected(null);
            setDetailLoading(false);
            setDetailError(null);
            setOpeningId(null);
          }
        }}
      >
        <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto overscroll-contain">
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {selected.orderNumber} · Token #{selected.tokenNumber}
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span>Status</span>
                  <Badge>{selected.status}</Badge>
                </div>
                <div className="flex justify-between">
                  <span>Payment</span>
                  <span>{paymentLabel(selected)}</span>
                </div>
                {isSplitPayment(selected) && (
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>Paid in cash / by card</span>
                    <span>
                      {formatCurrency(paymentParts(selected).cashFils / 100)} /{" "}
                      {formatCurrency(paymentParts(selected).cardFils / 100)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Customer</span>
                  <span>{selected.customerName || selected.customerPhone || "—"}</span>
                </div>
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>When</span>
                  <span>{formatDubai(new Date(selected.createdAt))}</span>
                </div>

                {detailError ? (
                  <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 space-y-2">
                    <p className="text-sm text-destructive">{detailError}</p>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10"
                      onClick={() => void fetchDetail(selected.id, { force: true })}
                    >
                      Retry
                    </Button>
                  </div>
                ) : detailLoading && selected.items.length === 0 ? (
                  <div className="space-y-3 animate-pulse" role="status" aria-busy="true" aria-label="Loading order details">
                    <div className="border rounded-md divide-y overflow-hidden">
                      {Array.from({ length: 4 }).map((_, i) => (
                        <div key={i} className="h-11 bg-muted/50" aria-hidden />
                      ))}
                    </div>
                    <div className="h-4 w-2/3 rounded bg-muted/60" aria-hidden />
                    <div className="h-4 w-1/2 rounded bg-muted/60" aria-hidden />
                    <div className="h-5 w-1/3 rounded bg-muted/70" aria-hidden />
                  </div>
                ) : (
                  <>
                    <div className="border rounded-md divide-y">
                      {selected.items.map((i) => (
                        <div key={i.id} className="p-2 flex justify-between gap-2">
                          <div>
                            <div>
                              {i.qty}× {i.name}
                              {(i.returnedQty || 0) > 0 && (
                                <span className="ml-1 text-xs font-medium text-amber-700">
                                  ({i.returnedQty} returned)
                                </span>
                              )}
                            </div>
                            {i.nameAlt && (
                              <div className="text-xs text-muted-foreground" dir="rtl">
                                {i.nameAlt}
                              </div>
                            )}
                            {i.modifiers?.length ? (
                              <div className="text-xs text-emerald-800">
                                {formatModifierList(i.modifiers)}
                              </div>
                            ) : null}
                          </div>
                          {/* Normal price; the bill discount is one line below */}
                          <div>{formatCurrency(Number(i.lineTotal) + Number(i.discount || 0))}</div>
                        </div>
                      ))}
                      {!detailLoading && selected.items.length === 0 && (
                        <div className="p-3 text-muted-foreground text-center">No line items</div>
                      )}
                    </div>
                    {Number(selected.discountGross || 0) > 0 && (
                      <div className="flex justify-between text-emerald-800">
                        <span>
                          {selected.discountType === "PERCENT"
                            ? `Discount ${Number(selected.discountValue)}%`
                            : "Discount"}{" "}
                          <span className="text-xs text-muted-foreground">(on items)</span>
                        </span>
                        <span>−{formatCurrency(Number(selected.discountGross))}</span>
                      </div>
                    )}
                    {Number(selected.packagingGross) > 0 && (
                      <div className="flex justify-between">
                        <span>Packaging</span>
                        <span>{formatCurrency(Number(selected.packagingGross))}</span>
                      </div>
                    )}
                    {Number(selected.extraChargeGross) > 0 && (
                      <div className="flex justify-between">
                        <span>{selected.extraChargeLabel || "Extra charge"}</span>
                        <span>{formatCurrency(Number(selected.extraChargeGross))}</span>
                      </div>
                    )}
                    {!detailLoading && (
                      <>
                        <div className="flex justify-between">
                          <span>Subtotal excl. VAT</span>
                          <span>{formatCurrency(Number(selected.subtotalExclTax))}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>VAT</span>
                          <span>{formatCurrency(Number(selected.totalTax))}</span>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between font-semibold">
                      <span>Grand Total</span>
                      <span>{formatCurrency(Number(selected.grandTotal))}</span>
                    </div>
                  </>
                )}
              </div>
              <DialogFooter className="flex-col sm:flex-col gap-2">
                <Button
                  className="h-11 w-full"
                  variant="secondary"
                  disabled={!settings || detailLoading || !!detailError || selected.items.length === 0}
                  onClick={() =>
                    settings &&
                    printJobsSequential([{ kind: "CUSTOMER", order: selected, settings }])
                  }
                >
                  Print Customer Copy
                </Button>
                <Button
                  className="h-11 w-full"
                  variant="outline"
                  disabled={
                    detailLoading ||
                    !!detailError ||
                    selected.items.length === 0 ||
                    selected.status === "VOID" ||
                    selected.status === "RETURNED" ||
                    selected.status === "PARTIALLY_RETURNED" ||
                    !isWithinEditWindow(selected.createdAt)
                  }
                  title={
                    isWithinEditWindow(selected.createdAt)
                      ? undefined
                      : `Older than ${EDIT_WINDOW_HOURS} hours — use Process Return`
                  }
                  onClick={() => {
                    loadForEdit({
                      orderId: selected.id,
                      customerName: selected.customerName,
                      customerPhone: selected.customerPhone,
                      kitchenNotes: selected.kitchenNotes,
                      paymentMethod: selected.paymentMethod,
                      cashPaid: selected.cashPaid == null ? null : Number(selected.cashPaid),
                      packagingChargeAed: Number(selected.packagingGross) || 0,
                      extraChargeAed: Number(selected.extraChargeGross) || 0,
                      extraChargeLabel: selected.extraChargeLabel,
                      discount: selected.discountType
                        ? { type: selected.discountType, value: Number(selected.discountValue) || 0 }
                        : null,
                      lines: selected.items.map((i) => ({
                        key: i.id,
                        productId: i.productId || i.sku,
                        sku: i.sku,
                        name: i.name,
                        nameAlt: i.nameAlt,
                        unitPrice: Number(i.unitPrice),
                        taxRate: Number(i.taxRate),
                        taxInclusive: i.taxInclusive,
                        qty: i.qty,
                        modifiers: i.modifiers ?? [],
                        savedModifiers: modifierKey(i.modifiers),
                      })),
                    });
                    setSelected(null);
                    router.push("/pos");
                  }}
                >
                  {isWithinEditWindow(selected.createdAt) ? "Edit Order" : `Edit Order (${EDIT_WINDOW_HOURS}h passed)`}
                </Button>
                <Button
                  className="h-11 w-full"
                  variant="outline"
                  disabled={
                    detailLoading ||
                    !!detailError ||
                    selected.items.length === 0 ||
                    selected.status === "VOID" ||
                    selected.status === "RETURNED"
                  }
                  onClick={() => setReturnOpen(true)}
                >
                  Process Return
                </Button>
                {canVoid && (
                  <Button
                    className="h-11 w-full"
                    variant="destructive"
                    disabled={
                      detailLoading ||
                      !!detailError ||
                      selected.status === "VOID" ||
                      selected.status === "RETURNED" ||
                      selected.status === "PARTIALLY_RETURNED"
                    }
                    onClick={() => setVoidOpen(true)}
                  >
                    Void Order
                  </Button>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={returnOpen}
        onOpenChange={(open) => {
          setReturnOpen(open);
          if (open && selected) {
            // Reset qty map so each line starts at 0 (including remainingQty === 1)
            const next: Record<string, number> = {};
            for (const i of selected.items) next[i.id] = 0;
            setReturnQty(next);
            setReason("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Process Return</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                className="h-9"
                disabled={
                  !selected?.items.some((i) => {
                    const rem =
                      i.remainingQty ?? Math.max(0, i.qty - (i.returnedQty || 0));
                    return rem > 0;
                  })
                }
                onClick={() => {
                  if (!selected) return;
                  const next: Record<string, number> = {};
                  for (const i of selected.items) {
                    const rem =
                      i.remainingQty ?? Math.max(0, i.qty - (i.returnedQty || 0));
                    next[i.id] = rem;
                  }
                  setReturnQty(next);
                }}
              >
                Return Full Order
              </Button>
            </div>
            {selected?.items.map((i) => {
              const remaining =
                i.remainingQty ?? Math.max(0, i.qty - (i.returnedQty || 0));
              const qty = returnQty[i.id] ?? 0;
              return (
                <div key={i.id} className="flex items-center justify-between gap-2">
                  <div className="text-sm flex-1 min-w-0">
                    {i.name}
                    {i.modifiers?.length ? (
                      <span className="text-emerald-800"> {formatModifierList(i.modifiers)}</span>
                    ) : null}{" "}
                    <span className="text-muted-foreground">
                      (remaining {remaining}
                      {(i.returnedQty || 0) > 0 ? `, returned ${i.returnedQty}` : ""})
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 w-11 p-0"
                      disabled={remaining <= 0 || qty <= 0 || pending}
                      aria-label={`Decrease return qty for ${i.name}`}
                      onClick={() =>
                        setReturnQty((prev) => ({
                          ...prev,
                          [i.id]: Math.max(0, (prev[i.id] ?? 0) - 1),
                        }))
                      }
                    >
                      −
                    </Button>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={remaining}
                      className="h-11 w-16 text-center"
                      disabled={remaining <= 0}
                      value={qty}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === "") {
                          setReturnQty((prev) => ({ ...prev, [i.id]: 0 }));
                          return;
                        }
                        const n = Math.floor(Number(raw));
                        if (!Number.isFinite(n)) return;
                        setReturnQty((prev) => ({
                          ...prev,
                          [i.id]: Math.min(remaining, Math.max(0, n)),
                        }));
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 w-11 p-0"
                      disabled={remaining <= 0 || qty >= remaining || pending}
                      aria-label={`Increase return qty for ${i.name}`}
                      onClick={() =>
                        setReturnQty((prev) => ({
                          ...prev,
                          [i.id]: Math.min(remaining, (prev[i.id] ?? 0) + 1),
                        }))
                      }
                    >
                      +
                    </Button>
                  </div>
                </div>
              );
            })}
            {selected && isSplitPayment(selected) && (
              <div className="space-y-2">
                <div className="text-sm font-medium">This bill was paid in cash and card. Give money back in</div>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Give money back in">
                  {(["CASH", "CARD"] as const).map((m) => (
                    <Button
                      key={m}
                      type="button"
                      variant={refundFirst === m ? "default" : "outline"}
                      aria-pressed={refundFirst === m}
                      className="h-11"
                      onClick={() => setRefundFirst(m)}
                    >
                      {m === "CASH" ? "Cash first" : "Card first"}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  If that part is not enough, the rest is given back the other way. Returning the whole
                  bill gives back both parts.
                </p>
              </div>
            )}
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="return-reason">
                Return Reason (Optional)
              </label>
              <div className="flex flex-wrap gap-2">
                {["Wrong item", "Customer cancelled", "Quality issue"].map((chip) => (
                  <Button
                    key={chip}
                    type="button"
                    variant="secondary"
                    className="h-8 text-xs"
                    onClick={() => setReason(chip)}
                  >
                    {chip}
                  </Button>
                ))}
              </div>
              <Textarea
                id="return-reason"
                placeholder="Optional notes…"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Full return of all remaining items also refunds packaging and extra charges.
              Partial returns keep fees on the original bill. No receipt prints until you
              choose Print Return Receipt.
            </p>
            {Number(selected?.discountGross || 0) > 0 && (
              <p className="text-xs text-emerald-800">
                This bill had a discount — each item refunds what the customer actually paid
                for it (price minus its share of the discount).
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              className="h-11"
              disabled={
                pending ||
                !Object.values(returnQty).some((q) => q > 0)
              }
              onClick={() => {
                if (!selected) return;
                const items = Object.entries(returnQty)
                  .filter(([, qty]) => qty > 0)
                  .map(([orderItemId, qty]) => ({ orderItemId, qty }));
                if (!items.length) {
                  toast.error("Select at least one item qty");
                  return;
                }
                start(async () => {
                  let res: Awaited<ReturnType<typeof processReturnAction>>;
                  try {
                    res = await processReturnAction({
                      orderId: selected.id,
                      returnReason: reason.trim() || "",
                      items,
                      refundFirst,
                    });
                  } catch {
                    toast.error("Connection problem — return not confirmed. Reopen the order to check before retrying.");
                    return;
                  }
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  const { refundCash, refundCard } = res.returnTotals;
                  toast.success("Return processed", {
                    ...(refundCash != null
                      ? {
                          description: `Give back: ${[
                            Number(refundCash) > 0 && `cash ${formatCurrency(Number(refundCash))}`,
                            Number(refundCard) > 0 && `card ${formatCurrency(Number(refundCard))}`,
                          ]
                            .filter(Boolean)
                            .join(" and ")}`,
                          duration: 12_000,
                        }
                      : {}),
                    action: settings
                      ? {
                          label: "Print Return Receipt",
                          onClick: () =>
                            printJobsSequential([
                              {
                                kind: "RETURN",
                                order: res.order,
                                settings,
                                returnTotals: {
                                  ...res.returnTotals,
                                  reason: reason.trim() || "No reason provided",
                                  returnId: res.returnId,
                                  returnedAt: res.order.updatedAt,
                                  lines: res.returnTotals.lines,
                                },
                              },
                            ]),
                        }
                      : undefined,
                  });
                  setReturnOpen(false);
                  setCachedOrderDetail(res.order);
                  upsertFromOrder(res.order);
                  setSelected(res.order);
                  setReason("");
                  setReturnQty({});
                  // Optimistic list row — avoid full list refetch roundtrip
                  setOrders((prev) =>
                    prev.map((o) =>
                      o.id === res.order.id
                        ? {
                            ...o,
                            status: res.order.status,
                            totalTax: res.order.totalTax,
                            grandTotal: res.order.grandTotal,
                            packagingGross: res.order.packagingGross,
                            extraChargeGross: res.order.extraChargeGross,
                            extraChargeLabel: res.order.extraChargeLabel,
                          }
                        : o
                    )
                  );
                });
              }}
            >
              Confirm Return
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DrawerQuestionDialog
        question={drawerQuestion}
        onCancel={() => setDrawerQuestion(null)}
        onAnswer={(a) => {
          setDrawerQuestion(null);
          confirmVoid(a);
        }}
      />

      <Dialog open={voidOpen} onOpenChange={setVoidOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Void Order</DialogTitle>
          </DialogHeader>
          <Textarea
            placeholder="Void reason (required)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <DialogFooter>
            <Button
              variant="destructive"
              className="h-11"
              disabled={pending || reason.trim().length < 3 || !selected}
              onClick={() => confirmVoid()}
            >
              Confirm Void
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
