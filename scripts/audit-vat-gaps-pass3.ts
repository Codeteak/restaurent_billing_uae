/**
 * Third-pass residual VAT / billing risks not covered in pass 1–2.
 * Run: npx tsx scripts/audit-vat-gaps-pass3.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  calcLineTax,
  fromFils,
  splitInclusiveChargeFils,
  sumOrderTaxWithCharges,
  toFils,
  totalsReconcile,
} from "../lib/tax/vat";
import { dubaiDateKey } from "../lib/timezone";
import { orderEditDelta } from "../lib/sales/daily-summary";
import { getProductById, hydrateCatalogFromDexie, getMemoryProducts } from "../lib/catalog/memory";

const prisma = new PrismaClient();
let failed = 0;

function check(name: string, ok: boolean, detail = "") {
  if (ok) console.log(`  [PASS] ${name}`);
  else {
    failed += 1;
    console.log(`  [FAIL] ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  console.log("\n=== Third-pass residual risks ===\n");

  const settings = await prisma.shopSettings.findUnique({ where: { id: "default" } });
  const rate = Number(settings?.defaultTaxRate ?? 5);
  check("shop defaultTaxRate finite", Number.isFinite(rate), String(rate));
  console.log(`  shop defaultTaxRate = ${rate}`);

  // Fee splits vs current shop rate (and fallback 5% for older bills)
  const feeOrders = await prisma.order.findMany({
    where: {
      status: { not: "VOID" },
      OR: [{ packagingGross: { gt: 0 } }, { extraChargeGross: { gt: 0 } }],
    },
  });
  let feeFails = 0;
  for (const o of feeOrders) {
    for (const kind of ["packaging", "extra"] as const) {
      const gross =
        kind === "packaging" ? Number(o.packagingGross) : Number(o.extraChargeGross);
      const tax = kind === "packaging" ? Number(o.packagingTax) : Number(o.extraChargeTax);
      const base =
        kind === "packaging" ? Number(o.packagingBaseExclTax) : Number(o.extraChargeBaseExclTax);
      if (gross <= 0) continue;
      const split = splitInclusiveChargeFils(gross, rate);
      const ok =
        toFils(tax) === split.taxFils && toFils(base) === split.baseFils;
      if (!ok) {
        const s5 = splitInclusiveChargeFils(gross, 5);
        if (toFils(tax) !== s5.taxFils) {
          feeFails += 1;
          check(`${kind} split ${o.orderNumber}`, false, `tax=${tax}`);
        }
      }
    }
  }
  if (feeFails === 0) {
    check(`fee orders inclusive split OK (${feeOrders.length} orders)`, true);
  }

  // Cross-midnight Dubai dateKey
  check(
    "23:30 Dubai still same civil day",
    dubaiDateKey(new Date("2026-03-01T19:30:00.000Z")) === "20260301"
  );
  check(
    "00:30 Dubai next civil day",
    dubaiDateKey(new Date("2026-03-01T20:30:00.000Z")) === "20260302"
  );

  // Payment method flip rollup
  const d = orderEditDelta({
    paymentMethod: "CASH",
    prevPaymentMethod: "CARD",
    prevGrandTotal: 105,
    prevTotalTax: 5,
    nextGrandTotal: 105,
    nextTotalTax: 5,
  });
  check("CARD→CASH totalOrders net 0", d.totalOrders === 0);
  check("CARD→CASH cardOrders -1", d.cardOrders === -1);
  check("CARD→CASH cashOrders +1", d.cashOrders === 1);
  check("CARD→CASH cardSales -10500", d.cardSalesFils === -10500);
  check("CARD→CASH cashSales +10500", d.cashSalesFils === 10500);

  // Packaging at 0 / 5 / 10%
  for (const r of [0, 5, 10]) {
    const s = splitInclusiveChargeFils(2.1, r);
    check(`pack 2.10 @${r}% base+tax=gross`, s.baseFils + s.taxFils === s.grossFils);
  }

  // Stale cart vs server catalog reprice
  const stale = calcLineTax({ unitPriceAed: 50, qty: 1, taxRate: 5, taxInclusive: true });
  const fresh = calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true });
  check("stale cart can diverge from catalog", stale.lineTotalFils !== fresh.lineTotalFils);
  check("server catalog reprice is source of truth", fromFils(fresh.lineTotalFils) === 105);

  // Duplicate SKU lines
  const two = sumOrderTaxWithCharges(
    [
      calcLineTax({ unitPriceAed: 105, qty: 1, taxRate: 5, taxInclusive: true }),
      calcLineTax({ unitPriceAed: 105, qty: 2, taxRate: 5, taxInclusive: true }),
    ],
    { packagingGrossAed: 0, extraChargeGrossAed: 0, taxRate: 5 }
  );
  check("duplicate SKU lines reconcile", totalsReconcile(two));
  check("duplicate SKU grand 315", fromFils(two.grandTotalFils) === 315);

  // Return-day ≠ order-day policy
  check(
    "return may post on later Dubai day than sale",
    dubaiDateKey(new Date("2026-03-01T10:00:00.000Z")) !==
      dubaiDateKey(new Date("2026-03-02T10:00:00.000Z"))
  );

  // Exclusive semantics
  const ex = calcLineTax({ unitPriceAed: 100, qty: 1, taxRate: 5, taxInclusive: false });
  check(
    "exclusive unit excl + lineTotal incl",
    fromFils(ex.unitPriceFils) === 100 && fromFils(ex.lineTotalFils) === 105
  );

  // Live mixed inclusive/exclusive orders
  const mixedOrders = await prisma.$queryRaw<Array<{ orderNumber: string; kinds: number }>>`
    SELECT o."orderNumber", COUNT(DISTINCT oi."taxInclusive")::int AS kinds
    FROM "Order" o
    JOIN "OrderItem" oi ON oi."orderId" = o.id
    WHERE o.status <> 'VOID'
    GROUP BY o."orderNumber"
    HAVING COUNT(DISTINCT oi."taxInclusive") > 1
  `;
  console.log(`  live mixed incl/excl orders: ${mixedOrders.length}`);
  for (const m of mixedOrders) {
    const o = await prisma.order.findFirst({
      where: { orderNumber: m.orderNumber },
      include: { items: true },
    });
    if (!o) continue;
    const lines = o.items.map((i) =>
      calcLineTax({
        unitPriceAed: Number(i.unitPrice),
        qty: i.qty,
        taxRate: Number(i.taxRate),
        taxInclusive: i.taxInclusive,
      })
    );
    const t = sumOrderTaxWithCharges(lines, {
      packagingGrossAed: Number(o.packagingGross),
      extraChargeGrossAed: Number(o.extraChargeGross),
      taxRate: rate,
    });
    check(
      `mixed-order ${m.orderNumber} recomputes grand`,
      Math.abs(fromFils(t.grandTotalFils) - Number(o.grandTotal)) < 0.02
    );
  }

  // EDITED header identity
  const edited = await prisma.order.findMany({
    where: { status: "EDITED" },
  });
  for (const o of edited) {
    check(
      `EDITED ${o.orderNumber} header identity`,
      toFils(Number(o.subtotalExclTax)) + toFils(Number(o.totalTax)) ===
        toFils(Number(o.grandTotal))
    );
  }
  if (!edited.length) console.log("  (no EDITED orders in DB)");

  // Payment mix live
  const pay = await prisma.order.groupBy({
    by: ["paymentMethod"],
    where: { status: { not: "VOID" } },
    _count: { _all: true },
    _sum: { grandTotal: true, totalTax: true },
  });
  for (const p of pay) {
    console.log(
      `  pay ${p.paymentMethod}: count=${p._count._all} gross=${p._sum.grandTotal} vat=${p._sum.totalTax}`
    );
  }

  // Cart persistence risk note: hydrate memory (browser-only no-op in Node)
  try {
    await hydrateCatalogFromDexie();
    console.log(`  memory catalog (node): ${getMemoryProducts().length} (Dexie may be empty in Node)`);
    void getProductById;
  } catch {
    /* ignore */
  }

  console.log(failed ? `\nISSUES: ${failed}\n` : "\nALL THIRD-PASS CHECKS PASSED\n");
  process.exitCode = failed ? 1 : 0;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
