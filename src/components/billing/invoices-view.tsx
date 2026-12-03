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
import {
  Button,
  EmptyState,
  LegalFooter,
  PageHeader,
  PageShell,
  Surface,
  SurfaceHeader,
} from "@/components/ui";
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
    <PageShell subnav={<DashboardSubnav />}>
      <PageHeader
        title="Facturen & Historie"
        description="Al je btw-facturen en credit-transacties op één plek."
        actions={
          <>
            <Link href="/dashboard/instellingen">
              <Button variant="outline" size="sm">
                Facturatieprofiel
              </Button>
            </Link>
            <Link href="/prijzen">
              <Button variant="primary" size="sm">
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                Credits bijkopen
              </Button>
            </Link>
          </>
        }
      />

      {/* Facturenoverzicht */}
      <Surface className="overflow-hidden">
        <SurfaceHeader
          title="Facturen"
          count={invoices.length}
          right={<span className="text-xs text-slate-400">Incl. 21% btw</span>}
        />

        {isLoading ? (
          <div className="flex items-center gap-2 px-6 py-12 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Facturen laden...
          </div>
        ) : invoices.length === 0 ? (
          <EmptyState
            icon={<FileText className="h-7 w-7" strokeWidth={1.5} />}
            title="Nog geen facturen"
            description="Na je eerste bundelaankoop of Pro-abonnement verschijnt hier je PDF-factuur."
          />
        ) : (
          <>
            {/* Mobiele kaartenweergave (< md) — geen horizontaal scrollen */}
            <ul className="divide-y divide-slate-100 md:hidden">
              {invoices.map((inv) => (
                <li key={inv.id} className="space-y-2.5 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-xs font-semibold text-slate-900">
                        {inv.invoiceNumber}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                        {formatDutchDate(inv.createdAt)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatEuroExactFromCents(inv.amountInclVat)}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {formatEuroExactFromCents(inv.amountExclVat)} excl.
                      </div>
                    </div>
                  </div>

                  <p className="text-xs leading-snug text-slate-600">
                    {inv.description}
                  </p>

                  <div className="flex items-center gap-2 pt-1">
                    <a
                      href={`${inv.pdfUrl}?download=1`}
                      className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 text-xs font-medium text-white transition-colors hover:bg-slate-800"
                    >
                      <FileDown className="h-3.5 w-3.5" strokeWidth={1.75} />
                      Download PDF
                    </a>
                    <a
                      href={inv.pdfUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200/90 bg-white text-slate-600"
                      aria-label="PDF bekijken"
                    >
                      <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
                    </a>
                  </div>
                </li>
              ))}
            </ul>

            {/* Desktop hairline tabel (>= md) */}
            <div className="hidden overflow-x-auto md:block">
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
          </>
        )}
      </Surface>

      {/* Credit-historie */}
      <Surface className="mt-6 overflow-hidden md:mt-8">
        <SurfaceHeader
          title="Credit-historie"
          right={
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              Saldo: {data?.subscription.creditsBalance ?? 0} cr
            </span>
          }
        />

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
                  className="flex items-center justify-between gap-4 px-5 py-3.5 text-xs transition-colors hover:bg-slate-50/60 sm:px-6"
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
      </Surface>

      <LegalFooter />
    </PageShell>
  );
}
