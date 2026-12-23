import { db } from "@/lib/db";
import { orderKeys, isKinguinConfigured } from "@/lib/kinguin";
import { buildInvoice } from "@/lib/invoice";
import { sendOrderEmail } from "@/lib/email";
import type { CurrencyCode } from "@/lib/site-config";

/**
 * True only when keys come from Kinguin. Without it there is nothing real to
 * deliver, so checkout and top-ups must stay closed.
 */
export function liveDelivery(): boolean {
  return isKinguinConfigured() && process.env.KINGUIN_LIVE_ORDERS === "true";
}

export const PENDING_KEY_NOTE =
  "Pending: our support team will deliver this key or refund you within 24 hours";

export interface IssuedLine {
  name: string;
  qty: number;
  key: string;
}

/**
 * Atomically marks a pending order as `paid`, issues keys (via Kinguin when
 * live orders are enabled, otherwise demo keys), stores them on `order_items`,
 * and dispatches the PDF invoice email. Safe to call concurrently from both the
 * Transfermit webhook and the return-URL status check.
 */
export async function completeOrderPayment(
  orderId: string,
  paymentId?: string | null,
): Promise<{ alreadyProcessed: boolean; keys: IssuedLine[] }> {
  const sql = await db();
  const claimed = (await sql`
    UPDATE orders
    SET status = 'paid',
        payment_id = COALESCE(${paymentId ?? null}, payment_id)
    WHERE id = ${orderId} AND status = 'pending'
    RETURNING id, user_id, email, total_eur, currency, promo_code, discount_eur
  `) as {
    id: string;
    user_id: number | null;
    email: string;
    total_eur: number;
    currency: CurrencyCode;
    promo_code: string | null;
    discount_eur: number;
  }[];

  if (claimed.length === 0) {
    const existing = (await sql`
      SELECT name, qty, COALESCE(game_key, '') AS key
      FROM order_items
      WHERE order_id = ${orderId}
      ORDER BY id ASC
    `) as IssuedLine[];
    return { alreadyProcessed: true, keys: existing };
  }

  const order = claimed[0];
  const itemRows = (await sql`
    SELECT id, product_id, name, qty, price_eur
    FROM order_items
    WHERE order_id = ${orderId}
    ORDER BY id ASC
  `) as { id: number; product_id: string; name: string; qty: number; price_eur: number }[];

  const lines: { id: number; product_id: string; name: string; qty: number; price_eur: number; key: string }[] = [];
  for (const item of itemRows) {
    // Never invent a key: a paid line without a real key is left empty and
    // flagged for manual delivery or a refund.
    let key = "";
    let kinguinOrder = "none";
    if (liveDelivery()) {
      try {
        const res = await orderKeys(item.product_id, item.qty, item.price_eur);
        kinguinOrder = res.orderId;
        // A partial set is not a delivery: the customer gets the pending note
        // and support sends the full set from the Kinguin order.
        if (res.keys.length >= item.qty) key = res.keys.join(", ");
      } catch (e) {
        console.error("Kinguin order failed:", e);
      }
    }
    if (!key) {
      console.error(
        `MANUAL ACTION: paid order ${orderId} item ${item.id} has no key (Kinguin order ${kinguinOrder}) — deliver or refund`,
      );
    }
    lines.push({ ...item, key });
  }

  await sql.transaction(
    lines.map((l) => sql`UPDATE order_items SET game_key = ${l.key || null} WHERE id = ${l.id}`),
  );

  // Invoice + delivery email (non-blocking on email failure)
  try {
    let customerName: string | undefined;
    if (order.user_id) {
      const [u] = (await sql`
        SELECT first_name, last_name FROM users WHERE id = ${order.user_id}
      `) as { first_name: string; last_name: string }[];
      if (u) customerName = `${u.first_name} ${u.last_name}`;
    }

    const invoice = await buildInvoice({
      orderId,
      date: new Date().toISOString().slice(0, 10),
      customerEmail: order.email,
      customerName,
      currency: order.currency,
      items: lines.map((l) => ({ name: l.name, qty: l.qty, priceEur: l.price_eur })),
      promo:
        order.promo_code && order.discount_eur > 0
          ? { code: order.promo_code, amountEur: order.discount_eur }
          : undefined,
    });
    await sendOrderEmail(
      order.email,
      orderId,
      lines.map((l) => ({ name: l.name, qty: l.qty, key: l.key || PENDING_KEY_NOTE })),
      invoice,
    );
  } catch (e) {
    console.error("order email/invoice failed:", e);
  }

  return {
    alreadyProcessed: false,
    keys: lines.map((l) => ({ name: l.name, qty: l.qty, key: l.key })),
  };
}

/**
 * Atomically marks a pending top-up as `paid` and credits the user's balance
 * with a corresponding ledger entry. Safe against duplicate webhook/return calls.
 */
export async function completeTopupPayment(
  topupId: string,
  paymentId?: string | null,
): Promise<{ alreadyProcessed: boolean; amountEur?: number; balanceEur?: number }> {
  const sql = await db();
  const claimed = (await sql`
    UPDATE topups
    SET status = 'paid',
        payment_id = COALESCE(${paymentId ?? null}, payment_id)
    WHERE id = ${topupId} AND status = 'pending'
    RETURNING id, user_id, amount_eur
  `) as { id: string; user_id: number; amount_eur: number }[];

  if (claimed.length === 0) {
    return { alreadyProcessed: true };
  }

  const topup = claimed[0];
  const results = await sql.transaction([
    sql`UPDATE users SET balance_eur = balance_eur + ${topup.amount_eur} WHERE id = ${topup.user_id}`,
    sql`INSERT INTO ledger (user_id, kind, amount_eur, note) VALUES (${topup.user_id}, 'topup', ${topup.amount_eur}, ${`Card top-up · Transfermit (${topup.id})`})`,
    sql`SELECT balance_eur FROM users WHERE id = ${topup.user_id}`,
  ]);

  const balanceEur = (results[2] as { balance_eur: number }[])[0]?.balance_eur;
  return { alreadyProcessed: false, amountEur: topup.amount_eur, balanceEur };
}

/**
 * Updates a pending order or top-up to a terminal non-paid status
 * (`failed` | `cancelled` | `refunded`).
 */
export async function markPaymentStatus(
  referenceId: string,
  nextStatus: "failed" | "cancelled" | "refunded",
  paymentId?: string | null,
): Promise<void> {
  const sql = await db();
  if (nextStatus === "refunded") {
    await sql`
      UPDATE orders
      SET status = 'refunded',
          payment_id = COALESCE(${paymentId ?? null}, payment_id)
      WHERE id = ${referenceId}
    `;
    return;
  }

  await sql`
    UPDATE orders
    SET status = ${nextStatus},
        payment_id = COALESCE(${paymentId ?? null}, payment_id)
    WHERE id = ${referenceId} AND status = 'pending'
  `;
  await sql`
    UPDATE topups
    SET status = ${nextStatus},
        payment_id = COALESCE(${paymentId ?? null}, payment_id)
    WHERE id = ${referenceId} AND status = 'pending'
  `;
}
