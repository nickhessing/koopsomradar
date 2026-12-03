"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CreditCard,
  FileDown,
  Loader2,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  BILLING_PRODUCTS,
  CREDIT_BUNDLES_LIST,
  formatEuroExactFromCents,
  type ProductId,
} from "@/lib/billing/products";
import type { InvoiceRecord } from "@/lib/billing/types";
import { PORTFOLIO_QUERY_KEYS, useAccountQuery } from "@/hooks/use-portfolio";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

interface CheckoutApiResponse {
  mode: "live" | "test" | "demo";
  paymentId: string;
  checkoutUrl: string | null;
  invoice?: InvoiceRecord;
  creditsAdded?: number;
  newCreditsBalance?: number;
}

export function PricingCheckout() {
  const queryClient = useQueryClient();
  const { data: account } = useAccountQuery();

  const [activeProductId, setActiveProductId] = React.useState<ProductId | null>(
    null
  );
  const [completedInvoice, setCompletedInvoice] = React.useState<{
    invoice: InvoiceRecord;
    creditsAdded: number;
    newBalance: number;
  } | null>(null);
  const [checkoutError, setCheckoutError] = React.useState<string | null>(null);

  const checkoutMutation = useMutation({
    mutationFn: async (productId: ProductId) => {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId }),
      });
      const data = (await res.json().catch(() => ({}))) as CheckoutApiResponse & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Betaling starten mislukt");
      }
      return data;
    },
    onMutate: (productId) => {
      setActiveProductId(productId);
      setCheckoutError(null);
      setCompletedInvoice(null);
    },
    onSuccess: (data) => {
      if (data.checkoutUrl) {
        window.location.assign(data.checkoutUrl);
        return;
      }
      if (data.invoice) {
        setCompletedInvoice({
          invoice: data.invoice,
          creditsAdded: data.creditsAdded ?? 0,
          newBalance: data.newCreditsBalance ?? 0,
        });
        void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });
        void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
        void queryClient.invalidateQueries({ queryKey: ["invoices"] });
      }
    },
    onError: (err) => {
      setCheckoutError((err as Error).message);
    },
    onSettled: () => {
      setActiveProductId(null);
    },
  });

  const pro = BILLING_PRODUCTS.pro_monthly;

  return (
    <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:py-16">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div className="max-w-2xl">
          <Badge variant="blue" className="mb-3">
            iDEAL | Wero · Creditcard · SEPA-incasso via Mollie
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
            Credits & Pro-abonnement
          </h1>
          <p className="mt-3 text-base leading-relaxed text-slate-600">
            Alle prijzen zijn exclusief 21% btw. Eenmaal ontgrendelde koopsommen
            blijven onbeperkt inzichtelijk in jouw account. Na elke betaling ontvang
            je automatisch een B2B PDF-factuur met oplopend factuurnummer.
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-start gap-1.5 sm:items-end">
          {account && (
            <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs shadow-2xs">
              <span className="text-slate-500">Huidig saldo: </span>
              <span className="font-mono font-semibold text-slate-900">
                {account.creditsBalance} credits
              </span>
            </div>
          )}
          <Link
            href="/dashboard/instellingen"
            className="text-xs font-medium text-blue-600 hover:underline"
          >
            Zakelijk facturatieprofiel (KvK / BTW) instellen →
          </Link>
        </div>
      </div>

      {/* Bevestigingsbanner na succesvolle aankoop */}
      {completedInvoice && (
        <div
          id="checkout-success-banner"
          className="mt-8 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 shadow-xs"
        >
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
                <Check className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-semibold text-emerald-950">
                  Betaling verwerkt · +{completedInvoice.creditsAdded} credits
                  bijgeschreven (nieuw saldo: {completedInvoice.newBalance} credits)
                </p>
                <p className="mt-0.5 text-xs text-emerald-900/80">
                  Factuur{" "}
                  <span className="font-mono font-semibold">
                    {completedInvoice.invoice.invoiceNumber}
                  </span>{" "}
                  ({formatEuroExactFromCents(completedInvoice.invoice.amountInclVat)}{" "}
                  incl. 21% btw) is gegenereerd met je huidige facturatie-snapshot.
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <a
                href={`${completedInvoice.invoice.pdfUrl}?download=1`}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-800"
              >
                <FileDown className="h-3.5 w-3.5" />
                Download PDF
              </a>
              <Link href="/dashboard/facturen">
                <Button variant="outline" size="sm">
                  Alle facturen
                </Button>
              </Link>
            </div>
          </div>
        </div>
      )}

      {checkoutError && (
        <div className="mt-6 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
          <span>{checkoutError}</span>
        </div>
      )}

      {/* Pro Abonnement Highlight */}
      <section className="mt-10 rounded-2xl border border-slate-900/10 bg-slate-900 p-6 text-white shadow-lg sm:p-8">
        <div className="flex flex-col justify-between gap-6 md:flex-row md:items-center">
          <div className="max-w-xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-500/20 px-3 py-1 text-xs font-semibold text-blue-300">
              <Sparkles className="h-3.5 w-3.5" />
              Meest gekozen door professionals
            </div>
            <h2 className="mt-3 text-2xl font-bold tracking-tight">
              KoopsomRadar Pro
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">
              Voor makelaars, beleggers en taxateurs die dagelijks op de hoogte
              willen blijven van kadastrale mutaties in hun werkgebied.
            </p>

            <ul className="mt-5 grid gap-2.5 text-sm text-slate-200 sm:grid-cols-2">
              <li className="flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                30 maandelijkse credits inbegrepen
              </li>
              <li className="flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                Tot 500 gevolgde percelen (gratis: 25)
              </li>
              <li className="flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                Dagelijkse mutatie-monitoring & digest
              </li>
              <li className="flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                Bulk CSV / Excel-export van selecties
              </li>
            </ul>
          </div>

          <div className="flex shrink-0 flex-col items-start rounded-xl border border-white/10 bg-white/5 p-5 md:items-end">
            <div className="text-3xl font-bold tracking-tight">
              {formatEuroExactFromCents(pro.amountExclVatCents)}
              <span className="text-sm font-normal text-slate-300"> / mnd</span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Excl. 21% btw ({formatEuroExactFromCents(pro.amountInclVatCents)} incl.
              btw) · Maandelijks opzegbaar
            </p>
            <Button
              type="button"
              id="btn-checkout-pro"
              variant="primary"
              size="lg"
              disabled={checkoutMutation.isPending}
              onClick={() => checkoutMutation.mutate("pro_monthly")}
              className="mt-5 w-full md:w-auto"
            >
              {activeProductId === "pro_monthly" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CreditCard className="h-4 w-4" />
              )}
              Activeer Pro (+30 credits)
              <ArrowRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </section>

      {/* Losse Creditbundels */}
      <section className="mt-10">
        <h2 className="text-lg font-semibold tracking-tight text-slate-900">
          Losse creditbundels (zonder abonnement)
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Direct bijgeschreven na betaling met automatische B2B PDF-factuur. Gratis
          accounts kunnen tot 25 percelen volgen.
        </p>

        <div className="mt-5 grid gap-5 md:grid-cols-3">
          {CREDIT_BUNDLES_LIST.map((bundle) => {
            const isLoading = activeProductId === bundle.id;
            return (
              <div
                key={bundle.id}
                className={`flex flex-col justify-between rounded-2xl border bg-white p-6 shadow-xs ${
                  bundle.featured
                    ? "border-blue-600/50 ring-2 ring-blue-600/10"
                    : "border-slate-200"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-base font-semibold text-slate-900">
                      {bundle.name.replace(/\s*\([^)]*\)/, "")}
                    </h3>
                    <Badge variant={bundle.featured ? "blue" : "default"}>
                      {bundle.credits} credits
                    </Badge>
                  </div>
                  <div className="mt-4 flex items-baseline gap-2">
                    <span className="text-3xl font-bold tracking-tight text-slate-900">
                      {formatEuroExactFromCents(bundle.amountExclVatCents)}
                    </span>
                    <span className="text-xs text-slate-500">excl. 21% btw</span>
                  </div>
                  <p className="mt-1 font-mono text-xs font-medium text-emerald-700">
                    {bundle.unitPriceLabel}
                  </p>
                  <p className="mt-2 text-xs text-slate-500">
                    Totaal incl. 21% btw:{" "}
                    <strong className="font-semibold text-slate-700">
                      {formatEuroExactFromCents(bundle.amountInclVatCents)}
                    </strong>
                  </p>
                </div>

                <Button
                  type="button"
                  id={`btn-checkout-${bundle.id}`}
                  variant={bundle.featured ? "primary" : "outline"}
                  disabled={checkoutMutation.isPending}
                  onClick={() => checkoutMutation.mutate(bundle.id)}
                  className="mt-6 w-full"
                >
                  {isLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <CreditCard className="h-4 w-4" />
                  )}
                  Koop {bundle.credits} credits
                </Button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Verplichte Onafhankelijkheids-disclaimer & Kadaster compliance */}
      <section className="mt-12 rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
          <div className="space-y-1.5 text-xs leading-relaxed text-slate-600">
            <p className="font-semibold text-slate-900">
              Onafhankelijke commerciële dienstverlening & AVG-compliance
            </p>
            <p>
              KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
              onderdeel uit van het Kadaster. Kaartgegevens worden geleverd onder
              CC-BY via PDOK (© Kadaster | BAG).
            </p>
            <p>
              In overeenstemming met de AVG en de Algemene Leveringsvoorwaarden van
              het Kadaster worden er nergens namen van natuurlijke personen of
              eigenaren opgeslagen of getoond.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
