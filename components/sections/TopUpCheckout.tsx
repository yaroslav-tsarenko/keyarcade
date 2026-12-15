"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, Lock, AlertCircle, CreditCard, Smartphone } from "lucide-react";
import { Price } from "@/components/ui/Price";
import { PaymentMarks } from "@/components/ui/PaymentMarks";
import { COMPANY } from "@/lib/site-config";

const PRESETS = [10, 25, 50, 100];
const MIN_EUR = 1;
const MAX_EUR = 5000;

export function TopUpCheckout({ balanceEur, initialAmount = 25 }: { balanceEur: number; initialAmount?: number }) {
  const [amount, setAmount] = useState(String(initialAmount));
  const [paymentMethod, setPaymentMethod] = useState<"BASIC_CARD" | "APPLEPAY">("BASIC_CARD");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amountNum = Number(amount);
  const amountError =
    !Number.isFinite(amountNum) || amountNum < MIN_EUR || amountNum > MAX_EUR
      ? `Enter an amount between €${MIN_EUR} and €${MAX_EUR}.`
      : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (amountError) return;
    setBusy(true);
    try {
      const res = await fetch("/api/account/topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountEur: amountNum, paymentMethod }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Top-up failed. Please try again.");
        setBusy(false);
        return;
      }
      if (data.redirectUrl) {
        window.location.href = data.redirectUrl;
        return;
      }
      if (data.topupId) {
        window.location.href = `/checkout?ref=${encodeURIComponent(data.topupId)}`;
        return;
      }
      setBusy(false);
    } catch {
      setError("Top-up failed. Please try again.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-8 lg:grid-cols-[1fr_360px] lg:gap-10">
      <div className="flex flex-col gap-8">
        <section>
          <h2 className="text-2xl text-ink">1 · How much?</h2>
          <div className="mt-4 flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setAmount(String(p))}
                className={`rounded-control border border-edge px-4 py-2 text-sm font-bold lift-sm transition-[filter] hover:brightness-[1.06] ${
                  amount === String(p) ? "bg-ink text-ink-invert" : "bg-[var(--glass)] text-ink"
                }`}
              >
                €{p}
              </button>
            ))}
          </div>
          <div className="mt-3 max-w-xs">
            <label htmlFor="topup-amount" className="eyebrow mb-2 block">Amount in euros</label>
            <div className={`flex items-center gap-2 rounded-control border-2 bg-[var(--glass)] px-3 lift-sm ${touched && amountError ? "border-flame" : "border-ink"}`}>
              <span className="font-bold text-ink-muted">€</span>
              <input
                id="topup-amount"
                type="number"
                min={MIN_EUR}
                max={MAX_EUR}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full bg-transparent py-2.5 text-sm font-bold tabular-nums text-ink outline-none"
              />
            </div>
            {touched && amountError && (
              <p className="mt-1.5 flex items-center gap-1.5 text-xs font-bold text-signal-deep">
                <AlertCircle width={14} height={14} strokeWidth={2.5} /> {amountError}
              </p>
            )}
          </div>
        </section>

        <section>
          <h2 className="text-2xl text-ink">2 · Payment</h2>
          <div className="mt-4 flex max-w-md flex-wrap gap-2.5">
            {[
              { id: "BASIC_CARD" as const, label: "Card (Visa / Mastercard)", icon: CreditCard },
              { id: "APPLEPAY" as const, label: "Apple Pay", icon: Smartphone },
            ].map((m) => {
              const Icon = m.icon;
              const active = paymentMethod === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPaymentMethod(m.id)}
                  className={`flex items-center gap-2 rounded-control border border-edge px-4 py-2.5 text-sm font-bold lift-sm transition-[filter] hover:brightness-[1.06] ${
                    active ? "bg-ink text-ink-invert" : "bg-[var(--glass)] text-ink"
                  }`}
                >
                  <Icon width={16} height={16} strokeWidth={2.5} />
                  {m.label}
                </button>
              );
            })}
          </div>
          <p className="mt-3 max-w-md text-sm font-semibold text-ink-muted">
            {paymentMethod === "APPLEPAY"
              ? "When you continue you are taken to our payment provider's secure page to authorize the payment with Apple Pay."
              : "When you continue you are taken to our payment provider's secure page to enter your card details and complete 3-D Secure authentication. Your card number is never entered on, sent to or stored by this website."}
          </p>
          <PaymentMarks className="mt-3" />
          <p className="mt-3 max-w-md text-sm font-semibold text-ink-muted">
            The charge appears on your statement as{" "}
            <strong className="text-ink">{COMPANY.billingDescriptor}</strong>.
          </p>
        </section>
      </div>

      <div className="lg:sticky lg:top-28 lg:self-start">
        <div className="rounded-tile border border-edge bg-[var(--glass)] p-5 lift-lg">
          <h2 className="text-2xl text-ink">Summary</h2>
          <dl className="mt-4 flex flex-col gap-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-muted">Current balance</dt>
              <dd><Price eur={balanceEur} className="font-bold tabular-nums" /></dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-ink-muted">Top-up</dt>
              <dd>
                {amountError ? "—" : <Price eur={amountNum} className="font-bold tabular-nums" />}
              </dd>
            </div>
          </dl>
          <div className="mt-4 flex items-baseline justify-between border-t border-edge pt-4">
            <span className="text-xl text-ink">New balance</span>
            <Price eur={balanceEur + (amountError ? 0 : amountNum)} className="font-display text-3xl text-ink" />
          </div>

          {error && (
            <p className="mt-3 rounded-control bg-signal/15 px-3 py-2 text-sm font-bold text-signal-deep">{error}</p>
          )}

          <button
            type="submit"
            disabled={busy || Boolean(amountError)}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-control border border-edge bg-signal px-6 py-3.5 text-base font-semibold text-on-signal lift-sm transition-[filter] hover:brightness-[1.06] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? (
              <><Loader2 width={18} height={18} strokeWidth={2.5} className="animate-spin" /> Redirecting…</>
            ) : (
              <><Lock width={16} height={16} strokeWidth={2.5} /> Pay <Price eur={amountError ? 0 : amountNum} /></>
            )}
          </button>

          <div className="mt-4 border-t border-edge pt-3 text-[11px] leading-relaxed text-ink-muted/80">
            <p className="font-bold text-ink-muted">Sold by {COMPANY.legalName}</p>
            <p>{COMPANY.address}</p>
            <p>Merchant of Record: {COMPANY.merchantOfRecord}</p>
          </div>

          <Link href="/account" className="mt-3 block text-center text-sm font-semibold text-ink underline-offset-4 hover:underline">
            ← Back to your account
          </Link>
        </div>
      </div>
    </form>
  );
}
