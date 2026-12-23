import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getKinguinBalance, isKinguinConfigured } from "@/lib/kinguin";
import { isSellable, resolveCheckoutLine } from "@/lib/catalog";
import {
  createTransfermitPayment,
  formatTransfermitPhone,
  isTransfermitConfigured,
  normalizeTransfermitPaymentMethod,
} from "@/lib/transfermit";
import { completeOrderPayment, markPaymentStatus } from "@/lib/fulfillment";
import { liveDelivery } from "@/lib/fulfillment";
import {
  CURRENCIES,
  PURCHASE_LIMITS,
  SITE,
  convert,
  lookupPromo,
  type CurrencyCode,
} from "@/lib/site-config";

// What the client posts. Only `productId` and `qty` are trusted; `name` and
// `priceEur` are display hints from the cart and are re-resolved server-side.
interface PostedCartItem {
  productId: string;
  name?: string;
  qty: number;
  priceEur?: number;
}

interface CartItem {
  productId: string;
  name: string;
  qty: number;
  priceEur: number;
}

function makeOrderId(): string {
  return "BLK-" + randomBytes(6).toString("hex").toUpperCase();
}

function getSiteOrigin(req: Request): string {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") ?? "https";
  if (host) return `${proto}://${host}`;
  return SITE.url.replace(/\/+$/, "");
}

function getClientIp(req: Request): string | undefined {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || undefined;
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as
    | {
        items?: PostedCartItem[];
        email?: string;
        birthDate?: string;
        paymentMethod?: string;
        currency?: CurrencyCode;
        withdrawalWaived?: boolean;
        promoCode?: string | null;
      }
    | null;

  if (!liveDelivery()) {
    console.error("CHECKOUT BLOCKED: live Kinguin delivery is off (KINGUIN_LIVE_ORDERS is not \"true\" or Kinguin keys are missing)");
    return NextResponse.json({ error: "Sales are temporarily paused. Please try again later." }, { status: 503 });
  }

  const cart = Array.isArray(body?.items) ? body.items : [];
  if (cart.length === 0) {
    return NextResponse.json({ error: "Your cart is empty" }, { status: 400 });
  }

  // Consumer law lets us start delivery — and end the withdrawal right — only
  // on the buyer's express request, so no key is issued without it.
  if (body?.withdrawalWaived !== true) {
    return NextResponse.json(
      { error: "Please confirm you want delivery to start immediately" },
      { status: 400 },
    );
  }

  if (cart.some((i) => !Number.isInteger(i?.qty) || i.qty < 1)) {
    return NextResponse.json({ error: "Invalid item quantity" }, { status: 400 });
  }

  if (!isKinguinConfigured() || !isTransfermitConfigured()) {
    return NextResponse.json({ error: "Checkout is temporarily unavailable" }, { status: 503 });
  }

  const resolved = await Promise.all(cart.map((i) => resolveCheckoutLine(String(i?.productId ?? ""))));
  if (resolved.some((r) => r === null)) {
    return NextResponse.json(
      { error: "One or more items in your cart are no longer available. Please remove them and try again." },
      { status: 400 },
    );
  }
  const items: CartItem[] = cart.map((i, n) => ({ ...resolved[n]!, qty: i.qty }));

  const units = items.reduce((n, i) => n + i.qty, 0);
  const orderValue = items.reduce((s, i) => s + i.priceEur * i.qty, 0);
  if (
    items.some((i) => i.qty > PURCHASE_LIMITS.maxQtyPerItem) ||
    units > PURCHASE_LIMITS.maxItemsPerOrder ||
    orderValue > PURCHASE_LIMITS.maxOrderValueEur
  ) {
    return NextResponse.json({ error: "This order exceeds our purchase limits" }, { status: 400 });
  }

  const sellable = await Promise.all(items.map((i) => isSellable(i.productId, i.name)));
  if (sellable.includes(false)) {
    return NextResponse.json(
      { error: "One or more items in your cart are no longer available. Please remove them and try again." },
      { status: 400 },
    );
  }

  // Each key is bought from the prepaid Kinguin wallet at no more than its
  // retail price, so the wallet must cover the full retail value before the
  // customer is charged. Unknown balance counts as empty.
  const walletEur = await getKinguinBalance().catch((e) => {
    console.error("Kinguin balance check failed:", e);
    return 0;
  });
  if (walletEur < orderValue) {
    console.error(`CHECKOUT BLOCKED: Kinguin wallet €${walletEur.toFixed(2)} < order €${orderValue.toFixed(2)} — top up the Kinguin balance`);
    return NextResponse.json(
      { error: "Sales are temporarily paused. Please try again later." },
      { status: 503 },
    );
  }

  const user = await getCurrentUser();
  const email = (user?.email ?? body?.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "A valid email is required for delivery" }, { status: 400 });
  }

  const birthDate = (body?.birthDate ?? user?.birth_date ?? "").trim();
  const born = new Date(birthDate);
  if (!birthDate || Number.isNaN(born.getTime())) {
    return NextResponse.json({ error: "Enter a valid date of birth" }, { status: 400 });
  }
  const eighteenth = new Date(born.getFullYear() + 18, born.getMonth(), born.getDate());
  if (eighteenth > new Date()) {
    return NextResponse.json({ error: "You must be 18 or older to place an order" }, { status: 403 });
  }

  const paymentMethod = normalizeTransfermitPaymentMethod(body?.paymentMethod);
  const currency: CurrencyCode = body?.currency && body.currency in CURRENCIES ? body.currency : "EUR";
  const promo = lookupPromo(body?.promoCode ?? "");
  const discountEur = promo ? orderValue * promo.off : 0;
  const totalEur = orderValue - discountEur;
  const chargeAmount = convert(totalEur, currency);
  const orderId = makeOrderId();

  const sql = await db();
  await sql.transaction([
    sql`INSERT INTO orders (id, user_id, email, birth_date, total_eur, currency, status, payment_method, promo_code, discount_eur)
        VALUES (${orderId}, ${user?.id ?? null}, ${email}, ${birthDate}, ${totalEur}, ${currency}, 'pending', ${paymentMethod}, ${promo?.code ?? null}, ${discountEur})`,
    ...items.map(
      (l) =>
        sql`INSERT INTO order_items (order_id, product_id, name, qty, price_eur, game_key)
            VALUES (${orderId}, ${l.productId}, ${l.name}, ${l.qty}, ${l.priceEur}, ${null})`,
    ),
  ]);

  const origin = getSiteOrigin(req);
  try {
    const payment = await createTransfermitPayment({
      amount: chargeAmount,
      currency,
      paymentMethod,
      description: `Order ${orderId} payment`,
      referenceId: orderId,
      customer: {
        referenceId: orderId,
        email,
        dateOfBirth: birthDate,
        firstName: user?.first_name,
        lastName: user?.last_name,
        phone: formatTransfermitPhone(user?.phone),
        ip: getClientIp(req),
      },
      billingAddress: user
        ? {
            addressLine1: user.street,
            city: user.city,
            countryCode: user.country,
            postalCode: user.postal_code,
          }
        : undefined,
      returnUrl: `${origin}/checkout?ref=${encodeURIComponent(orderId)}`,
      webhookUrl: `${origin}/api/webhooks/transfermit`,
    });

    if (payment.id) {
      await sql`UPDATE orders SET payment_id = ${payment.id} WHERE id = ${orderId}`;
    }

    if (payment.redirectUrl) {
      return NextResponse.json({
        ok: true,
        orderId,
        redirectUrl: payment.redirectUrl,
      });
    }

    if (payment.state === "COMPLETED") {
      const fulfilled = await completeOrderPayment(orderId, payment.id);
      return NextResponse.json({
        ok: true,
        orderId,
        keys: fulfilled.keys,
      });
    }

    if (payment.state === "DECLINED" || payment.state === "ERROR") {
      await markPaymentStatus(orderId, "failed", payment.id);
      return NextResponse.json({ error: "Payment was declined. Please try again." }, { status: 400 });
    }

    return NextResponse.json({
      ok: true,
      orderId,
      redirectUrl: `/checkout?ref=${encodeURIComponent(orderId)}`,
    });
  } catch (e) {
    console.error("Transfermit checkout error:", e);
    await markPaymentStatus(orderId, "failed");
    const message = e instanceof Error ? e.message : "Payment initialization failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
