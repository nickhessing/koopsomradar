import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Bell, Database, Download, Layers } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Mijn Omgeving — KoopsomRadar",
  description:
    "Beheer gevolgde percelen, bekijk ontgrendelde koopsommen op de portefeuillekaart en ontvang mutatie-alerts.",
};

export default function DashboardPage() {
  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-slate-50/60">
      <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6">
        <Badge variant="blue" className="mb-3">
          Gepland in Fase 2
        </Badge>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">
          Mijn Omgeving & Portefeuillekaart
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-600">
          In Fase 1 is het volledige PostgreSQL + PostGIS database-schema (inclusief
          GiST spatial index, partial index op ongelezen mutaties en Supabase RLS) al
          klaargezet. In Fase 2 wordt dit scherm aangesloten op live viewport-queries en
          de Kadaster Objectinformatie API.
        </p>

        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <Database className="h-5 w-5 text-blue-600" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">
              Viewport-based PostGIS Loading
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Laadt uitsluitend gevolgde percelen binnen de zichtbare bounding box via{" "}
              <code className="font-mono text-[11px]">ST_Intersects</code> op{" "}
              <code className="font-mono text-[11px]">centroid (EPSG:3857)</code>.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <Layers className="h-5 w-5 text-emerald-600" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">
              GPU Prijsintensiteit & Bulk Unlock
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Data-driven kleuring van lichtgroen naar diepgroen op basis van{" "}
              <code className="font-mono text-[11px]">latest_koopsom</code> met Redis
              concurrency lock.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <Bell className="h-5 w-5 text-amber-600" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">
              Mutatie-alerts & Pulse-animatie
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Neutrale melding bij een nieuwe kadastrale transactie met 1-klik
              ontgrendeling en Optimistic UI.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <Download className="h-5 w-5 text-slate-700" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">
              CSV / Excel Portefeuille-export
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Exporteer geselecteerde percelen, oppervlaktes en ontgrendelde koopsommen
              direct voor taxatierapporten (Pro).
            </p>
          </div>
        </div>

        <div className="mt-8">
          <Link href="/">
            <Button variant="primary">
              <ArrowLeft className="h-4 w-4" />
              Terug naar de interactieve kadastrale kaart
            </Button>
          </Link>
        </div>
      </div>
    </main>
  );
}
