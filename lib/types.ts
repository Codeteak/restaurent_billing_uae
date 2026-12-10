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
}

/** Slim row for order history list (no line items). */
export interface OrderListDTO {
  id: string;
  orderNumber: string;
  tokenNumber: number;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  customerName?: string | null;
  customerPhone?: string | null;
  packagingGross: string;
  extraChargeGross: string;
  extraChargeLabel?: string | null;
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
  change: "ADDED" | "INCREASED" | "DECREASED" | "REMOVED" | "UNCHANGED";
}
