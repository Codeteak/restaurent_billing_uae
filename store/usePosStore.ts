"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CartLine, PaymentMethod, PosProduct } from "@/lib/types";
import { calcLineTax, fromFils, sumOrderTax } from "@/lib/tax/vat";
import {
  CUSTOMER_HELPER,
  getCheckoutBlockReason,
  validateCustomerCheckout,
} from "@/lib/validation";

type PosState = {
  lines: CartLine[];
  customerName: string;
  customerPhone: string;
  kitchenNotes: string;
  paymentMethod: PaymentMethod;
  editingOrderId: string | null;
  customerError: string | null;

  addProduct: (product: PosProduct) => void;
  setQty: (key: string, qty: number) => void;
  removeLine: (key: string) => void;
  setCustomerName: (v: string) => void;
  setCustomerPhone: (v: string) => void;
  setKitchenNotes: (v: string) => void;
  setPaymentMethod: (v: PaymentMethod) => void;
  loadForEdit: (payload: {
    orderId: string;
    customerName?: string | null;
    customerPhone?: string | null;
    kitchenNotes?: string | null;
    paymentMethod: PaymentMethod;
    lines: CartLine[];
  }) => void;
  resetCart: () => void;
  canCheckout: () => boolean;
  getCheckoutHint: () => string | null;
  getCheckoutBlockReason: () => string | null;
  getTotals: () => {
    subtotalExclTax: number;
    totalTax: number;
    grandTotal: number;
    itemCount: number;
  };
  getCreatePayload: () =>
    | { ok: true; payload: unknown }
    | { ok: false; error: string };
};

const newKey = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

export const usePosStore = create<PosState>()(
  persist(
    (set, get) => ({
      lines: [],
      customerName: "",
      customerPhone: "",
      kitchenNotes: "",
      paymentMethod: "CARD",
      editingOrderId: null,
      customerError: null,

      addProduct: (product) =>
        set((state) => {
          const existing = state.lines.find((l) => l.productId === product.id);
          if (existing) {
            return {
              lines: state.lines.map((l) =>
                l.productId === product.id ? { ...l, qty: l.qty + 1 } : l
              ),
            };
          }
          const line: CartLine = {
            key: newKey(),
            productId: product.id,
            sku: product.sku,
            name: product.name,
            nameAlt: product.nameAlt,
            unitPrice: product.price,
            taxRate: product.taxRate,
            taxInclusive: product.taxInclusive,
            qty: 1,
          };
          return { lines: [...state.lines, line] };
        }),

      setQty: (key, qty) =>
        set((state) => ({
          lines: state.lines
            .map((l) => (l.key === key ? { ...l, qty: Math.max(0, Math.floor(qty)) } : l))
            .filter((l) => l.qty > 0),
        })),

      removeLine: (key) => set((state) => ({ lines: state.lines.filter((l) => l.key !== key) })),

      setCustomerName: (v) => set({ customerName: v, customerError: null }),
      setCustomerPhone: (v) => set({ customerPhone: v, customerError: null }),
      setKitchenNotes: (v) => set({ kitchenNotes: v }),
      setPaymentMethod: (v) => set({ paymentMethod: v }),

      loadForEdit: (payload) =>
        set({
          editingOrderId: payload.orderId,
          customerName: payload.customerName || "",
          customerPhone: payload.customerPhone || "",
          kitchenNotes: payload.kitchenNotes || "",
          paymentMethod: payload.paymentMethod,
          lines: payload.lines,
          customerError: null,
        }),

      resetCart: () =>
        set({
          lines: [],
          customerName: "",
          customerPhone: "",
          kitchenNotes: "",
          paymentMethod: "CARD",
          editingOrderId: null,
          customerError: null,
        }),

      canCheckout: () => get().getCheckoutBlockReason() === null,

      getCheckoutBlockReason: () => {
        const s = get();
        return getCheckoutBlockReason({
          lineCount: s.lines.length,
          name: s.customerName,
          phone: s.customerPhone,
        });
      },

      getCheckoutHint: () => {
        const s = get();
        if (s.lines.length === 0) return null;
        return (
          validateCustomerCheckout({
            name: s.customerName,
            phone: s.customerPhone,
          }).hint ?? null
        );
      },

      getTotals: () => {
        const taxLines = get().lines.map((l) =>
          calcLineTax({
            unitPriceAed: l.unitPrice,
            qty: l.qty,
            taxRate: l.taxRate,
            taxInclusive: l.taxInclusive,
          })
        );
        const totals = sumOrderTax(taxLines);
        return {
          subtotalExclTax: fromFils(totals.subtotalExclTaxFils),
          totalTax: fromFils(totals.totalTaxFils),
          grandTotal: fromFils(totals.grandTotalFils),
          itemCount: get().lines.reduce((s, l) => s + l.qty, 0),
        };
      },

      getCreatePayload: () => {
        const s = get();
        const customer = validateCustomerCheckout({
          name: s.customerName,
          phone: s.customerPhone,
        });
        if (s.lines.length === 0) return { ok: false, error: "Add at least one item" };
        if (!customer.valid) {
          set({ customerError: customer.message || CUSTOMER_HELPER });
          return { ok: false, error: customer.message || CUSTOMER_HELPER };
        }
        return {
          ok: true,
          payload: {
            customerName: customer.name ?? null,
            customerPhone: customer.phone ?? null,
            kitchenNotes: s.kitchenNotes || null,
            paymentMethod: s.paymentMethod,
            items: s.lines.map((l) => ({
              productId: l.productId,
              sku: l.sku,
              name: l.name,
              nameAlt: l.nameAlt,
              unitPrice: l.unitPrice,
              taxRate: l.taxRate,
              taxInclusive: l.taxInclusive,
              qty: l.qty,
            })),
          },
        };
      },
    }),
    {
      name: "uae-pos-cart",
      partialize: (s) => ({
        lines: s.lines,
        customerName: s.customerName,
        customerPhone: s.customerPhone,
        kitchenNotes: s.kitchenNotes,
        paymentMethod: s.paymentMethod,
        editingOrderId: s.editingOrderId,
      }),
    }
  )
);
