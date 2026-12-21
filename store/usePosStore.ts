"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CartLine, LineModifier, PaymentMethod, PosProduct } from "@/lib/types";
import { modifierKey, modifiersUnitFils, unitPriceWithModifiers } from "@/lib/modifiers";
import { splitPaymentError } from "@/lib/payments";
import { toFils } from "@/lib/tax/vat";
import {
  applyBillDiscount,
  calcLineTax,
  fromFils,
  normalizeBillDiscount,
  sumOrderTaxWithCharges,
  type BillDiscount,
} from "@/lib/tax/vat";
import {
  CUSTOMER_HELPER,
  getCheckoutBlockReason,
  validateCustomerCheckout,
} from "@/lib/validation";

export const CHOOSE_PAYMENT = "Choose how the customer paid: CARD, CASH or CASH + CARD";

type PosState = {
  lines: CartLine[];
  customerName: string;
  customerPhone: string;
  kitchenNotes: string;
  /** null = not chosen yet: every new bill starts like this and cannot be saved until staff choose. */
  paymentMethod: PaymentMethod | null;
  /** Paid part in cash, part by card; cashPaidAed = the cash part typed so far. */
  splitPayment: boolean;
  cashPaidAed: number | null;
  packagingChargeAed: number;
  extraChargeAed: number;
  extraChargeLabel: string;
  /** Bill discount — admin or cashier can set it. */
  discount: BillDiscount | null;
  editingOrderId: string | null;
  customerError: string | null;
  /**
   * Id of the current checkout attempt. Kept while the cart is unchanged so a retry
   * after a lost response returns the saved bill; any cart change starts a new one.
   */
  checkoutKey: string | null;

  /** Adds one, with its default add-ons if any; the same item + add-ons goes up in quantity. */
  addProduct: (product: PosProduct, modifiers?: LineModifier[]) => void;
  /** Always a new line (for items that need a choice first); returns its key. */
  addProductLine: (product: PosProduct) => string;
  setQty: (key: string, qty: number) => void;
  removeLine: (key: string) => void;
  /** Replace a line's add-ons (merges into an identical line if one exists). */
  setLineModifiers: (key: string, modifiers: LineModifier[]) => void;
  setCustomerName: (v: string) => void;
  setCustomerPhone: (v: string) => void;
  setKitchenNotes: (v: string) => void;
  /** One payment type for the whole bill (turns a split off). */
  setPaymentMethod: (v: PaymentMethod) => void;
  setSplitPayment: () => void;
  setCashPaidAed: (v: number | null) => void;
  setPackagingChargeAed: (v: number) => void;
  setExtraChargeAed: (v: number) => void;
  setExtraChargeLabel: (v: string) => void;
  setDiscount: (d: BillDiscount | null) => void;
  loadForEdit: (payload: {
    orderId: string;
    customerName?: string | null;
    customerPhone?: string | null;
    kitchenNotes?: string | null;
    paymentMethod: PaymentMethod;
    cashPaid?: number | null;
    packagingChargeAed?: number;
    extraChargeAed?: number;
    extraChargeLabel?: string | null;
    discount?: BillDiscount | null;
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
    /** Items before the discount, and the discount taken off them (VAT-incl.). */
    itemsGross: number;
    discountGross: number;
    discountTax: number;
    /** Set when an AED discount is more than the items total (server refuses it). */
    discountError: string | null;
    /** Split payment: card part = total − cash part; error until the cash part is right. */
    cardPart: number;
    splitError: string | null;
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
      paymentMethod: null,
      splitPayment: false,
      cashPaidAed: null,
      packagingChargeAed: 0,
      extraChargeAed: 0,
      extraChargeLabel: "",
      discount: null,
      editingOrderId: null,
      customerError: null,
      checkoutKey: null,

      addProduct: (product, modifiers = []) =>
        set((state) => {
          // Lines with other add-ons stay separate
          const sig = modifierKey(modifiers);
          const existing = state.lines.find(
            (l) => l.productId === product.id && modifierKey(l.modifiers) === sig
          );
          if (existing) {
            return {
              checkoutKey: null,
              lines: state.lines.map((l) =>
                l.key === existing.key ? { ...l, qty: l.qty + 1 } : l
              ),
            };
          }
          const line: CartLine = {
            key: newKey(),
            productId: product.id,
            sku: product.sku,
            name: product.name,
            nameAlt: product.nameAlt,
            unitPrice: unitPriceWithModifiers(product.price, modifiers),
            taxRate: product.taxRate,
            taxInclusive: product.taxInclusive,
            qty: 1,
            modifiers,
          };
          return { checkoutKey: null, lines: [...state.lines, line] };
        }),

      addProductLine: (product) => {
        const key = newKey();
        const line: CartLine = {
          key,
          productId: product.id,
          sku: product.sku,
          name: product.name,
          nameAlt: product.nameAlt,
          unitPrice: product.price,
          taxRate: product.taxRate,
          taxInclusive: product.taxInclusive,
          qty: 1,
          modifiers: [],
        };
        set((state) => ({ checkoutKey: null, lines: [...state.lines, line] }));
        return key;
      },

      setLineModifiers: (key, modifiers) =>
        set((state) => {
          const line = state.lines.find((l) => l.key === key);
          if (!line) return {};
          const clean = modifiers.filter((m) => m.qty > 0);
          // unitPrice carries the old add-ons — strip them to get the item price back
          const baseAed = (toFils(line.unitPrice) - modifiersUnitFils(line.modifiers)) / 100;
          const updated: CartLine = {
            ...line,
            modifiers: clean,
            unitPrice: unitPriceWithModifiers(baseAed, clean),
          };
          const sig = modifierKey(clean);
          const twin = state.lines.find(
            (l) => l.key !== key && l.productId === line.productId && modifierKey(l.modifiers) === sig
          );
          if (twin) {
            return {
              checkoutKey: null,
              lines: state.lines
                .filter((l) => l.key !== key)
                .map((l) => (l.key === twin.key ? { ...l, qty: l.qty + line.qty } : l)),
            };
          }
          return {
            checkoutKey: null,
            lines: state.lines.map((l) => (l.key === key ? updated : l)),
          };
        }),

      setQty: (key, qty) =>
        set((state) => ({
          checkoutKey: null,
          lines: state.lines
            .map((l) => (l.key === key ? { ...l, qty: Math.max(0, Math.floor(qty)) } : l))
            .filter((l) => l.qty > 0),
        })),

      removeLine: (key) =>
        set((state) => ({ checkoutKey: null, lines: state.lines.filter((l) => l.key !== key) })),

      setCustomerName: (v) => set({ customerName: v, customerError: null, checkoutKey: null }),
      setCustomerPhone: (v) => set({ customerPhone: v, customerError: null, checkoutKey: null }),
      setKitchenNotes: (v) => set({ kitchenNotes: v, checkoutKey: null }),
      setPaymentMethod: (v) =>
        set({ paymentMethod: v, splitPayment: false, cashPaidAed: null, checkoutKey: null }),
      setSplitPayment: () =>
        set((s) => (s.splitPayment ? {} : { paymentMethod: "CARD", splitPayment: true, cashPaidAed: null, checkoutKey: null })),
      setCashPaidAed: (v) =>
        set({ cashPaidAed: v != null && Number.isFinite(v) && v > 0 ? fromFils(toFils(v)) : null, checkoutKey: null }),
      setPackagingChargeAed: (v) => set({ packagingChargeAed: clampCharge(v), checkoutKey: null }),
      setExtraChargeAed: (v) => set({ extraChargeAed: clampCharge(v), checkoutKey: null }),
      setExtraChargeLabel: (v) => set({ extraChargeLabel: v.slice(0, 60), checkoutKey: null }),
      setDiscount: (d) => set({ discount: normalizeBillDiscount(d), checkoutKey: null }),

      loadForEdit: (payload) =>
        set({
          editingOrderId: payload.orderId,
          customerName: payload.customerName || "",
          customerPhone: payload.customerPhone || "",
          kitchenNotes: payload.kitchenNotes || "",
          paymentMethod: payload.paymentMethod,
          splitPayment: payload.cashPaid != null,
          cashPaidAed: payload.cashPaid ?? null,
          packagingChargeAed: clampCharge(payload.packagingChargeAed ?? 0),
          extraChargeAed: clampCharge(payload.extraChargeAed ?? 0),
          extraChargeLabel: payload.extraChargeLabel || "",
          discount: normalizeBillDiscount(payload.discount ?? null),
          lines: payload.lines,
          customerError: null,
          checkoutKey: null,
        }),

      resetCart: () =>
        set({
          lines: [],
          customerName: "",
          customerPhone: "",
          kitchenNotes: "",
          paymentMethod: null,
          splitPayment: false,
          cashPaidAed: null,
          packagingChargeAed: 0,
          extraChargeAed: 0,
          extraChargeLabel: "",
          discount: null,
          editingOrderId: null,
          customerError: null,
          checkoutKey: null,
        }),

      syncLinesFromCatalog: (getProduct) => {
        const s = get();
        // Editing uses frozen bill lines until save (server still re-authorizes on edit).
        if (s.editingOrderId || !s.lines.length) return;
        let changed = false;
        const next = s.lines.map((l) => {
          const p = getProduct(l.productId);
          if (!p || !p.isActive) return l;
          const unitPrice = unitPriceWithModifiers(p.price, l.modifiers);
          if (
            l.unitPrice === unitPrice &&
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
            unitPrice,
            taxRate: p.taxRate,
            taxInclusive: p.taxInclusive,
            name: p.name,
            nameAlt: p.nameAlt,
            sku: p.sku,
          };
        });
        if (changed) set({ lines: next, checkoutKey: null });
      },

      canCheckout: () => get().getCheckoutBlockReason() === null,

      getCheckoutBlockReason: () => {
        const s = get();
        return (
          getCheckoutBlockReason({
            lineCount: s.lines.length,
            name: s.customerName,
            phone: s.customerPhone,
          }) ?? (s.paymentMethod ? null : CHOOSE_PAYMENT)
        );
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
        const plainLines = s.lines.map((l) =>
          calcLineTax({
            unitPriceAed: l.unitPrice,
            qty: l.qty,
            taxRate: l.taxRate,
            taxInclusive: l.taxInclusive,
          })
        );
        // Same maths as the server (lib/tax/vat), so the till shows the exact saved total
        const itemsGrossFils = plainLines.reduce((sum, l) => sum + l.lineTotalFils, 0);
        const { lines: taxLines, discount } = applyBillDiscount(plainLines, s.discount);
        const discountError =
          s.discount?.type === "AMOUNT" && Math.round(s.discount.value * 100) > itemsGrossFils
            ? `Discount is more than the items total (${fromFils(itemsGrossFils).toFixed(2)})`
            : null;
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
          itemsGross: fromFils(itemsGrossFils),
          discountGross: fromFils(discount.grossFils),
          discountTax: fromFils(discount.taxFils),
          discountError,
          cardPart: s.splitPayment ? fromFils(totals.grandTotalFils - toFils(s.cashPaidAed ?? 0)) : 0,
          splitError: s.splitPayment ? splitPaymentError(toFils(s.cashPaidAed ?? 0), totals.grandTotalFils) : null,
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
        if (!s.paymentMethod) return { ok: false, error: CHOOSE_PAYMENT };
        let checkoutKey = s.checkoutKey;
        if (!s.editingOrderId && !checkoutKey) {
          checkoutKey = newKey();
          set({ checkoutKey });
        }
        return {
          ok: true,
          payload: {
            ...(s.editingOrderId ? {} : { clientRequestId: checkoutKey }),
            customerName: customer.name ?? null,
            customerPhone: customer.phone ?? null,
            kitchenNotes: s.kitchenNotes || null,
            paymentMethod: s.paymentMethod,
            cashPaid: s.splitPayment ? s.cashPaidAed : null,
            packagingChargeAed: s.packagingChargeAed,
            extraChargeAed: s.extraChargeAed,
            extraChargeLabel: s.extraChargeLabel || null,
            discount: s.discount,
            items: s.lines.map((l) => ({
              productId: l.productId,
              sku: l.sku,
              name: l.name,
              nameAlt: l.nameAlt,
              unitPrice: l.unitPrice,
              taxRate: l.taxRate,
              taxInclusive: l.taxInclusive,
              qty: l.qty,
              modifiers: (l.modifiers ?? []).map((m) => ({ id: m.id, qty: m.qty })),
            })),
          },
        };
      },
    }),
    {
      name: "uae-pos-cart",
      version: 1,
      // The server cannot see the saved cart: PosTerminal loads it right after the first render
      skipHydration: true,
      // Before v1 a new bill started on CARD, so CARD on an open cart may never have been chosen.
      // A bill already sent once (checkoutKey) is left alone, so its retry finds the saved bill.
      migrate: (old, version) => {
        const s = old as PosState;
        return version < 1 && s.paymentMethod === "CARD" && !s.splitPayment && !s.editingOrderId && !s.checkoutKey
          ? { ...s, paymentMethod: null }
          : s;
      },
      partialize: (s) => ({
        lines: s.lines,
        customerName: s.customerName,
        customerPhone: s.customerPhone,
        kitchenNotes: s.kitchenNotes,
        paymentMethod: s.paymentMethod,
        splitPayment: s.splitPayment,
        cashPaidAed: s.cashPaidAed,
        packagingChargeAed: s.packagingChargeAed,
        extraChargeAed: s.extraChargeAed,
        extraChargeLabel: s.extraChargeLabel,
        discount: s.discount,
        editingOrderId: s.editingOrderId,
        checkoutKey: s.checkoutKey,
      }),
    }
  )
);
