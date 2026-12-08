import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const [users, products, orders, settings, admin] = await Promise.all([
    prisma.user.count(),
    prisma.product.count(),
    prisma.order.count(),
    prisma.shopSettings.findUnique({ where: { id: "default" } }),
    prisma.user.findUnique({ where: { email: "admin@yaadro.ae" } }),
  ]);

  const cashiers = await prisma.user.findMany({
    where: { role: "CASHIER" },
    select: { email: true, name: true, isActive: true },
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        databaseUrlHost: process.env.DATABASE_URL?.replace(/:[^:@/]+@/, ":****@"),
        counts: { users, products, orders },
        shop: {
          name: settings?.shopName,
          nameAr: settings?.shopNameAr,
          trn: settings?.trn,
          tax: settings ? String(settings.defaultTaxRate) : null,
          currency: settings?.currency,
        },
        admin: admin ? { email: admin.email, role: admin.role, active: admin.isActive } : null,
        cashiers,
      },
      null,
      2
    )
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
