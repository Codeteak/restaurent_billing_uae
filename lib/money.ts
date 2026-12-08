import { Prisma } from "@prisma/client";
import { fromFils, toFils } from "@/lib/tax/vat";

export function decimalToNumber(value: Prisma.Decimal | string | number): number {
  return Number(value);
}

export function decimalToString(value: Prisma.Decimal | string | number): string {
  return Number(value).toFixed(2);
}

export function aedToDecimal(aed: number): Prisma.Decimal {
  return new Prisma.Decimal(fromFils(toFils(aed)).toFixed(2));
}

export function filsToDecimal(fils: number): Prisma.Decimal {
  return new Prisma.Decimal(fromFils(fils).toFixed(2));
}
