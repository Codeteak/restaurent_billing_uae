import { NextResponse } from "next/server";
import type { OrderDTO } from "@/lib/types";
import { normalizeCustomerPhone } from "@/lib/validation";
import { getSession } from "@/lib/auth/session";
import { formatModifierList } from "@/lib/modifiers";

export const preferredRegion = "hnd1";

/** Optional Yaadro bridge — maps POS order DTO to Yaadro create-order payload. */
export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const shopId = process.env.YAADRO_SHOP_ID;
  const apiKey = process.env.YAADRO_ADMIN_API_KEY;
  const pythonBaseUrl = (
    process.env.YAADRO_PYTHON_BASE_URL ||
    process.env.DEFAULT_BASE_URL ||
    "https://shop-api.yaadro.online"
  ).replace(/\/+$/, "");
  const endpointPath = process.env.PYTHON_ENDPOINT_PATH || "/api/orders/create";

  if (!shopId || !apiKey) {
    return NextResponse.json(
      { error: "Yaadro not configured (YAADRO_SHOP_ID / YAADRO_ADMIN_API_KEY)" },
      { status: 503 }
    );
  }

  try {
    const order = (await request.json()) as OrderDTO;
    const phone = order.customerPhone ? normalizeCustomerPhone(order.customerPhone) : "";

    const items = (order.items || []).map((item) => ({
      item_name: item.modifiers?.length
        ? `${item.name} ${formatModifierList(item.modifiers)}`
        : item.name,
      quantity: item.qty,
      price: Number(item.unitPrice),
      totalamount: Number(item.lineTotal),
      vat: Number(item.lineTax),
    }));

    const packagingGross = Number(order.packagingGross) || 0;
    if (packagingGross > 0) {
      items.push({
        item_name: "Packaging",
        quantity: 1,
        price: packagingGross,
        totalamount: packagingGross,
        vat: Number(order.packagingTax) || 0,
      });
    }

    const extraGross = Number(order.extraChargeGross) || 0;
    if (extraGross > 0) {
      items.push({
        item_name: (order.extraChargeLabel || "Extra charge").trim() || "Extra charge",
        quantity: 1,
        price: extraGross,
        totalamount: extraGross,
        vat: Number(order.extraChargeTax) || 0,
      });
    }

    const payload = {
      shop_id: shopId,
      bill_no: order.orderNumber,
      customer_name: (order.customerName || "").trim(),
      customer_phone_number: phone.replace(/^\+/, "") || phone,
      address: "",
      total_amount: Number(order.grandTotal),
      items,
      urgency: "Normal",
      payment_mode: order.paymentMethod === "CARD" ? "card" : "cash",
    };

    const res = await fetch(`${pythonBaseUrl}${endpointPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json(
        { error: (data as { error?: string }).error || "Yaadro request failed", details: data },
        { status: res.status }
      );
    }
    return NextResponse.json({ ok: true, data });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Yaadro proxy failed" },
      { status: 500 }
    );
  }
}
