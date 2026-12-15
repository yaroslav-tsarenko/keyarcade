"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, KeyRound, Loader2, XCircle } from "lucide-react";
import { Price } from "@/components/ui/Price";
import { useCart } from "@/components/ui/CartProvider";

interface IssuedKey {
  name: string;
  qty?: number;
  key: string;
}

type StatusResponse =
  | {
      kind: "order";
      referenceId: string;
      status: string;
      email: string;
      totalEur: number;
      currency: string;
      keys: IssuedKey[];
    }
  | {
      kind: "topup";
      referenceId: string;
      status: string;
      amountEur: number;
      currency: string;
      balanceEur: number | null;
    };

export function PaymentReturnStatus({ referenceId }: { referenceId: string }) {
  const router = useRouter();
  const { clear } = useCart();
  const clearedRef = useRef(false);
  const [data, setData] = useState<StatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;

    async function poll() {
      try {
        const res = await fetch(`/api/payments/status?ref=${encodeURIComponent(referenceId)}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          if (!cancelled) setError(body.error ?? "Could not check payment status.");
          return;
        }
        const json = (await res.json()) as StatusResponse;
        if (cancelled) return;
        setData(json);

        if (json.status === "paid") {
          if (json.kind === "order" && !clearedRef.current) {
            clearedRef.current = true;
            clear();
          }
          router.refresh();
          return;
        }

        if (json.status === "pending" && attempts < 15) {
          attempts += 1;
          timer = setTimeout(poll, 2000);
        }
      } catch {
        if (!cancelled) setError("Could not reach the server to verify your payment.");
      }
    }

    poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [referenceId, clear, router]);

  if (error) {
    return (
      <div className="mx-auto max-w-xl rounded-tile border border-edge bg-[var(--glass)] p-8 text-center lift-lg">
        <div className="mx-auto grid h-16 w-16 place-items-center rounded-full border border-edge bg-signal/15 text-signal-deep lift-md">
          <XCircle width={32} height={32} strokeWidth={2.5} />
        </div>
        <h2 className="mt-5 text-rail text-ink">Unable to verify payment</h2>
        <p className="mt-2 text-sm font-semibold text-ink-muted">{error}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/checkout" className="rounded-control border border-edge bg-signal px-6 py-3 text-sm font-semibold text-on-signal lift-md">
            Back to checkout
          </Link>
          <Link href="/account" className="rounded-control border border-edge bg-[var(--glass)] px-6 py-3 text-sm font-semibold text-ink lift-md">
            Go to your account
          </Link>
        </div>
      </div>
    );
  }

  if (!data || data.status === "pending") {
    return (
      <div className="mx-auto max-w-xl rounded-tile border border-edge bg-[var(--glass)] p-8 text-center lift-lg">
        <div className="mx-auto grid h-16 w-16 place-items-center rounded-full border border-edge bg-preorder-tint text-ink lift-md">
          <Loader2 width={30} height={30} strokeWidth={2.5} className="animate-spin" />
        </div>
        <h2 className="mt-5 text-rail text-ink">Confirming your payment…</h2>
        <p className="mt-2 text-sm font-semibold text-ink-muted">
          Reference <span className="font-mono text-ink">{referenceId}</span>. Please wait a moment while we confirm your card payment.
        </p>
      </div>
    );
  }

  if (data.status === "failed" || data.status === "cancelled") {
    return (
      <div className="mx-auto max-w-xl rounded-tile border border-edge bg-[var(--glass)] p-8 text-center lift-lg">
        <div className="mx-auto grid h-16 w-16 place-items-center rounded-full border border-edge bg-signal/15 text-signal-deep lift-md">
          <XCircle width={32} height={32} strokeWidth={2.5} />
        </div>
        <h2 className="mt-5 text-rail text-ink">
          {data.status === "cancelled" ? "Payment cancelled" : "Payment declined"}
        </h2>
        <p className="mt-2 text-sm font-semibold text-ink-muted">
          {data.status === "cancelled"
            ? "You cancelled the payment before it was completed. No funds were charged."
            : "Your card payment could not be completed. Please try again or use another card."}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            href={data.kind === "topup" ? `/checkout?amount=${data.amountEur}` : "/checkout"}
            className="rounded-control border border-edge bg-signal px-6 py-3 text-sm font-semibold text-on-signal lift-md"
          >
            Try again
          </Link>
          <Link href="/catalog" className="rounded-control border border-edge bg-[var(--glass)] px-6 py-3 text-sm font-semibold text-ink lift-md">
            Browse the shelf
          </Link>
        </div>
      </div>
    );
  }

  if (data.kind === "topup") {
    return (
      <div className="mx-auto max-w-xl rounded-tile border border-edge bg-[var(--glass)] p-8 text-center lift-lg">
        <div className="mx-auto grid h-16 w-16 place-items-center rounded-full border border-edge bg-stock text-ink-invert lift-md">
          <CheckCircle2 width={32} height={32} strokeWidth={2.5} />
        </div>
        <h2 className="mt-5 text-rail text-ink">Payment successful</h2>
        <p className="mt-2 font-semibold text-ink-muted">
          <Price eur={data.amountEur} className="font-black text-ink" /> has been added to your balance.
        </p>
        {data.balanceEur !== null && (
          <p className="mt-1 font-semibold text-ink-muted">
            Your balance is now <Price eur={data.balanceEur} className="font-black text-ink" />.
          </p>
        )}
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

  return (
    <div className="mx-auto max-w-xl rounded-tile border border-edge bg-[var(--glass)] p-8 text-center lift-lg">
      <div className="mx-auto grid h-16 w-16 place-items-center rounded-full border border-edge bg-stock text-ink-invert lift-md">
        <CheckCircle2 width={32} height={32} strokeWidth={2.5} />
      </div>
      <h2 className="mt-5 text-rail text-ink">Order {data.referenceId} confirmed</h2>
      <p className="mt-2 text-sm font-semibold text-ink-muted">
        Your keys are below and a confirmation with a PDF invoice is on its way to {data.email}.
      </p>
      <ul className="mt-6 flex flex-col gap-2 text-left">
        {data.keys.map((k, i) => (
          <li key={i} className="flex items-center gap-2 rounded-control border border-edge bg-[var(--glass)] p-3">
            <KeyRound width={16} height={16} className="text-ink-muted" />
            <span className="font-bold text-ink">{k.name}</span>
            <code className="ml-auto font-mono text-sm font-bold text-signal-deep">{k.key}</code>
          </li>
        ))}
      </ul>
      <Link href="/account" className="mt-6 inline-block rounded-control border border-edge bg-signal px-6 py-3 text-sm font-semibold text-on-signal lift-md">
        Go to your account
      </Link>
    </div>
  );
}
