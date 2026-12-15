import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyTransfermitSignature } from "@/lib/transfermit";
import {
  completeOrderPayment,
  completeTopupPayment,
  markPaymentStatus,
} from "@/lib/fulfillment";

export async function POST(req: Request) {
  const rawBody = await req.text();
  const signature = req.headers.get("signature");

  if (!verifyTransfermitSignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const paymentId = typeof payload.id === "string" ? payload.id : "";
  const paymentType = typeof payload.paymentType === "string" ? payload.paymentType : "";
  const state = typeof payload.state === "string" ? payload.state : "";
  let referenceId = typeof payload.referenceId === "string" ? payload.referenceId : "";

  if (!referenceId && paymentId) {
    const sql = await db();
    const [orderRow] = (await sql`
      SELECT id FROM orders WHERE payment_id = ${paymentId} LIMIT 1
    `) as { id: string }[];
    if (orderRow) {
      referenceId = orderRow.id;
    } else {
      const [topupRow] = (await sql`
        SELECT id FROM topups WHERE payment_id = ${paymentId} LIMIT 1
      `) as { id: string }[];
      if (topupRow) referenceId = topupRow.id;
    }
  }

  if (!referenceId) {
    return NextResponse.json({ ok: true });
  }

  if (paymentType === "REFUND") {
    if (state === "COMPLETED") {
      await markPaymentStatus(referenceId, "refunded", paymentId);
    }
    return NextResponse.json({ ok: true });
  }

  switch (state) {
    case "COMPLETED": {
      if (referenceId.startsWith("TOP-")) {
        await completeTopupPayment(referenceId, paymentId);
      } else if (referenceId.startsWith("BLK-")) {
        await completeOrderPayment(referenceId, paymentId);
      } else {
        const sql = await db();
        const [topupRow] = (await sql`SELECT id FROM topups WHERE id = ${referenceId} LIMIT 1`) as { id: string }[];
        if (topupRow) {
          await completeTopupPayment(referenceId, paymentId);
        } else {
          await completeOrderPayment(referenceId, paymentId);
        }
      }
      break;
    }
    case "DECLINED":
    case "ERROR":
      await markPaymentStatus(referenceId, "failed", paymentId);
      break;
    case "CANCELLED":
      await markPaymentStatus(referenceId, "cancelled", paymentId);
      break;
    case "CHARGEBACK":
      await markPaymentStatus(referenceId, "refunded", paymentId);
      break;
    default:
      // Pending/intermediate states (PENDING, CHECKOUT, AWAITING_*, etc.)
      break;
  }

  return NextResponse.json({ ok: true });
}
