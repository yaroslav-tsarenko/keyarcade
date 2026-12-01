"use client";

/* eslint-disable @next/next/no-img-element */
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CreditCard, Loader2, Lock, CheckCircle2, AlertCircle } from "lucide-react";
import { Price } from "@/components/ui/Price";

const PRESETS = [10, 25, 50, 100];
// Same bounds the top-up endpoint enforces.
const MIN_EUR = 1;
const MAX_EUR = 5000;

const digits = (v: string) => v.replace(/\D/g, "");

function luhn(num: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = num.length - 1; i >= 0; i--) {
    let d = Number(num[i]);
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function brandOf(num: string): "Visa" | "Mastercard" | null {
  if (/^4/.test(num)) return "Visa";
  if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(num)) return "Mastercard";
  return null;
}

function expiryValid(v: string): boolean {
  const m = /^(\d{2})\s*\/\s*(\d{2})$/.exec(v);
  if (!m) return false;
  const month = Number(m[1]);
  const year = 2000 + Number(m[2]);
  if (month < 1 || month > 12) return false;
  const now = new Date();
  // A card is valid through the last day of its expiry month.
  return year > now.getFullYear() || (year === now.getFullYear() && month >= now.getMonth() + 1);
}

/**
 * TEMPORARY top-up form (TASK-216). The card fields are validated here, in the
 * browser and never leave it: the request below carries the amount plus the
 * card brand and last four digits (shown in the account history), nothing
 * else. The inputs have no `name`, so no form post can pick them up either.
 * Replace with the payment provider's hosted page once one is integrated.
 */
export function TopUpCheckout({ balanceEur, initialAmount = 25 }: { balanceEur: number; initialAmount?: number }) {
  const router = useRouter();
  const [amount, setAmount] = useState(String(initialAmount));
  const [holder, setHolder] = useState("");
  const [number, setNumber] = useState("");
  const [expiry, setExpiry] = useState("");
  const [cvc, setCvc] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ added: number; balance: number; card: string } | null>(null);

  const amountNum = Number(amount);
  const raw = digits(number);
  const brand = brandOf(raw);

  const errors = {
    amount:
      !Number.isFinite(amountNum) || amountNum < MIN_EUR || amountNum > MAX_EUR
        ? `Enter an amount between €${MIN_EUR} and €${MAX_EUR}.`
        : null,
    holder: holder.trim().length < 2 ? "Enter the name shown on the card." : null,
    number:
      !brand ? "We accept Visa and Mastercard." : raw.length !== 16 || !luhn(raw) ? "Check the card number." : null,
    expiry: !expiryValid(expiry) ? "Enter a valid expiry date (MM/YY)." : null,
    cvc: !/^\d{3,4}$/.test(cvc) ? "Enter the 3-digit security code." : null,
  };
  const valid = Object.values(errors).every((e) => e === null);
  const show = (k: keyof typeof errors) => (touched ? errors[k] : null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (!valid) return;
    setBusy(true);
    const last4 = raw.slice(-4);
    try {
      // Give the "payment" the pause a real authorisation takes.
      await new Promise((r) => setTimeout(r, 1800));
      const res = await fetch("/api/account/topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountEur: amountNum, card: { brand, last4 } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Top-up failed. Please try again.");
        return;
      }
      // Drop the card details from memory as soon as they are no longer needed.
      setNumber("");
      setExpiry("");
      setCvc("");
      setDone({ added: amountNum, balance: Number(data.balanceEur), card: `${brand} •••• ${last4}` });
      router.refresh();
    } catch {
      setError("Top-up failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="mx-auto max-w-xl rounded-tile border border-edge bg-[var(--glass)] p-8 text-center lift-lg">
        <div className="mx-auto grid h-16 w-16 place-items-center rounded-full border border-edge bg-stock text-ink-invert lift-md">
          <CheckCircle2 width={32} height={32} strokeWidth={2.5} />
        </div>
        <h2 className="mt-5 text-rail text-ink">Payment successful</h2>
        <p className="mt-2 font-semibold text-ink-muted">
          <Price eur={done.added} className="font-black text-ink" /> paid with {done.card} and added to your balance.
        </p>
        <p className="mt-1 font-semibold text-ink-muted">
          Your balance is now <Price eur={done.balance} className="font-black text-ink" />.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/catalog" className="rounded-control border border-edge bg-signal px-6 py-3 text-sm font-semibold text-on-signal lift-md">
            Browse the shelf
          </Link>
          <Link href="/account" className="rounded-control border border-edge bg-[var(--glass)] px-6 py-3 text-sm font-semibold text-ink lift-md">
            Go to your account
          </Link>
        </div>
      </div>
    );
  }

  const field =
    "w-full rounded-control border-2 bg-[var(--glass)] px-3 py-2.5 text-sm font-medium text-ink outline-none lift-sm placeholder:text-ink-muted/60";
  const border = (k: keyof typeof errors) => (show(k) ? "border-flame" : "border-ink");
  const hint = (k: keyof typeof errors) =>
    show(k) ? (
      <p className="mt-1.5 flex items-center gap-1.5 text-xs font-bold text-signal-deep">
        <AlertCircle width={14} height={14} strokeWidth={2.5} /> {show(k)}
      </p>
    ) : null;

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
            <div className={`flex items-center gap-2 rounded-control border-2 bg-[var(--glass)] px-3 lift-sm ${border("amount")}`}>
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
            {hint("amount")}
          </div>
        </section>

        <section>
          <h2 className="flex items-center gap-2 text-2xl text-ink">
            2 · Card details
          </h2>
          <div className="mt-3 flex items-center gap-2.5">
            {[
              { src: "/payments/visa.svg", alt: "Visa" },
              { src: "/payments/mastercard.svg", alt: "Mastercard" },
            ].map((m) => (
              <span key={m.alt} className="grid h-8 place-items-center rounded-control border border-edge bg-white px-2.5 lift-sm">
                <img src={m.src} alt={m.alt} className="h-4 w-auto" />
              </span>
            ))}
          </div>

          <div className="mt-4 grid max-w-md gap-4">
            <div>
              <label htmlFor="cc-name" className="eyebrow mb-2 block">Name on card</label>
              <input
                id="cc-name"
                autoComplete="cc-name"
                value={holder}
                onChange={(e) => setHolder(e.target.value)}
                placeholder="Jane Doe"
                className={`${field} ${border("holder")}`}
              />
              {hint("holder")}
            </div>
            <div>
              <label htmlFor="cc-number" className="eyebrow mb-2 block">Card number</label>
              <div className={`flex items-center gap-2 rounded-control border-2 bg-[var(--glass)] px-3 lift-sm ${border("number")}`}>
                <CreditCard width={17} height={17} className="text-ink-muted" />
                <input
                  id="cc-number"
                  inputMode="numeric"
                  autoComplete="cc-number"
                  value={number}
                  onChange={(e) => setNumber(digits(e.target.value).slice(0, 16).replace(/(\d{4})(?=\d)/g, "$1 "))}
                  placeholder="1234 5678 9012 3456"
                  className="w-full bg-transparent py-2.5 text-sm font-medium tabular-nums text-ink outline-none placeholder:text-ink-muted/60"
                />
                {brand && <span className="text-xs font-bold text-ink-muted">{brand}</span>}
              </div>
              {hint("number")}
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="cc-exp" className="eyebrow mb-2 block">Expiry</label>
                <input
                  id="cc-exp"
                  inputMode="numeric"
                  autoComplete="cc-exp"
                  value={expiry}
                  onChange={(e) => {
                    const d = digits(e.target.value).slice(0, 4);
                    setExpiry(d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d);
                  }}
                  placeholder="MM/YY"
                  className={`${field} tabular-nums ${border("expiry")}`}
                />
                {hint("expiry")}
              </div>
              <div>
                <label htmlFor="cc-csc" className="eyebrow mb-2 block">Security code</label>
                <input
                  id="cc-csc"
                  inputMode="numeric"
                  autoComplete="cc-csc"
                  type="password"
                  value={cvc}
                  onChange={(e) => setCvc(digits(e.target.value).slice(0, 4))}
                  placeholder="CVC"
                  className={`${field} tabular-nums ${border("cvc")}`}
                />
                {hint("cvc")}
              </div>
            </div>
          </div>
          <p className="mt-4 flex max-w-md items-start gap-2 text-xs font-semibold text-ink-muted">
            <Lock width={14} height={14} strokeWidth={2.5} className="mt-0.5 shrink-0" />
            Card details are checked in your browser and are not sent to or stored by this website.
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
                {errors.amount ? "—" : <Price eur={amountNum} className="font-bold tabular-nums" />}
              </dd>
            </div>
          </dl>
          <div className="mt-4 flex items-baseline justify-between border-t border-edge pt-4">
            <span className="text-xl text-ink">New balance</span>
            <Price eur={balanceEur + (errors.amount ? 0 : amountNum)} className="font-display text-3xl text-ink" />
          </div>

          {error && (
            <p className="mt-3 rounded-control bg-signal/15 px-3 py-2 text-sm font-bold text-signal-deep">{error}</p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-control border border-edge bg-signal px-6 py-3.5 text-base font-semibold text-on-signal lift-sm transition-[filter] hover:brightness-[1.06] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? (
              <><Loader2 width={18} height={18} strokeWidth={2.5} className="animate-spin" /> Processing payment…</>
            ) : (
              <><Lock width={16} height={16} strokeWidth={2.5} /> Pay <Price eur={errors.amount ? 0 : amountNum} /></>
            )}
          </button>

          <Link href="/account" className="mt-3 block text-center text-sm font-semibold text-ink underline-offset-4 hover:underline">
            ← Back to your account
          </Link>
        </div>
      </div>
    </form>
  );
}
