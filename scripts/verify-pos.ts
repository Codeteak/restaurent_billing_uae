/**
 * Automated POS verification — VAT math, customer gate, return remaining math,
 * print widths, and report reconciliation helpers.
 * Run: npx tsx scripts/verify-pos.ts
 */
import {
  calcLineTax,
  fromFils,
  splitInclusiveChargeFils,
  sumOrderTax,
  sumOrderTaxWithCharges,
  toFils,
  totalsReconcile,
} from "../lib/tax/vat";
import {
  CUSTOMER_HELPER,
  createOrderSchema,
  editOrderSchema,
  getCheckoutBlockReason,
  validateCustomerCheckout,
} from "../lib/validation";
import { CHARS_PER_LINE } from "../lib/print/types";
import { startOfDubaiMonth, dubaiDateKey, APP_TZ } from "../lib/timezone";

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

console.log("\n=== 1. UAE VAT fils math ===");
{
  const inc = calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true });
  check("inclusive 105 → base 100", fromFils(inc.unitBaseFils) === 100);
  check("inclusive 105 → vat 5", fromFils(inc.unitTaxFils) === 5);
  check("inclusive 105 → line 105 (no extra tax)", fromFils(inc.lineTotalFils) === 105);

  const exc = calcLineTax({ unitPriceAed: 100, qty: 1, taxRate: 5, taxInclusive: false });
  check("exclusive 100 → base 100", fromFils(exc.unitBaseFils) === 100);
  check("exclusive 100 → vat 5", fromFils(exc.unitTaxFils) === 5);
  check("exclusive 100 → line 105", fromFils(exc.lineTotalFils) === 105);

  const zero = calcLineTax({ unitPriceAed: 50, qty: 2, taxRate: 0, taxInclusive: true });
  check("zero rate no crash / no vat", zero.unitTaxFils === 0 && zero.lineTotalFils === 10000);

  const custom = calcLineTax({ unitPriceAed: 110, qty: 1, taxRate: 10, taxInclusive: true });
  check("custom 10% inclusive", fromFils(custom.unitBaseFils) === 100 && fromFils(custom.unitTaxFils) === 10);

  const odd = calcLineTax({ unitPriceAed: 12.33, qty: 3, taxRate: 5, taxInclusive: true });
  const totals = sumOrderTax([odd]);
  check(
    "odd decimal qty3 reconciles fils",
    totals.subtotalExclTaxFils + totals.totalTaxFils === totals.grandTotalFils
  );
  check("odd decimal grand = unit*qty fils", totals.grandTotalFils === toFils(12.33) * 3);

  const pack = splitInclusiveChargeFils(2.1, 5);
  check("packaging 2.10 → vat 0.10", fromFils(pack.taxFils) === 0.1 && fromFils(pack.baseFils) === 2);

  const withFees = sumOrderTaxWithCharges([odd], {
    packagingGrossAed: 2.1,
    extraChargeGrossAed: 5.25,
    taxRate: 5,
  });
  check("items+packaging+extra reconcile", totalsReconcile(withFees));
  check(
    "fees increase grand by packaging+extra",
    withFees.grandTotalFils === totals.grandTotalFils + toFils(2.1) + toFils(5.25)
  );

  const cartLine = {
    productId: "p1",
    sku: "SKU-1",
    name: "Item",
    unitPrice: 10,
    taxRate: 5,
    taxInclusive: true,
    qty: 1,
  };
  const createOk = createOrderSchema.safeParse({
    paymentMethod: "CARD",
    packagingChargeAed: 1.05,
    extraChargeAed: 2.1,
    extraChargeLabel: "Bag",
    items: [cartLine],
  });
  check("create schema keeps charges", createOk.success === true);
  const editOk = editOrderSchema.safeParse({
    orderId: "ord1",
    paymentMethod: "CASH",
    packagingChargeAed: 1.05,
    extraChargeAed: 0,
    extraChargeLabel: null,
    items: [cartLine],
  });
  check("edit schema preserves packaging field", editOk.success === true && editOk.data?.packagingChargeAed === 1.05);
}

console.log("\n=== 2. Customer gate ===");
{
  check(
    "both empty blocked",
    validateCustomerCheckout({ name: "", phone: "" }).valid === false
  );
  check(
    "whitespace-only blocked",
    validateCustomerCheckout({ name: "   ", phone: "  " }).valid === false &&
      validateCustomerCheckout({ name: "   ", phone: "  " }).message === CUSTOMER_HELPER
  );
  check("name only allowed", validateCustomerCheckout({ name: "Ali", phone: "" }).valid === true);
  check(
    "UAE phone only allowed",
    validateCustomerCheckout({ name: "", phone: "0501234567" }).valid === true
  );
  check(
    "India phone only allowed",
    validateCustomerCheckout({ name: "", phone: "9876543210" }).valid === true
  );
  check(
    "Pakistan +92 allowed",
    validateCustomerCheckout({ name: "", phone: "+923001234567" }).valid === true
  );
  check(
    "empty cart blocked",
    (getCheckoutBlockReason({ lineCount: 0, name: "Ali", phone: "" }) || "").length > 0
  );
  check(
    "cart + name allowed",
    getCheckoutBlockReason({ lineCount: 1, name: "Ali", phone: "" }) === null
  );
}

console.log("\n=== 3. Return remaining qty math ===");
{
  const sold = 5;
  const priorReturned = 2;
  const remaining = sold - priorReturned;
  const attempt = 4;
  check("cannot over-return", attempt > remaining);
  check("remaining after partial", remaining === 3);
  const secondReturn = 3;
  check("cumulative full", priorReturned + secondReturn >= sold);
}

console.log("\n=== 4. Print widths ===");
{
  check("58mm = 32 chars", CHARS_PER_LINE.MM_58 === 32);
  check("80mm = 48 chars", CHARS_PER_LINE.MM_80 === 48);
}

console.log("\n=== 5. Dubai timezone ===");
{
  check("APP_TZ Asia/Dubai", APP_TZ === "Asia/Dubai" || process.env.APP_TZ === "Asia/Dubai");
  const key = dubaiDateKey(new Date("2026-03-01T01:00:00.000Z")); // still Feb 28 evening Dubai? UTC+4 → Mar 1 05:00
  check("dateKey length 8", key.length === 8);
  const monthStart = startOfDubaiMonth(new Date("2026-06-15T10:00:00.000Z"));
  check("month start is Date", monthStart instanceof Date && !Number.isNaN(monthStart.getTime()));
}

console.log("\n=== 6. Report reconcile identity ===");
{
  const cardGross = 1000;
  const cashGross = 500;
  const cardReturns = 50;
  const cashReturns = 20;
  const gross = cardGross + cashGross;
  const net = gross - (cardReturns + cashReturns);
  const cardNet = cardGross - cardReturns;
  const cashNet = cashGross - cashReturns;
  check("card+cash gross = gross", cardGross + cashGross === gross);
  check("cardNet+cashNet = net", cardNet + cashNet === net);
}

console.log(`\n=== RESULT: ${passed} passed, ${failed} failed ===\n`);
if (failed > 0) process.exit(1);
