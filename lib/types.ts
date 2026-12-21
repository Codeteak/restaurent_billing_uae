export type Role = "ADMIN" | "CASHIER";
export type PaymentMethod = "CARD" | "CASH";
export type OrderStatus =
  | "COMPLETED"
  | "EDITED"
  | "RETURNED"
  | "PARTIALLY_RETURNED"
  | "VOID";
export type PaperWidth = "MM_56" | "MM_58" | "MM_80";
export type PrintMode = "SYSTEM" | "BLUETOOTH" | "USB" | "NETWORK";

export interface PosProduct {
  id: string;
  sku: string;
  name: string;
  nameAlt?: string | null;
  category: string;
  price: number;
  taxRate: number;
  taxInclusive: boolean;
  isActive: boolean;
  description?: string | null;
  updatedAt: string;
}

/** Add-on as offered by the POS picker. */
export interface PosModifier {
  id: string;
  code: string;
  name: string;
  nameAlt?: string | null;
  groupName: string;
  price: number;
  /** Product categories it applies to (empty categories and productSkus = all). */
  categories: string[];
  /** Specific items (SKU) it applies to, in addition to the categories. */
  productSkus: string[];
  /** A choice from this group must be made before billing the line. */
  required: boolean;
  maxQty: number;
  exclusive: boolean;
  requiresCode?: string | null;
  /** Offered once any add-on of this group is on the line (wins over requiresCode). */
  requiresGroup?: string | null;
  /** Already chosen when the item is tapped. */
  isDefault?: boolean;
  sortOrder: number;
  isActive: boolean;
  /** From the group: open the popup when the item is tapped, and its heading. */
  askPopup?: boolean;
  question?: string | null;
}

/** Settings shared by every add-on of a group. */
export interface PosModifierGroup {
  id: string;
  name: string;
  question: string | null;
  askPopup: boolean;
  required: boolean;
  exclusive: boolean;
}

/** Add-on chosen on a bill line — price is per unit of the line. */
export interface LineModifier {
  id: string;
  code?: string;
  name: string;
  price: number;
  qty: number;
}

export interface CartLine {
  key: string;
  productId: string;
  sku: string;
  name: string;
  nameAlt?: string | null;
  unitPrice: number;
  taxRate: number;
  taxInclusive: boolean;
  qty: number;
  /** Chosen add-ons; unitPrice already includes them. */
  modifiers?: LineModifier[];
  /** Line of a saved bill being edited: its add-ons as saved (modifierKey). */
  savedModifiers?: string;
}

export interface ShopSettingsDTO {
  id: string;
  shopName: string;
  shopNameAr: string;
  address: string;
  phone: string;
  trn: string;
  defaultTaxRate: number;
  currency: string;
  paperWidth: PaperWidth;
  printMode: PrintMode;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export type DiscountType = "PERCENT" | "AMOUNT";

export interface OrderItemDTO {
  id: string;
  productId?: string | null;
  sku: string;
  name: string;
  nameAlt?: string | null;
  unitPrice: string;
  taxRate: string;
  taxInclusive: boolean;
  qty: number;
  /** Qty already returned across all return records (0 if none). */
  returnedQty?: number;
  /** qty - returnedQty */
  remainingQty?: number;
  lineBaseExclTax: string;
  lineTax: string;
  lineTotal: string;
  /** This line's share of the bill discount (VAT-incl.) and its VAT; line amounts are after it. */
  discount?: string;
  discountTax?: string;
  /** Add-on snapshot (unitPrice includes them). */
  modifiers?: LineModifier[];
}

/** Slim row for order history list (no line items). */
export interface OrderListDTO {
  id: string;
  orderNumber: string;
  tokenNumber: number;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  /** Cash part of a bill paid part cash, part card (null = one payment type). */
  cashPaid?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  packagingGross: string;
  extraChargeGross: string;
  extraChargeLabel?: string | null;
  discountGross?: string;
  totalTax: string;
  grandTotal: string;
  createdAt: string;
}

export interface OrderDTO {
  id: string;
  orderNumber: string;
  tokenNumber: number;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  /** Cash part of a bill paid part cash, part card (null = one payment type). */
  cashPaid?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  kitchenNotes?: string | null;
  /** VAT-inclusive packaging fee */
  packagingGross: string;
  packagingBaseExclTax: string;
  packagingTax: string;
  /** VAT-inclusive extra fee */
  extraChargeGross: string;
  extraChargeLabel?: string | null;
  extraChargeBaseExclTax: string;
  extraChargeTax: string;
  /** Bill discount (admin or cashier): what was typed and the amounts taken off the items. */
  discountType?: DiscountType | null;
  discountValue?: string;
  discountGross?: string;
  discountBaseExclTax?: string;
  discountTax?: string;
  subtotalExclTax: string;
  totalTax: string;
  grandTotal: string;
  createdAt: string;
  updatedAt: string;
  createdByName?: string;
  items: OrderItemDTO[];
}

export interface KotLineDiff {
  sku: string;
  name: string;
  nameAlt?: string | null;
  qty: number;
  previousQty?: number;
  /** Add-on names for the kitchen ("Extra Patty x2"). */
  modifiers?: LineModifier[];
  change: "ADDED" | "INCREASED" | "DECREASED" | "REMOVED" | "UNCHANGED";
}
