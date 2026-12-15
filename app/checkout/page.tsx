import type { Metadata } from "next";
import { Wallet } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { ButtonLink } from "@/components/ui/Button";
import { CheckoutForm } from "@/components/sections/CheckoutForm";
import { TopUpCheckout } from "@/components/sections/TopUpCheckout";
import { PaymentReturnStatus } from "@/components/sections/PaymentReturnStatus";

export const metadata: Metadata = {
  title: "Checkout",
};

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<{ amount?: string; ref?: string }>;
}) {
  const sp = await searchParams;
  const ref = sp.ref?.trim();

  if (ref) {
    return (
      <div className="mx-auto max-w-[1100px] px-4 py-8 md:px-6 md:py-10">
        <header className="mb-8">
          <span className="eyebrow inline-block">Payment</span>
          <h1 className="mt-2 text-stage text-ink">Order status</h1>
        </header>
        <PaymentReturnStatus referenceId={ref} />
      </div>
    );
  }

  if (sp.amount !== undefined) {
    const user = await getCurrentUser();
    const asked = Number(sp.amount);
    const initialAmount = Number.isFinite(asked) && asked >= 1 && asked <= 5000 ? asked : 25;

    return (
      <div className="mx-auto max-w-[1100px] px-4 py-8 md:px-6 md:py-10">
        <header className="mb-8">
          <span className="eyebrow inline-block">Your balance</span>
          <h1 className="mt-2 text-stage text-ink">Top up with a card</h1>
        </header>

        {user ? (
          <TopUpCheckout balanceEur={Number(user.balance_eur)} initialAmount={initialAmount} />
        ) : (
          <div className="mx-auto max-w-xl py-12 text-center">
            <div className="mx-auto grid h-20 w-20 place-items-center rounded-tile border border-edge bg-preorder-tint lift-md">
              <Wallet width={38} height={38} strokeWidth={2.5} />
            </div>
            <h2 className="mt-6 text-rail text-ink">Sign in to top up</h2>
            <p className="mx-auto mt-3 max-w-sm font-semibold text-ink-muted">
              Funds are added to your account balance, so you need to be signed in first.
            </p>
            <div className="mt-7 flex justify-center">
              <ButtonLink href="/auth" variant="signal" size="lg">
                Sign in or create an account
              </ButtonLink>
            </div>
          </div>
        )}
      </div>
    );
  }

  const user = await getCurrentUser();

  return (
    <div className="mx-auto max-w-[1100px] px-4 py-8 md:px-6 md:py-10">
      <header className="mb-8">
        <span className="eyebrow inline-block">Checkout</span>
        <h1 className="mt-2 text-stage text-ink">Complete your order</h1>
      </header>
      <CheckoutForm
        initialEmail={user?.email ?? ""}
        initialBirthDate={user?.birth_date ?? ""}
      />
    </div>
  );
}
