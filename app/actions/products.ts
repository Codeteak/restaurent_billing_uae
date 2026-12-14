"use server";

import { revalidateTag } from "next/cache";
import { prisma } from "@/lib/db/prisma";
import { requireRole, requireSession } from "@/lib/auth/session";
import { productInputSchema } from "@/lib/validation";
import {
  coerceExcelBoolean,
  coerceTaxRate,
  sanitizeSku,
  sanitizeText,
  sanitizeMultiline,
} from "@/lib/sanitize";
import { decimalToNumber } from "@/lib/money";
import { canonicalCategory, categoryResolver, cleanCategory } from "@/lib/products/category";
import { roundAed } from "@/lib/tax/vat";
import { rateLimit } from "@/lib/auth/rate-limit";
import type { PosProduct } from "@/lib/types";
import { Prisma } from "@prisma/client";

const PRODUCT_LIST_SELECT = {
  id: true,
  sku: true,
  name: true,
  nameAlt: true,
  category: true,
  price: true,
  taxRate: true,
  taxInclusive: true,
  isActive: true,
  description: true,
  updatedAt: true,
} as const;

function bumpProductsCache() {
  try {
    revalidateTag("products", "max");
  } catch {
    // Tags may be unavailable in some runtimes — local Dexie remains source of truth for UI.
  }
}

function mapProduct(p: {
  id: string;
  sku: string;
  name: string;
  nameAlt: string | null;
  category: string;
  price: Prisma.Decimal;
  taxRate: Prisma.Decimal;
  taxInclusive: boolean;
  isActive: boolean;
  description: string | null;
  updatedAt: Date;
}): PosProduct {
  return {
    id: p.id,
    sku: p.sku,
    name: p.name,
    nameAlt: p.nameAlt,
    category: p.category,
    price: decimalToNumber(p.price),
    taxRate: decimalToNumber(p.taxRate),
    taxInclusive: p.taxInclusive,
    isActive: p.isActive,
    description: p.description,
    updatedAt: p.updatedAt.toISOString(),
  };
}

const SYNC_PAGE = 150;

/** Lightweight category list for POS progressive shell (before full catalog sync). */
export async function listActiveCategoriesAction(): Promise<string[]> {
  await requireSession();
  const rows = await prisma.product.findMany({
    where: { isActive: true },
    distinct: ["category"],
    select: { category: true },
    orderBy: { category: "asc" },
  });
  return rows.map((r) => r.category);
}

/**
 * Chunked POS catalog sync (slim fields, no description).
 * Pass `{ sinceIso, cursor }` — or legacy `sinceIso` string for first page only.
 */
export async function syncProductsAction(
  sinceIsoOrOpts?:
    | string
    | null
    | { sinceIso?: string | null; cursor?: string | null }
): Promise<{
  products: PosProduct[];
  serverTime: string;
  nextCursor: string | null;
  /** First page only: all products on the server (lets clients detect deletions). */
  totalCount?: number;
}> {
  await requireSession();
  const opts =
    sinceIsoOrOpts && typeof sinceIsoOrOpts === "object"
      ? sinceIsoOrOpts
      : { sinceIso: sinceIsoOrOpts ?? null, cursor: null as string | null };
  const since = opts.sinceIso ? new Date(opts.sinceIso) : null;
  const sinceOk = since && !Number.isNaN(since.getTime()) ? since : null;
  const cursor = opts.cursor ?? null;
  // Watermark taken before the read (with slack for app-server clock skew) so a product
  // saved while this page is being read is fetched again next time instead of skipped.
  const serverTime = new Date(Date.now() - 30_000).toISOString();

  const productsQuery = prisma.product.findMany({
    where: sinceOk ? { updatedAt: { gt: sinceOk } } : undefined,
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: SYNC_PAGE + 1,
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    select: {
      id: true,
      sku: true,
      name: true,
      nameAlt: true,
      category: true,
      price: true,
      taxRate: true,
      taxInclusive: true,
      isActive: true,
      updatedAt: true,
    },
  });
  const [products, totalCount] = await Promise.all([
    productsQuery,
    cursor ? Promise.resolve(undefined) : prisma.product.count(),
  ]);

  const hasMore = products.length > SYNC_PAGE;
  const page = hasMore ? products.slice(0, SYNC_PAGE) : products;

  return {
    products: page.map((p) =>
      mapProduct({ ...p, description: null })
    ),
    serverTime,
    nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null,
    totalCount,
  };
}

export async function listProductsAction(opts?: {
  includeInactive?: boolean;
  cursor?: string | null;
  limit?: number;
  q?: string;
}) {
  if (opts?.includeInactive) {
    await requireRole(["ADMIN"]);
  } else {
    await requireSession();
  }
  const limit = Math.min(opts?.limit ?? 50, 100);
  const q = opts?.q?.trim();

  const products = await prisma.product.findMany({
    where: {
      ...(opts?.includeInactive ? {} : { isActive: true }),
      ...(q
        ? {
            OR: [
              { sku: { contains: q, mode: "insensitive" } },
              { name: { contains: q, mode: "insensitive" } },
              { nameAlt: { contains: q, mode: "insensitive" } },
              { category: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: [{ category: "asc" }, { name: "asc" }, { id: "asc" }],
    take: limit + 1,
    ...(opts?.cursor ? { skip: 1, cursor: { id: opts.cursor } } : {}),
    select: PRODUCT_LIST_SELECT,
  });

  const hasMore = products.length > limit;
  const page = hasMore ? products.slice(0, limit) : products;
  return {
    products: page.map(mapProduct),
    nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null,
  };
}

/** Inline price / active toggle — lean update for Products admin table. */
export async function quickPatchProductAction(input: {
  id: string;
  price?: number;
  isActive?: boolean;
}) {
  const user = await requireRole(["ADMIN"]);
  const rl = rateLimit(`product-patch:${user.id}`, 120, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  if (!input.id) return { ok: false as const, error: "Missing product id" };
  const data: Prisma.ProductUpdateInput = {};
  if (typeof input.price === "number") {
    const price = roundAed(input.price);
    if (!Number.isFinite(price) || price <= 0 || price > 100_000) {
      return { ok: false as const, error: "Invalid price" };
    }
    data.price = price;
  }
  if (typeof input.isActive === "boolean") {
    data.isActive = input.isActive;
  }
  if (Object.keys(data).length === 0) {
    return { ok: false as const, error: "Nothing to update" };
  }

  try {
    const before = await prisma.product.findUnique({
      where: { id: input.id },
      select: PRODUCT_LIST_SELECT,
    });
    if (!before) return { ok: false as const, error: "Product not found" };

    const product = await prisma.product.update({
      where: { id: input.id },
      data,
      select: PRODUCT_LIST_SELECT,
    });

    await prisma.auditLog.create({
      data: {
        actorId: user.id,
        action: "PRODUCT_UPDATE",
        entityType: "Product",
        entityId: product.id,
        beforeJson: before,
        afterJson: product,
      },
    });

    bumpProductsCache();
    return { ok: true as const, product: mapProduct(product) };
  } catch {
    return { ok: false as const, error: "Update failed" };
  }
}

export async function upsertProductAction(input: unknown) {
  const user = await requireRole(["ADMIN"]);
  const rl = rateLimit(`product:${user.id}`, 60, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  const parsed = productInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message || "Invalid product" };
  }

  const settings = await prisma.shopSettings.findUnique({ where: { id: "default" } });
  const taxRate = parsed.data.taxRate ?? decimalToNumber(settings?.defaultTaxRate ?? 5);

  // Same category whatever the case: "drinks" joins the existing "Drinks"
  const sku = sanitizeSku(parsed.data.sku);
  const otherCategories = await prisma.product.findMany({
    where: { NOT: { sku } },
    distinct: ["category"],
    select: { category: true },
  });
  const category = canonicalCategory(parsed.data.category, otherCategories.map((c) => c.category));
  if (!category) return { ok: false as const, error: "Enter a category" };

  const data = {
    sku,
    name: sanitizeText(parsed.data.name, 160),
    nameAlt: parsed.data.nameAlt ? sanitizeText(parsed.data.nameAlt, 160) : null,
    category,
    price: parsed.data.price,
    taxRate,
    taxInclusive: parsed.data.taxInclusive,
    isActive: parsed.data.isActive,
    description: parsed.data.description ? sanitizeMultiline(parsed.data.description, 500) : null,
  };

  const existing = await prisma.product.findUnique({ where: { sku: data.sku } });
  const product = await prisma.product.upsert({
    where: { sku: data.sku },
    create: data,
    update: data,
  });

  await prisma.auditLog.create({
    data: {
      actorId: user.id,
      action: existing ? "PRODUCT_UPDATE" : "PRODUCT_CREATE",
      entityType: "Product",
      entityId: product.id,
      beforeJson: existing ?? undefined,
      afterJson: product,
    },
  });

  bumpProductsCache();
  return { ok: true as const, product: mapProduct(product), created: !existing };
}

export async function bulkUpsertProductsAction(rows: unknown[]) {
  const user = await requireRole(["ADMIN"]);
  const rl = rateLimit(`bulk:${user.id}`, 10, 60_000);
  if (!rl.ok) return { ok: false as const, error: "Rate limit exceeded" };

  const settings = await prisma.shopSettings.findUnique({ where: { id: "default" } });
  const defaultTax = decimalToNumber(settings?.defaultTaxRate ?? 5);

  const preview = {
    create: [] as PosProduct[],
    update: [] as PosProduct[],
    errors: [] as { row: number; error: string }[],
  };

  const valid: Array<ReturnType<typeof productInputSchema.parse> & { sku: string }> = [];

  rows.forEach((row, index) => {
    const raw = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
    // Missing taxRate → shop default; missing taxInclusive → true (UAE shelf-price default)
    const coerced = {
      ...raw,
      sku: raw.sku != null ? String(raw.sku).trim() : raw.sku,
      taxRate: coerceTaxRate(raw.taxRate) ?? defaultTax,
      taxInclusive: coerceExcelBoolean(raw.taxInclusive, true),
      isActive: coerceExcelBoolean(raw.isActive, true),
    };
    const parsed = productInputSchema.safeParse(coerced);
    if (!parsed.success) {
      preview.errors.push({ row: index + 1, error: parsed.error.issues[0]?.message || "Invalid row" });
      return;
    }
    if (!cleanCategory(parsed.data.category)) {
      preview.errors.push({ row: index + 1, error: "Enter a category" });
      return;
    }
    valid.push({
      ...parsed.data,
      sku: sanitizeSku(parsed.data.sku),
      taxRate: parsed.data.taxRate ?? defaultTax,
      taxInclusive: parsed.data.taxInclusive ?? true,
    });
  });

  if (valid.length === 0) {
    return { ok: false as const, error: "No valid rows", preview };
  }

  // Supabase transaction-mode pooler (Vercel) cannot hold long interactive
  // transactions — P2028 "Transaction not found". Cap + batch without $transaction.
  const MAX_ROWS = 500;
  const BATCH_SIZE = 25;
  if (valid.length > MAX_ROWS) {
    return {
      ok: false as const,
      error: `Too many rows (${valid.length}). Import at most ${MAX_ROWS} per batch.`,
      preview,
    };
  }

  const skus = valid.map((v) => v.sku);
  const existing = await prisma.product.findMany({ where: { sku: { in: skus } } });
  const existingMap = new Map(existing.map((e) => [e.sku, e]));
  // Categories match whatever the case; rows in this file may also fix a category's spelling
  const otherCategories = await prisma.product.findMany({
    where: { sku: { notIn: skus } },
    distinct: ["category"],
    select: { category: true },
  });
  const resolveCategory = categoryResolver(otherCategories.map((c) => c.category));

  const saved: PosProduct[] = [];
  let created = 0;
  let updated = 0;

  for (let i = 0; i < valid.length; i += BATCH_SIZE) {
    const batch = valid.slice(i, i + BATCH_SIZE);
    for (let j = 0; j < batch.length; j += 1) {
      const v = batch[j]!;
      const rowNo = i + j + 1;
      const data = {
        sku: v.sku,
        name: sanitizeText(v.name, 160),
        nameAlt: v.nameAlt ? sanitizeText(v.nameAlt, 160) : null,
        category: resolveCategory(v.category),
        price: v.price,
        taxRate: v.taxRate,
        taxInclusive: v.taxInclusive,
        isActive: v.isActive,
        description: v.description ? sanitizeMultiline(v.description, 500) : null,
      };
      try {
        const was = existingMap.get(v.sku);
        const product = await prisma.product.upsert({
          where: { sku: v.sku },
          create: data,
          update: {
            name: data.name,
            nameAlt: data.nameAlt,
            category: data.category,
            price: data.price,
            taxRate: data.taxRate,
            taxInclusive: data.taxInclusive,
            isActive: data.isActive,
            description: data.description,
          },
        });
        const mapped = mapProduct(product);
        saved.push(mapped);
        if (was) {
          updated += 1;
          preview.update.push(mapped);
        } else {
          created += 1;
          preview.create.push(mapped);
          existingMap.set(v.sku, product);
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : "Upsert failed";
        preview.errors.push({
          row: rowNo,
          error: message.includes("P2028")
            ? "Database pool timeout — retry this batch"
            : message.slice(0, 160),
        });
      }
    }
    // Brief pause so PgBouncer can recycle connections between batches
    if (i + BATCH_SIZE < valid.length) {
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  if (saved.length === 0) {
    return {
      ok: false as const,
      error: "All rows failed to save. Check pooler/DB connection and retry in smaller batches.",
      preview,
    };
  }

  await prisma.auditLog.create({
    data: {
      actorId: user.id,
      action: "PRODUCT_BULK_UPSERT",
      entityType: "Product",
      afterJson: {
        created,
        updated,
        failed: preview.errors.length,
        total: valid.length,
      },
    },
  });

  bumpProductsCache();
  return {
    ok: true as const,
    created,
    updated,
    failed: preview.errors.length,
    products: saved,
    preview,
  };
}

export async function previewBulkProductsAction(rows: unknown[]) {
  await requireRole(["ADMIN"]);
  const settings = await prisma.shopSettings.findUnique({ where: { id: "default" } });
  const defaultTax = decimalToNumber(settings?.defaultTaxRate ?? 5);

  const create: unknown[] = [];
  const update: unknown[] = [];
  const errors: { row: number; error: string; data?: unknown }[] = [];

  const skus: string[] = [];
  const parsedRows: { index: number; data: ReturnType<typeof productInputSchema.parse> }[] = [];

  rows.forEach((row, index) => {
    const raw = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
    const coerced = {
      ...raw,
      sku: raw.sku != null ? String(raw.sku).trim() : raw.sku,
      taxRate: coerceTaxRate(raw.taxRate) ?? defaultTax,
      taxInclusive: coerceExcelBoolean(raw.taxInclusive, true),
      isActive: coerceExcelBoolean(raw.isActive, true),
    };
    const parsed = productInputSchema.safeParse(coerced);
    if (!parsed.success) {
      errors.push({ row: index + 1, error: parsed.error.issues[0]?.message || "Invalid", data: row });
      return;
    }
    const sku = sanitizeSku(parsed.data.sku);
    skus.push(sku);
    parsedRows.push({ index, data: { ...parsed.data, sku } });
  });

  const existing = await prisma.product.findMany({ where: { sku: { in: skus } } });
  const existingSet = new Set(existing.map((e) => e.sku));

  for (const r of parsedRows) {
    if (existingSet.has(sanitizeSku(r.data.sku))) update.push(r.data);
    else create.push(r.data);
  }

  return { create, update, errors };
}
