"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Building2,
  Check,
  CreditCard,
  Loader2,
  Save,
  ShieldCheck,
} from "lucide-react";
import type { BillingProfileData, SubscriptionSummary } from "@/lib/billing/types";
import { PORTFOLIO_QUERY_KEYS } from "@/hooks/use-portfolio";
import { DashboardSubnav } from "@/components/dashboard/dashboard-subnav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDutchDate } from "@/lib/utils";

const EMPTY_PROFILE: BillingProfileData = {
  companyName: "",
  kvkNumber: "",
  vatNumber: "",
  streetAddress: "",
  postalCode: "",
  city: "",
  country: "NL",
  billingEmail: "",
};

export function BillingSettingsView() {
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery<{
    profile: BillingProfileData;
    subscription: SubscriptionSummary;
  }>({
    queryKey: ["billing-profile"],
    queryFn: async () => {
      const res = await fetch("/api/billing/profile");
      if (!res.ok) throw new Error("Kon facturatieprofiel niet laden");
      return res.json();
    },
  });

  const [form, setForm] = React.useState<BillingProfileData>(EMPTY_PROFILE);
  const [initialized, setInitialized] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  if (data?.profile && !initialized) {
    setForm(data.profile);
    setInitialized(true);
  }

  const saveMutation = useMutation({
    mutationFn: async (payload: BillingProfileData) => {
      const res = await fetch("/api/billing/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as {
        profile?: BillingProfileData;
        error?: string;
      };
      if (!res.ok) throw new Error(json.error ?? "Opslaan mislukt");
      return json.profile!;
    },
    onSuccess: (saved) => {
      setForm(saved);
      setFeedback({
        type: "success",
        message:
          "Zakelijk facturatieprofiel opgeslagen. Nieuwe facturen gebruiken automatisch deze gegevens.",
      });
      void queryClient.invalidateQueries({ queryKey: ["billing-profile"] });
    },
    onError: (err) => {
      setFeedback({ type: "error", message: (err as Error).message });
    },
  });

  const cancelSubMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/billing/subscription/cancel", {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as {
        subscription?: SubscriptionSummary;
        error?: string;
      };
      if (!res.ok) throw new Error(json.error ?? "Opzeggen mislukt");
      return json.subscription!;
    },
    onSuccess: () => {
      setFeedback({
        type: "success",
        message:
          "Pro-abonnement opgezegd. Je behoudt toegang tot het einde van de huidige factuurperiode.",
      });
      void queryClient.invalidateQueries({ queryKey: ["billing-profile"] });
      void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });
    },
    onError: (err) => {
      setFeedback({ type: "error", message: (err as Error).message });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    saveMutation.mutate(form);
  };

  const sub = data?.subscription;

  return (
    <div className="min-h-[calc(100vh-3.5rem)] bg-slate-50/60">
      <DashboardSubnav />

      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <div className="mb-6">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Facturatieprofiel & Abonnement
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Beheer je zakelijke B2B-gegevens voor automatische PDF-facturen en je
            Mollie-abonnement.
          </p>
        </div>

        {feedback && (
          <div
            className={`mb-6 flex items-center gap-2 rounded-xl border px-4 py-3 text-sm ${
              feedback.type === "success"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-red-200 bg-red-50 text-red-800"
            }`}
          >
            {feedback.type === "success" ? (
              <Check className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            )}
            <span>{feedback.message}</span>
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-3">
          {/* Zakelijk B2B Facturatieprofiel */}
          <form
            onSubmit={handleSubmit}
            className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs lg:col-span-2"
          >
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-4">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <Building2 className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  B2B Factuurgegevens
                </h2>
                <p className="text-xs text-slate-500">
                  Wordt bij iedere betaling als onveranderlijke JSONB-snapshot op je
                  PDF-factuur vastgelegd.
                </p>
              </div>
            </div>

            {isLoading ? (
              <div className="flex items-center gap-2 py-10 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                Gegevens laden...
              </div>
            ) : (
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="companyName"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Bedrijfsnaam
                  </label>
                  <input
                    id="companyName"
                    type="text"
                    value={form.companyName}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, companyName: e.target.value }))
                    }
                    placeholder="Bijv. Hessing Vastgoed Advies B.V."
                    className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="kvkNumber"
                    className="block text-xs font-medium text-slate-700"
                  >
                    KvK-nummer (8 cijfers)
                  </label>
                  <input
                    id="kvkNumber"
                    type="text"
                    value={form.kvkNumber}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, kvkNumber: e.target.value }))
                    }
                    placeholder="81234567"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="vatNumber"
                    className="block text-xs font-medium text-slate-700"
                  >
                    BTW-nummer
                  </label>
                  <input
                    id="vatNumber"
                    type="text"
                    value={form.vatNumber}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, vatNumber: e.target.value }))
                    }
                    placeholder="NL862145901B01"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 uppercase focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="streetAddress"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Straat en huisnummer
                  </label>
                  <input
                    id="streetAddress"
                    type="text"
                    value={form.streetAddress}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, streetAddress: e.target.value }))
                    }
                    placeholder="Keizersgracht 482"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="postalCode"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Postcode
                  </label>
                  <input
                    id="postalCode"
                    type="text"
                    value={form.postalCode}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, postalCode: e.target.value }))
                    }
                    placeholder="1017 EG"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="city"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Plaats
                  </label>
                  <input
                    id="city"
                    type="text"
                    value={form.city}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, city: e.target.value }))
                    }
                    placeholder="Amsterdam"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="country"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Landcode
                  </label>
                  <input
                    id="country"
                    type="text"
                    value={form.country}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, country: e.target.value }))
                    }
                    placeholder="NL"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 uppercase focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="billingEmail"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Factuur e-mailadres *
                  </label>
                  <input
                    id="billingEmail"
                    type="email"
                    required
                    value={form.billingEmail}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, billingEmail: e.target.value }))
                    }
                    placeholder="administratie@bedrijf.nl"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4">
              <p className="text-[11px] text-slate-500">
                Historische facturen blijven juridisch ongewijzigd.
              </p>
              <Button
                type="submit"
                id="btn-save-billing-profile"
                variant="primary"
                disabled={saveMutation.isPending || isLoading}
              >
                {saveMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                Profiel opslaan
              </Button>
            </div>
          </form>

          {/* Abonnement & Mollie status */}
          <div className="flex flex-col gap-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-slate-700" />
                  <h2 className="text-base font-semibold text-slate-900">
                    Abonnement
                  </h2>
                </div>
                <Badge variant={sub?.tier === "pro" ? "emerald" : "default"}>
                  {sub?.tier === "pro" ? "Pro" : "Gratis"}
                </Badge>
              </div>

              <dl className="mt-4 space-y-2.5 text-xs">
                <div className="flex justify-between">
                  <dt className="text-slate-500">Status</dt>
                  <dd className="font-medium text-slate-900 capitalize">
                    {sub?.status === "canceled"
                      ? "Opgezegd (actief tot einddatum)"
                      : sub?.tier === "pro"
                        ? "Actief (SEPA / Kaart)"
                        : "Geen abonnement"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Credits saldo</dt>
                  <dd className="font-mono font-semibold text-slate-900">
                    {sub?.creditsBalance ?? 0} credits
                  </dd>
                </div>
                {sub?.currentPeriodEnd && (
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Huidige periode t/m</dt>
                    <dd className="font-medium text-slate-900">
                      {formatDutchDate(sub.currentPeriodEnd)}
                    </dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-slate-500">Mollie koppeling</dt>
                  <dd className="font-mono text-[11px] text-slate-700 uppercase">
                    {sub?.mollieMode ?? "demo"}
                  </dd>
                </div>
              </dl>

              <div className="mt-5 flex flex-col gap-2">
                <Link href="/prijzen" className="block">
                  <Button variant="primary" className="w-full" size="sm">
                    Credits opwaarderen / Pro
                  </Button>
                </Link>

                {sub?.tier === "pro" && sub?.status !== "canceled" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={cancelSubMutation.isPending}
                    onClick={() => cancelSubMutation.mutate()}
                    className="w-full text-red-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                  >
                    {cancelSubMutation.isPending && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    Pro-abonnement opzeggen
                  </Button>
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 text-xs leading-relaxed text-slate-600">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <p>
                  KoopsomRadar is een onafhankelijke commerciële dienst en maakt
                  geen onderdeel uit van het Kadaster. Betalingen worden veilig
                  verwerkt door Mollie B.V.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
