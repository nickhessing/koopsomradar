import type { Metadata } from "next";
import { PricingCheckout } from "@/components/billing/pricing-checkout";

export const metadata: Metadata = {
  title: "Prijzen & Credits — KoopsomRadar",
  description:
    "Transparante prijzen voor losse kadastrale koopsom-credits en het Pro-abonnement via Mollie (iDEAL | Wero, creditcard, SEPA) met automatische B2B PDF-facturen.",
};

export default function PrijzenPage() {
  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-slate-50/60">
      <PricingCheckout />
    </main>
  );
}
