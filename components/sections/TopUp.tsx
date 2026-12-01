"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CreditCard } from "lucide-react";

const PRESETS = [10, 25, 50, 100];

export function TopUp() {
  const router = useRouter();
  const [amount, setAmount] = useState("25");
  const amountNum = Number(amount);
  const valid = Number.isFinite(amountNum) && amountNum >= 1 && amountNum <= 5000;

  // Funds are only added after the card step on /checkout — this widget just
  // picks the amount and sends the user there.
  function submit() {
    if (!valid) return;
    router.push(`/checkout?amount=${encodeURIComponent(String(amountNum))}`);
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setAmount(String(p))}
            className={`rounded-control border border-edge px-3 py-1.5 text-sm font-bold lift-sm transition-[filter] hover:brightness-[1.06] ${
              amount === String(p) ? "bg-ink text-ink-invert" : "bg-[var(--glass)] text-ink"
            }`}
          >
            €{p}
          </button>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-control border border-edge bg-[var(--glass)] px-3">
          <span className="font-bold text-ink-muted">€</span>
          <input
            type="number"
            min={1}
            max={5000}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="w-full bg-transparent py-2 text-sm font-bold tabular-nums text-ink outline-none"
            aria-label="Top-up amount in euros"
          />
        </div>
        <button
          type="button"
          onClick={submit}
          disabled={!valid}
          className="inline-flex items-center gap-1.5 rounded-control border border-edge bg-signal px-4 py-2 text-sm font-semibold text-on-signal lift-sm disabled:opacity-60"
        >
          <CreditCard width={16} height={16} strokeWidth={2.5} /> Pay by card
        </button>
      </div>
      {!valid && <p className="mt-2 text-xs font-bold text-signal-deep">Enter an amount between €1 and €5000.</p>}
    </div>
  );
}
