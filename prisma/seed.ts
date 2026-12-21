import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import { ensureModifierGroups } from "./default-groups";
import { CAFE_MIZA_MODIFIERS, CAFE_MIZA_PRODUCTS } from "./menu-cafe-miza";

const prisma = new PrismaClient();

type SeedProduct = {
  sku: string;
  name: string;
  nameAlt?: string;
  category: string;
  price: number;
  taxInclusive?: boolean;
  description?: string;
};

// Cafe Miza menu (prisma/menu-cafe-miza.ts)
const products: SeedProduct[] = CAFE_MIZA_PRODUCTS;

async function main() {
  const adminPass = await bcrypt.hash(process.env.SEED_ADMIN_PASSWORD || "admin123", 10);
  const cashierPin = await bcrypt.hash(process.env.SEED_CASHIER_PIN || "1234", 8);
  const cashier2Pin = await bcrypt.hash("5678", 8);

  await prisma.user.upsert({
    where: { email: "admin@yaadro.ae" },
    update: {},
    create: {
      name: "Shop Owner",
      email: "admin@yaadro.ae",
      passwordHash: adminPass,
      role: Role.ADMIN,
    },
  });

  await prisma.user.upsert({
    where: { email: "cashier1@yaadro.ae" },
    update: {},
    create: {
      name: "Cashier One",
      email: "cashier1@yaadro.ae",
      pinHash: cashierPin,
      role: Role.CASHIER,
    },
  });

  await prisma.user.upsert({
    where: { email: "cashier2@yaadro.ae" },
    update: {},
    create: {
      name: "Cashier Two",
      email: "cashier2@yaadro.ae",
      pinHash: cashier2Pin,
      role: Role.CASHIER,
    },
  });

  await prisma.shopSettings.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      shopName: "CAFE MIZA",
      shopNameAr: "كافيه ميزا",
      address: "Al Quoz, Dubai, United Arab Emirates",
      phone: "+97145000000",
      trn: "100000000000003",
      defaultTaxRate: 5.0,
      currency: "AED",
      paperWidth: "MM_80",
      printMode: "SYSTEM",
    },
  });

  for (const p of products) {
    await prisma.product.upsert({
      where: { sku: p.sku },
      update: {
        name: p.name,
        nameAlt: p.nameAlt,
        category: p.category,
        price: p.price,
        taxRate: 5,
        taxInclusive: p.taxInclusive ?? true,
        isActive: true,
        description: p.description ?? null,
      },
      create: {
        sku: p.sku,
        name: p.name,
        nameAlt: p.nameAlt,
        category: p.category,
        price: p.price,
        taxRate: 5,
        taxInclusive: p.taxInclusive ?? true,
        isActive: true,
        description: p.description ?? null,
      },
    });
  }

  await ensureModifierGroups(prisma);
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
    await prisma.modifier.upsert({ where: { code: m.code }, update: data, create: { code: m.code, ...data } });
  }

  console.log(
    `Seeded ${products.length} Cafe Miza products, ${CAFE_MIZA_MODIFIERS.length} add-ons, 3 users, shop settings.`
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
