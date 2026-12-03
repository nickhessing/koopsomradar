import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Check, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Prijzen & Credits — KoopsomRadar",
  description:
    "Transparante prijzen voor losse kadastrale koopsom-credits en het Pro-abonnement voor makelaars, taxateurs en vastgoedbeleggers.",
};

const CREDIT_BUNDLES = [
  {
    name: "Starter Bundel",
    credits: 10,
    priceExcl: "€ 7,50",
    unitPrice: "€ 0,75 / credit",
    description: "Ideaal voor incidenteel onderzoek of woningaankoop.",
  },
  {
    name: "Portefeuille Bundel",
    credits: 50,
    priceExcl: "€ 30,00",
    unitPrice: "€ 0,60 / credit",
    description: "Populair bij actieve taxateurs en aankoopmakelaars.",
    featured: true,
  },
  {
    name: "Kantoor Bundel",
    credits: 100,
    priceExcl: "€ 55,00",
    unitPrice: "€ 0,55 / credit",
    description: "Maximale staffelkorting voor straat- en wijkselecties.",
  },
];

export default function PrijzenPage() {
  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-slate-50/60">
      <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:py-16">
        <div className="max-w-2xl">
          <Badge variant="blue" className="mb-3">
            Transparant zonder verborgen kosten
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
            Credits & Pro-abonnement
          </h1>
          <p className="mt-3 text-base leading-relaxed text-slate-600">
            Alle prijzen zijn exclusief 21% btw. Eenmaal ontgrendelde koopsommen
            blijven onbeperkt inzichtelijk in jouw account. Automatische B2B
            PDF-facturen via Mollie (iDEAL | Wero, creditcard en SEPA).
          </p>
        </div>

        {/* Pro Abonnement Highlight */}
        <section className="mt-10 rounded-2xl border border-slate-900/10 bg-slate-900 p-6 text-white shadow-lg sm:p-8">
          <div className="flex flex-col justify-between gap-6 md:flex-row md:items-center">
            <div className="max-w-xl">
              <div className="inline-flex items-center gap-2 rounded-full bg-blue-500/20 px-3 py-1 text-xs font-semibold text-blue-300">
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
                € 19,00
                <span className="text-sm font-normal text-slate-300"> / mnd</span>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Excl. 21% btw · Maandelijks opzegbaar
              </p>
              <Link href="/" className="mt-5 w-full md:w-auto">
                <Button variant="primary" size="lg" className="w-full">
                  Beschikbaar vanaf Fase 3
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
            </div>
          </div>
        </section>

        {/* Losse Creditbundels */}
        <section className="mt-10">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900">
            Losse creditbundels (zonder abonnement)
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Gratis accounts kunnen tot 25 percelen volgen met mutatie-alerts.
          </p>

          <div className="mt-5 grid gap-5 md:grid-cols-3">
            {CREDIT_BUNDLES.map((bundle) => (
              <div
                key={bundle.name}
                className={`flex flex-col justify-between rounded-2xl border bg-white p-6 shadow-xs ${
                  bundle.featured
                    ? "border-blue-600/50 ring-2 ring-blue-600/10"
                    : "border-slate-200"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-semibold text-slate-900">
                      {bundle.name}
                    </h3>
                    <Badge variant={bundle.featured ? "blue" : "default"}>
                      {bundle.credits} credits
                    </Badge>
                  </div>
                  <div className="mt-4 flex items-baseline gap-2">
                    <span className="text-3xl font-bold tracking-tight text-slate-900">
                      {bundle.priceExcl}
                    </span>
                    <span className="text-xs text-slate-500">excl. 21% btw</span>
                  </div>
                  <p className="mt-1 font-mono text-xs font-medium text-emerald-700">
                    {bundle.unitPrice}
                  </p>
                  <p className="mt-3 text-xs leading-relaxed text-slate-600">
                    {bundle.description}
                  </p>
                </div>

                <Link href="/" className="mt-6 block">
                  <Button
                    variant={bundle.featured ? "primary" : "outline"}
                    className="w-full"
                  >
                    Start op de kaart
                  </Button>
                </Link>
              </div>
            ))}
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
    </main>
  );
}
