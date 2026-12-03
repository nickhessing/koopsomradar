"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Loader2 } from "lucide-react";
import type { BillingProfileData, SubscriptionSummary } from "@/lib/billing/types";
import { PORTFOLIO_QUERY_KEYS } from "@/hooks/use-portfolio";
import { DashboardSubnav } from "@/components/dashboard/dashboard-subnav";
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

const INPUT_CLASS =
  "mt-1.5 h-10 w-full rounded-xl border border-slate-200/90 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-400 focus:outline-none";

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
        message: "Factuurgegevens opgeslagen voor toekomstige facturen.",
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
          "Pro-abonnement opgezegd. Je behoudt toegang tot het einde van de huidige periode.",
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
    <div className="min-h-[calc(100vh-3.5rem)] bg-[#fafafa]">
      <DashboardSubnav />

      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
        <div className="mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
            Instellingen
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Beheer je bedrijfsgegevens voor btw-facturen en je abonnement.
          </p>
        </div>

        {feedback && (
          <div
            className={`mb-6 flex items-center gap-2 rounded-xl border bg-white px-4 py-3 text-sm ${
              feedback.type === "success"
                ? "border-emerald-200/80 text-emerald-900"
                : "border-red-200/80 text-red-700"
            }`}
          >
            {feedback.type === "success" ? (
              <Check className="h-4 w-4 shrink-0 text-emerald-600" strokeWidth={2} />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-500" />
            )}
            <span>{feedback.message}</span>
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-3">
          {/* Zakelijke factuurgegevens */}
          <form
            onSubmit={handleSubmit}
            className="rounded-2xl border border-slate-200/80 bg-white p-6 lg:col-span-2"
          >
            <div className="border-b border-slate-100 pb-4">
              <h2 className="text-sm font-semibold text-slate-900">
                Factuurgegevens
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Deze gegevens worden automatisch op nieuwe PDF-facturen vermeld.
              </p>
            </div>

            {isLoading ? (
              <div className="flex items-center gap-2 py-12 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                Gegevens laden...
              </div>
            ) : (
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="companyName"
                    className="block text-xs font-medium text-slate-600"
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
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label
                    htmlFor="kvkNumber"
                    className="block text-xs font-medium text-slate-600"
                  >
                    KvK-nummer
                  </label>
                  <input
                    id="kvkNumber"
                    type="text"
                    value={form.kvkNumber}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, kvkNumber: e.target.value }))
                    }
                    placeholder="81234567"
                    className={`${INPUT_CLASS} font-mono`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="vatNumber"
                    className="block text-xs font-medium text-slate-600"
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
                    className={`${INPUT_CLASS} font-mono uppercase`}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="streetAddress"
                    className="block text-xs font-medium text-slate-600"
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
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label
                    htmlFor="postalCode"
                    className="block text-xs font-medium text-slate-600"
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
                    className={`${INPUT_CLASS} font-mono`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="city"
                    className="block text-xs font-medium text-slate-600"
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
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label
                    htmlFor="country"
                    className="block text-xs font-medium text-slate-600"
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
                    className={`${INPUT_CLASS} font-mono uppercase`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="billingEmail"
                    className="block text-xs font-medium text-slate-600"
                  >
                    Factuur e-mailadres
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
                    className={INPUT_CLASS}
                  />
                </div>
              </div>
            )}

            <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4">
              <p className="text-xs text-slate-400">
                Eerdere facturen blijven ongewijzigd.
              </p>
              <Button
                type="submit"
                id="btn-save-billing-profile"
                variant="primary"
                disabled={saveMutation.isPending || isLoading}
                className="h-9 rounded-xl"
              >
                {saveMutation.isPending && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Opslaan
              </Button>
            </div>
          </form>

          {/* Abonnement */}
          <div className="flex flex-col gap-4">
            <div className="rounded-2xl border border-slate-200/80 bg-white p-6">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">
                  Abonnement
                </h2>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    sub?.tier === "pro"
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {sub?.tier === "pro" ? "Pro" : "Gratis"}
                </span>
              </div>

              <dl className="mt-5 space-y-3 text-xs">
                <div className="flex justify-between">
                  <dt className="text-slate-500">Status</dt>
                  <dd className="font-medium text-slate-900">
                    {sub?.status === "canceled"
                      ? "Opgezegd"
                      : sub?.tier === "pro"
                        ? "Actief"
                        : "Geen abonnement"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Credits saldo</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums">
                    {sub?.creditsBalance ?? 0} cr
                  </dd>
                </div>
                {sub?.currentPeriodEnd && (
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Periode t/m</dt>
                    <dd className="font-medium text-slate-900 tabular-nums">
                      {formatDutchDate(sub.currentPeriodEnd)}
                    </dd>
                  </div>
                )}
              </dl>

              <div className="mt-6 flex flex-col gap-2">
                <Link href="/prijzen" className="block">
                  <Button
                    variant="primary"
                    className="h-9 w-full rounded-xl"
                    size="sm"
                  >
                    Credits of Pro beheren
                  </Button>
                </Link>

                {sub?.tier === "pro" && sub?.status !== "canceled" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={cancelSubMutation.isPending}
                    onClick={() => cancelSubMutation.mutate()}
                    className="h-9 w-full rounded-xl text-red-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                  >
                    {cancelSubMutation.isPending && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    Abonnement opzeggen
                  </Button>
                )}
              </div>
            </div>

            <p className="px-1 text-xs leading-relaxed text-slate-400">
              KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
              onderdeel uit van het Kadaster. Betalingen verlopen veilig via Mollie.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
