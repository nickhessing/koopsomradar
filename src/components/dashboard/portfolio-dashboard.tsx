"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Building2,
  Check,
  Download,
  Grid2x2,
  Hash,
  Layers,
  Loader2,
  Lock,
  Map as MapIcon,
  Plus,
  Satellite,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  CadastralMap,
  type CadastralMapHandle,
} from "@/components/map/cadastral-map";
import { DashboardSubnav } from "@/components/dashboard/dashboard-subnav";
import type { BasemapMode, MapAreaOverlayItem } from "@/lib/pdok/map-config";
import type { PortfolioParcelItem, ViewportBBox3857 } from "@/lib/data/types";
import {
  AREA_LEVEL_META,
  type AreaLevel,
  type FollowedAreaItem,
} from "@/lib/areas/types";
import {
  useFollowedAreasQuery,
  useUnfollowAreaMutation,
} from "@/hooks/use-areas";
import {
  useAccountQuery,
  useBulkUnlockMutation,
  usePortfolioQuery,
  useUnfollowParcelsMutation,
  useViewportParcelsQuery,
} from "@/hooks/use-portfolio";
import { Button } from "@/components/ui/button";
import { cn, formatDutchDate, formatEuroFromCents } from "@/lib/utils";

type FilterTab = "all" | "areas" | "mutations" | "unlocked" | "locked";

function AreaLevelIcon({ level }: { level: AreaLevel }) {
  const cls = "h-3.5 w-3.5 shrink-0 text-blue-600";
  switch (level) {
    case "gemeente":
      return <Building2 className={cls} strokeWidth={1.75} />;
    case "wijk":
      return <MapIcon className={cls} strokeWidth={1.75} />;
    case "buurt":
      return <Layers className={cls} strokeWidth={1.75} />;
    case "postcode4":
      return <Grid2x2 className={cls} strokeWidth={1.75} />;
    case "postcode6":
      return <Hash className={cls} strokeWidth={1.75} />;
  }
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
  const [focusedAreaCode, setFocusedAreaCode] = React.useState<string | null>(
    null
  );
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const { data: account } = useAccountQuery();
  const { data: portfolioData, isLoading: isPortfolioLoading } =
    usePortfolioQuery();
  const { data: viewportData } = useViewportParcelsQuery(viewportBBox);
  const { data: followedAreasData } = useFollowedAreasQuery();

  const unfollowMutation = useUnfollowParcelsMutation();
  const unfollowAreaMutation = useUnfollowAreaMutation();
  const bulkUnlockMutation = useBulkUnlockMutation();

  const allParcels = React.useMemo(
    () => portfolioData?.parcels ?? [],
    [portfolioData?.parcels]
  );

  const followedAreas = React.useMemo(
    () => followedAreasData?.areas ?? [],
    [followedAreasData?.areas]
  );

  const areaOverlays = React.useMemo<MapAreaOverlayItem[]>(
    () =>
      followedAreas.map((a) => ({
        areaCode: a.areaCode,
        name: a.name,
        level: a.level,
        geometry: a.geometry,
        isFollowed: true,
        isActive: focusedAreaCode === a.areaCode,
      })),
    [followedAreas, focusedAreaCode]
  );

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

  const filteredAreas = React.useMemo(() => {
    if (filterTab !== "all" && filterTab !== "areas") return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return followedAreas;
    return followedAreas.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.subtitle.toLowerCase().includes(q) ||
        a.areaCode.toLowerCase().includes(q)
    );
  }, [followedAreas, filterTab, searchQuery]);

  const filteredParcels = React.useMemo(() => {
    if (filterTab === "areas") return [];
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
      areas: followedAreas.length,
      unlocked,
      mutations,
      locked: allParcels.length - unlocked,
    };
  }, [allParcels, followedAreas.length]);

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
              message: `${res.newlyUnlockedCount} koopsom(men) ontgrendeld (${res.creditsChargedTotal} cr · saldo ${res.newCreditsBalance} cr).`,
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

  const handleUnfollowArea = React.useCallback(
    (areaCode: string) => {
      setFeedback(null);
      if (focusedAreaCode === areaCode) setFocusedAreaCode(null);
      unfollowAreaMutation.mutate(areaCode, {
        onError: (err) => setFeedback({ type: "error", message: err.message }),
      });
    },
    [focusedAreaCode, unfollowAreaMutation]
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
    setFocusedAreaCode(null);
    setFocusedCode(parcel.kadastraleAanduiding);
    mapRef.current?.flyTo(parcel.centroidLngLat, 18.2);
  }, []);

  const handleFocusArea = React.useCallback((area: FollowedAreaItem) => {
    setFocusedCode(null);
    setFocusedAreaCode(area.areaCode);
    mapRef.current?.fitBounds(area.bbox, {
      top: 64,
      bottom: 84,
      left: 48,
      right: 64,
    });
  }, []);

  const isEmpty = filteredAreas.length === 0 && filteredParcels.length === 0;

  return (
    <div className="flex h-[calc(100vh-3.5rem)] w-full flex-col overflow-hidden bg-white">
      <DashboardSubnav />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* LINKERKOLOM: Rustige, overzichtelijke portefeuillelijst */}
        <section
          aria-label="Gevolgde gebieden en percelen portefeuille"
          className="flex h-[46%] w-full shrink-0 flex-col border-b border-slate-200/80 bg-white lg:h-full lg:w-[396px] lg:border-r lg:border-b-0"
        >
          {/* Header + Zoekveld + Filter tabs */}
          <div className="border-b border-slate-100 px-4 pt-4 pb-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <h1 className="text-[15px] font-semibold tracking-tight text-slate-900">
                  Portefeuille
                </h1>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  {stats.total}/{account?.maxFollowedLimit ?? 500}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  id="btn-export-csv"
                  onClick={handleExportCsv}
                  title="Exporteer naar CSV"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                  CSV
                </button>
                <Link
                  href="/"
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-900 px-2.5 text-xs font-medium text-white transition-colors hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                  Kaart
                </Link>
              </div>
            </div>

            {/* Zoekveld */}
            <div className="relative mt-3">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                strokeWidth={1.75}
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Zoek stad, wijk, postcode of adres..."
                className="h-9 w-full rounded-xl border border-slate-200/80 bg-slate-50/70 pr-8 pl-8.5 text-xs text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-300 focus:bg-white focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Zoekfilter wissen"
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              )}
            </div>

            {/* Geünificeerde filter tabs incl. Gebieden */}
            <div className="mt-3 flex items-center gap-1 overflow-x-auto">
              {(
                [
                  { id: "all", label: "Alle", count: stats.total + stats.areas },
                  { id: "areas", label: "Gebieden", count: stats.areas },
                  { id: "mutations", label: "Mutaties", count: stats.mutations },
                  { id: "unlocked", label: "Ontgrendeld", count: stats.unlocked },
                  { id: "locked", label: "Gevolgd", count: stats.locked },
                ] as const
              ).map((tab) => {
                const active = filterTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterTab(tab.id)}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                      active
                        ? "bg-slate-900 text-white"
                        : "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    )}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={cn(
                        "font-mono text-[10px] tabular-nums",
                        active
                          ? "text-slate-300"
                          : tab.id === "mutations" && tab.count > 0
                            ? "font-semibold text-amber-600"
                            : "text-slate-400"
                      )}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {unlockableFiltered.length > 0 && (
              <div className="mt-2.5 flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                <span className="text-[11px] text-slate-500">
                  {unlockableFiltered.length}{" "}
                  {unlockableFiltered.length === 1 ? "perceel" : "percelen"} nog te
                  ontgrendelen
                </span>
                <button
                  type="button"
                  disabled={bulkUnlockMutation.isPending}
                  onClick={() => handleUnlockItems(unlockableFiltered)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 transition-colors hover:text-emerald-800 disabled:opacity-50 cursor-pointer"
                >
                  {bulkUnlockMutation.isPending ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Lock className="h-3 w-3" strokeWidth={1.75} />
                  )}
                  Alles ({unlockableFiltered.length} cr)
                </button>
              </div>
            )}
          </div>

          {/* Feedback banner */}
          {feedback && (
            <div
              className={cn(
                "flex items-start justify-between gap-2 border-b px-4 py-2.5 text-xs",
                feedback.type === "success"
                  ? "border-emerald-100 bg-emerald-50/80 text-emerald-900"
                  : "border-red-100 bg-red-50/80 text-red-800"
              )}
            >
              <div className="flex items-start gap-2">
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

          {/* Scrollbare Portefeuillelijst (Gebieden + Percelen) */}
          <div className="flex-1 overflow-y-auto">
            {isPortfolioLoading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                Laden...
              </div>
            ) : isEmpty ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <p className="text-sm font-medium text-slate-800">
                  {filterTab === "areas"
                    ? "Nog geen gevolgde gebieden"
                    : "Geen percelen gevonden"}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">
                  {filterTab === "areas"
                    ? "Zoek op de kaart een stad, wijk, buurt, PC4 of PC6 en klik op Volg gebied."
                    : "Selecteer percelen of gebieden op de kaart om ze hier te volgen."}
                </p>
                <Link href="/" className="mt-4">
                  <Button variant="primary" size="sm">
                    Open kaart
                  </Button>
                </Link>
              </div>
            ) : (
              <div>
                {/* Gevolgde Gebieden (Stad, Wijk, Buurt, PC4, PC6) */}
                {filteredAreas.length > 0 && (
                  <div className="border-b border-slate-100">
                    {filterTab === "all" && (
                      <div className="bg-slate-50/60 px-4 py-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        Gevolgde gebieden ({filteredAreas.length})
                      </div>
                    )}
                    <ul className="divide-y divide-slate-100">
                      {filteredAreas.map((area) => {
                        const isFocused = focusedAreaCode === area.areaCode;
                        const levelMeta = AREA_LEVEL_META[area.level];
                        return (
                          <li
                            key={area.areaCode}
                            className={cn(
                              "group flex items-start justify-between gap-3 px-4 py-3 transition-colors",
                              isFocused ? "bg-slate-50" : "hover:bg-slate-50/70"
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => handleFocusArea(area)}
                              className="min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <div className="flex items-center gap-2">
                                <AreaLevelIcon level={area.level} />
                                <span className="truncate text-[13px] font-medium text-slate-900">
                                  {area.name}
                                </span>
                                <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                                  {levelMeta.shortLabel}
                                </span>
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 pl-5.5 text-[11px] text-slate-400">
                                <span className="truncate">{area.subtitle}</span>
                                {area.stats.woningvoorraad != null && (
                                  <span className="font-mono tabular-nums">
                                    ·{" "}
                                    {area.stats.woningvoorraad.toLocaleString(
                                      "nl-NL"
                                    )}{" "}
                                    {area.level === "postcode6"
                                      ? "adr."
                                      : "won."}
                                  </span>
                                )}
                              </div>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleUnfollowArea(area.areaCode)}
                              title="Gebied niet meer volgen"
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-300 opacity-0 transition-all group-hover:opacity-100 hover:bg-red-50 hover:text-red-600 focus:opacity-100 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {/* Gevolgde Percelen */}
                {filteredParcels.length > 0 && (
                  <div>
                    {filterTab === "all" && filteredAreas.length > 0 && (
                      <div className="bg-slate-50/60 px-4 py-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        Percelen ({filteredParcels.length})
                      </div>
                    )}
                    <ul className="divide-y divide-slate-100">
                      {filteredParcels.map((parcel) => {
                        const isFocused =
                          focusedCode === parcel.kadastraleAanduiding;
                        const needsUnlock =
                          parcel.unlockedKoopsomCents == null ||
                          parcel.hasUnreadMutation;

                        return (
                          <li
                            key={parcel.kadastraleAanduiding}
                            className={cn(
                              "group relative flex items-start justify-between gap-3 px-4 py-3.5 transition-colors",
                              isFocused
                                ? "bg-slate-50"
                                : parcel.hasUnreadMutation
                                  ? "bg-amber-50/35 hover:bg-amber-50/60"
                                  : "hover:bg-slate-50/70"
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => handleFocusParcel(parcel)}
                              className="min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <div className="flex items-center gap-2">
                                <span
                                  className={cn(
                                    "h-2 w-2 shrink-0 rounded-full",
                                    parcel.hasUnreadMutation
                                      ? "bg-amber-500"
                                      : parcel.unlockedKoopsomCents != null
                                        ? "bg-emerald-600"
                                        : "bg-blue-600"
                                  )}
                                />
                                <span className="truncate text-[13px] font-medium text-slate-900">
                                  {parcel.bagAdres ?? parcel.kadastraleAanduiding}
                                </span>
                              </div>

                              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4 text-[11px] text-slate-400">
                                <span className="font-mono text-slate-500">
                                  {parcel.kadastraleAanduiding}
                                </span>
                                {parcel.hasUnreadMutation && (
                                  <span className="font-medium text-amber-700">
                                    · Mutatie{" "}
                                    {formatDutchDate(
                                      parcel.actualiteitRechtensituatie
                                    )}
                                  </span>
                                )}
                              </div>
                            </button>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {parcel.unlockedKoopsomCents != null &&
                              !parcel.hasUnreadMutation ? (
                                <div className="text-right">
                                  <div className="font-mono text-[13px] font-semibold text-emerald-700 tabular-nums">
                                    {formatEuroFromCents(
                                      parcel.unlockedKoopsomCents
                                    )}
                                  </div>
                                  {parcel.unlockedTransactiedatum && (
                                    <div className="text-[10px] text-slate-400 tabular-nums">
                                      {formatDutchDate(
                                        parcel.unlockedTransactiedatum
                                      )}
                                    </div>
                                  )}
                                </div>
                              ) : needsUnlock ? (
                                <button
                                  type="button"
                                  disabled={bulkUnlockMutation.isPending}
                                  onClick={() => handleUnlockItems([parcel])}
                                  className={cn(
                                    "inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer",
                                    parcel.hasUnreadMutation
                                      ? "bg-amber-600 text-white hover:bg-amber-700"
                                      : "border border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800"
                                  )}
                                >
                                  <Lock className="h-3 w-3" strokeWidth={1.75} />
                                  1 cr
                                </button>
                              ) : null}

                              <button
                                type="button"
                                onClick={() =>
                                  handleUnfollow(parcel.kadastraleAanduiding)
                                }
                                title="Stoppen met volgen"
                                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-300 opacity-0 transition-all group-hover:opacity-100 hover:bg-red-50 hover:text-red-600 focus:opacity-100 cursor-pointer"
                              >
                                <Trash2
                                  className="h-3.5 w-3.5"
                                  strokeWidth={1.75}
                                />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* RECHTERKOLOM: Rustige GPU Portefeuillekaart incl. Gebiedsgrenzen */}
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
            areaOverlays={areaOverlays}
            showLegend={true}
            onViewportChange={setViewportBBox}
            onOneClickUnlockMutation={(parcel) => handleUnlockItems([parcel])}
          />

          {/* Enkele rustige Luchtfoto-toggle rechtsboven */}
          <div className="pointer-events-none absolute top-3 right-3 z-20">
            <button
              type="button"
              id="dashboard-basemap-luchtfoto"
              onClick={() =>
                setBasemapMode((m) => (m === "luchtfoto" ? "brt" : "luchtfoto"))
              }
              aria-pressed={basemapMode === "luchtfoto"}
              className={cn(
                "pointer-events-auto flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium shadow-[0_4px_20px_rgba(15,23,42,0.08)] backdrop-blur-md transition-all cursor-pointer",
                basemapMode === "luchtfoto"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200/80 bg-white/95 text-slate-700 hover:bg-white hover:text-slate-950"
              )}
            >
              <Satellite className="h-3.5 w-3.5" strokeWidth={1.75} />
              Luchtfoto
            </button>
          </div>
        </section>
      </div>

      {/* Rustige juridische onafhankelijkheids-disclaimer */}
      <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-slate-100 bg-white px-4 py-1.5 text-[11px] text-slate-400 sm:px-6">
        <span>
          KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
          onderdeel uit van het Kadaster.
        </span>
        <span className="hidden md:inline">
          AVG-compliant · Geen weergave van eigenaarsnamen
        </span>
      </footer>
    </div>
  );
}
