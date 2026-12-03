"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import type { BillingProfileData, SubscriptionSummary } from "@/lib/billing/types";
import { PORTFOLIO_QUERY_KEYS } from "@/hooks/use-portfolio";
import { DashboardSubnav } from "@/components/dashboard/dashboard-subnav";
import {
  Badge,
  Button,
  FeedbackBanner,
  FieldLabel,
  Input,
  LegalFooter,
  PageHeader,
  PageShell,
  Surface,
} from "@/components/ui";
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
    <PageShell subnav={<DashboardSubnav />}>
      <PageHeader
        title="Instellingen"
        description="Beheer je bedrijfsgegevens voor btw-facturen en je abonnement."
      />

      {feedback && (
        <FeedbackBanner
          type={feedback.type}
          message={feedback.message}
          variant="card"
          onDismiss={() => setFeedback(null)}
          className="mb-6"
        />
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Zakelijke factuurgegevens */}
        <Surface padding="md" className="lg:col-span-2">
          <form onSubmit={handleSubmit}>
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
                  <FieldLabel htmlFor="companyName">Bedrijfsnaam</FieldLabel>
                  <Input
                    id="companyName"
                    type="text"
                    value={form.companyName}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, companyName: e.target.value }))
                    }
                    placeholder="Bijv. Hessing Vastgoed Advies B.V."
                  />
                </div>

                <div>
                  <FieldLabel htmlFor="kvkNumber">KvK-nummer</FieldLabel>
                  <Input
                    id="kvkNumber"
                    type="text"
                    mono
                    value={form.kvkNumber}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, kvkNumber: e.target.value }))
                    }
                    placeholder="81234567"
                  />
                </div>

                <div>
                  <FieldLabel htmlFor="vatNumber">BTW-nummer</FieldLabel>
                  <Input
                    id="vatNumber"
                    type="text"
                    mono
                    value={form.vatNumber}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, vatNumber: e.target.value }))
                    }
                    placeholder="NL862145901B01"
                    className="uppercase"
                  />
                </div>

                <div className="sm:col-span-2">
                  <FieldLabel htmlFor="streetAddress">
                    Straat en huisnummer
                  </FieldLabel>
                  <Input
                    id="streetAddress"
                    type="text"
                    value={form.streetAddress}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, streetAddress: e.target.value }))
                    }
                    placeholder="Keizersgracht 482"
                  />
                </div>

                <div>
                  <FieldLabel htmlFor="postalCode">Postcode</FieldLabel>
                  <Input
                    id="postalCode"
                    type="text"
                    mono
                    value={form.postalCode}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, postalCode: e.target.value }))
                    }
                    placeholder="1017 EG"
                  />
                </div>

                <div>
                  <FieldLabel htmlFor="city">Plaats</FieldLabel>
                  <Input
                    id="city"
                    type="text"
                    value={form.city}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, city: e.target.value }))
                    }
                    placeholder="Amsterdam"
                  />
                </div>

                <div>
                  <FieldLabel htmlFor="country">Landcode</FieldLabel>
                  <Input
                    id="country"
                    type="text"
                    mono
                    value={form.country}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, country: e.target.value }))
                    }
                    placeholder="NL"
                    className="uppercase"
                  />
                </div>

                <div>
                  <FieldLabel htmlFor="billingEmail">
                    Factuur e-mailadres
                  </FieldLabel>
                  <Input
                    id="billingEmail"
                    type="email"
                    required
                    value={form.billingEmail}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, billingEmail: e.target.value }))
                    }
                    placeholder="administratie@bedrijf.nl"
                  />
                </div>
              </div>
            )}

            <div className="mt-6 flex flex-col-reverse gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-slate-400">
                Eerdere facturen blijven ongewijzigd.
              </p>
              <Button
                type="submit"
                id="btn-save-billing-profile"
                variant="primary"
                disabled={saveMutation.isPending || isLoading}
                className="w-full sm:w-auto"
              >
                {saveMutation.isPending && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Opslaan
              </Button>
            </div>
          </form>
        </Surface>

        {/* Abonnement */}
        <div className="flex flex-col gap-4">
          <Surface padding="md">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Abonnement
              </h2>
              <Badge variant={sub?.tier === "pro" ? "emerald" : "default"}>
                {sub?.tier === "pro" ? "Pro" : "Gratis"}
              </Badge>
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
                <Button variant="primary" className="w-full" size="sm">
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
                  className="w-full text-red-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                >
                  {cancelSubMutation.isPending && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Abonnement opzeggen
                </Button>
              )}
            </div>
          </Surface>

          <p className="px-1 text-xs leading-relaxed text-slate-400">
            Betalingen verlopen veilig via Mollie.
          </p>
        </div>
      </div>

      <LegalFooter />
    </PageShell>
  );
}
