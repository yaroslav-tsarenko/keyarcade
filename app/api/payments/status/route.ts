import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getTransfermitPayment, isTransfermitConfigured } from "@/lib/transfermit";
import {
  completeOrderPayment,
  completeTopupPayment,
  markPaymentStatus,
} from "@/lib/fulfillment";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const ref = (searchParams.get("ref") ?? "").trim();
  if (!ref) {
    return NextResponse.json({ error: "Missing reference" }, { status: 400 });
  }

  const sql = await db();

  // Check if it's a top-up first when prefixed with TOP-, or check both tables.
  if (ref.startsWith("TOP-")) {
    const [topup] = (await sql`
      SELECT id, user_id, amount_eur, currency, payment_id, status
      FROM topups WHERE id = ${ref} LIMIT 1
    `) as {
      id: string;
      user_id: number;
      amount_eur: number;
      currency: string;
      payment_id: string | null;
      status: string;
    }[];

    if (!topup) {
      return NextResponse.json({ error: "Top-up not found" }, { status: 404 });
    }

    let status = topup.status;
    if (status === "pending" && topup.payment_id && isTransfermitConfigured()) {
      try {
        const remote = await getTransfermitPayment(topup.payment_id);
        if (remote.state === "COMPLETED") {
          await completeTopupPayment(topup.id, topup.payment_id);
          status = "paid";
        } else if (remote.state === "DECLINED" || remote.state === "ERROR") {
          await markPaymentStatus(topup.id, "failed", topup.payment_id);
          status = "failed";
        } else if (remote.state === "CANCELLED") {
          await markPaymentStatus(topup.id, "cancelled", topup.payment_id);
          status = "cancelled";
        }
      } catch (e) {
        console.error("Failed to poll Transfermit top-up status:", e);
      }
    }

    const [userRow] = (await sql`
      SELECT balance_eur FROM users WHERE id = ${topup.user_id} LIMIT 1
    `) as { balance_eur: number }[];

    return NextResponse.json({
      kind: "topup",
      referenceId: topup.id,
      status,
      amountEur: topup.amount_eur,
      currency: topup.currency,
      balanceEur: userRow?.balance_eur ?? null,
    });
  }

  const [order] = (await sql`
    SELECT id, email, total_eur, currency, payment_id, status
    FROM orders WHERE id = ${ref} LIMIT 1
  `) as {
    id: string;
    email: string;
    total_eur: number;
    currency: string;
    payment_id: string | null;
    status: string;
  }[];

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  let status = order.status;
  if (status === "pending" && order.payment_id && isTransfermitConfigured()) {
    try {
      const remote = await getTransfermitPayment(order.payment_id);
      if (remote.state === "COMPLETED") {
        await completeOrderPayment(order.id, order.payment_id);
        status = "paid";
      } else if (remote.state === "DECLINED" || remote.state === "ERROR") {
        await markPaymentStatus(order.id, "failed", order.payment_id);
        status = "failed";
      } else if (remote.state === "CANCELLED") {
        await markPaymentStatus(order.id, "cancelled", order.payment_id);
        status = "cancelled";
      }
    } catch (e) {
      console.error("Failed to poll Transfermit order status:", e);
    }
  }

  const keys =
    status === "paid"
      ? ((await sql`
          SELECT name, qty, COALESCE(game_key, '') AS key
          FROM order_items
          WHERE order_id = ${order.id}
          ORDER BY id ASC
        `) as { name: string; qty: number; key: string }[])
      : [];

  return NextResponse.json({
    kind: "order",
    referenceId: order.id,
    status,
    email: order.email,
    totalEur: order.total_eur,
    currency: order.currency,
    keys,
  });
}
