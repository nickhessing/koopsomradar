"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  BellRing,
  Check,
  Database,
  Download,
  Loader2,
  Lock,
  LockOpen,
  Map as MapIcon,
  Plus,
  Satellite,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import {
  CadastralMap,
  type CadastralMapHandle,
} from "@/components/map/cadastral-map";
import type { BasemapMode } from "@/lib/pdok/map-config";
import type { PortfolioParcelItem, ViewportBBox3857 } from "@/lib/data/types";
import {
  useAccountQuery,
  useBulkUnlockMutation,
  usePortfolioQuery,
  useUnfollowParcelsMutation,
  useViewportParcelsQuery,
} from "@/hooks/use-portfolio";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn, formatDutchDate, formatEuroFromCents } from "@/lib/utils";

type FilterTab = "all" | "mutations" | "unlocked" | "locked";

function getPriceBadgeClasses(koopsomCents: number): string {
  const euros = koopsomCents / 100;
  if (euros >= 1_000_000) return "bg-emerald-800 text-white border-emerald-900";
  if (euros >= 600_000) return "bg-emerald-600 text-white border-emerald-700";
  if (euros >= 350_000) return "bg-emerald-100 text-emerald-900 border-emerald-300";
  return "bg-emerald-50 text-emerald-800 border-emerald-200";
}

export function PortfolioDashboard() {
  const mapRef = React.useRef<CadastralMapHandle>(null);

  const [basemapMode, setBasemapMode] = React.useState<BasemapMode>("brt");
  const [viewportBBox, setViewportBBox] = React.useState<ViewportBBox3857 | null>(
    null
  );
  const [filterTab, setFilterTab] = React.useState<FilterTab>("all");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [focusedCode, setFocusedCode] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const { data: account } = useAccountQuery();
  const { data: portfolioData, isLoading: isPortfolioLoading } =
    usePortfolioQuery();
  const { data: viewportData, isFetching: isViewportFetching } =
    useViewportParcelsQuery(viewportBBox);

  const unfollowMutation = useUnfollowParcelsMutation();
  const bulkUnlockMutation = useBulkUnlockMutation();

  const allParcels = React.useMemo(
    () => portfolioData?.parcels ?? [],
    [portfolioData?.parcels]
  );

  // Kaart gebruikt primair de viewport-gebaseerde PostGIS-query (met fallback op volledige lijst tot 1e moveend)
  const mapParcels = React.useMemo(
    () => (viewportData ? viewportData.parcels : allParcels),
    [viewportData, allParcels]
  );

  const followedIds = React.useMemo(
    () => mapParcels.map((p) => p.kadastraleAanduiding),
    [mapParcels]
  );

  const unlockedPriceMap = React.useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of mapParcels) {
      if (p.unlockedKoopsomCents != null) {
        out[p.kadastraleAanduiding] = p.unlockedKoopsomCents / 100;
      }
    }
    return out;
  }, [mapParcels]);

  const mutationParcels = React.useMemo(() => {
    const out: Record<string, PortfolioParcelItem> = {};
    for (const p of mapParcels) {
      if (p.hasUnreadMutation) {
        out[p.kadastraleAanduiding] = p;
      }
    }
    return out;
  }, [mapParcels]);

  const portfolioLookup = React.useMemo(() => {
    const out: Record<string, PortfolioParcelItem> = {};
    for (const p of mapParcels) {
      out[p.kadastraleAanduiding] = p;
    }
    return out;
  }, [mapParcels]);

  const overviewPoints = React.useMemo(
    () =>
      mapParcels.map((p) => ({
        kadastraleAanduiding: p.kadastraleAanduiding,
        bagAdres: p.bagAdres,
        centroidLngLat: p.centroidLngLat,
        unlockedKoopsomCents: p.unlockedKoopsomCents,
        unlockedTransactiedatum: p.unlockedTransactiedatum,
        hasUnreadMutation: p.hasUnreadMutation,
        isFollowed: p.isFollowed,
        isSelected: focusedCode === p.kadastraleAanduiding,
      })),
    [mapParcels, focusedCode]
  );

  // Gefilterde portefeuillelijst voor het linker splitscherm
  const filteredParcels = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allParcels.filter((p) => {
      if (filterTab === "mutations" && !p.hasUnreadMutation) return false;
      if (filterTab === "unlocked" && p.unlockedKoopsomCents == null) return false;
      if (filterTab === "locked" && p.unlockedKoopsomCents != null) return false;
      if (!q) return true;
      return (
        p.kadastraleAanduiding.toLowerCase().includes(q) ||
        (p.bagAdres ?? "").toLowerCase().includes(q) ||
        (p.postcode ?? "").toLowerCase().includes(q)
      );
    });
  }, [allParcels, filterTab, searchQuery]);

  const stats = React.useMemo(() => {
    let unlocked = 0;
    let mutations = 0;
    for (const p of allParcels) {
      if (p.unlockedKoopsomCents != null) unlocked++;
      if (p.hasUnreadMutation) mutations++;
    }
    return {
      total: allParcels.length,
      unlocked,
      mutations,
      locked: allParcels.length - unlocked,
    };
  }, [allParcels]);

  const unlockableFiltered = React.useMemo(
    () =>
      filteredParcels.filter(
        (p) => p.unlockedKoopsomCents == null || p.hasUnreadMutation
      ),
    [filteredParcels]
  );

  const handleUnlockItems = React.useCallback(
    (items: PortfolioParcelItem[]) => {
      if (items.length === 0) return;
      setFeedback(null);
      bulkUnlockMutation.mutate(
        items.map((p) => ({
          kadastraleAanduiding: p.kadastraleAanduiding,
          bagAdres: p.bagAdres,
          postcode: p.postcode,
          huisnummer: p.huisnummer,
          centroidMercator: p.centroidMercator,
        })),
        {
          onSuccess: (res) => {
            setFeedback({
              type: "success",
              message: `${res.newlyUnlockedCount} koopsom(men) ontgrendeld (${res.creditsChargedTotal} cr afgeschreven · saldo: ${res.newCreditsBalance} cr).`,
            });
          },
          onError: (err) => {
            setFeedback({ type: "error", message: err.message });
          },
        }
      );
    },
    [bulkUnlockMutation]
  );

  const handleUnfollow = React.useCallback(
    (code: string) => {
      setFeedback(null);
      unfollowMutation.mutate([code], {
        onError: (err) => setFeedback({ type: "error", message: err.message }),
      });
    },
    [unfollowMutation]
  );

  const handleExportCsv = React.useCallback(() => {
    setFeedback(null);
    if (account && !account.canExportCsv) {
      setFeedback({
        type: "error",
        message: "CSV-export is exclusief beschikbaar met een Pro-abonnement.",
      });
      return;
    }
    const anchor = document.createElement("a");
    anchor.href = "/api/parcels/export";
    anchor.download = `koopsomradar-portefeuille-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }, [account]);

  const handleFocusParcel = React.useCallback((parcel: PortfolioParcelItem) => {
    setFocusedCode(parcel.kadastraleAanduiding);
    mapRef.current?.flyTo(parcel.centroidLngLat, 18.2);
  }, []);

  return (
    <div className="flex h-[calc(100vh-3.5rem)] w-full flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* LINKERKOLOM: High-Speed Portefeuillelijst */}
        <section
          aria-label="Gevolgde percelen portefeuille"
          className="flex h-[46%] w-full shrink-0 flex-col border-b border-slate-200 bg-white lg:h-full lg:w-[430px] lg:border-r lg:border-b-0"
        >
          {/* Portefeuille Header & KPI Strip */}
          <div className="border-b border-slate-100 px-4 pt-3.5 pb-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h1 className="text-base font-semibold tracking-tight text-slate-900">
                  Mijn Omgeving
                </h1>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-500">
                  <Link
                    href="/dashboard/meldingen"
                    className="font-medium text-blue-600 hover:underline"
                  >
                    Meldingen
                  </Link>
                  <span className="text-slate-300">·</span>
                  <Link
                    href="/dashboard/facturen"
                    className="font-medium text-blue-600 hover:underline"
                  >
                    Facturen
                  </Link>
                  <span className="text-slate-300">·</span>
                  <Link
                    href="/dashboard/instellingen"
                    className="font-medium text-blue-600 hover:underline"
                  >
                    Instellingen
                  </Link>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  id="btn-export-csv"
                  variant="outline"
                  size="sm"
                  onClick={handleExportCsv}
                  title="Exporteer gevolgde percelen en koopsommen naar Excel-compatibele CSV"
                >
                  <Download className="h-3.5 w-3.5" />
                  CSV
                </Button>
                <Link href="/">
                  <Button type="button" variant="primary" size="sm">
                    <Plus className="h-3.5 w-3.5" />
                    Voeg toe
                  </Button>
                </Link>
              </div>
            </div>

            {/* Compacte KPI's */}
            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-2.5 py-2">
                <div className="text-[10px] font-medium tracking-wide text-slate-500 uppercase">
                  Gevolgd
                </div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                  {stats.total}
                  <span className="text-xs font-normal text-slate-400">
                    /{account?.maxFollowedLimit ?? 500}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/60 px-2.5 py-2">
                <div className="text-[10px] font-medium tracking-wide text-emerald-700 uppercase">
                  Ontgrendeld
                </div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-900">
                  {stats.unlocked}
                </div>
              </div>

              <div
                className={cn(
                  "rounded-xl border px-2.5 py-2",
                  stats.mutations > 0
                    ? "border-amber-300 bg-amber-50/80"
                    : "border-slate-200/80 bg-slate-50/70"
                )}
              >
                <div
                  className={cn(
                    "text-[10px] font-medium tracking-wide uppercase",
                    stats.mutations > 0 ? "text-amber-800" : "text-slate-500"
                  )}
                >
                  Mutaties
                </div>
                <div
                  className={cn(
                    "mt-0.5 font-mono text-sm font-semibold",
                    stats.mutations > 0 ? "text-amber-900" : "text-slate-900"
                  )}
                >
                  {stats.mutations}
                </div>
              </div>
            </div>

            {/* Zoekveld + Filter tabs */}
            <div className="mt-3 flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter op adres, postcode of aanduiding..."
                  className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50/70 pr-7 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "all", label: `Alle (${stats.total})` },
                    { id: "mutations", label: `Mutaties (${stats.mutations})` },
                    { id: "unlocked", label: `Groen (${stats.unlocked})` },
                    { id: "locked", label: `Blauw (${stats.locked})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterTab(tab.id)}
                    className={cn(
                      "rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                      filterTab === tab.id
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:bg-slate-100"
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {unlockableFiltered.length > 0 && (
                <button
                  type="button"
                  disabled={bulkUnlockMutation.isPending}
                  onClick={() => handleUnlockItems(unlockableFiltered)}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2 py-1 text-[11px] font-medium text-white transition-colors hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                >
                  {bulkUnlockMutation.isPending ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Lock className="h-3 w-3" />
                  )}
                  Koop alle ({unlockableFiltered.length} cr)
                </button>
              )}
            </div>
          </div>

          {/* Feedback banner */}
          {feedback && (
            <div
              className={cn(
                "flex items-start justify-between gap-2 border-b px-4 py-2 text-xs",
                feedback.type === "success"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : "border-red-200 bg-red-50 text-red-800"
              )}
            >
              <div className="flex items-start gap-1.5">
                {feedback.type === "error" ? (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
                ) : (
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                )}
                <span>{feedback.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="opacity-60 hover:opacity-100 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Scrollbare Portefeuillelijst */}
          <div className="flex-1 overflow-y-auto px-3 py-2.5">
            {isPortfolioLoading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                Portefeuille laden...
              </div>
            ) : filteredParcels.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
                <p className="text-sm font-medium text-slate-800">
                  Geen percelen in deze weergave
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Selecteer percelen op de kaart om ze te volgen op mutaties en
                  koopsommen op te vragen.
                </p>
                <Link href="/" className="mt-4">
                  <Button variant="primary" size="sm">
                    Open kadastrale kaart
                  </Button>
                </Link>
              </div>
            ) : (
              <ul className="space-y-2">
                {filteredParcels.map((parcel) => {
                  const isFocused = focusedCode === parcel.kadastraleAanduiding;
                  const needsUnlock =
                    parcel.unlockedKoopsomCents == null ||
                    parcel.hasUnreadMutation;

                  return (
                    <li
                      key={parcel.kadastraleAanduiding}
                      className={cn(
                        "rounded-xl border p-3 transition-all",
                        parcel.hasUnreadMutation
                          ? "border-amber-300 bg-amber-50/70 shadow-2xs"
                          : isFocused
                            ? "border-blue-400 bg-blue-50/40 shadow-2xs"
                            : "border-slate-200/85 bg-white hover:border-slate-300"
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => handleFocusParcel(parcel)}
                          className="min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cn(
                                "h-2 w-2 rounded-full",
                                parcel.hasUnreadMutation
                                  ? "animate-pulse bg-amber-500"
                                  : parcel.unlockedKoopsomCents != null
                                    ? "bg-emerald-600"
                                    : "bg-blue-600"
                              )}
                            />
                            <span className="font-mono text-xs font-semibold text-slate-900">
                              {parcel.kadastraleAanduiding}
                            </span>
                            {parcel.hasUnreadMutation && (
                              <Badge variant="amber" className="text-[10px]">
                                <BellRing className="h-2.5 w-2.5" />
                                Nieuwe mutatie
                              </Badge>
                            )}
                          </div>

                          <p className="mt-1 truncate text-xs text-slate-600">
                            {parcel.bagAdres ?? "Kadastraal perceel (geen BAG-adres)"}
                          </p>

                          {parcel.hasUnreadMutation && (
                            <p className="mt-1 text-[11px] leading-snug text-amber-900">
                              Nieuwe kadastrale mutatie / transactie geregistreerd op{" "}
                              <strong className="font-semibold">
                                {formatDutchDate(parcel.actualiteitRechtensituatie)}
                              </strong>
                              .
                            </p>
                          )}

                          {parcel.unlockedKoopsomCents != null && (
                            <div className="mt-2 flex items-center gap-2">
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-xs font-semibold",
                                  getPriceBadgeClasses(parcel.unlockedKoopsomCents)
                                )}
                              >
                                <LockOpen className="h-3 w-3" />
                                {formatEuroFromCents(parcel.unlockedKoopsomCents)}
                              </span>
                              {parcel.unlockedTransactiedatum && (
                                <span className="text-[11px] text-slate-500">
                                  {formatDutchDate(parcel.unlockedTransactiedatum)}
                                </span>
                              )}
                            </div>
                          )}
                        </button>

                        <div className="flex shrink-0 flex-col items-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleUnfollow(parcel.kadastraleAanduiding)}
                            title="Stoppen met volgen"
                            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>

                          {needsUnlock && (
                            <button
                              type="button"
                              disabled={bulkUnlockMutation.isPending}
                              onClick={() => handleUnlockItems([parcel])}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white shadow-2xs transition-colors disabled:opacity-50 cursor-pointer",
                                parcel.hasUnreadMutation
                                  ? "bg-amber-600 hover:bg-amber-700"
                                  : "bg-emerald-700 hover:bg-emerald-800"
                              )}
                            >
                              <Lock className="h-3 w-3" />
                              Koop (1 cr)
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        {/* RECHTERKOLOM: GPU-gekleurde Portefeuillekaart met PostGIS Viewport Loading */}
        <section
          aria-label="Portefeuillekaart"
          className="relative min-h-0 flex-1 overflow-hidden"
        >
          <CadastralMap
            ref={mapRef}
            basemapMode={basemapMode}
            interactionMode="click"
            selectedIds={focusedCode ? [focusedCode] : []}
            followedIds={followedIds}
            unlockedPriceMap={unlockedPriceMap}
            mutationParcels={mutationParcels}
            portfolioLookup={portfolioLookup}
            overviewPoints={overviewPoints}
            showLegend={true}
            onViewportChange={setViewportBBox}
            onOneClickUnlockMutation={(parcel) => handleUnlockItems([parcel])}
          />

          {/* Zwevende bovenbalk: PostGIS viewport-status + Kaart/Luchtfoto toggle */}
          <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-center justify-between gap-2">
            <div className="pointer-events-auto flex items-center gap-2 rounded-xl border border-slate-200/90 bg-white/95 px-3 py-1.5 text-xs shadow-md backdrop-blur-md">
              {isViewportFetching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
              ) : (
                <Database className="h-3.5 w-3.5 text-emerald-600" />
              )}
              <span className="font-medium text-slate-800">
                {viewportData
                  ? `${viewportData.count} gevolgde percelen in viewport`
                  : `${allParcels.length} gevolgde percelen`}
              </span>
              {viewportData && (
                <>
                  <span className="text-slate-300">|</span>
                  <span className="font-mono text-[11px] text-slate-500">
                    PostGIS GiST · {viewportData.queryMs} ms
                  </span>
                </>
              )}
            </div>

            <div
              role="group"
              aria-label="Achtergrondkaart"
              className="pointer-events-auto flex items-center rounded-xl border border-slate-200/90 bg-white/95 p-1 shadow-md backdrop-blur-md"
            >
              <button
                type="button"
                id="dashboard-basemap-brt"
                onClick={() => setBasemapMode("brt")}
                className={cn(
                  "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-all cursor-pointer",
                  basemapMode === "brt"
                    ? "bg-slate-100 text-slate-950"
                    : "text-slate-500 hover:text-slate-800"
                )}
              >
                <MapIcon className="h-3.5 w-3.5" />
                Kaart
              </button>
              <button
                type="button"
                id="dashboard-basemap-luchtfoto"
                onClick={() => setBasemapMode("luchtfoto")}
                className={cn(
                  "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-all cursor-pointer",
                  basemapMode === "luchtfoto"
                    ? "bg-slate-100 text-slate-950"
                    : "text-slate-500 hover:text-slate-800"
                )}
              >
                <Satellite className="h-3.5 w-3.5" />
                Luchtfoto
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Juridische onafhankelijkheids-disclaimer & AVG-balk */}
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 py-1.5 text-[11px] text-slate-500 sm:px-6">
        <div className="flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <span>
            KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
            onderdeel uit van het Kadaster.
          </span>
        </div>
        <span className="hidden text-slate-400 md:inline">
          AVG-compliant · Geen opslag of weergave van eigenaarsnamen ·{" "}
          {account?.kadasterMode === "live" ? "Kadaster Live API" : "Kadaster Mock Mode"}
        </span>
      </footer>
    </div>
  );
}
