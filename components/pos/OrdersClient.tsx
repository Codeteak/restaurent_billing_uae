"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  getOrderAction,
  listOrdersAction,
  processReturnAction,
  voidOrderAction,
} from "@/app/actions/orders";
import { getShopSettingsAction } from "@/app/actions/settings";
import { printJobsSequential } from "@/lib/print/service";
import type { OrderDTO, ShopSettingsDTO } from "@/lib/types";
import { usePosStore } from "@/store/usePosStore";
import { formatCurrency } from "@/lib/utils";
import { formatDubai } from "@/lib/timezone";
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
import { toast } from "sonner";

export function OrdersClient() {
  const router = useRouter();
  const loadForEdit = usePosStore((s) => s.loadForEdit);
  const [orders, setOrders] = useState<OrderDTO[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<OrderDTO | null>(null);
  const [settings, setSettings] = useState<ShopSettingsDTO | null>(null);
  const [returnOpen, setReturnOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [returnQty, setReturnQty] = useState<Record<string, number>>({});
  const [pending, start] = useTransition();

  const load = (opts?: { reset?: boolean; cursor?: string | null }) => {
    start(async () => {
      const res = await listOrdersAction({
        q: q || undefined,
        cursor: opts?.reset ? null : opts?.cursor,
      });
      setOrders((prev) => (opts?.reset || !opts?.cursor ? res.orders : [...prev, ...res.orders]));
      setNextCursor(res.nextCursor);
      setCursor(res.nextCursor);
    });
  };

  useEffect(() => {
    load({ reset: true });
    getShopSettingsAction().then(setSettings).catch(() => null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openDetail = (id: string) => {
    start(async () => {
      const order = await getOrderAction(id);
      if (order) {
        setSelected(order);
        const qty: Record<string, number> = {};
        order.items.forEach((i) => {
          qty[i.id] = 0;
        });
        setReturnQty(qty);
      }
    });
  };

  return (
    <div className="p-3 sm:p-4 space-y-4 overflow-y-auto min-h-0 flex-1">
      <div className="flex flex-col sm:flex-row flex-wrap gap-2 items-stretch sm:items-center justify-between">
        <h1 className="text-lg sm:text-xl font-semibold">Order History</h1>
        <div className="flex gap-2 w-full sm:w-auto">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search order # / customer"
            className="h-11 flex-1 sm:w-[240px]"
          />
          <Button className="h-11 shrink-0" onClick={() => load({ reset: true })}>
            Search
          </Button>
        </div>
      </div>

      <div className="rounded-xl border overflow-x-auto">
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
                className="border-t hover:bg-emerald-50/40 cursor-pointer"
                onClick={() => openDetail(o.id)}
              >
                <td className="p-3 font-medium">
                  {o.orderNumber}
                  <div className="text-xs text-muted-foreground">Token #{o.tokenNumber}</div>
                </td>
                <td className="p-3">
                  {o.customerName || "—"}
                  <div className="text-xs text-muted-foreground">{o.customerPhone}</div>
                </td>
                <td className="p-3">{o.paymentMethod}</td>
                <td className="p-3">{formatCurrency(Number(o.grandTotal))}</td>
                <td className="p-3">
                  <Badge variant="outline">{o.status}</Badge>
                </td>
                <td className="p-3 whitespace-nowrap">{formatDubai(new Date(o.createdAt))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {nextCursor && (
        <Button variant="outline" className="h-11" disabled={pending} onClick={() => load({ cursor })}>
          Load more
        </Button>
      )}

      <Dialog open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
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
                  <span>{selected.paymentMethod}</span>
                </div>
                <div className="flex justify-between">
                  <span>Customer</span>
                  <span>{selected.customerName || selected.customerPhone || "—"}</span>
                </div>
                <div className="border rounded-md divide-y">
                  {selected.items.map((i) => (
                    <div key={i.id} className="p-2 flex justify-between gap-2">
                      <div>
                        <div>
                          {i.qty}× {i.name}
                        </div>
                        {i.nameAlt && (
                          <div className="text-xs text-muted-foreground" dir="rtl">
                            {i.nameAlt}
                          </div>
                        )}
                      </div>
                      <div>{formatCurrency(Number(i.lineTotal))}</div>
                    </div>
                  ))}
                </div>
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
                <div className="flex justify-between">
                  <span>Subtotal excl. VAT</span>
                  <span>{formatCurrency(Number(selected.subtotalExclTax))}</span>
                </div>
                <div className="flex justify-between">
                  <span>VAT</span>
                  <span>{formatCurrency(Number(selected.totalTax))}</span>
                </div>
                <div className="flex justify-between font-semibold">
                  <span>Grand Total</span>
                  <span>{formatCurrency(Number(selected.grandTotal))}</span>
                </div>
              </div>
              <DialogFooter className="flex-col sm:flex-col gap-2">
                <Button
                  className="h-11 w-full"
                  variant="secondary"
                  disabled={!settings}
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
                    selected.status === "VOID" ||
                    selected.status === "RETURNED" ||
                    selected.status === "PARTIALLY_RETURNED"
                  }
                  onClick={() => {
                    loadForEdit({
                      orderId: selected.id,
                      customerName: selected.customerName,
                      customerPhone: selected.customerPhone,
                      kitchenNotes: selected.kitchenNotes,
                      paymentMethod: selected.paymentMethod,
                      packagingChargeAed: Number(selected.packagingGross) || 0,
                      extraChargeAed: Number(selected.extraChargeGross) || 0,
                      extraChargeLabel: selected.extraChargeLabel,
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
                      })),
                    });
                    setSelected(null);
                    router.push("/pos");
                  }}
                >
                  Edit Order
                </Button>
                <Button
                  className="h-11 w-full"
                  variant="outline"
                  disabled={
                    selected.status === "VOID" || selected.status === "RETURNED"
                  }
                  onClick={() => setReturnOpen(true)}
                >
                  Process Return
                </Button>
                <Button
                  className="h-11 w-full"
                  variant="destructive"
                  disabled={selected.status === "VOID"}
                  onClick={() => setVoidOpen(true)}
                >
                  Void Order
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={returnOpen} onOpenChange={setReturnOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Process Return</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {selected?.items.map((i) => {
              const remaining = i.remainingQty ?? Math.max(0, i.qty - (i.returnedQty || 0));
              return (
                <div key={i.id} className="flex items-center justify-between gap-2">
                  <div className="text-sm flex-1">
                    {i.name}{" "}
                    <span className="text-muted-foreground">
                      (remaining {remaining}
                      {(i.returnedQty || 0) > 0 ? `, returned ${i.returnedQty}` : ""})
                    </span>
                  </div>
                  <Input
                    type="number"
                    min={0}
                    max={remaining}
                    className="h-11 w-24"
                    disabled={remaining <= 0}
                    value={returnQty[i.id] ?? 0}
                    onChange={(e) =>
                      setReturnQty((prev) => ({
                        ...prev,
                        [i.id]: Math.min(remaining, Math.max(0, Number(e.target.value) || 0)),
                      }))
                    }
                  />
                </div>
              );
            })}
            <Textarea
              placeholder="Return reason (required)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Full return of all remaining items also refunds packaging and extra charges.
              Partial returns keep fees on the original bill.
            </p>
          </div>
          <DialogFooter>
            <Button
              className="h-11"
              disabled={pending || reason.trim().length < 3}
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
                  const res = await processReturnAction({
                    orderId: selected.id,
                    returnReason: reason,
                    items,
                  });
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  toast.success("Return processed", {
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
                                  reason,
                                },
                              },
                            ]),
                        }
                      : undefined,
                  });
                  setReturnOpen(false);
                  setSelected(res.order);
                  setReason("");
                  load({ reset: true });
                });
              }}
            >
              Confirm Return
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
              onClick={() =>
                start(async () => {
                  if (!selected) return;
                  const res = await voidOrderAction({ orderId: selected.id, reason });
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  toast.success("Order voided");
                  setVoidOpen(false);
                  setSelected(res.order);
                  setReason("");
                  load({ reset: true });
                })
              }
            >
              Confirm Void
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
