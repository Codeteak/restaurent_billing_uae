/**
 * Load the Cafe Miza menu into the database pointed to by DIRECT_URL (or DATABASE_URL).
 *
 *   --settings   shop name → SHOP_NAME (default "CAFE MIZA"); admin password → ADMIN_NEW_PASSWORD
 *                (skipped when unset); upsert add-ons (others are deactivated).
 *   --products   make the catalog exactly the Cafe Miza menu: upsert by SKU, delete the rest.
 *                Old bills keep their own snapshot (sku/name/price), so history is unaffected.
 *
 * Requires CONFIRM=1. Everything for one flag runs in a single transaction.
 *
 *   CONFIRM=1 ADMIN_NEW_PASSWORD=... npx tsx scripts/load-cafe-miza-menu.ts --settings
 *   CONFIRM=1 npx tsx scripts/load-cafe-miza-menu.ts --products
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { ensureModifierGroups } from "../prisma/default-groups";
import { CAFE_MIZA_MODIFIERS, CAFE_MIZA_PRODUCTS } from "../prisma/menu-cafe-miza";

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
const prisma = new PrismaClient({ datasources: { db: { url } } });
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@yaadro.ae";

async function loadSettings() {
  const shopName = process.env.SHOP_NAME || "CAFE MIZA";
  const newPassword = process.env.ADMIN_NEW_PASSWORD || "";
  if (newPassword && newPassword.length < 8) throw new Error("ADMIN_NEW_PASSWORD must be 8+ chars");
  const hash = newPassword ? await bcrypt.hash(newPassword, 10) : null;

  await prisma.$transaction(async (tx) => {
    const admin = await tx.user.findUnique({ where: { email: ADMIN_EMAIL } });
    if (!admin) throw new Error(`Admin ${ADMIN_EMAIL} not found`);

    const before = await tx.shopSettings.findUnique({ where: { id: "default" } });
    await tx.shopSettings.upsert({
      where: { id: "default" },
      create: { id: "default", shopName },
      update: { shopName },
    });
    await tx.auditLog.create({
      data: {
        actorId: admin.id,
        action: "SETTINGS_UPDATE",
        entityType: "ShopSettings",
        entityId: "default",
        beforeJson: { shopName: before?.shopName ?? null },
        afterJson: { shopName },
        reason: "Cafe Miza menu load",
      },
    });

    if (hash) {
      await tx.user.update({ where: { id: admin.id }, data: { passwordHash: hash } });
      await tx.auditLog.create({
        data: {
          actorId: admin.id,
          action: "SETTINGS_UPDATE",
          entityType: "User",
          entityId: admin.id,
          reason: "Admin password changed (menu load script)",
        },
      });
    }

    const codes = CAFE_MIZA_MODIFIERS.map((m) => m.code);
    await ensureModifierGroups(tx);
    for (const m of CAFE_MIZA_MODIFIERS) {
      const data = {
        name: m.name,
        groupName: m.groupName,
        price: m.price,
        categories: m.categories,
        productSkus: m.productSkus ?? [],
        required: m.required ?? false,
        maxQty: m.maxQty,
        exclusive: m.exclusive ?? false,
        requiresCode: m.requiresCode ?? null,
        requiresGroup: m.requiresGroup ?? null,
        isDefault: m.isDefault ?? false,
        sortOrder: m.sortOrder,
        isActive: true,
      };
      await tx.modifier.upsert({ where: { code: m.code }, create: { code: m.code, ...data }, update: data });
    }
    await tx.modifier.updateMany({ where: { code: { notIn: codes } }, data: { isActive: false } });

    console.log(
      `settings: shopName="${shopName}", admin password ${hash ? "changed" : "unchanged"}, ` +
        `${CAFE_MIZA_MODIFIERS.length} add-ons upserted`
    );
  });
}

async function loadProducts() {
  await prisma.$transaction(
    async (tx) => {
      const admin = await tx.user.findUnique({ where: { email: ADMIN_EMAIL } });
      const skus = CAFE_MIZA_PRODUCTS.map((p) => p.sku);
      // Anything not on the menu is removed; menu items keep their id (upsert by SKU)
      const removed = await tx.product.deleteMany({ where: { sku: { notIn: skus } } });
      let created = 0;
      let updated = 0;
      for (const p of CAFE_MIZA_PRODUCTS) {
        const data = {
          name: p.name,
          category: p.category,
          price: p.price,
          taxRate: 5,
          taxInclusive: true,
          isActive: true,
          description: p.description ?? null,
        };
        const before = await tx.product.findUnique({ where: { sku: p.sku }, select: { id: true } });
        await tx.product.upsert({ where: { sku: p.sku }, create: { sku: p.sku, ...data }, update: data });
        if (before) updated += 1;
        else created += 1;
      }
      await tx.auditLog.create({
        data: {
          actorId: admin?.id ?? null,
          action: "PRODUCT_BULK_UPSERT",
          entityType: "Product",
          reason: "Cafe Miza menu load",
          afterJson: { removed: removed.count, created, updated },
        },
      });
      console.log(`products: removed ${removed.count}, created ${created}, updated ${updated}`);
    },
    { timeout: 60_000 }
  );
}

async function main() {
  if (process.env.CONFIRM !== "1") throw new Error("Set CONFIRM=1 to write to the database");
  const host = (url || "").replace(/^.*@/, "").replace(/\/.*$/, "");
  console.log(`target: ${host}`);
  const args = new Set(process.argv.slice(2));
  if (!args.has("--settings") && !args.has("--products")) {
    throw new Error("Pass --settings and/or --products");
  }
  if (args.has("--settings")) await loadSettings();
  if (args.has("--products")) await loadProducts();
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
