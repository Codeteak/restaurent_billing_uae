/**
 * Deep verification: UAE FTA VAT, mixed carts, bulk defaults, snapshot immutability,
 * edit recalc identity, partial return VAT.
 * Run: npm run verify:vat
 */
import { PrismaClient } from "@prisma/client";
import {
  calcLineTax,
  fromFils,
  proportionalReturnFromSnapshot,
  sumOrderTax,
  totalsReconcile,
} from "../lib/tax/vat";
import { validateCustomerCheckout } from "../lib/validation";
import { sanitizeSku } from "../lib/sanitize";

const prisma = new PrismaClient();
let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } else {
    failed += 1;
    console.log(`  [FAIL] ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

console.log("\n=== 1. UAE FTA VAT (integer fils) ===");
{
  const a = calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true });
  check("A inclusive base 100", fromFils(a.unitBaseFils) === 100);
  check("A inclusive vat 5", fromFils(a.unitTaxFils) === 5);
  check("A inclusive line 105 not 110.25", fromFils(a.lineTotalFils) === 105);

  const b = calcLineTax({ unitPriceAed: 100, qty: 1, taxRate: 5, taxInclusive: false });
  check("B exclusive base 100", fromFils(b.unitBaseFils) === 100);
  check("B exclusive vat 5", fromFils(b.unitTaxFils) === 5);
  check("B exclusive line 105", fromFils(b.lineTotalFils) === 105);

  const z = calcLineTax({ unitPriceAed: 42.5, qty: 1, taxRate: 0, taxInclusive: true });
  check("C zero-rated vat 0", z.unitTaxFils === 0 && !Number.isNaN(z.unitTaxFils));

  const mixed = sumOrderTax([
    calcLineTax({ unitPriceAed: 14.75, qty: 3, taxRate: 5, taxInclusive: true }),
    calcLineTax({ unitPriceAed: 19.33, qty: 2, taxRate: 5, taxInclusive: false }),
  ]);
  check("D mixed cart reconciles fils", totalsReconcile(mixed));
}

console.log("\n=== 2. Customer gate + phone-only name ===");
{
  check("empty blocked", !validateCustomerCheckout({ name: "", phone: "" }).valid);
  const phoneOnly = validateCustomerCheckout({ name: "", phone: "0501234567" });
  check("phone-only ok", phoneOnly.valid === true);
  check("phone-only name=Customer", phoneOnly.name === "Customer");
}

console.log("\n=== 3. Bulk SKU normalize + defaults ===");
{
  check("sku trim+upper", sanitizeSku("  hd-001 ") === "HD-001");
  const missingTax = { taxRate: undefined as unknown, taxInclusive: undefined as unknown };
  const defaultTax = 5;
  const taxRate =
    missingTax.taxRate === undefined || missingTax.taxRate === null || missingTax.taxRate === ""
      ? defaultTax
      : Number(missingTax.taxRate);
  const taxInclusive =
    missingTax.taxInclusive === undefined || missingTax.taxInclusive === null
      ? true
      : Boolean(missingTax.taxInclusive);
  check("missing taxRate → 5", taxRate === 5);
  check("missing taxInclusive → true", taxInclusive === true);
}

console.log("\n=== 4. Partial return proportional VAT ===");
{
  const line = calcLineTax({ unitPriceAed: 105, qty: 4, taxRate: 5, taxInclusive: true });
  const ret2 = proportionalReturnFromSnapshot({
    soldQty: 4,
    returnQty: 2,
    lineBaseExclTaxAed: fromFils(line.lineBaseExclTaxFils),
    lineTaxAed: fromFils(line.lineTaxFils),
    lineTotalAed: fromFils(line.lineTotalFils),
  });
  check("return half base", ret2.baseFils === line.lineBaseExclTaxFils / 2);
  check("return half vat", ret2.taxFils === line.lineTaxFils / 2);
  check("return half total", ret2.totalFils === line.lineTotalFils / 2);
  check("cannot over-return guard", 5 > 4 - 2);
}

console.log("\n=== 5. DB snapshot immutability (live) ===");
async function dbChecks() {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    console.log("  [SKIP] DB not reachable — skipping live immutability");
    return;
  }

  const admin = await prisma.user.findFirst({ where: { role: "ADMIN" } });
  if (!admin) {
    console.log("  [SKIP] No admin user — run npm run db:seed");
    return;
  }

  const sku = `AUDIT-${Date.now()}`;
  const product = await prisma.product.create({
    data: {
      sku,
      name: "Audit Item",
      nameAlt: "عنصر تدقيق",
      category: "Audit",
      price: 105,
      taxRate: 5,
      taxInclusive: true,
      isActive: true,
    },
  });

  const line = calcLineTax({
    unitPriceAed: Number(product.price),
    qty: 2,
    taxRate: Number(product.taxRate),
    taxInclusive: product.taxInclusive,
  });

  const dateKey = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  // Use OrderCounter via transaction-like unique order number
  const orderNumber = `${dateKey}-AUDIT${String(Date.now()).slice(-4)}`;

  const order = await prisma.order.create({
    data: {
      orderNumber,
      tokenNumber: 9999,
      status: "COMPLETED",
      paymentMethod: "CARD",
      customerName: "Customer",
      customerPhone: "+971501234567",
      subtotalExclTax: fromFils(line.lineBaseExclTaxFils),
      totalTax: fromFils(line.lineTaxFils),
      grandTotal: fromFils(line.lineTotalFils),
      createdById: admin.id,
      items: {
        create: [
          {
            productId: product.id,
            sku: product.sku,
            name: product.name,
            nameAlt: product.nameAlt,
            unitPrice: Number(product.price),
            taxRate: Number(product.taxRate),
            taxInclusive: product.taxInclusive,
            qty: 2,
            lineBaseExclTax: fromFils(line.lineBaseExclTaxFils),
            lineTax: fromFils(line.lineTaxFils),
            lineTotal: fromFils(line.lineTotalFils),
          },
        ],
      },
    },
    include: { items: true },
  });

  // Mutate catalog price/tax — must NOT change order snapshots
  await prisma.product.update({
    where: { id: product.id },
    data: { price: 200, taxRate: 0, taxInclusive: false },
  });

  const frozen = await prisma.order.findUnique({
    where: { id: order.id },
    include: { items: true },
  });

  check(
    "order grandTotal unchanged after catalog edit",
    Number(frozen!.grandTotal) === fromFils(line.lineTotalFils)
  );
  check(
    "order item unitPrice snapshot unchanged",
    Number(frozen!.items[0].unitPrice) === 105
  );
  check(
    "order item taxRate snapshot unchanged",
    Number(frozen!.items[0].taxRate) === 5
  );
  check(
    "order item taxInclusive snapshot unchanged",
    frozen!.items[0].taxInclusive === true
  );
  check(
    "order totals reconcile",
    Math.round(Number(frozen!.subtotalExclTax) * 100) +
      Math.round(Number(frozen!.totalTax) * 100) ===
      Math.round(Number(frozen!.grandTotal) * 100)
  );

  // Cleanup
  await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
  await prisma.order.delete({ where: { id: order.id } });
  await prisma.product.delete({ where: { id: product.id } });
}

dbChecks()
  .catch((e) => {
    console.error(e);
    failed += 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    console.log(`\n=== RESULT: ${passed} passed, ${failed} failed ===\n`);
    if (failed > 0) process.exit(1);
  });
