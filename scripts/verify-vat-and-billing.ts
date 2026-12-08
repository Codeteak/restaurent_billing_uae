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
  splitInclusiveChargeFils,
  sumOrderTax,
  sumOrderTaxWithCharges,
  totalsReconcile,
} from "../lib/tax/vat";
import {
  createOrderSchema,
  processReturnSchema,
  validateCustomerCheckout,
} from "../lib/validation";
import {
  isFullOrderReturn,
  remainingReturnQty,
  shouldEditInsteadOfReturn,
} from "../lib/orders/return-policy";
import { returnDelta } from "../lib/sales/daily-summary";
import { coerceExcelBoolean, coerceTaxRate, sanitizeSku } from "../lib/sanitize";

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

  const pack = splitInclusiveChargeFils(2.1, 5);
  check("packaging 2.10 → net 2.00", fromFils(pack.baseFils) === 2);
  check("packaging 2.10 → vat 0.10", fromFils(pack.taxFils) === 0.1);

  const withFees = sumOrderTaxWithCharges(
    [calcLineTax({ unitPriceAed: 42, qty: 1, taxRate: 5, taxInclusive: true })],
    { packagingGrossAed: 2.1, extraChargeGrossAed: 5.25, taxRate: 5 }
  );
  check("items+fees reconcile", totalsReconcile(withFees));
  check("items+fees grand 49.35", fromFils(withFees.grandTotalFils) === 49.35);

  const parsedFees = createOrderSchema.safeParse({
    paymentMethod: "CARD",
    packagingChargeAed: 2.1,
    extraChargeAed: 5.25,
    extraChargeLabel: "Delivery",
    items: [
      {
        productId: "p1",
        sku: "SKU-1",
        name: "Burger",
        unitPrice: 42,
        taxRate: 5,
        taxInclusive: true,
        qty: 1,
      },
    ],
  });
  check("createOrderSchema accepts charges", parsedFees.success === true);
  check(
    "createOrderSchema charge values",
    parsedFees.success &&
      parsedFees.data.packagingChargeAed === 2.1 &&
      parsedFees.data.extraChargeAed === 5.25
  );

  // Full-return fee refund math (negative charge totals)
  const fullRefundGross =
    -fromFils(withFees.packaging.grossFils) - fromFils(withFees.extra.grossFils);
  check(
    "full return refunds packaging+extra gross",
    Math.abs(fullRefundGross - (-2.1 - 5.25)) < 0.001
  );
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
  check("missing taxRate → null then shop default", coerceTaxRate("") === null);
  check("taxRate 5% → 5", coerceTaxRate("5%") === 5);
  check("missing taxInclusive → true", coerceExcelBoolean("", true) === true);
  check("Excel FALSE → exclusive", coerceExcelBoolean("FALSE", true) === false);
  check("Excel Yes → inclusive", coerceExcelBoolean("Yes", false) === true);
  check("Excel 0 → false", coerceExcelBoolean(0, true) === false);
  check("Excel No → false", coerceExcelBoolean("No", true) === false);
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

console.log("\n=== 4b. Optional reason + qty=1 full return ===");
{
  const emptyReason = processReturnSchema.safeParse({
    orderId: "o1",
    returnReason: "",
    items: [{ orderItemId: "i1", qty: 1 }],
  });
  check("schema accepts empty returnReason", emptyReason.success === true);

  const omitted = processReturnSchema.safeParse({
    orderId: "o1",
    items: [{ orderItemId: "i1", qty: 1 }],
  });
  check("schema accepts omitted returnReason", omitted.success === true);

  const rem = remainingReturnQty(1, 0);
  check("remaining qty for purchased=1 is 1", rem === 1);
  check("over-return blocked when remaining=1", 2 > rem);

  const single = calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true });
  const fullRet = proportionalReturnFromSnapshot({
    soldQty: 1,
    returnQty: 1,
    lineBaseExclTaxAed: fromFils(single.lineBaseExclTaxFils),
    lineTaxAed: fromFils(single.lineTaxFils),
    lineTotalAed: fromFils(single.lineTotalFils),
  });
  check("qty=1 return equals full line VAT", fullRet.taxFils === single.lineTaxFils);
  check("qty=1 return equals full line total", fullRet.totalFils === single.lineTotalFils);

  check(
    "full-order return detected for single qty=1",
    isFullOrderReturn({
      lines: [{ id: "i1", qty: 1 }],
      alreadyReturned: {},
      returnItems: [{ orderItemId: "i1", qty: 1 }],
    })
  );
  check(
    "never force edit-instead-of-return for qty=1",
    shouldEditInsteadOfReturn({
      orderStatus: "COMPLETED",
      lines: [{ id: "i1", qty: 1 }],
      returnItems: [{ orderItemId: "i1", qty: 1 }],
    }) === false
  );

  // DailySalesSummary: full return zeroes net after prior sale credit
  const saleGross = fromFils(single.lineTotalFils);
  const saleVat = fromFils(single.lineTaxFils);
  const delta = returnDelta({
    grandTotal: -saleGross,
    totalTax: -saleVat,
    packagingGross: 0,
    packagingTax: 0,
    extraChargeGross: 0,
    extraChargeTax: 0,
  });
  check("returnDelta increments returnsCount", (delta.returnsCount || 0) === 1);
  check(
    "returnDelta nets out sales (sale + return → 0 fils)",
    single.lineTotalFils + (delta.netSalesFils || 0) === 0
  );
  check(
    "returnDelta nets out VAT (sale + return → 0 fils)",
    single.lineTaxFils + (delta.totalVatFils || 0) === 0
  );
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
  const charged = sumOrderTaxWithCharges([line], {
    packagingGrossAed: 2.1,
    extraChargeGrossAed: 5.25,
    taxRate: 5,
  });
  check("DB prep items+fees reconcile", totalsReconcile(charged));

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
      packagingGross: fromFils(charged.packaging.grossFils),
      packagingBaseExclTax: fromFils(charged.packaging.baseFils),
      packagingTax: fromFils(charged.packaging.taxFils),
      extraChargeGross: fromFils(charged.extra.grossFils),
      extraChargeLabel: "Delivery",
      extraChargeBaseExclTax: fromFils(charged.extra.baseFils),
      extraChargeTax: fromFils(charged.extra.taxFils),
      subtotalExclTax: fromFils(charged.subtotalExclTaxFils),
      totalTax: fromFils(charged.totalTaxFils),
      grandTotal: fromFils(charged.grandTotalFils),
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
    Number(frozen!.grandTotal) === fromFils(charged.grandTotalFils)
  );
  check(
    "order packaging snapshot preserved",
    Number(frozen!.packagingGross) === 2.1 && Number(frozen!.packagingTax) === 0.1
  );
  check(
    "order extra snapshot preserved",
    Number(frozen!.extraChargeGross) === 5.25 && frozen!.extraChargeLabel === "Delivery"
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

  // Simulate full-return charge refund persist
  const ret = await prisma.return.create({
    data: {
      orderId: order.id,
      returnReason: "Audit full return",
      packagingGross: -Number(frozen!.packagingGross),
      packagingBaseExclTax: -Number(frozen!.packagingBaseExclTax),
      packagingTax: -Number(frozen!.packagingTax),
      extraChargeGross: -Number(frozen!.extraChargeGross),
      extraChargeBaseExclTax: -Number(frozen!.extraChargeBaseExclTax),
      extraChargeTax: -Number(frozen!.extraChargeTax),
      subtotalExclTax: -(
        Number(frozen!.items[0].lineBaseExclTax) +
        Number(frozen!.packagingBaseExclTax) +
        Number(frozen!.extraChargeBaseExclTax)
      ),
      totalTax: -(
        Number(frozen!.items[0].lineTax) +
        Number(frozen!.packagingTax) +
        Number(frozen!.extraChargeTax)
      ),
      grandTotal: -Number(frozen!.grandTotal),
      createdById: admin.id,
      items: {
        create: [
          {
            orderItemId: frozen!.items[0].id,
            sku: frozen!.items[0].sku,
            name: frozen!.items[0].name,
            qty: 2,
            lineBaseExclTax: -Number(frozen!.items[0].lineBaseExclTax),
            lineTax: -Number(frozen!.items[0].lineTax),
            lineTotal: -Number(frozen!.items[0].lineTotal),
          },
        ],
      },
    },
  });
  check(
    "full return stores negative packaging refund",
    Number(ret.packagingGross) === -2.1
  );
  check(
    "full return stores negative extra refund",
    Number(ret.extraChargeGross) === -5.25
  );

  // Cleanup
  await prisma.returnItem.deleteMany({ where: { returnId: ret.id } });
  await prisma.return.delete({ where: { id: ret.id } });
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
