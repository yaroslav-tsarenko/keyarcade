import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";

// Adds funds to the signed-in user's balance and records a ledger entry so the
// account history reflects both top-ups and spends.
//
// TEMPORARY (TASK-216): only the card form on /checkout calls this. It sends
// the card brand and last four digits (never the full number) and the top-up
// is refused without them, so the balance can't be raised by a bare button.
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const body = (await req.json().catch(() => ({}))) as {
    amountEur?: number;
    card?: { brand?: string; last4?: string };
  };
  const brand = body.card?.brand;
  const last4 = body.card?.last4;
  if ((brand !== "Visa" && brand !== "Mastercard" && brand !== "Card") || typeof last4 !== "string" || !/^\d{4}$/.test(last4)) {
    return NextResponse.json({ error: "Enter your card details to top up." }, { status: 400 });
  }
  const amount = Number(body.amountEur);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 5000) {
    return NextResponse.json({ error: "Enter an amount between €1 and €5000." }, { status: 400 });
  }

  const sql = await db();
  const results = await sql.transaction([
    sql`UPDATE users SET balance_eur = balance_eur + ${amount} WHERE id = ${user.id}`,
    sql`INSERT INTO ledger (user_id, kind, amount_eur, note) VALUES (${user.id}, 'topup', ${amount}, ${`Card top-up · ${brand} •••• ${last4}`})`,
    sql`SELECT balance_eur FROM users WHERE id = ${user.id}`,
  ]);
  const balanceEur = (results[2] as { balance_eur: number }[])[0].balance_eur;
  return NextResponse.json({ ok: true, balanceEur });
}
