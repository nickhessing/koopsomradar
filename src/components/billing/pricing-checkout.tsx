"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  FileDown,
  Loader2,
} from "lucide-react";
import {
  BILLING_PRODUCTS,
  CREDIT_BUNDLES_LIST,
  formatEuroExactFromCents,
  type ProductId,
} from "@/lib/billing/products";
import type { InvoiceRecord } from "@/lib/billing/types";
import { PORTFOLIO_QUERY_KEYS, useAccountQuery } from "@/hooks/use-portfolio";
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
    <div className="min-h-[calc(100vh-3.5rem)] bg-[#fafafa]">
      <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:py-16">
        {/* Rustige, heldere kop */}
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div className="max-w-xl">
            <h1 className="text-3xl font-semibold tracking-tight text-slate-950">
              Prijzen & Credits
            </h1>
            <p className="mt-2.5 text-[15px] leading-relaxed text-slate-500">
              Alle prijzen exclusief 21% btw. Ontgrendelde koopsommen blijven
              onbeperkt inzichtelijk met automatische btw-factuur.
            </p>
          </div>

          <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
            {account && (
              <p className="text-xs text-slate-500">
                Huidig saldo:{" "}
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {account.creditsBalance} credits
                </span>
              </p>
            )}
            <Link
              href="/dashboard/instellingen"
              className="text-xs font-medium text-slate-600 underline decoration-slate-300 underline-offset-4 transition-colors hover:text-slate-950"
            >
              Facturatieprofiel instellen
            </Link>
          </div>
        </div>

        {/* Bevestigingsbanner na succesvolle aankoop */}
        {completedInvoice && (
          <div
            id="checkout-success-banner"
            className="mt-8 rounded-2xl border border-emerald-200/80 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div className="flex items-start gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
                  <Check className="h-4 w-4" strokeWidth={2} />
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    +{completedInvoice.creditsAdded} credits bijgeschreven
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Factuur{" "}
                    <span className="font-mono font-medium text-slate-700">
                      {completedInvoice.invoice.invoiceNumber}
                    </span>{" "}
                    ·{" "}
                    {formatEuroExactFromCents(
                      completedInvoice.invoice.amountInclVat
                    )}{" "}
                    incl. btw · Nieuw saldo: {completedInvoice.newBalance} cr
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <a
                  href={`${completedInvoice.invoice.pdfUrl}?download=1`}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-medium text-white transition-colors hover:bg-slate-800"
                >
                  <FileDown className="h-3.5 w-3.5" strokeWidth={1.75} />
                  Download PDF
                </a>
                <Link href="/dashboard/facturen">
                  <Button variant="outline" size="sm" className="h-9 rounded-xl">
                    Facturen
                  </Button>
                </Link>
              </div>
            </div>
          </div>
        )}

        {checkoutError && (
          <div className="mt-6 flex items-center gap-2 rounded-xl border border-red-200/80 bg-white px-4 py-3 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-500" />
            <span>{checkoutError}</span>
          </div>
        )}

        {/* Pro Abonnement */}
        <section className="mt-10 rounded-2xl bg-slate-950 p-7 text-white sm:p-9">
          <div className="flex flex-col justify-between gap-8 md:flex-row md:items-center">
            <div className="max-w-lg">
              <p className="text-xs font-medium text-slate-400">
                Voor makelaars, beleggers & taxateurs
              </p>
              <h2 className="mt-1.5 text-2xl font-semibold tracking-tight">
                KoopsomRadar Pro
              </h2>

              <ul className="mt-6 grid gap-2.5 text-[13px] text-slate-300 sm:grid-cols-2">
                <li className="flex items-center gap-2">
                  <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
                  30 maandelijkse credits
                </li>
                <li className="flex items-center gap-2">
                  <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
                  Tot 500 gevolgde percelen
                </li>
                <li className="flex items-center gap-2">
                  <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
                  Dagelijkse mutatie-meldingen
                </li>
                <li className="flex items-center gap-2">
                  <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
                  CSV / Excel-export
                </li>
              </ul>
            </div>

            <div className="flex shrink-0 flex-col items-start md:items-end">
              <div className="flex items-baseline gap-1 font-mono tabular-nums">
                <span className="text-3xl font-semibold tracking-tight">
                  {formatEuroExactFromCents(pro.amountExclVatCents)}
                </span>
                <span className="text-sm text-slate-400">/ mnd</span>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Excl. btw · Maandelijks opzegbaar
              </p>
              <button
                type="button"
                id="btn-checkout-pro"
                disabled={checkoutMutation.isPending}
                onClick={() => checkoutMutation.mutate("pro_monthly")}
                className="mt-5 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-white px-5 text-sm font-medium text-slate-950 transition-colors hover:bg-slate-100 disabled:opacity-50 md:w-auto cursor-pointer"
              >
                {activeProductId === "pro_monthly" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : null}
                <span>Activeer Pro</span>
                <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </section>

        {/* Losse Creditbundels */}
        <section className="mt-12">
          <div className="flex flex-col justify-between gap-1 sm:flex-row sm:items-baseline">
            <h2 className="text-base font-semibold tracking-tight text-slate-900">
              Losse creditbundels
            </h2>
            <p className="text-xs text-slate-500">
              Zonder abonnement · iDEAL, creditcard & btw-factuur
            </p>
          </div>

          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {CREDIT_BUNDLES_LIST.map((bundle) => {
              const isLoading = activeProductId === bundle.id;
              return (
                <div
                  key={bundle.id}
                  className={`flex flex-col justify-between rounded-2xl border bg-white p-6 transition-colors ${
                    bundle.featured
                      ? "border-slate-900"
                      : "border-slate-200/80 hover:border-slate-300"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        {bundle.name.replace(/\s*\([^)]*\)/, "")}
                      </h3>
                      <span className="font-mono text-xs text-slate-500 tabular-nums">
                        {bundle.credits} cr
                      </span>
                    </div>

                    <div className="mt-5 flex items-baseline gap-1.5">
                      <span className="font-mono text-3xl font-semibold tracking-tight text-slate-950 tabular-nums">
                        {formatEuroExactFromCents(bundle.amountExclVatCents)}
                      </span>
                      <span className="text-xs text-slate-400">excl. btw</span>
                    </div>

                    <p className="mt-1.5 font-mono text-xs text-emerald-700 tabular-nums">
                      {bundle.unitPriceLabel}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-400">
                      Incl. 21% btw:{" "}
                      {formatEuroExactFromCents(bundle.amountInclVatCents)}
                    </p>
                  </div>

                  <button
                    type="button"
                    id={`btn-checkout-${bundle.id}`}
                    disabled={checkoutMutation.isPending}
                    onClick={() => checkoutMutation.mutate(bundle.id)}
                    className={`mt-6 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl text-sm font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                      bundle.featured
                        ? "bg-slate-900 text-white hover:bg-slate-800"
                        : "border border-slate-200 bg-white text-slate-900 hover:bg-slate-50"
                    }`}
                  >
                    {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                    Koop {bundle.credits} credits
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Verplichte Onafhankelijkheids-disclaimer & AVG compliance */}
        <footer className="mt-14 border-t border-slate-200/70 pt-6 text-xs leading-relaxed text-slate-400">
          <p>
            KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
            onderdeel uit van het Kadaster. Kaartgegevens worden geleverd onder
            CC-BY via PDOK (© Kadaster | BAG). Conform de AVG worden er geen namen
            van natuurlijke personen of eigenaren opgeslagen of getoond.
          </p>
        </footer>
      </div>
    </div>
  );
}
