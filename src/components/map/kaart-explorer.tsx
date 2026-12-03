"use client";

import * as React from "react";
import {
  BoxSelect,
  Map as MapIcon,
  MousePointer2,
  Satellite,
  ShieldCheck,
} from "lucide-react";
import { AddressSearch } from "./address-search";
import { CadastralMap, type CadastralMapHandle } from "./cadastral-map";
import { SelectionPanel } from "./selection-panel";
import {
  QUICK_JUMP_CITIES,
  type BasemapMode,
  type InteractionMode,
} from "@/lib/pdok/map-config";
import type { PdokLookupDoc, SelectedParcel } from "@/lib/pdok/types";
import type { PortfolioParcelItem } from "@/lib/data/types";
import {
  useAccountQuery,
  useBulkUnlockMutation,
  useFollowParcelsMutation,
  usePortfolioQuery,
  useUnfollowParcelsMutation,
} from "@/hooks/use-portfolio";
import { cn, lngLatToWebMercator } from "@/lib/utils";

export function KaartExplorer() {
  const mapRef = React.useRef<CadastralMapHandle>(null);

  const [basemapMode, setBasemapMode] = React.useState<BasemapMode>("brt");
  const [interactionMode, setInteractionMode] =
    React.useState<InteractionMode>("click");
  const [selectedMap, setSelectedMap] = React.useState<Map<string, SelectedParcel>>(
    () => new Map()
  );
  const [activeLookup, setActiveLookup] = React.useState<PdokLookupDoc | null>(null);
  const [lastSelectionMetric, setLastSelectionMetric] = React.useState<{
    count: number;
    durationMs: number;
    mode: "click" | "box";
  } | null>(null);
  const [actionFeedback, setActionFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Fase 2: Live portefeuille, account-credits en Optimistic UI mutations
  const { data: account } = useAccountQuery();
  const { data: portfolioData } = usePortfolioQuery();
  const followMutation = useFollowParcelsMutation();
  const unfollowMutation = useUnfollowParcelsMutation();
  const bulkUnlockMutation = useBulkUnlockMutation();

  // Lokale aanvulling voor direct op de kaart ontgrendelde (niet-gevolgde) percelen
  const [ephemeralUnlocks, setEphemeralUnlocks] = React.useState<
    Record<string, { koopsomCents: number; transactiedatum: string | null }>
  >({});

  const portfolioByCode = React.useMemo(() => {
    const map: Record<string, PortfolioParcelItem> = {};
    for (const p of portfolioData?.parcels ?? []) {
      map[p.kadastraleAanduiding] = p;
    }
    for (const [code, unlocked] of Object.entries(ephemeralUnlocks)) {
      if (!map[code]) {
        const sel = selectedMap.get(code);
        map[code] = {
          parcelId: `local-${code}`,
          kadastraleAanduiding: code,
          bagAdres: sel?.bagAdres ?? null,
          postcode: sel?.postcode ?? null,
          huisnummer: sel?.huisnummer ?? null,
          centroidLngLat: sel?.centroidLngLat ?? [4.8937, 52.3733],
          centroidMercator:
            sel?.centroidMercator ?? lngLatToWebMercator(4.8937, 52.3733),
          unlockedKoopsomCents: unlocked.koopsomCents,
          unlockedTransactiedatum: unlocked.transactiedatum,
          unlockedRechtensituatieDatum: unlocked.transactiedatum,
          actualiteitRechtensituatie: unlocked.transactiedatum,
          isFollowed: false,
          hasUnreadMutation: false,
          followedAt: null,
        };
      } else if (map[code].unlockedKoopsomCents == null) {
        map[code] = {
          ...map[code],
          unlockedKoopsomCents: unlocked.koopsomCents,
          unlockedTransactiedatum: unlocked.transactiedatum,
          hasUnreadMutation: false,
        };
      }
    }
    return map;
  }, [portfolioData?.parcels, ephemeralUnlocks, selectedMap]);

  const followedIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const p of portfolioData?.parcels ?? []) {
      if (p.isFollowed) set.add(p.kadastraleAanduiding);
    }
    return set;
  }, [portfolioData?.parcels]);

  const followedIdArray = React.useMemo(
    () => Array.from(followedIds),
    [followedIds]
  );

  const unlockedPriceMap = React.useMemo(() => {
    const out: Record<string, number> = {};
    for (const [code, item] of Object.entries(portfolioByCode)) {
      if (item.unlockedKoopsomCents != null) {
        out[code] = item.unlockedKoopsomCents / 100;
      }
    }
    return out;
  }, [portfolioByCode]);

  const mutationParcels = React.useMemo(() => {
    const out: Record<string, PortfolioParcelItem> = {};
    for (const p of portfolioData?.parcels ?? []) {
      if (p.hasUnreadMutation) {
        out[p.kadastraleAanduiding] = p;
      }
    }
    return out;
  }, [portfolioData?.parcels]);

  const selectedParcels = React.useMemo(
    () => Array.from(selectedMap.values()),
    [selectedMap]
  );

  const selectedIds = React.useMemo(
    () => Array.from(selectedMap.keys()),
    [selectedMap]
  );

  // Combineer gevolgde/ontgrendelde percelen + actieve selectie voor multi-zoom overzicht (z < 17)
  const overviewPoints = React.useMemo(() => {
    const byCode = new Map<
      string,
      {
        kadastraleAanduiding: string;
        bagAdres?: string | null;
        centroidLngLat: [number, number];
        unlockedKoopsomCents?: number | null;
        unlockedTransactiedatum?: string | null;
        hasUnreadMutation?: boolean;
        isFollowed?: boolean;
        isSelected?: boolean;
      }
    >();

    for (const item of Object.values(portfolioByCode)) {
      byCode.set(item.kadastraleAanduiding, {
        kadastraleAanduiding: item.kadastraleAanduiding,
        bagAdres: item.bagAdres,
        centroidLngLat: item.centroidLngLat,
        unlockedKoopsomCents: item.unlockedKoopsomCents,
        unlockedTransactiedatum: item.unlockedTransactiedatum,
        hasUnreadMutation: item.hasUnreadMutation,
        isFollowed: item.isFollowed,
        isSelected: selectedMap.has(item.kadastraleAanduiding),
      });
    }

    for (const sel of selectedParcels) {
      if (!byCode.has(sel.kadastraleAanduiding)) {
        byCode.set(sel.kadastraleAanduiding, {
          kadastraleAanduiding: sel.kadastraleAanduiding,
          bagAdres: sel.bagAdres ?? null,
          centroidLngLat: sel.centroidLngLat,
          unlockedKoopsomCents: null,
          unlockedTransactiedatum: null,
          hasUnreadMutation: false,
          isFollowed: followedIds.has(sel.kadastraleAanduiding),
          isSelected: true,
        });
      }
    }

    return Array.from(byCode.values());
  }, [portfolioByCode, selectedParcels, selectedMap, followedIds]);

  const handleSelectLocation = React.useCallback(
    ({ lngLat, lookup }: { lngLat: [number, number]; lookup: PdokLookupDoc }) => {
      setActiveLookup(lookup);
      mapRef.current?.flyTo(lngLat, 17.8);

      const linkedCodes =
        lookup.gekoppeld_perceel && lookup.gekoppeld_perceel.length > 0
          ? lookup.gekoppeld_perceel
          : lookup.kadastrale_aanduiding
            ? [lookup.kadastrale_aanduiding]
            : [];

      if (linkedCodes.length > 0) {
        const mercator = lngLatToWebMercator(lngLat[0], lngLat[1]);
        setSelectedMap((prev) => {
          const next = new Map(prev);
          for (const rawCode of linkedCodes) {
            const code = rawCode.trim();
            if (!code) continue;
            const existing = next.get(code);
            const parts = code.split("-");
            next.set(code, {
              ...(existing ?? {
                kadastraleAanduiding: code,
                akrGemeenteCode: parts[0],
                sectie: parts[1],
                perceelnummer: parts[2] ? Number.parseInt(parts[2], 10) : undefined,
                kadastraleGemeente: lookup.gemeentenaam,
                centroidLngLat: lngLat,
                centroidMercator: mercator,
                selectedAt: Date.now(),
              }),
              bagAdres: lookup.weergavenaam,
              postcode: lookup.postcode,
              huisnummer:
                lookup.huis_nlt ??
                (lookup.huisnummer ? String(lookup.huisnummer) : undefined),
            });
          }
          return next;
        });
      }
    },
    []
  );

  const handleToggleParcel = React.useCallback(
    (parcel: SelectedParcel, durationMs: number) => {
      setSelectedMap((prev) => {
        const next = new Map(prev);
        if (next.has(parcel.kadastraleAanduiding)) {
          next.delete(parcel.kadastraleAanduiding);
        } else {
          next.set(parcel.kadastraleAanduiding, parcel);
        }
        return next;
      });
      setLastSelectionMetric({ count: 1, durationMs, mode: "click" });
    },
    []
  );

  const handleSelectParcelsBatch = React.useCallback(
    (parcels: SelectedParcel[], durationMs: number) => {
      setSelectedMap((prev) => {
        const next = new Map(prev);
        for (const parcel of parcels) {
          const existing = next.get(parcel.kadastraleAanduiding);
          next.set(parcel.kadastraleAanduiding, {
            ...parcel,
            bagAdres: existing?.bagAdres ?? parcel.bagAdres,
          });
        }
        return next;
      });
      setLastSelectionMetric({
        count: parcels.length,
        durationMs,
        mode: "box",
      });
    },
    []
  );

  const handleRemoveParcel = React.useCallback((code: string) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      next.delete(code);
      return next;
    });
  }, []);

  const handleClearAll = React.useCallback(() => {
    setSelectedMap(new Map());
    setLastSelectionMetric(null);
    setActionFeedback(null);
  }, []);

  const handleFlyToParcel = React.useCallback((parcel: SelectedParcel) => {
    mapRef.current?.flyTo(parcel.centroidLngLat, 18.2);
  }, []);

  const handleToggleFollowAll = React.useCallback(() => {
    if (selectedParcels.length === 0) return;
    setActionFeedback(null);
    const allFollowed = selectedParcels.every((p) =>
      followedIds.has(p.kadastraleAanduiding)
    );

    if (allFollowed) {
      unfollowMutation.mutate(
        selectedParcels.map((p) => p.kadastraleAanduiding),
        {
          onSuccess: (res) => {
            setActionFeedback({
              type: "success",
              message: `${res.removedCount} perceel/percelen verwijderd uit Mijn Omgeving.`,
            });
          },
          onError: (err) => {
            setActionFeedback({ type: "error", message: err.message });
          },
        }
      );
    } else {
      followMutation.mutate(
        selectedParcels.map((p) => ({
          kadastraleAanduiding: p.kadastraleAanduiding,
          bagAdres: p.bagAdres ?? null,
          postcode: p.postcode ?? null,
          huisnummer: p.huisnummer ?? null,
          centroidMercator: p.centroidMercator,
          centroidLngLat: p.centroidLngLat,
        })),
        {
          onSuccess: () => {
            setActionFeedback({
              type: "success",
              message: `${selectedParcels.length} perceel/percelen opgeslagen in Mijn Omgeving.`,
            });
          },
          onError: (err) => {
            setActionFeedback({ type: "error", message: err.message });
          },
        }
      );
    }
  }, [selectedParcels, followedIds, followMutation, unfollowMutation]);

  const handleToggleFollowSingle = React.useCallback(
    (parcel: SelectedParcel) => {
      setActionFeedback(null);
      if (followedIds.has(parcel.kadastraleAanduiding)) {
        unfollowMutation.mutate([parcel.kadastraleAanduiding], {
          onError: (err) =>
            setActionFeedback({ type: "error", message: err.message }),
        });
      } else {
        followMutation.mutate(
          [
            {
              kadastraleAanduiding: parcel.kadastraleAanduiding,
              bagAdres: parcel.bagAdres ?? null,
              postcode: parcel.postcode ?? null,
              huisnummer: parcel.huisnummer ?? null,
              centroidMercator: parcel.centroidMercator,
              centroidLngLat: parcel.centroidLngLat,
            },
          ],
          {
            onError: (err) =>
              setActionFeedback({ type: "error", message: err.message }),
          }
        );
      }
    },
    [followedIds, followMutation, unfollowMutation]
  );

  const handleBulkUnlockSelected = React.useCallback(() => {
    if (selectedParcels.length === 0) return;
    setActionFeedback(null);

    bulkUnlockMutation.mutate(
      selectedParcels.map((p) => ({
        kadastraleAanduiding: p.kadastraleAanduiding,
        bagAdres: p.bagAdres ?? null,
        postcode: p.postcode ?? null,
        huisnummer: p.huisnummer ?? null,
        centroidMercator: p.centroidMercator,
      })),
      {
        onSuccess: (res) => {
          setEphemeralUnlocks((prev) => {
            const next = { ...prev };
            for (const item of res.results) {
              if (item.koopsomCents != null) {
                next[item.kadastraleAanduiding] = {
                  koopsomCents: item.koopsomCents,
                  transactiedatum: item.transactiedatum,
                };
              }
            }
            return next;
          });
          setActionFeedback({
            type: "success",
            message: `${res.newlyUnlockedCount} koopsom(men) ontgrendeld (${res.creditsChargedTotal} credit${
              res.creditsChargedTotal === 1 ? "" : "s"
            } afgeschreven · saldo: ${res.newCreditsBalance}).`,
          });
        },
        onError: (err) => {
          setActionFeedback({ type: "error", message: err.message });
        },
      }
    );
  }, [selectedParcels, bulkUnlockMutation]);

  const handleOneClickUnlockMutation = React.useCallback(
    (parcel: PortfolioParcelItem) => {
      setActionFeedback(null);
      bulkUnlockMutation.mutate(
        [
          {
            kadastraleAanduiding: parcel.kadastraleAanduiding,
            bagAdres: parcel.bagAdres,
            postcode: parcel.postcode,
            huisnummer: parcel.huisnummer,
            centroidMercator: parcel.centroidMercator,
          },
        ],
        {
          onSuccess: (res) => {
            setActionFeedback({
              type: "success",
              message: `Koopsom voor ${parcel.kadastraleAanduiding} opgehaald (1 credit · saldo: ${res.newCreditsBalance}).`,
            });
          },
          onError: (err) => {
            setActionFeedback({ type: "error", message: err.message });
          },
        }
      );
    },
    [bulkUnlockMutation]
  );

  return (
    <div className="flex h-[calc(100vh-3.5rem)] w-full flex-col overflow-hidden">
      {/* Volledig interactieve kaartcontainer */}
      <div className="relative flex-1 overflow-hidden">
        <CadastralMap
          ref={mapRef}
          basemapMode={basemapMode}
          interactionMode={interactionMode}
          selectedIds={selectedIds}
          followedIds={followedIdArray}
          unlockedPriceMap={unlockedPriceMap}
          mutationParcels={mutationParcels}
          portfolioLookup={portfolioByCode}
          overviewPoints={overviewPoints}
          showLegend={Object.keys(unlockedPriceMap).length > 0 || overviewPoints.length > 0}
          onToggleParcel={handleToggleParcel}
          onSelectParcelsBatch={handleSelectParcelsBatch}
          onOneClickUnlockMutation={handleOneClickUnlockMutation}
        />

        {/* Bovenste zwevende bedieningslaag */}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-start justify-between gap-3">
          {/* Links: PDOK Locatieserver Zoekbalk + Snelle steden */}
          <div className="pointer-events-auto relative z-30 flex w-full max-w-[420px] flex-col gap-2">
            <AddressSearch onSelectLocation={handleSelectLocation} />

            <div className="hidden items-center gap-1.5 sm:flex">
              {QUICK_JUMP_CITIES.map((city) => (
                <button
                  key={city.label}
                  type="button"
                  onClick={() => mapRef.current?.flyTo(city.center, city.zoom)}
                  className="rounded-full border border-slate-200/80 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-slate-600 shadow-2xs backdrop-blur-md transition-all hover:border-blue-300 hover:bg-white hover:text-blue-700 cursor-pointer"
                >
                  {city.label}
                </button>
              ))}
            </div>
          </div>

          {/* Midden: Selectietool (Klikken vs Selecteer straat) & Kaartlaag */}
          <div className="pointer-events-auto flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Selectietool"
              className="flex items-center rounded-xl border border-slate-200/90 bg-white/95 p-1 shadow-[0_8px_24px_rgba(15,23,42,0.1)] backdrop-blur-md"
            >
              <button
                type="button"
                id="tool-mode-click"
                onClick={() => setInteractionMode("click")}
                className={cn(
                  "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all cursor-pointer",
                  interactionMode === "click"
                    ? "bg-slate-900 text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                )}
              >
                <MousePointer2 className="h-3.5 w-3.5" />
                Aanwijzen
              </button>

              <button
                type="button"
                id="tool-mode-box"
                onClick={() =>
                  setInteractionMode((m) => (m === "box" ? "click" : "box"))
                }
                className={cn(
                  "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all cursor-pointer",
                  interactionMode === "box"
                    ? "bg-blue-600 text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                )}
              >
                <BoxSelect className="h-3.5 w-3.5" />
                Selecteer straat
              </button>
            </div>

            <div
              role="group"
              aria-label="Achtergrondkaart"
              className="flex items-center rounded-xl border border-slate-200/90 bg-white/95 p-1 shadow-[0_8px_24px_rgba(15,23,42,0.1)] backdrop-blur-md"
            >
              <button
                type="button"
                id="basemap-brt"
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
                id="basemap-luchtfoto"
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

          {/* Rechts: Zwevend selectiepaneel */}
          <SelectionPanel
            selectedParcels={selectedParcels}
            followedIds={followedIds}
            portfolioByCode={portfolioByCode}
            activeLookup={activeLookup}
            lastSelectionMetric={lastSelectionMetric}
            creditsBalance={account?.creditsBalance}
            isFollowPending={
              followMutation.isPending || unfollowMutation.isPending
            }
            isUnlockPending={bulkUnlockMutation.isPending}
            actionFeedback={actionFeedback}
            onRemoveParcel={handleRemoveParcel}
            onClearAll={handleClearAll}
            onFlyToParcel={handleFlyToParcel}
            onToggleFollowAll={handleToggleFollowAll}
            onToggleFollowSingle={handleToggleFollowSingle}
            onBulkUnlockSelected={handleBulkUnlockSelected}
            onDismissLookup={() => setActiveLookup(null)}
            onDismissFeedback={() => setActionFeedback(null)}
          />
        </div>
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
          AVG-compliant · Geen opslag of weergave van eigenaarsnamen
        </span>
      </footer>
    </div>
  );
}
