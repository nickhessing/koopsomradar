"use client";

import * as React from "react";
import { Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  AlertCircle,
  Loader2,
  LocateFixed,
  Minus,
  Plus,
  ZoomIn,
} from "lucide-react";
import {
  BRK_LAYER_IDS,
  BRK_SOURCE_ID,
  DEFAULT_MAP_VIEW,
  MIN_PARCEL_INTERACTION_ZOOM,
  ensureBrkCadastralLayers,
  loadBasemapStyle,
  parseBrkParcelFeature,
  syncParcelSelectionLayers,
  type BasemapMode,
  type InteractionMode,
} from "@/lib/pdok/map-config";
import type { SelectedParcel } from "@/lib/pdok/types";
import { cn, formatAreaM2 } from "@/lib/utils";

export interface CadastralMapHandle {
  flyTo: (center: [number, number], zoom?: number) => void;
  zoomToParcelLevel: () => void;
}

interface CadastralMapProps {
  basemapMode: BasemapMode;
  interactionMode: InteractionMode;
  selectedIds: string[];
  followedIds: string[];
  onToggleParcel: (parcel: SelectedParcel, durationMs: number) => void;
  onSelectParcelsBatch: (parcels: SelectedParcel[], durationMs: number) => void;
}

interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface HoveredInfo {
  kadastraleAanduiding: string;
  gemeente?: string;
  oppervlakte?: number;
}

export const CadastralMap = React.forwardRef<CadastralMapHandle, CadastralMapProps>(
  function CadastralMap(
    {
      basemapMode,
      interactionMode,
      selectedIds,
      followedIds,
      onToggleParcel,
      onSelectParcelsBatch,
    },
    ref
  ) {
    const containerRef = React.useRef<HTMLDivElement>(null);
    const mapRef = React.useRef<MapLibreMap | null>(null);
    const appliedBasemapRef = React.useRef<BasemapMode | null>(null);
    const hoveredFeatureIdRef = React.useRef<string | number | null>(null);

    // Refs voor up-to-date callbacks & state in MapLibre event listeners zonder re-init
    const selectedIdsRef = React.useRef<string[]>(selectedIds);
    const followedIdsRef = React.useRef<string[]>(followedIds);
    const interactionModeRef = React.useRef<InteractionMode>(interactionMode);
    const basemapModeRef = React.useRef<BasemapMode>(basemapMode);
    const onToggleParcelRef = React.useRef(onToggleParcel);
    const onSelectParcelsBatchRef = React.useRef(onSelectParcelsBatch);

    selectedIdsRef.current = selectedIds;
    followedIdsRef.current = followedIds;
    interactionModeRef.current = interactionMode;
    basemapModeRef.current = basemapMode;
    onToggleParcelRef.current = onToggleParcel;
    onSelectParcelsBatchRef.current = onSelectParcelsBatch;

    const [zoom, setZoom] = React.useState<number>(DEFAULT_MAP_VIEW.zoom);
    const [isStyleLoading, setIsStyleLoading] = React.useState<boolean>(true);
    const [mapError, setMapError] = React.useState<string | null>(null);
    const [hoveredInfo, setHoveredInfo] = React.useState<HoveredInfo | null>(null);
    const [marquee, setMarquee] = React.useState<MarqueeRect | null>(null);

    // Box-select pointer tracking refs
    const boxStartRef = React.useRef<{ x: number; y: number } | null>(null);
    const suppressNextClickRef = React.useRef<boolean>(false);

    React.useImperativeHandle(ref, () => ({
      flyTo: (center: [number, number], targetZoom = 17.8) => {
        const map = mapRef.current;
        if (!map) return;
        map.flyTo({
          center,
          zoom: Math.max(targetZoom, MIN_PARCEL_INTERACTION_ZOOM + 1),
          speed: 1.5,
          curve: 1.3,
          essential: true,
        });
      },
      zoomToParcelLevel: () => {
        const map = mapRef.current;
        if (!map) return;
        map.easeTo({
          zoom: 17.2,
          duration: 550,
          essential: true,
        });
      },
    }));

    // Initialiseer MapLibre GL JS (EPSG:3857) eenmalig
    React.useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const abortController = new AbortController();
      let mapInstance: MapLibreMap | null = null;
      let disposed = false;

      const initMap = async () => {
        try {
          setIsStyleLoading(true);
          setMapError(null);

          const initialStyle = await loadBasemapStyle(
            basemapModeRef.current,
            abortController.signal
          );
          if (disposed) return;

          setWorkerUrl("/maplibre-gl-worker.mjs");

          const map = new MapLibreMap({
            container,
            style: initialStyle,
            center: DEFAULT_MAP_VIEW.center,
            zoom: DEFAULT_MAP_VIEW.zoom,
            minZoom: DEFAULT_MAP_VIEW.minZoom,
            maxZoom: DEFAULT_MAP_VIEW.maxZoom,
            // Shift + slepen gebruiken wij voor Straat- & Blokselectie (geen boxZoom)
            boxZoom: false,
            attributionControl: false,
            pitchWithRotate: false,
          });

          mapInstance = map;
          mapRef.current = map;
          appliedBasemapRef.current = basemapModeRef.current;

          map.on("style.load", () => {
            if (disposed || mapRef.current !== map) return;
            ensureBrkCadastralLayers(
              map,
              basemapModeRef.current,
              selectedIdsRef.current,
              followedIdsRef.current
            );
            setIsStyleLoading(false);
          });

          map.on("zoom", () => {
            setZoom(map.getZoom());
          });

          // 60fps GPU Hover via feature-state
          map.on("mousemove", BRK_LAYER_IDS.PERCEEL_FILL, (e) => {
            if (boxStartRef.current) return;
            const feature = e.features?.[0];
            if (!feature) return;

            map.getCanvas().style.cursor =
              interactionModeRef.current === "box" ? "crosshair" : "pointer";

            const nextId = feature.id ?? null;
            if (
              hoveredFeatureIdRef.current !== null &&
              hoveredFeatureIdRef.current !== nextId
            ) {
              map.setFeatureState(
                {
                  source: BRK_SOURCE_ID,
                  sourceLayer: "perceel",
                  id: hoveredFeatureIdRef.current,
                },
                { hover: false }
              );
            }

            if (nextId !== null) {
              hoveredFeatureIdRef.current = nextId;
              map.setFeatureState(
                {
                  source: BRK_SOURCE_ID,
                  sourceLayer: "perceel",
                  id: nextId,
                },
                { hover: true }
              );
            }

            const parsed = parseBrkParcelFeature(feature, [e.lngLat.lng, e.lngLat.lat]);
            if (parsed) {
              setHoveredInfo({
                kadastraleAanduiding: parsed.kadastraleAanduiding,
                gemeente: parsed.kadastraleGemeente,
                oppervlakte: parsed.oppervlakte,
              });
            }
          });

          map.on("mouseleave", BRK_LAYER_IDS.PERCEEL_FILL, () => {
            map.getCanvas().style.cursor =
              interactionModeRef.current === "box" ? "crosshair" : "";

            if (hoveredFeatureIdRef.current !== null) {
              map.setFeatureState(
                {
                  source: BRK_SOURCE_ID,
                  sourceLayer: "perceel",
                  id: hoveredFeatureIdRef.current,
                },
                { hover: false }
              );
              hoveredFeatureIdRef.current = null;
            }
            setHoveredInfo(null);
          });

          // Zero-latency Click Selectie (0ms uit geladen vector tile)
          map.on("click", (e) => {
            if (suppressNextClickRef.current) {
              suppressNextClickRef.current = false;
              return;
            }
            if (map.getZoom() < MIN_PARCEL_INTERACTION_ZOOM) return;
            if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_FILL)) return;

            const t0 = performance.now();
            const features = map.queryRenderedFeatures(e.point, {
              layers: [BRK_LAYER_IDS.PERCEEL_FILL],
            });
            const durationMs = performance.now() - t0;

            const first = features[0];
            if (!first) return;

            const parsed = parseBrkParcelFeature(first, [e.lngLat.lng, e.lngLat.lat]);
            if (parsed) {
              onToggleParcelRef.current(parsed, durationMs);
            }
          });
        } catch (err) {
          if ((err as Error).name !== "AbortError" && !disposed) {
            setMapError(
              "Kon de PDOK kadastrale kaart niet laden. Controleer je netwerkverbinding."
            );
            setIsStyleLoading(false);
          }
        }
      };

      void initMap();

      return () => {
        disposed = true;
        abortController.abort();
        if (mapInstance) {
          mapInstance.remove();
          if (mapRef.current === mapInstance) {
            mapRef.current = null;
          }
        }
        appliedBasemapRef.current = null;
      };
    }, []);

    // Synchroniseer basemap-wissel (BRT <-> Luchtfoto) met behoud van camera & selectie
    React.useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      if (appliedBasemapRef.current === basemapMode) return;

      let cancelled = false;
      const controller = new AbortController();
      setIsStyleLoading(true);

      loadBasemapStyle(basemapMode, controller.signal)
        .then((nextStyle) => {
          if (cancelled || mapRef.current !== map) return;
          hoveredFeatureIdRef.current = null;
          appliedBasemapRef.current = basemapMode;
          map.setStyle(nextStyle, { diff: false });
        })
        .catch((err) => {
          if (!cancelled && (err as Error).name !== "AbortError") {
            setIsStyleLoading(false);
          }
        });

      return () => {
        cancelled = true;
        controller.abort();
      };
    }, [basemapMode]);

    // Synchroniseer geselecteerde & gevolgde percelen direct op de GPU (0ms)
    React.useEffect(() => {
      const map = mapRef.current;
      if (!map || !map.isStyleLoaded()) return;
      syncParcelSelectionLayers(map, selectedIds, followedIds);
    }, [selectedIds, followedIds]);

    // Schakel dragPan uit tijdens expliciete "Selecteer straat"-modus
    React.useEffect(() => {
      const map = mapRef.current;
      if (!map) return;

      if (interactionMode === "box") {
        map.dragPan.disable();
        map.getCanvas().style.cursor = "crosshair";
      } else {
        map.dragPan.enable();
        map.getCanvas().style.cursor = "";
      }
    }, [interactionMode]);

    // Client-side Sleepselectie (Shift + slepen OF knop "Selecteer straat")
    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const shouldBoxSelect = interactionMode === "box" || e.shiftKey;
      if (!shouldBoxSelect) return;

      const map = mapRef.current;
      const container = containerRef.current;
      if (!map || !container) return;

      const rect = container.getBoundingClientRect();
      const startX = e.clientX - rect.left;
      const startY = e.clientY - rect.top;

      // Blokkeer dragPan tijdens Shift+slepen
      map.dragPan.disable();
      boxStartRef.current = { x: startX, y: startY };
      setMarquee({ left: startX, top: startY, width: 0, height: 0 });
      e.currentTarget.setPointerCapture(e.pointerId);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!boxStartRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const curX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const curY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));

      const start = boxStartRef.current;
      setMarquee({
        left: Math.min(start.x, curX),
        top: Math.min(start.y, curY),
        width: Math.abs(curX - start.x),
        height: Math.abs(curY - start.y),
      });
    };

    const finishBoxSelect = (e: React.PointerEvent<HTMLDivElement>) => {
      const start = boxStartRef.current;
      const map = mapRef.current;
      const container = containerRef.current;

      if (!start || !map || !container) return;

      boxStartRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }

      const rect = container.getBoundingClientRect();
      const endX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const endY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));

      const minX = Math.min(start.x, endX);
      const maxX = Math.max(start.x, endX);
      const minY = Math.min(start.y, endY);
      const maxY = Math.max(start.y, endY);

      setMarquee(null);

      // Herstel dragPan als we in click-modus zaten (Shift+sleep)
      if (interactionModeRef.current !== "box") {
        map.dragPan.enable();
      }

      // Alleen als er echt gesleept is (> 6px) voeren we bbox-selectie uit
      if (maxX - minX < 6 && maxY - minY < 6) {
        return;
      }

      suppressNextClickRef.current = true;

      if (
        map.getZoom() < MIN_PARCEL_INTERACTION_ZOOM ||
        !map.getLayer(BRK_LAYER_IDS.PERCEEL_FILL)
      ) {
        return;
      }

      const t0 = performance.now();
      const rendered = map.queryRenderedFeatures(
        [
          [minX, minY],
          [maxX, maxY],
        ],
        { layers: [BRK_LAYER_IDS.PERCEEL_FILL] }
      );
      const durationMs = performance.now() - t0;

      const uniqueByCode = new Map<string, SelectedParcel>();
      for (const feature of rendered) {
        const parsed = parseBrkParcelFeature(feature);
        if (parsed && !uniqueByCode.has(parsed.kadastraleAanduiding)) {
          uniqueByCode.set(parsed.kadastraleAanduiding, parsed);
        }
      }

      if (uniqueByCode.size > 0) {
        onSelectParcelsBatchRef.current(Array.from(uniqueByCode.values()), durationMs);
      }
    };

    const isBelowParcelZoom = zoom < MIN_PARCEL_INTERACTION_ZOOM;

    return (
      <div
        className={cn(
          "relative h-full w-full overflow-hidden bg-slate-100 select-none",
          interactionMode === "box" && "cursor-crosshair"
        )}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishBoxSelect}
        onPointerCancel={finishBoxSelect}
      >
        {/* MapLibre GL JS WebGL Canvas */}
        <div ref={containerRef} className="h-full w-full" />

        {/* Sleepselectie Marquee Overlay */}
        {marquee && marquee.width > 3 && marquee.height > 3 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-20 rounded-xs border-[1.5px] border-blue-600 bg-blue-500/15 shadow-[0_0_0_1px_rgba(255,255,255,0.6)_inset]"
            style={{
              left: marquee.left,
              top: marquee.top,
              width: marquee.width,
              height: marquee.height,
            }}
          />
        )}

        {/* Laden / Foutmelding overlay */}
        {isStyleLoading && (
          <div className="pointer-events-none absolute top-4 left-1/2 z-20 -translate-x-1/2">
            <div className="flex items-center gap-2 rounded-full border border-slate-200/90 bg-white/95 px-3.5 py-1.5 text-xs font-medium text-slate-700 shadow-md backdrop-blur-md">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
              Kadastrale vector tiles laden...
            </div>
          </div>
        )}

        {mapError && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-50/90 p-6 backdrop-blur-xs">
            <div className="max-w-md rounded-2xl border border-red-200 bg-white p-5 text-center shadow-lg">
              <AlertCircle className="mx-auto mb-2.5 h-6 w-6 text-red-500" />
              <p className="text-sm font-semibold text-slate-900">
                Kaart kon niet worden geladen
              </p>
              <p className="mt-1 text-xs text-slate-600">{mapError}</p>
            </div>
          </div>
        )}

        {/* Zoom-begeleiding wanneer gebruiker uitgezoomd is onder perceelniveau */}
        {!isStyleLoading && !mapError && isBelowParcelZoom && (
          <div className="pointer-events-auto absolute bottom-12 left-1/2 z-20 -translate-x-1/2">
            <button
              type="button"
              onClick={() => mapRef.current?.easeTo({ zoom: 17.2, duration: 550 })}
              className="flex items-center gap-2 rounded-full border border-slate-200/90 bg-white/95 px-4 py-2 text-xs font-medium text-slate-800 shadow-[0_8px_24px_rgba(15,23,42,0.12)] backdrop-blur-md transition-all hover:border-blue-300 hover:text-blue-700 cursor-pointer"
            >
              <ZoomIn className="h-3.5 w-3.5 text-blue-600" />
              Zoom in om kadastrale percelen te selecteren
              <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-700">
                z{zoom.toFixed(1)} → z17
              </span>
            </button>
          </div>
        )}

        {/* 60fps Hover Readout Pill (linksonder) */}
        <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-2">
          {hoveredInfo ? (
            <div className="flex items-center gap-2 rounded-lg border border-slate-200/90 bg-white/95 px-3 py-1.5 text-xs shadow-md backdrop-blur-md">
              <span className="h-2 w-2 rounded-full bg-blue-600" />
              <span className="font-mono font-semibold text-slate-900">
                {hoveredInfo.kadastraleAanduiding}
              </span>
              {hoveredInfo.gemeente && (
                <span className="text-slate-500">{hoveredInfo.gemeente}</span>
              )}
              {hoveredInfo.oppervlakte ? (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700">
                  {formatAreaM2(hoveredInfo.oppervlakte)}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="hidden items-center gap-2 rounded-lg border border-slate-200/80 bg-white/90 px-2.5 py-1 text-[11px] text-slate-600 shadow-xs backdrop-blur-md sm:flex">
              <span className="font-mono font-medium text-slate-800">
                Zoom {zoom.toFixed(1)}
              </span>
              <span className="text-slate-300">|</span>
              <span>
                {interactionMode === "box"
                  ? "Sleep een kader over een straat of blok"
                  : "Klik op perceel · Shift + sleep voor blokselectie"}
              </span>
            </div>
          )}
        </div>

        {/* Zoom-knoppen (rechtsonder boven verplichte bronvermelding) */}
        <div className="pointer-events-auto absolute right-3 bottom-12 z-20 flex flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white/95 shadow-md backdrop-blur-md">
          <button
            type="button"
            onClick={() => mapRef.current?.zoomIn({ duration: 220 })}
            aria-label="Inzoomen"
            className="flex h-9 w-9 items-center justify-center text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
          </button>
          <div className="h-px bg-slate-200/80" />
          <button
            type="button"
            onClick={() => mapRef.current?.zoomOut({ duration: 220 })}
            aria-label="Uitzoomen"
            className="flex h-9 w-9 items-center justify-center text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950 cursor-pointer"
          >
            <Minus className="h-4 w-4" />
          </button>
          <div className="h-px bg-slate-200/80" />
          <button
            type="button"
            onClick={() =>
              mapRef.current?.flyTo({
                center: DEFAULT_MAP_VIEW.center,
                zoom: DEFAULT_MAP_VIEW.zoom,
                essential: true,
              })
            }
            aria-label="Terug naar startweergave"
            title="Startweergave"
            className="flex h-9 w-9 items-center justify-center text-slate-700 transition-colors hover:bg-slate-100 hover:text-blue-600 cursor-pointer"
          >
            <LocateFixed className="h-4 w-4" />
          </button>
        </div>

        {/* VERPLICHTE BRONVERMELDING (Kadaster Algemene Leveringsvoorwaarden CC-BY) */}
        <div
          id="kadaster-attribution"
          className="pointer-events-auto absolute right-3 bottom-3 z-20 rounded-md border border-slate-200/90 bg-white/92 px-2.5 py-1 text-[11px] font-medium text-slate-700 shadow-xs backdrop-blur-sm"
        >
          Kaartgegevens: © Kadaster (CC-BY) | BAG
        </div>
      </div>
    );
  }
);
