"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CartLine, PaymentMethod, PosProduct } from "@/lib/types";
import { calcLineTax, fromFils, sumOrderTaxWithCharges } from "@/lib/tax/vat";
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
  packagingChargeAed: number;
  extraChargeAed: number;
  extraChargeLabel: string;
  editingOrderId: string | null;
  customerError: string | null;

  addProduct: (product: PosProduct) => void;
  setQty: (key: string, qty: number) => void;
  removeLine: (key: string) => void;
  setCustomerName: (v: string) => void;
  setCustomerPhone: (v: string) => void;
  setKitchenNotes: (v: string) => void;
  setPaymentMethod: (v: PaymentMethod) => void;
  setPackagingChargeAed: (v: number) => void;
  setExtraChargeAed: (v: number) => void;
  setExtraChargeLabel: (v: string) => void;
  loadForEdit: (payload: {
    orderId: string;
    customerName?: string | null;
    customerPhone?: string | null;
    kitchenNotes?: string | null;
    paymentMethod: PaymentMethod;
    packagingChargeAed?: number;
    extraChargeAed?: number;
    extraChargeLabel?: string | null;
    lines: CartLine[];
  }) => void;
  resetCart: () => void;
  /** Refresh unit price/tax from catalog for open (non-edit) carts so UI matches server reprice. */
  syncLinesFromCatalog: (getProduct: (id: string) => PosProduct | undefined) => void;
  canCheckout: () => boolean;
  getCheckoutHint: () => string | null;
  getCheckoutBlockReason: () => string | null;
  getTotals: (chargeTaxRate?: number) => {
    subtotalExclTax: number;
    totalTax: number;
    grandTotal: number;
    itemCount: number;
    packagingGross: number;
    packagingTax: number;
    extraGross: number;
    extraTax: number;
  };
  getCreatePayload: () =>
    | { ok: true; payload: unknown }
    | { ok: false; error: string };
};

const newKey = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

const clampCharge = (v: number) => {
  if (!Number.isFinite(v) || v < 0) return 0;
  return Math.min(500, Math.round(v * 100) / 100);
};

export const usePosStore = create<PosState>()(
  persist(
    (set, get) => ({
      lines: [],
      customerName: "",
      customerPhone: "",
      kitchenNotes: "",
      paymentMethod: "CARD",
      packagingChargeAed: 0,
      extraChargeAed: 0,
      extraChargeLabel: "",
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
      setPackagingChargeAed: (v) => set({ packagingChargeAed: clampCharge(v) }),
      setExtraChargeAed: (v) => set({ extraChargeAed: clampCharge(v) }),
      setExtraChargeLabel: (v) => set({ extraChargeLabel: v.slice(0, 60) }),

      loadForEdit: (payload) =>
        set({
          editingOrderId: payload.orderId,
          customerName: payload.customerName || "",
          customerPhone: payload.customerPhone || "",
          kitchenNotes: payload.kitchenNotes || "",
          paymentMethod: payload.paymentMethod,
          packagingChargeAed: clampCharge(payload.packagingChargeAed ?? 0),
          extraChargeAed: clampCharge(payload.extraChargeAed ?? 0),
          extraChargeLabel: payload.extraChargeLabel || "",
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
          packagingChargeAed: 0,
          extraChargeAed: 0,
          extraChargeLabel: "",
          editingOrderId: null,
          customerError: null,
        }),

      syncLinesFromCatalog: (getProduct) => {
        const s = get();
        // Editing uses frozen bill lines until save (server still re-authorizes on edit).
        if (s.editingOrderId || !s.lines.length) return;
        let changed = false;
        const next = s.lines.map((l) => {
          const p = getProduct(l.productId);
          if (!p || !p.isActive) return l;
          if (
            l.unitPrice === p.price &&
            l.taxRate === p.taxRate &&
            l.taxInclusive === p.taxInclusive &&
            l.name === p.name &&
            (l.nameAlt || null) === (p.nameAlt || null)
          ) {
            return l;
          }
          changed = true;
          return {
            ...l,
            unitPrice: p.price,
            taxRate: p.taxRate,
            taxInclusive: p.taxInclusive,
            name: p.name,
            nameAlt: p.nameAlt,
            sku: p.sku,
          };
        });
        if (changed) set({ lines: next });
      },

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

      getTotals: (chargeTaxRate = 5) => {
        const s = get();
        const taxLines = s.lines.map((l) =>
          calcLineTax({
            unitPriceAed: l.unitPrice,
            qty: l.qty,
            taxRate: l.taxRate,
            taxInclusive: l.taxInclusive,
          })
        );
        const totals = sumOrderTaxWithCharges(taxLines, {
          packagingGrossAed: s.packagingChargeAed,
          extraChargeGrossAed: s.extraChargeAed,
          taxRate: chargeTaxRate,
        });
        return {
          subtotalExclTax: fromFils(totals.subtotalExclTaxFils),
          totalTax: fromFils(totals.totalTaxFils),
          grandTotal: fromFils(totals.grandTotalFils),
          itemCount: s.lines.reduce((sum, l) => sum + l.qty, 0),
          packagingGross: fromFils(totals.packaging.grossFils),
          packagingTax: fromFils(totals.packaging.taxFils),
          extraGross: fromFils(totals.extra.grossFils),
          extraTax: fromFils(totals.extra.taxFils),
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
            packagingChargeAed: s.packagingChargeAed,
            extraChargeAed: s.extraChargeAed,
            extraChargeLabel: s.extraChargeLabel || null,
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
        packagingChargeAed: s.packagingChargeAed,
        extraChargeAed: s.extraChargeAed,
        extraChargeLabel: s.extraChargeLabel,
        editingOrderId: s.editingOrderId,
      }),
    }
  )
);
