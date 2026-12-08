import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { fromFils, toFils } from "@/lib/tax/vat";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatCurrency(amount: number) {
  return new Intl.NumberFormat("en-AE", {
    style: "currency",
    currency: "AED",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(amount) || 0);
}

export function formatCurrencyFromFils(fils: number) {
  return formatCurrency(fromFils(fils));
}

export function parseMoney(value: string | number): number {
  return fromFils(toFils(Number(value) || 0));
}
