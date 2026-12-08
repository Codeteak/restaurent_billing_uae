"use client";

import Dexie, { type Table } from "dexie";
import type { OrderDTO, PosProduct } from "@/lib/types";

export type SyncMeta = { id: string; catalogLastSync: string | null };
export type OutboxItem = {
  id?: number;
  type: "CREATE_ORDER" | "EDIT_ORDER";
  payload: unknown;
  createdAt: string;
};

export class PosDB extends Dexie {
  products!: Table<PosProduct, string>;
  syncMeta!: Table<SyncMeta, string>;
  orderOutbox!: Table<OutboxItem, number>;
  ordersCache!: Table<OrderDTO, string>;

  constructor() {
    super("UaePosDB");
    this.version(1).stores({
      products: "id, sku, category, name, updatedAt, isActive",
      syncMeta: "id",
      orderOutbox: "++id, type, createdAt",
      ordersCache: "id, orderNumber, createdAt, status",
    });
  }
}

export const posDb = typeof window !== "undefined" ? new PosDB() : (null as unknown as PosDB);
