import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  createTransfermitPayment,
  formatTransfermitPhone,
  isTransfermitConfigured,
  normalizeTransfermitPaymentMethod,
} from "@/lib/transfermit";
import { completeTopupPayment, markPaymentStatus } from "@/lib/fulfillment";
import { liveDelivery } from "@/lib/fulfillment";
import { SITE } from "@/lib/site-config";

function makeTopupId(): string {
  return "TOP-" + randomBytes(6).toString("hex").toUpperCase();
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
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  if (!liveDelivery()) {
    return NextResponse.json({ error: "Sales are temporarily paused. Please try again later." }, { status: 503 });
  }

  if (!isTransfermitConfigured()) {
    return NextResponse.json({ error: "Payment gateway is temporarily unavailable" }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    amountEur?: number;
    paymentMethod?: string;
  };
  const amount = Number(body.amountEur);
  if (!Number.isFinite(amount) || amount < 1 || amount > 5000) {
    return NextResponse.json({ error: "Enter an amount between €1 and €5000." }, { status: 400 });
  }
  const paymentMethod = normalizeTransfermitPaymentMethod(body.paymentMethod);

  const topupId = makeTopupId();
  const sql = await db();
  await sql`
    INSERT INTO topups (id, user_id, amount_eur, currency, status)
    VALUES (${topupId}, ${user.id}, ${amount}, 'EUR', 'pending')
  `;

  const origin = getSiteOrigin(req);
  try {
    const payment = await createTransfermitPayment({
      amount,
      currency: "EUR",
      paymentMethod,
      description: `Balance top-up ${topupId}`,
      referenceId: topupId,
      customer: {
        referenceId: topupId,
        firstName: user.first_name,
        lastName: user.last_name,
        email: user.email,
        dateOfBirth: user.birth_date || undefined,
        phone: formatTransfermitPhone(user.phone),
        ip: getClientIp(req),
      },
      billingAddress: {
        addressLine1: user.street,
        city: user.city,
        countryCode: user.country,
        postalCode: user.postal_code,
      },
      returnUrl: `${origin}/checkout?ref=${encodeURIComponent(topupId)}`,
      webhookUrl: `${origin}/api/webhooks/transfermit`,
    });

    if (payment.id) {
      await sql`UPDATE topups SET payment_id = ${payment.id} WHERE id = ${topupId}`;
    }

    if (payment.redirectUrl) {
      return NextResponse.json({
        ok: true,
        topupId,
        redirectUrl: payment.redirectUrl,
      });
    }

    if (payment.state === "COMPLETED") {
      const completed = await completeTopupPayment(topupId, payment.id);
      return NextResponse.json({
        ok: true,
        topupId,
        balanceEur: completed.balanceEur,
      });
    }

    if (payment.state === "DECLINED" || payment.state === "ERROR") {
      await markPaymentStatus(topupId, "failed", payment.id);
      return NextResponse.json({ error: "Payment was declined. Please try again." }, { status: 400 });
    }

    return NextResponse.json({
      ok: true,
      topupId,
      redirectUrl: `/checkout?ref=${encodeURIComponent(topupId)}`,
    });
  } catch (e) {
    console.error("Transfermit topup error:", e);
    await markPaymentStatus(topupId, "failed");
    const message = e instanceof Error ? e.message : "Payment initialization failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
