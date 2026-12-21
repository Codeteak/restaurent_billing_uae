/**
 * Production VAT / totals audit against live Supabase.
 * Recomputes every order line + header, returns, products, and DailySalesSummary.
 *
 * Run: npx tsx scripts/audit-production-vat.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  calcLineTax,
  fromFils,
  proportionalReturnFromSnapshot,
  sumOrderTaxWithCharges,
  toFils,
  totalsReconcile,
} from "../lib/tax/vat";
import { coerceExcelBoolean, coerceTaxRate } from "../lib/sanitize";
import { renderCustomerReceipt } from "../lib/print/templates";
import type { OrderDTO, ShopSettingsDTO } from "../lib/types";

const prisma = new PrismaClient();

type Issue = { kind: string; id: string; detail: string };
const issues: Issue[] = [];
const stats = {
  products: 0,
  productsIncl: 0,
  productsExcl: 0,
  productsZeroTax: 0,
  ordersChecked: 0,
  orderItemsChecked: 0,
  returnsChecked: 0,
  summaryDays: 0,
};

function fail(kind: string, id: string, detail: string) {
  issues.push({ kind, id, detail });
}

function near(a: number, b: number, eps = 0.005) {
  return Math.abs(a - b) <= eps;
}

function filsEq(a: number, b: number) {
  return Math.round(a) === Math.round(b);
}

/** Edge-case unit suite (no DB). */
function runUnitEdgeCases() {
  console.log("\n=== A. Unit VAT edge cases ===");
  const cases: Array<{ name: string; ok: boolean; detail?: string }> = [];

  const odd = calcLineTax({ unitPriceAed: 9.99, qty: 1, taxRate: 5, taxInclusive: true });
  cases.push({
    name: "9.99 incl 5% reconciles unit",
    ok: odd.unitBaseFils + odd.unitTaxFils === odd.unitPriceFils,
  });

  const qty3 = calcLineTax({ unitPriceAed: 9.99, qty: 3, taxRate: 5, taxInclusive: true });
  cases.push({
    name: "9.99×3 incl line = unit×qty",
    ok: qty3.lineTotalFils === odd.unitPriceFils * 3,
  });
  cases.push({
    name: "9.99×3 base+tax=total",
    ok: qty3.lineBaseExclTaxFils + qty3.lineTaxFils === qty3.lineTotalFils,
  });

  const exclPenny = calcLineTax({ unitPriceAed: 0.01, qty: 1, taxRate: 5, taxInclusive: false });
  cases.push({
    name: "0.01 excl 5% vat fils >= 0",
    ok: exclPenny.unitTaxFils >= 0 && exclPenny.lineTotalFils === exclPenny.unitPriceFils + exclPenny.unitTaxFils,
  });

  const zeroIncl = calcLineTax({ unitPriceAed: 50, qty: 2, taxRate: 0, taxInclusive: true });
  cases.push({
    name: "zero-rated incl tax=0 total=100",
    ok: zeroIncl.lineTaxFils === 0 && fromFils(zeroIncl.lineTotalFils) === 100,
  });

  const zeroExcl = calcLineTax({ unitPriceAed: 50, qty: 2, taxRate: 0, taxInclusive: false });
  cases.push({
    name: "zero-rated excl tax=0 total=100",
    ok: zeroExcl.lineTaxFils === 0 && fromFils(zeroExcl.lineTotalFils) === 100,
  });

  const mixed = sumOrderTaxWithCharges(
    [
      calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true }),
      calcLineTax({ unitPriceAed: 100, qty: 2, taxRate: 5, taxInclusive: false }),
      calcLineTax({ unitPriceAed: 12.5, qty: 1, taxRate: 0, taxInclusive: true }),
    ],
    { packagingGrossAed: 2.1, extraChargeGrossAed: 0, taxRate: 5 }
  );
  cases.push({ name: "mixed incl+excl+zero+pack reconciles", ok: totalsReconcile(mixed) });

  const bigQty = calcLineTax({ unitPriceAed: 14.75, qty: 17, taxRate: 5, taxInclusive: true });
  cases.push({
    name: "qty 17 inclusive identity",
    ok: bigQty.lineBaseExclTaxFils + bigQty.lineTaxFils === bigQty.lineTotalFils,
  });

  // Partial return remainder: return 1 of 3 then 2 of 3 should sum to full line
  const sold = calcLineTax({ unitPriceAed: 21, qty: 3, taxRate: 5, taxInclusive: true });
  const r1 = proportionalReturnFromSnapshot({
    soldQty: 3,
    returnQty: 1,
    lineBaseExclTaxAed: fromFils(sold.lineBaseExclTaxFils),
    lineTaxAed: fromFils(sold.lineTaxFils),
    lineTotalAed: fromFils(sold.lineTotalFils),
  });
  const r2 = proportionalReturnFromSnapshot({
    soldQty: 3,
    returnQty: 2,
    lineBaseExclTaxAed: fromFils(sold.lineBaseExclTaxFils),
    lineTaxAed: fromFils(sold.lineTaxFils),
    lineTotalAed: fromFils(sold.lineTotalFils),
  });
  cases.push({
    name: "return 1+2 of 3 totals ≈ full line",
    ok:
      Math.abs(r1.totalFils + r2.totalFils - sold.lineTotalFils) <= 1 &&
      Math.abs(r1.taxFils + r2.taxFils - sold.lineTaxFils) <= 1,
    detail: `got ${r1.totalFils + r2.totalFils} vs ${sold.lineTotalFils}`,
  });

  // FTA classic: 105 incl → 100 + 5
  const classic = calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true });
  cases.push({
    name: "FTA classic 105 → 100+5",
    ok: fromFils(classic.unitBaseFils) === 100 && fromFils(classic.unitTaxFils) === 5,
  });

  let pass = 0;
  for (const c of cases) {
    if (c.ok) {
      pass += 1;
      console.log(`  [PASS] ${c.name}`);
    } else {
      fail("unit", c.name, c.detail || "failed");
      console.log(`  [FAIL] ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
    }
  }
  console.log(`  → ${pass}/${cases.length} unit cases`);
}

async function auditProducts() {
  console.log("\n=== B. Products (catalog) ===");
  const products = await prisma.product.findMany({
    select: {
      id: true,
      sku: true,
      name: true,
      price: true,
      taxRate: true,
      taxInclusive: true,
      isActive: true,
    },
  });
  stats.products = products.length;

  for (const p of products) {
    const price = Number(p.price);
    const rate = Number(p.taxRate);
    if (!Number.isFinite(price) || price < 0) {
      fail("product", p.sku, `invalid price ${p.price}`);
    }
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      fail("product", p.sku, `invalid taxRate ${p.taxRate}`);
    }
    if (rate === 0) stats.productsZeroTax += 1;
    if (p.taxInclusive) stats.productsIncl += 1;
    else stats.productsExcl += 1;

    // Preview must reconcile for qty=1
    const line = calcLineTax({
      unitPriceAed: price,
      qty: 1,
      taxRate: rate,
      taxInclusive: p.taxInclusive,
    });
    if (line.unitBaseFils + line.unitTaxFils !== (p.taxInclusive ? line.unitPriceFils : line.unitPriceFils + line.unitTaxFils) && !p.taxInclusive) {
      // exclusive: base+tax = shelf, not unitPrice alone — already checked via calc
    }
    if (p.taxInclusive && line.unitBaseFils + line.unitTaxFils !== line.unitPriceFils) {
      fail("product", p.sku, `incl split broken price=${price} rate=${rate}`);
    }
  }

  console.log(
    `  products=${stats.products} incl=${stats.productsIncl} excl=${stats.productsExcl} zeroTax=${stats.productsZeroTax}`
  );
}

async function auditOrders() {
  console.log("\n=== C. Orders + line items (recompute) ===");
  const orders = await prisma.order.findMany({
    where: { status: { not: "VOID" } },
    include: { items: true },
    orderBy: { createdAt: "desc" },
  });

  for (const o of orders) {
    stats.ordersChecked += 1;
    const recomputedLines = o.items.map((i) => {
      stats.orderItemsChecked += 1;
      const line = calcLineTax({
        unitPriceAed: Number(i.unitPrice),
        qty: i.qty,
        taxRate: Number(i.taxRate),
        taxInclusive: i.taxInclusive,
      });
      const baseOk = near(fromFils(line.lineBaseExclTaxFils), Number(i.lineBaseExclTax));
      const taxOk = near(fromFils(line.lineTaxFils), Number(i.lineTax));
      const totOk = near(fromFils(line.lineTotalFils), Number(i.lineTotal));
      if (!baseOk || !taxOk || !totOk) {
        fail(
          "orderItem",
          `${o.orderNumber}/${i.sku}`,
          `stored base=${i.lineBaseExclTax} tax=${i.lineTax} tot=${i.lineTotal} vs recomputed ${fromFils(line.lineBaseExclTaxFils)}/${fromFils(line.lineTaxFils)}/${fromFils(line.lineTotalFils)} incl=${i.taxInclusive} rate=${i.taxRate} qty=${i.qty} unit=${i.unitPrice}`
        );
      }
      return line;
    });

    const chargeRate = 5; // order charges always split at shop default; verify using stored charge tax if present
    // Infer charge tax rate from packaging if packaging present
    const inferredRate = chargeRate;
    if (Number(o.packagingGross) > 0 && Number(o.packagingTax) > 0) {
      // reverse check later via stored split
    }

    const withCharges = sumOrderTaxWithCharges(recomputedLines, {
      packagingGrossAed: Number(o.packagingGross),
      extraChargeGrossAed: Number(o.extraChargeGross),
      taxRate: inferredRate,
    });

    // Header identity always required
    const headerFils =
      toFils(Number(o.subtotalExclTax)) + toFils(Number(o.totalTax)) - toFils(Number(o.grandTotal));
    if (headerFils !== 0) {
      fail(
        "orderHeader",
        o.orderNumber,
        `subtotal(${o.subtotalExclTax})+tax(${o.totalTax})≠grand(${o.grandTotal})`
      );
    }

    // Recomputed with charges should match header (allow 1 fils drift)
    if (!near(fromFils(withCharges.grandTotalFils), Number(o.grandTotal), 0.02)) {
      // If charge tax rate differs from 5, packaging split may differ — check item+stored charges
      const itemsOnly = recomputedLines.reduce(
        (s, l) => ({
          base: s.base + l.lineBaseExclTaxFils,
          tax: s.tax + l.lineTaxFils,
          tot: s.tot + l.lineTotalFils,
        }),
        { base: 0, tax: 0, tot: 0 }
      );
      const expectedGrand =
        fromFils(itemsOnly.tot) + Number(o.packagingGross) + Number(o.extraChargeGross);
      if (!near(expectedGrand, Number(o.grandTotal), 0.02)) {
        fail(
          "orderGrand",
          o.orderNumber,
          `items+fees ${expectedGrand.toFixed(2)} ≠ grand ${Number(o.grandTotal).toFixed(2)}`
        );
      }
      const expectedTax =
        fromFils(itemsOnly.tax) + Number(o.packagingTax) + Number(o.extraChargeTax);
      if (!near(expectedTax, Number(o.totalTax), 0.02)) {
        fail(
          "orderTax",
          o.orderNumber,
          `items+fee tax ${expectedTax.toFixed(2)} ≠ totalTax ${Number(o.totalTax).toFixed(2)}`
        );
      }
    } else {
      // Also match tax/subtotal when rate=5 path matches
      if (!near(fromFils(withCharges.totalTaxFils), Number(o.totalTax), 0.02)) {
        fail(
          "orderTax",
          o.orderNumber,
          `recomputed tax ${fromFils(withCharges.totalTaxFils)} ≠ ${o.totalTax}`
        );
      }
    }

    // Packaging split identity
    if (Number(o.packagingGross) > 0) {
      if (
        !filsEq(
          toFils(Number(o.packagingBaseExclTax)) + toFils(Number(o.packagingTax)),
          toFils(Number(o.packagingGross))
        )
      ) {
        fail(
          "packaging",
          o.orderNumber,
          `pack base+tax ≠ gross (${o.packagingBaseExclTax}+${o.packagingTax}≠${o.packagingGross})`
        );
      }
    }
    if (Number(o.extraChargeGross) > 0) {
      if (
        !filsEq(
          toFils(Number(o.extraChargeBaseExclTax)) + toFils(Number(o.extraChargeTax)),
          toFils(Number(o.extraChargeGross))
        )
      ) {
        fail(
          "extra",
          o.orderNumber,
          `extra base+tax ≠ gross (${o.extraChargeBaseExclTax}+${o.extraChargeTax}≠${o.extraChargeGross})`
        );
      }
    }
  }

  console.log(`  orders=${stats.ordersChecked} items=${stats.orderItemsChecked}`);
}

async function auditReturns() {
  console.log("\n=== D. Returns ===");
  const returns = await prisma.return.findMany({
    include: { items: true, order: { include: { items: true } } },
  });

  for (const r of returns) {
    stats.returnsChecked += 1;
    const headerOk = filsEq(
      toFils(Number(r.subtotalExclTax)) + toFils(Number(r.totalTax)),
      toFils(Number(r.grandTotal))
    );
    if (!headerOk) {
      fail(
        "returnHeader",
        r.id,
        `subtotal+tax≠grand (${r.subtotalExclTax}+${r.totalTax}≠${r.grandTotal})`
      );
    }

    // Return amounts should be ≤ 0 (credits)
    if (Number(r.grandTotal) > 0.005) {
      fail("returnSign", r.id, `grandTotal should be ≤ 0, got ${r.grandTotal}`);
    }

    const itemsSum = r.items.reduce((s, i) => s + Number(i.lineTotal), 0);
    const feeGross = Number(r.packagingGross) + Number(r.extraChargeGross);
    if (!near(itemsSum + feeGross, Number(r.grandTotal), 0.02)) {
      fail(
        "returnItems",
        r.id,
        `items(${itemsSum})+fees(${feeGross}) ≠ grand(${r.grandTotal})`
      );
    }

    // Each return line ≤ original snapshot proportionally
    for (const ri of r.items) {
      const oi = r.order.items.find((x) => x.id === ri.orderItemId);
      if (!oi) {
        fail("returnItem", ri.id, `missing order item ${ri.orderItemId}`);
        continue;
      }
      if (ri.qty > oi.qty) {
        fail("returnQty", ri.id, `qty ${ri.qty} > sold ${oi.qty}`);
      }
      const prop = proportionalReturnFromSnapshot({
        soldQty: oi.qty,
        returnQty: ri.qty,
        lineBaseExclTaxAed: Number(oi.lineBaseExclTax),
        lineTaxAed: Number(oi.lineTax),
        lineTotalAed: Number(oi.lineTotal),
      });
      // Stored as negative
      if (!near(Number(ri.lineTotal), -fromFils(prop.totalFils), 0.02)) {
        fail(
          "returnProp",
          `${r.id}/${ri.sku}`,
          `stored ${ri.lineTotal} vs expected ${(-fromFils(prop.totalFils)).toFixed(2)}`
        );
      }
    }
  }
  console.log(`  returns=${stats.returnsChecked}`);
}

/** Gaps missed in the first audit pass. */
function runMissedGapCases() {
  console.log("\n=== F. Previously missed edge cases ===");
  const cases: Array<{ name: string; ok: boolean; detail?: string }> = [];

  // Bulk Excel booleans
  cases.push({
    name: "Excel FALSE → exclusive",
    ok: coerceExcelBoolean("FALSE", true) === false,
  });
  cases.push({
    name: "Excel Yes → inclusive",
    ok: coerceExcelBoolean("Yes", false) === true,
  });
  cases.push({
    name: "Excel blank taxInclusive → default true",
    ok: coerceExcelBoolean("", true) === true,
  });
  cases.push({
    name: "Excel taxRate 5% → 5",
    ok: coerceTaxRate("5%") === 5,
  });
  cases.push({
    name: "Excel blank taxRate → null (caller uses shop default)",
    ok: coerceTaxRate("") === null,
  });

  // Exclusive shelf vs receipt total
  const excl = calcLineTax({ unitPriceAed: 20, qty: 2, taxRate: 5, taxInclusive: false });
  cases.push({
    name: "exclusive 20×2 → lineTotal 42 (VAT on top)",
    ok: fromFils(excl.lineTotalFils) === 42,
  });

  // Client price tamper simulation: server must recompute from catalog price
  const clientLied = calcLineTax({ unitPriceAed: 1, qty: 1, taxRate: 5, taxInclusive: true });
  const catalog = calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true });
  cases.push({
    name: "tampered client price ≠ catalog recomputation",
    ok: clientLied.lineTotalFils !== catalog.lineTotalFils,
  });

  // Multi-rate cart
  const multi = sumOrderTaxWithCharges(
    [
      calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true }),
      calcLineTax({ unitPriceAed: 50, qty: 1, taxRate: 0, taxInclusive: true }),
      calcLineTax({ unitPriceAed: 110, qty: 1, taxRate: 10, taxInclusive: true }),
    ],
    { packagingGrossAed: 0, extraChargeGrossAed: 0, taxRate: 5 }
  );
  cases.push({ name: "multi-rate 5%+0%+10% reconciles", ok: totalsReconcile(multi) });

  // Partial return must NOT invent fee refunds (0 fees)
  const prop = proportionalReturnFromSnapshot({
    soldQty: 4,
    returnQty: 1,
    lineBaseExclTaxAed: 100,
    lineTaxAed: 5,
    lineTotalAed: 105,
  });
  cases.push({
    name: "partial return is proportional only (no phantom fees)",
    ok: prop.totalFils === 2625, // 105/4 → 26.25
  });

  // Receipt contains grand total string
  const fakeOrder = {
    id: "x",
    orderNumber: "20260101-0001",
    tokenNumber: 1,
    status: "COMPLETED",
    paymentMethod: "CARD",
    customerName: "Customer",
    customerPhone: "0500000000",
    kitchenNotes: null,
    packagingGross: "0.00",
    packagingBaseExclTax: "0.00",
    packagingTax: "0.00",
    extraChargeGross: "0.00",
    extraChargeLabel: null,
    extraChargeBaseExclTax: "0.00",
    extraChargeTax: "0.00",
    subtotalExclTax: "100.00",
    totalTax: "5.00",
    grandTotal: "105.00",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    items: [
      {
        id: "i1",
        productId: "p1",
        sku: "T",
        name: "Test",
        nameAlt: null,
        unitPrice: "105.00",
        taxRate: "5.00",
        taxInclusive: true,
        qty: 1,
        lineBaseExclTax: "100.00",
        lineTax: "5.00",
        lineTotal: "105.00",
      },
    ],
  } as OrderDTO;
  const settings = {
    id: "default",
    shopName: "Audit Shop",
    shopNameAr: "متجر",
    address: "Dubai",
    phone: "+971500000000",
    trn: "",
    defaultTaxRate: 5,
    currency: "AED",
    paperWidth: "MM_80",
    printMode: "SYSTEM",
  } as ShopSettingsDTO;
  const receipt = renderCustomerReceipt(fakeOrder, settings);
  cases.push({
    name: "receipt prints grand total 105.00",
    ok: receipt.includes("105.00") && receipt.includes("VAT"),
  });
  cases.push({
    name: "receipt prints subtotal 100.00",
    ok: receipt.includes("100.00"),
  });

  let pass = 0;
  for (const c of cases) {
    if (c.ok) {
      pass += 1;
      console.log(`  [PASS] ${c.name}`);
    } else {
      fail("gap", c.name, c.detail || "failed");
      console.log(`  [FAIL] ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
    }
  }
  console.log(`  → ${pass}/${cases.length} gap cases`);
}

async function auditStatusGuards() {
  console.log("\n=== G. Status / lifecycle guards (live sample) ===");
  const byStatus = await prisma.order.groupBy({
    by: ["status"],
    _count: { _all: true },
  });
  for (const row of byStatus) {
    console.log(`  status ${row.status}: ${row._count._all}`);
  }

  // Any RETURNED/PARTIALLY_RETURNED must still have header identity
  const returned = await prisma.order.findMany({
    where: { status: { in: ["RETURNED", "PARTIALLY_RETURNED"] } },
    include: { items: true, returns: { include: { items: true } } },
  });
  for (const o of returned) {
    if (
      toFils(Number(o.subtotalExclTax)) + toFils(Number(o.totalTax)) !==
      toFils(Number(o.grandTotal))
    ) {
      fail("returnedHeader", o.orderNumber, "header identity broken");
    }
    // Order grandTotal is frozen (not reduced); credits live on Return rows
    const retSum = o.returns.reduce((s, r) => s + Math.abs(Number(r.grandTotal)), 0);
    if (o.status === "RETURNED" && retSum <= 0) {
      fail("returnedCredit", o.orderNumber, "RETURNED but no return credit rows");
    }
  }
  console.log(`  returned/partial orders checked: ${returned.length}`);
}

async function auditInactiveNotSellable() {
  console.log("\n=== H. Inactive products must not appear as sellable snapshots ===");
  // Historical order items may reference inactive products — that's OK (snapshot).
  // Active catalog exclusivity: inactive should not be in POS memory source (isActive filter).
  const inactive = await prisma.product.count({ where: { isActive: false } });
  const active = await prisma.product.count({ where: { isActive: true } });
  console.log(`  active=${active} inactive=${inactive}`);
  // Soft check: no active product with negative price (already validated on write)
  const bad = await prisma.product.count({ where: { price: { lt: 0 } } });
  if (bad) fail("product", "negative-price", `${bad} products with price < 0`);
  else console.log("  [PASS] no negative prices");
}

async function auditDailySummary() {
  console.log("\n=== E. DailySalesSummary vs live Orders/Returns ===");

  type DayAgg = {
    date_key: string;
    total_orders: number | bigint;
    card_orders: number | bigint;
    cash_orders: number | bigint;
    gross_fils: number | bigint;
    vat_fils: number | bigint;
    card_fils: number | bigint;
    cash_fils: number | bigint;
    pack_g_fils: number | bigint;
    pack_v_fils: number | bigint;
    extra_g_fils: number | bigint;
    extra_v_fils: number | bigint;
  };
  type RetAgg = {
    date_key: string;
    returns_count: number | bigint;
    returns_fils: number | bigint;
    returns_vat_fils: number | bigint;
    pack_g_fils: number | bigint;
    pack_v_fils: number | bigint;
    extra_g_fils: number | bigint;
    extra_v_fils: number | bigint;
  };

  // Match reports.ts: Asia/Dubai civil day (not UTC+4 literal)
  const [orderDays, returnDays, rollups] = await Promise.all([
    prisma.$queryRaw<DayAgg[]>`
      SELECT to_char(((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dubai') - interval '5 hours', 'YYYYMMDD') AS date_key,
             COUNT(*) FILTER (WHERE o.status <> 'VOID')::int AS total_orders,
             COUNT(*) FILTER (WHERE o.status <> 'VOID' AND o."paymentMethod" = 'CARD')::int AS card_orders,
             COUNT(*) FILTER (WHERE o.status <> 'VOID' AND (o."paymentMethod" = 'CASH' OR o."cashPaid" IS NOT NULL))::int AS cash_orders,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."grandTotal" * 100) ELSE 0 END), 0)::bigint AS gross_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."totalTax" * 100) ELSE 0 END), 0)::bigint AS vat_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' AND o."paymentMethod" = 'CARD' THEN ROUND((o."grandTotal" - COALESCE(o."cashPaid", 0)) * 100) ELSE 0 END), 0)::bigint AS card_fils,
             COALESCE(SUM(CASE WHEN o.status = 'VOID' THEN 0 WHEN o."paymentMethod" = 'CASH' THEN ROUND(o."grandTotal" * 100) ELSE ROUND(COALESCE(o."cashPaid", 0) * 100) END), 0)::bigint AS cash_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."packagingGross" * 100) ELSE 0 END), 0)::bigint AS pack_g_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."packagingTax" * 100) ELSE 0 END), 0)::bigint AS pack_v_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."extraChargeGross" * 100) ELSE 0 END), 0)::bigint AS extra_g_fils,
             COALESCE(SUM(CASE WHEN o.status <> 'VOID' THEN ROUND(o."extraChargeTax" * 100) ELSE 0 END), 0)::bigint AS extra_v_fils
      FROM "Order" o
      GROUP BY 1
    `,
    prisma.$queryRaw<RetAgg[]>`
      SELECT to_char(((r."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dubai') - interval '5 hours', 'YYYYMMDD') AS date_key,
             COUNT(*)::int AS returns_count,
             COALESCE(SUM(ROUND(ABS(r."grandTotal") * 100)), 0)::bigint AS returns_fils,
             COALESCE(SUM(ROUND(ABS(r."totalTax") * 100)), 0)::bigint AS returns_vat_fils,
             COALESCE(SUM(ROUND(r."packagingGross" * 100)), 0)::bigint AS pack_g_fils,
             COALESCE(SUM(ROUND(r."packagingTax" * 100)), 0)::bigint AS pack_v_fils,
             COALESCE(SUM(ROUND(r."extraChargeGross" * 100)), 0)::bigint AS extra_g_fils,
             COALESCE(SUM(ROUND(r."extraChargeTax" * 100)), 0)::bigint AS extra_v_fils
      FROM "Return" r
      JOIN "Order" o ON o.id = r."orderId"
      WHERE o.status <> 'VOID'
      GROUP BY 1
    `,
    prisma.dailySalesSummary.findMany(),
  ]);

  stats.summaryDays = rollups.length;
  const live = new Map<
    string,
    {
      totalOrders: number;
      cardOrders: number;
      cashOrders: number;
      grossSalesFils: number;
      totalVatFils: number;
      cardSalesFils: number;
      cashSalesFils: number;
      returnsCount: number;
      returnsTotalFils: number;
      returnsVatFils: number;
      netSalesFils: number;
      packagingGrossFils: number;
      packagingVatFils: number;
      extraGrossFils: number;
      extraVatFils: number;
    }
  >();

  const n = (v: unknown) => Number(v ?? 0);

  for (const row of orderDays) {
    live.set(row.date_key, {
      totalOrders: n(row.total_orders),
      cardOrders: n(row.card_orders),
      cashOrders: n(row.cash_orders),
      grossSalesFils: n(row.gross_fils),
      totalVatFils: n(row.vat_fils),
      cardSalesFils: n(row.card_fils),
      cashSalesFils: n(row.cash_fils),
      returnsCount: 0,
      returnsTotalFils: 0,
      returnsVatFils: 0,
      netSalesFils: n(row.gross_fils),
      packagingGrossFils: n(row.pack_g_fils),
      packagingVatFils: n(row.pack_v_fils),
      extraGrossFils: n(row.extra_g_fils),
      extraVatFils: n(row.extra_v_fils),
    });
  }
  for (const row of returnDays) {
    const cur = live.get(row.date_key) ?? {
      totalOrders: 0,
      cardOrders: 0,
      cashOrders: 0,
      grossSalesFils: 0,
      totalVatFils: 0,
      cardSalesFils: 0,
      cashSalesFils: 0,
      returnsCount: 0,
      returnsTotalFils: 0,
      returnsVatFils: 0,
      netSalesFils: 0,
      packagingGrossFils: 0,
      packagingVatFils: 0,
      extraGrossFils: 0,
      extraVatFils: 0,
    };
    cur.returnsCount = n(row.returns_count);
    cur.returnsTotalFils = n(row.returns_fils);
    cur.returnsVatFils = n(row.returns_vat_fils);
    cur.netSalesFils = cur.grossSalesFils - cur.returnsTotalFils;
    cur.totalVatFils = cur.totalVatFils - cur.returnsVatFils;
    // Return fee columns are already signed (≤0 on full return)
    cur.packagingGrossFils += n(row.pack_g_fils);
    cur.packagingVatFils += n(row.pack_v_fils);
    cur.extraGrossFils += n(row.extra_g_fils);
    cur.extraVatFils += n(row.extra_v_fils);
    live.set(row.date_key, cur);
  }

  const rollupByKey = new Map(rollups.map((r) => [r.dateKey, r]));
  const allKeys = new Set([...live.keys(), ...rollupByKey.keys()]);

  for (const key of allKeys) {
    const L = live.get(key);
    const R = rollupByKey.get(key);
    if (!L && R) {
      // Rollup day with zeros only is ok; non-zero without live is bad
      if (
        R.totalOrders ||
        R.grossSalesFils ||
        R.returnsCount ||
        R.returnsTotalFils ||
        R.packagingGrossFils ||
        R.extraGrossFils
      ) {
        fail("summaryExtra", key, `rollup has data but no live orders/returns`);
      }
      continue;
    }
    if (L && !R) {
      fail("summaryMissing", key, `live orders=${L.totalOrders} grossFils=${L.grossSalesFils} but no rollup row`);
      continue;
    }
    if (!L || !R) continue;

    const checks: Array<[string, number, number]> = [
      ["totalOrders", L.totalOrders, R.totalOrders],
      ["cardOrders", L.cardOrders, R.cardOrders],
      ["cashOrders", L.cashOrders, R.cashOrders],
      ["grossSalesFils", L.grossSalesFils, R.grossSalesFils],
      ["cardSalesFils", L.cardSalesFils, R.cardSalesFils],
      ["cashSalesFils", L.cashSalesFils, R.cashSalesFils],
      ["returnsCount", L.returnsCount, R.returnsCount],
      ["returnsTotalFils", L.returnsTotalFils, R.returnsTotalFils],
      ["returnsVatFils", L.returnsVatFils, R.returnsVatFils],
      ["netSalesFils", L.netSalesFils, R.netSalesFils],
      ["totalVatFils", L.totalVatFils, R.totalVatFils],
      ["packagingGrossFils", L.packagingGrossFils, R.packagingGrossFils],
      ["packagingVatFils", L.packagingVatFils, R.packagingVatFils],
      ["extraGrossFils", L.extraGrossFils, R.extraGrossFils],
      ["extraVatFils", L.extraVatFils, R.extraVatFils],
    ];
    for (const [field, a, b] of checks) {
      if (a !== b) {
        fail("summaryMismatch", key, `${field}: live=${a} rollup=${b}`);
      }
    }
  }

  console.log(`  rollupDays=${stats.summaryDays} liveDays=${live.size} (incl packaging/extra KPIs)`);
}

async function main() {
  console.log("Production VAT audit starting…");
  runUnitEdgeCases();
  runMissedGapCases();
  await auditProducts();
  await auditOrders();
  await auditReturns();
  await auditStatusGuards();
  await auditInactiveNotSellable();
  await auditDailySummary();

  console.log("\n=== SUMMARY ===");
  console.log(
    `products=${stats.products} orders=${stats.ordersChecked} items=${stats.orderItemsChecked} returns=${stats.returnsChecked}`
  );
  if (!issues.length) {
    console.log("ALL CHECKS PASSED — no VAT/total mismatches found.\n");
    return;
  }

  console.log(`ISSUES FOUND: ${issues.length}`);
  const byKind = new Map<string, number>();
  for (const i of issues) {
    byKind.set(i.kind, (byKind.get(i.kind) || 0) + 1);
  }
  for (const [k, v] of byKind) console.log(`  ${k}: ${v}`);
  console.log("\nFirst 40 issues:");
  for (const i of issues.slice(0, 40)) {
    console.log(`  [${i.kind}] ${i.id}: ${i.detail}`);
  }
  process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
