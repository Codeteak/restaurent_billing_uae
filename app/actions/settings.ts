"use server";

import { cache } from "react";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { prisma } from "@/lib/db/prisma";
import { requireRole, requireSession } from "@/lib/auth/session";
import { settingsSchema } from "@/lib/validation";
import { sanitizeText, sanitizePhone, sanitizeMultiline } from "@/lib/sanitize";
import { decimalToNumber } from "@/lib/money";
import type { PrintMode, ShopSettingsDTO } from "@/lib/types";
import type { PrintMode as PrismaPrintMode } from "@prisma/client";

const SHOP_SETTINGS_TAG = "shop-settings";

function mapSettings(row: {
  id: string;
  shopName: string;
  shopNameAr: string;
  address: string;
  phone: string;
  trn: string;
  defaultTaxRate: { toString(): string } | number;
  currency: string;
  paperWidth: "MM_58" | "MM_80";
  printMode: "SYSTEM" | "BLUETOOTH" | "USB" | "NETWORK";
}): ShopSettingsDTO {
  return {
    id: row.id,
    shopName: row.shopName,
    shopNameAr: row.shopNameAr,
    address: row.address,
    phone: row.phone,
    trn: row.trn,
    defaultTaxRate: decimalToNumber(row.defaultTaxRate as never),
    currency: row.currency,
    paperWidth: row.paperWidth,
    printMode: row.printMode,
  };
}

async function loadShopSettingsRow(): Promise<ShopSettingsDTO> {
  const row =
    (await prisma.shopSettings.findUnique({ where: { id: "default" } })) ??
    (await prisma.shopSettings.create({
      data: { id: "default" },
    }));
  return mapSettings(row);
}

const getCachedShopSettings = unstable_cache(
  async () => loadShopSettingsRow(),
  ["shop-settings-default"],
  { tags: [SHOP_SETTINGS_TAG], revalidate: 3600 }
);

/** Cached default VAT rate — no per-request ShopSettings roundtrip. */
export async function getDefaultTaxRateCached(): Promise<number> {
  const s = await getCachedShopSettings();
  return s.defaultTaxRate;
}

export const getShopSettingsAction = cache(async (): Promise<ShopSettingsDTO | null> => {
  try {
    await requireSession();
  } catch {
    return null;
  }
  try {
    return await getCachedShopSettings();
  } catch {
    return null;
  }
});

export async function updateShopSettingsAction(input: unknown) {
  const user = await requireRole(["ADMIN"]);
  const parsed = settingsSchema.safeParse({
    ...(typeof input === "object" && input ? input : {}),
    currency: "AED",
  });
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid settings" };
  }

  const data = {
    shopName: sanitizeText(parsed.data.shopName, 120),
    shopNameAr: sanitizeText(parsed.data.shopNameAr ?? "", 120),
    address: sanitizeMultiline(parsed.data.address, 300),
    phone: sanitizePhone(parsed.data.phone),
    trn: sanitizeText(parsed.data.trn ?? "", 30),
    defaultTaxRate: parsed.data.defaultTaxRate,
    currency: "AED" as const,
    paperWidth: parsed.data.paperWidth,
    printMode: parsed.data.printMode as PrintMode as PrismaPrintMode,
  };

  if (!data.shopName.trim()) {
    return { ok: false as const, error: "Shop name is required" };
  }
  if (!data.address.trim()) {
    return { ok: false as const, error: "Address is required" };
  }
  if (!data.phone.trim()) {
    return { ok: false as const, error: "Phone is required" };
  }

  const before = await prisma.shopSettings.findUnique({ where: { id: "default" } });
  const row = await prisma.shopSettings.upsert({
    where: { id: "default" },
    create: { id: "default", ...data },
    update: data,
  });

  await prisma.auditLog.create({
    data: {
      actorId: user.id,
      action: "SETTINGS_UPDATE",
      entityType: "ShopSettings",
      entityId: "default",
      beforeJson: before ?? undefined,
      afterJson: row,
    },
  });

  const settings = mapSettings(row);
  revalidateTag(SHOP_SETTINGS_TAG, "max");
  revalidatePath("/", "layout");
  revalidatePath("/settings");
  revalidatePath("/pos");

  return { ok: true as const, settings };
}
