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
import { cn, lngLatToWebMercator } from "@/lib/utils";

export function KaartExplorer() {
  const mapRef = React.useRef<CadastralMapHandle>(null);

  const [basemapMode, setBasemapMode] = React.useState<BasemapMode>("brt");
  const [interactionMode, setInteractionMode] =
    React.useState<InteractionMode>("click");
  const [selectedMap, setSelectedMap] = React.useState<Map<string, SelectedParcel>>(
    () => new Map()
  );
  const [followedIds, setFollowedIds] = React.useState<Set<string>>(() => new Set());
  const [activeLookup, setActiveLookup] = React.useState<PdokLookupDoc | null>(null);
  const [lastSelectionMetric, setLastSelectionMetric] = React.useState<{
    count: number;
    durationMs: number;
    mode: "click" | "box";
  } | null>(null);

  const selectedParcels = React.useMemo(
    () => Array.from(selectedMap.values()),
    [selectedMap]
  );

  const selectedIds = React.useMemo(
    () => Array.from(selectedMap.keys()),
    [selectedMap]
  );

  const followedIdArray = React.useMemo(
    () => Array.from(followedIds),
    [followedIds]
  );

  const handleSelectLocation = React.useCallback(
    ({ lngLat, lookup }: { lngLat: [number, number]; lookup: PdokLookupDoc }) => {
      setActiveLookup(lookup);
      mapRef.current?.flyTo(lngLat, 17.8);

      // Selecteer gekoppeld(e) kadastrale percelen direct op de kaart zodra beschikbaar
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
              huisnummer: lookup.huis_nlt ?? (lookup.huisnummer ? String(lookup.huisnummer) : undefined),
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
      // Na een blokselectie keert de tool intuïtief terug naar aanwijzen indien gewenst,
      // of blijft actief zodat de gebruiker meerdere straten achter elkaar kan slepen.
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
  }, []);

  const handleFlyToParcel = React.useCallback((parcel: SelectedParcel) => {
    mapRef.current?.flyTo(parcel.centroidLngLat, 18.2);
  }, []);

  const handleToggleFollowAllOptimistic = React.useCallback(() => {
    setFollowedIds((prev) => {
      const next = new Set(prev);
      const allFollowed = selectedIds.every((id) => next.has(id));
      if (allFollowed) {
        for (const id of selectedIds) next.delete(id);
      } else {
        for (const id of selectedIds) next.add(id);
      }
      return next;
    });
  }, [selectedIds]);

  const handleToggleFollowSingleOptimistic = React.useCallback((code: string) => {
    setFollowedIds((prev) => {
      const next = new Set(prev);
      if (next.has(code)) {
        next.delete(code);
      } else {
        next.add(code);
      }
      return next;
    });
  }, []);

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
          onToggleParcel={handleToggleParcel}
          onSelectParcelsBatch={handleSelectParcelsBatch}
        />

        {/* Bovenste zwevende bedieningslaag */}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-start justify-between gap-3">
          {/* Links: PDOK Locatieserver Zoekbalk + Snelle steden */}
          <div className="pointer-events-auto relative z-30 flex w-full max-w-[420px] flex-col gap-2">
            <AddressSearch onSelectLocation={handleSelectLocation} />

            {/* Compacte snelle spring-pills voor directe demo op kadastraal niveau */}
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
            {/* Selectiemodus */}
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

            {/* Achtergrondkaart switcher (BRT Vector vs Luchtfoto HR) */}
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
            activeLookup={activeLookup}
            lastSelectionMetric={lastSelectionMetric}
            onRemoveParcel={handleRemoveParcel}
            onClearAll={handleClearAll}
            onFlyToParcel={handleFlyToParcel}
            onToggleFollowAllOptimistic={handleToggleFollowAllOptimistic}
            onToggleFollowSingleOptimistic={handleToggleFollowSingleOptimistic}
            onDismissLookup={() => setActiveLookup(null)}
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
