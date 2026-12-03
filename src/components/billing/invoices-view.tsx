"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ExternalLink,
  FileDown,
  FileText,
  Loader2,
  Plus,
  Receipt,
  ShieldCheck,
} from "lucide-react";
import type {
  CreditTransactionRecord,
  InvoiceRecord,
  SubscriptionSummary,
} from "@/lib/billing/types";
import { formatEuroExactFromCents } from "@/lib/billing/products";
import { DashboardSubnav } from "@/components/dashboard/dashboard-subnav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDutchDate } from "@/lib/utils";

const TX_TYPE_LABELS: Record<
  CreditTransactionRecord["type"],
  { label: string; variant: "emerald" | "blue" | "amber" | "default" }
> = {
  bundle_purchase: { label: "Bundel", variant: "emerald" },
  subscription_grant: { label: "Pro maandcredits", variant: "blue" },
  lookup: { label: "Koopsom opvraging", variant: "default" },
  refund: { label: "Terugboeking", variant: "amber" },
};

export function InvoicesView() {
  const { data, isLoading } = useQuery<{
    invoices: InvoiceRecord[];
    transactions: CreditTransactionRecord[];
    subscription: SubscriptionSummary;
  }>({
    queryKey: ["invoices"],
    queryFn: async () => {
      const res = await fetch("/api/invoices");
      if (!res.ok) throw new Error("Kon facturen niet laden");
      return res.json();
    },
  });

  const invoices = data?.invoices ?? [];
  const transactions = data?.transactions ?? [];

  return (
    <div className="min-h-[calc(100vh-3.5rem)] bg-slate-50/60">
      <DashboardSubnav />

      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Facturen & Credit-historie
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Alle B2B PDF-facturen met oplopende factuurnummers (
              <code className="font-mono text-xs">INV-2026-XXXX</code>) en
              onveranderlijke klantgegevens-snapshot.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Link href="/dashboard/instellingen">
              <Button variant="outline" size="sm">
                Facturatieprofiel
              </Button>
            </Link>
            <Link href="/prijzen">
              <Button variant="primary" size="sm">
                <Plus className="h-3.5 w-3.5" />
                Credits bijkopen
              </Button>
            </Link>
          </div>
        </div>

        {/* Facturenoverzicht */}
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div className="flex items-center gap-2">
              <Receipt className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-semibold text-slate-900">
                Facturen ({invoices.length})
              </h2>
            </div>
            <span className="text-xs text-slate-500">
              Inclusief 21% Nederlandse btw
            </span>
          </div>

          {isLoading ? (
            <div className="flex items-center gap-2 px-5 py-10 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
              Facturen laden...
            </div>
          ) : invoices.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <FileText className="mx-auto mb-2.5 h-8 w-8 text-slate-300" />
              <p className="text-sm font-medium text-slate-800">
                Nog geen facturen beschikbaar
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Na je eerste bundelaankoop of Pro-abonnement verschijnt hier direct
                je B2B PDF-factuur.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold text-slate-500 uppercase">
                  <tr>
                    <th className="px-5 py-3">Factuurnummer</th>
                    <th className="px-4 py-3">Datum</th>
                    <th className="px-4 py-3">Omschrijving & Snapshot</th>
                    <th className="px-4 py-3 text-right">Excl. btw</th>
                    <th className="px-4 py-3 text-right">21% btw</th>
                    <th className="px-4 py-3 text-right">Incl. btw</th>
                    <th className="px-5 py-3 text-right">PDF</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-slate-50/60">
                      <td className="px-5 py-3.5 font-mono font-semibold text-slate-900">
                        {inv.invoiceNumber}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-slate-600">
                        {formatDutchDate(inv.createdAt)}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-slate-900">
                          {inv.description}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {inv.billingSnapshot.companyName ??
                            inv.billingSnapshot.billingEmail}
                          {inv.billingSnapshot.kvkNumber
                            ? ` · KvK ${inv.billingSnapshot.kvkNumber}`
                            : ""}
                          {inv.billingSnapshot.vatNumber
                            ? ` · ${inv.billingSnapshot.vatNumber}`
                            : ""}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-slate-700">
                        {formatEuroExactFromCents(inv.amountExclVat)}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-slate-500">
                        {formatEuroExactFromCents(inv.vatAmount)}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono font-semibold text-slate-900">
                        {formatEuroExactFromCents(inv.amountInclVat)}
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <a
                            href={inv.pdfUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            title="PDF bekijken"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Bekijken
                          </a>
                          <a
                            href={`${inv.pdfUrl}?download=1`}
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-slate-900 px-2.5 text-[11px] font-medium text-white hover:bg-slate-800"
                            title="PDF downloaden"
                          >
                            <FileDown className="h-3 w-3" />
                            PDF
                          </a>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Credit Mutatie-overzicht */}
        <section className="mt-8 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Credit-transacties (audit log)
            </h2>
            <Badge variant="blue" className="font-mono">
              Huidig saldo: {data?.subscription.creditsBalance ?? 0} credits
            </Badge>
          </div>

          {transactions.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-slate-500">
              Nog geen credit-mutaties geregistreerd.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {transactions.map((tx) => {
                const isCredit = tx.amount > 0;
                const badge = TX_TYPE_LABELS[tx.type];
                return (
                  <li
                    key={tx.id}
                    className="flex items-center justify-between gap-4 px-5 py-3 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                          isCredit
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {isCredit ? (
                          <ArrowDownLeft className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium text-slate-900">
                            {tx.description}
                          </span>
                          <Badge variant={badge.variant} className="text-[10px]">
                            {badge.label}
                          </Badge>
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {formatDutchDate(tx.createdAt)}
                        </p>
                      </div>
                    </div>

                    <span
                      className={`shrink-0 font-mono text-sm font-semibold ${
                        isCredit ? "text-emerald-700" : "text-slate-700"
                      }`}
                    >
                      {isCredit ? `+${tx.amount}` : tx.amount} cr
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <footer className="mt-8 flex items-center gap-2 text-xs text-slate-500">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>
            KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
            onderdeel uit van het Kadaster.
          </span>
        </footer>
      </div>
    </div>
  );
}
