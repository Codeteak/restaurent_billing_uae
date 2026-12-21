"use client";

import { create } from "zustand";
import { noteLocalOrderRemoved, noteLocalOrderRow } from "@/lib/orders/list-cache";
import type { OrderDTO, OrderListDTO } from "@/lib/types";

export function toListRow(order: OrderDTO): OrderListDTO {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    tokenNumber: order.tokenNumber,
    status: order.status,
    paymentMethod: order.paymentMethod,
    cashPaid: order.cashPaid ?? null,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    packagingGross: order.packagingGross,
    extraChargeGross: order.extraChargeGross,
    extraChargeLabel: order.extraChargeLabel,
    totalTax: order.totalTax,
    grandTotal: order.grandTotal,
    createdAt: order.createdAt,
  };
}

type OrdersStore = {
  recent: OrderListDTO[];
  upsertFromOrder: (order: OrderDTO) => void;
  upsertListRow: (row: OrderListDTO) => void;
  remove: (id: string) => void;
  seedIfEmpty: (rows: OrderListDTO[]) => void;
  takeRecentForToday: (todayYmd: string) => OrderListDTO[];
};

export const useOrdersStore = create<OrdersStore>((set, get) => ({
  recent: [],

  upsertFromOrder: (order) => {
    const row = toListRow(order);
    // Every mutation site funnels through here, so /orders never waits on a refetch
    if (order.status === "VOID") noteLocalOrderRemoved(row.id);
    else noteLocalOrderRow(row);
    set((s) => {
      const rest = s.recent.filter((o) => o.id !== row.id);
      return { recent: [row, ...rest].slice(0, 100) };
    });
  },

  upsertListRow: (row) => {
    noteLocalOrderRow(row);
    set((s) => {
      const rest = s.recent.filter((o) => o.id !== row.id);
      return { recent: [row, ...rest].slice(0, 100) };
    });
  },

  remove: (id) => {
    noteLocalOrderRemoved(id);
    set((s) => ({ recent: s.recent.filter((o) => o.id !== id) }));
  },

  seedIfEmpty: (rows) => {
    if (get().recent.length) return;
    set({ recent: rows.slice(0, 100) });
  },

  takeRecentForToday: (todayYmd) =>
    get().recent.filter((o) => o.createdAt.slice(0, 10) === todayYmd || o.orderNumber.startsWith(todayYmd.replace(/-/g, ""))),
}));
