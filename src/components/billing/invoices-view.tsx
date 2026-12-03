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
} from "lucide-react";
import type {
  CreditTransactionRecord,
  InvoiceRecord,
  SubscriptionSummary,
} from "@/lib/billing/types";
import { formatEuroExactFromCents } from "@/lib/billing/products";
import { DashboardSubnav } from "@/components/dashboard/dashboard-subnav";
import { Button } from "@/components/ui/button";
import { formatDutchDate } from "@/lib/utils";

const TX_TYPE_LABELS: Record<CreditTransactionRecord["type"], string> = {
  bundle_purchase: "Bundel",
  subscription_grant: "Pro maandcredits",
  lookup: "Koopsom",
  refund: "Terugboeking",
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
    <div className="min-h-[calc(100vh-3.5rem)] bg-[#fafafa]">
      <DashboardSubnav />

      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
        <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
              Facturen & Historie
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              Al je btw-facturen en credit-transacties op één plek.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Link href="/dashboard/instellingen">
              <Button variant="outline" size="sm" className="h-9 rounded-xl">
                Facturatieprofiel
              </Button>
            </Link>
            <Link href="/prijzen">
              <Button variant="primary" size="sm" className="h-9 rounded-xl">
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                Credits bijkopen
              </Button>
            </Link>
          </div>
        </div>

        {/* Facturenoverzicht */}
        <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Facturen
              <span className="ml-2 font-mono text-xs font-normal text-slate-400 tabular-nums">
                {invoices.length}
              </span>
            </h2>
            <span className="text-xs text-slate-400">Incl. 21% btw</span>
          </div>

          {isLoading ? (
            <div className="flex items-center gap-2 px-6 py-12 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              Facturen laden...
            </div>
          ) : invoices.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <FileText
                className="mx-auto mb-2.5 h-7 w-7 text-slate-300"
                strokeWidth={1.5}
              />
              <p className="text-sm font-medium text-slate-800">
                Nog geen facturen
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Na je eerste bundelaankoop of Pro-abonnement verschijnt hier je
                PDF-factuur.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-[11px] font-medium text-slate-400">
                  <tr>
                    <th className="px-6 py-3 font-medium">Nummer</th>
                    <th className="px-4 py-3 font-medium">Datum</th>
                    <th className="px-4 py-3 font-medium">Omschrijving</th>
                    <th className="px-4 py-3 text-right font-medium">Excl. btw</th>
                    <th className="px-4 py-3 text-right font-medium">Totaal</th>
                    <th className="px-6 py-3 text-right font-medium">PDF</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invoices.map((inv) => (
                    <tr
                      key={inv.id}
                      className="transition-colors hover:bg-slate-50/70"
                    >
                      <td className="px-6 py-4 font-mono font-medium whitespace-nowrap text-slate-900">
                        {inv.invoiceNumber}
                      </td>
                      <td className="px-4 py-4 whitespace-nowrap text-slate-500 tabular-nums">
                        {formatDutchDate(inv.createdAt)}
                      </td>
                      <td className="px-4 py-4">
                        <div className="font-medium text-slate-900">
                          {inv.description}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          {inv.billingSnapshot.companyName ??
                            inv.billingSnapshot.billingEmail}
                          {inv.billingSnapshot.kvkNumber
                            ? ` · KvK ${inv.billingSnapshot.kvkNumber}`
                            : ""}
                        </div>
                      </td>
                      <td className="px-4 py-4 text-right font-mono text-slate-500 tabular-nums">
                        {formatEuroExactFromCents(inv.amountExclVat)}
                      </td>
                      <td className="px-4 py-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatEuroExactFromCents(inv.amountInclVat)}
                      </td>
                      <td className="px-6 py-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <a
                            href={inv.pdfUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-900"
                            title="PDF bekijken"
                          >
                            <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
                          </a>
                          <a
                            href={`${inv.pdfUrl}?download=1`}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-950"
                            title="PDF downloaden"
                          >
                            <FileDown className="h-3.5 w-3.5" strokeWidth={1.75} />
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

        {/* Credit-historie */}
        <section className="mt-8 overflow-hidden rounded-2xl border border-slate-200/80 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Credit-historie
            </h2>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              Saldo: {data?.subscription.creditsBalance ?? 0} credits
            </span>
          </div>

          {transactions.length === 0 ? (
            <div className="px-6 py-10 text-center text-xs text-slate-400">
              Nog geen credit-transacties.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {transactions.map((tx) => {
                const isCredit = tx.amount > 0;
                return (
                  <li
                    key={tx.id}
                    className="flex items-center justify-between gap-4 px-6 py-3.5 text-xs transition-colors hover:bg-slate-50/60"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                          isCredit
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {isCredit ? (
                          <ArrowDownLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
                        ) : (
                          <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                        )}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-900">
                          {tx.description}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {TX_TYPE_LABELS[tx.type]} · {formatDutchDate(tx.createdAt)}
                        </p>
                      </div>
                    </div>

                    <span
                      className={`shrink-0 font-mono text-[13px] font-semibold tabular-nums ${
                        isCredit ? "text-emerald-700" : "text-slate-600"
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

        <footer className="mt-10 text-xs text-slate-400">
          KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
          onderdeel uit van het Kadaster.
        </footer>
      </div>
    </div>
  );
}
