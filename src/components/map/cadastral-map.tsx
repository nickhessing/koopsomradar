"use client";

import * as React from "react";
import {
  type GeoJSONSource,
  Map as MapLibreMap,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  AlertCircle,
  BellRing,
  Check,
  Loader2,
  LocateFixed,
  Maximize2,
  Minus,
  Plus,
  Share2,
  ZoomIn,
} from "lucide-react";
import {
  BRK_LAYER_IDS,
  BRK_SOURCE_ID,
  DEFAULT_MAP_VIEW,
  ENERGY_LABEL_LEGEND_GRADIENT,
  MIN_PARCEL_INTERACTION_ZOOM,
  OVERVIEW_LAYER_IDS,
  OVERVIEW_SOURCE_ID,
  PLAYBACK_POP_LAYER_IDS,
  PRICE_COLOR_METRIC_META,
  PRICE_LEGEND_GRADIENT,
  SPOTLIGHT_BEACON_LAYER_IDS,
  computeDynamicPriceScale,
  computeMetricValueEuro,
  createViewportParcelSelectabilityIndex,
  ensureAreaOverlayLayers,
  ensureBrkCadastralLayers,
  ensureOverviewLayers,
  ensurePlaybackPopLayers,
  ensureSpotlightBeaconLayers,
  loadBasemapStyle,
  parseBrkParcelFeature,
  syncAreaOverlays,
  syncOverviewPoints,
  syncParcelSelectionLayers,
  syncPlaybackPopPoints,
  syncSpotlightTarget,
  type BasemapMode,
  type InteractionMode,
  type MapAreaOverlayItem,
  type OverviewParcelPoint,
  type ParcelLayerVisualState,
  type PlaybackPopPoint,
  type PriceColorMetric,
  type SpotlightTarget,
  type ViewportParcelSelectabilityIndex,
} from "@/lib/pdok/map-config";
import type { SelectedParcel } from "@/lib/pdok/types";
import type { PortfolioParcelItem, ViewportBBox3857 } from "@/lib/data/types";
import {
  cn,
  computeEuroPerM2,
  formatAreaM2,
  formatDutchDate,
  formatEuro,
  formatEuroFromCents,
  formatEuroPerM2,
  lngLatToWebMercator,
} from "@/lib/utils";
import {
  buildShareableMapUrl,
  isValidNetherlandsLngLat,
  loadSavedMapView,
  saveMapView,
  syncUrlWithMapView,
} from "@/lib/map-preferences";
import { EnergyLabelBadge } from "@/components/ui";

export interface CadastralMapHandle {
  flyTo: (center: [number, number], zoom?: number) => void;
  /** Vliegt optioneel naar een perceel en speelt een korte UX-spotlight animatie (oplichtend perceel + sonargolf + kort label) af */
  spotlightParcel: (
    target: SpotlightTarget & { fly?: boolean; zoom?: number }
  ) => void;
  fitBounds: (
    bbox: [number, number, number, number],
    padding?: { top: number; bottom: number; left: number; right: number }
  ) => void;
  zoomToParcelLevel: () => void;
}

interface CadastralMapProps {
  basemapMode: BasemapMode;
  interactionMode: InteractionMode;
  selectedIds: string[];
  followedIds: string[];
  /** Map van kadastraleAanduiding -> koopsom in EURO's (voor GPU-groenschaal) */
  unlockedPriceMap?: Record<string, number>;
  /** Percelen met `has_unread_mutation = true` (voor pulse-animatie + 1-klik koop) */
  mutationParcels?: Record<string, PortfolioParcelItem>;
  /** Opzoekkaart van portefeuille-percelen (voor koopsom-weergave bij hover) */
  portfolioLookup?: Record<string, PortfolioParcelItem>;
  /** Perceel-centroids voor GPU clustering & overzichtsweergave bij zoom < 17 */
  overviewPoints?: OverviewParcelPoint[];
  /** Gebiedsgrenzen (steden, wijken, buurten, PC4, PC6) voor kaartweergave */
  areaOverlays?: MapAreaOverlayItem[];
  /** Percelen die zojuist in de tijdlijn-afspeelmodus zijn opgepopt (GPU ripple + label) */
  playbackPopPoints?: PlaybackPopPoint[];
  /** Toon kaartlegenda (blauw / groenschaal / mutatie-pulse) */
  showLegend?: boolean;
  /** Optioneel gecontroleerde kleurschaal-modus: koopsom, €/m² binnenruimte of €/m² perceel */
  colorMetric?: PriceColorMetric;
  onColorMetricChange?: (metric: PriceColorMetric) => void;
  onToggleParcel?: (parcel: SelectedParcel, durationMs: number) => void;
  onClickOverviewParcel?: (kadastraleAanduiding: string) => void;
  onSelectParcelsBatch?: (parcels: SelectedParcel[], durationMs: number) => void;
  onOneClickUnlockMutation?: (parcel: PortfolioParcelItem) => void;
  onViewportChange?: (bbox: ViewportBBox3857) => void;
  /** Live kaart-viewport in WGS84 [west, south, east, north] (o.a. voor WOZ-tijdlijn van percelen in beeld) */
  onViewportBoundsChange?: (bounds: [number, number, number, number]) => void;
  /** Optionele vaste WOZ-referentiewaarden (over alle peiljaren) om de kleurschaal tijdens afspelen te verankeren */
  wozScaleReferenceValues?: number[];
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
  perceelOppervlakteM2?: number | null;
  woonOppervlakteM2?: number | null;
  energielabel?: string | null;
  energielabelGeldigTot?: string | null;
  bouwjaar?: number | null;
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  unlockedKoopsomCents?: number | null;
  unlockedTransactiedatum?: string | null;
  latestTransactiedatum?: string | null;
  mutationParcel?: PortfolioParcelItem;
  isOverviewPoint?: boolean;
}

interface HoveredClusterInfo {
  pointCount: number;
  unlockedCount: number;
  hasMutation: boolean;
}

const EMPTY_PRICE_MAP: Record<string, number> = {};
const EMPTY_PARCEL_RECORD: Record<string, PortfolioParcelItem> = {};
const EMPTY_OVERVIEW_POINTS: OverviewParcelPoint[] = [];
const EMPTY_AREA_OVERLAYS: MapAreaOverlayItem[] = [];
const EMPTY_PLAYBACK_POP_POINTS: PlaybackPopPoint[] = [];
const COLOR_METRIC_ORDER: PriceColorMetric[] = [
  "koopsom",
  "per_m2_woon",
  "per_m2_perceel",
  "woz",
  "energielabel",
];

function extractViewportBBox3857(map: MapLibreMap): ViewportBBox3857 {
  const bounds = map.getBounds();
  const sw = lngLatToWebMercator(bounds.getWest(), bounds.getSouth());
  const ne = lngLatToWebMercator(bounds.getEast(), bounds.getNorth());
  return {
    minX: Math.min(sw.x, ne.x),
    minY: Math.min(sw.y, ne.y),
    maxX: Math.max(sw.x, ne.x),
    maxY: Math.max(sw.y, ne.y),
  };
}

export const CadastralMap = React.forwardRef<CadastralMapHandle, CadastralMapProps>(
  function CadastralMap(
    {
      basemapMode,
      interactionMode,
      selectedIds,
      followedIds,
      unlockedPriceMap = EMPTY_PRICE_MAP,
      mutationParcels = EMPTY_PARCEL_RECORD,
      portfolioLookup = EMPTY_PARCEL_RECORD,
      overviewPoints = EMPTY_OVERVIEW_POINTS,
      areaOverlays = EMPTY_AREA_OVERLAYS,
      playbackPopPoints = EMPTY_PLAYBACK_POP_POINTS,
      showLegend = false,
      colorMetric: controlledColorMetric,
      onColorMetricChange,
      onToggleParcel,
      onClickOverviewParcel,
      onSelectParcelsBatch,
      onOneClickUnlockMutation,
      onViewportChange,
      onViewportBoundsChange,
      wozScaleReferenceValues,
    },
    ref
  ) {
    const containerRef = React.useRef<HTMLDivElement>(null);
    const mapRef = React.useRef<MapLibreMap | null>(null);
    const appliedBasemapRef = React.useRef<BasemapMode | null>(null);
    const hoveredFeatureIdRef = React.useRef<string | number | null>(null);
    const selectabilityIndexRef =
      React.useRef<ViewportParcelSelectabilityIndex | null>(null);

    const [internalColorMetric, setInternalColorMetric] =
      React.useState<PriceColorMetric>("koopsom");
    const activeColorMetric = controlledColorMetric ?? internalColorMetric;
    const handleChangeColorMetric = React.useCallback(
      (nextMetric: PriceColorMetric) => {
        setInternalColorMetric(nextMetric);
        onColorMetricChange?.(nextMetric);
      },
      [onColorMetricChange]
    );

    const mutationIds = React.useMemo(
      () => Object.keys(mutationParcels),
      [mutationParcels]
    );

    const [viewportLngLatBounds, setViewportLngLatBounds] = React.useState<
      [number, number, number, number] | null
    >(null);

    // Bereken voor elk perceel de actieve waarde (koopsom, €/m² binnen, €/m² perceel, WOZ of energielabel)
    const activeMetricPriceMap = React.useMemo(() => {
      if (activeColorMetric === "koopsom") {
        return unlockedPriceMap;
      }

      const out: Record<string, number> = {};
      const seen = new Set<string>();

      for (const pt of overviewPoints) {
        seen.add(pt.kadastraleAanduiding);
        const val = computeMetricValueEuro(
          {
            koopsomCents: pt.unlockedKoopsomCents,
            wozWaardeEuro: pt.wozWaardeEuro,
            perceelOppervlakteM2: pt.perceelOppervlakteM2,
            woonOppervlakteM2: pt.woonOppervlakteM2,
            energielabel:
              pt.energielabel ??
              portfolioLookup[pt.kadastraleAanduiding]?.energielabel,
          },
          activeColorMetric
        );
        if (val != null && val > 0) {
          out[pt.kadastraleAanduiding] = val;
        }
      }

      for (const [code, entry] of Object.entries(portfolioLookup)) {
        if (seen.has(code)) continue;
        const val = computeMetricValueEuro(
          {
            koopsomCents: entry.unlockedKoopsomCents,
            wozWaardeEuro: entry.wozWaardeEuro,
            perceelOppervlakteM2: entry.perceelOppervlakteM2,
            woonOppervlakteM2: entry.woonOppervlakteM2,
            energielabel: entry.energielabel,
          },
          activeColorMetric
        );
        if (val != null && val > 0) {
          out[code] = val;
        }
      }

      return out;
    }, [activeColorMetric, unlockedPriceMap, overviewPoints, portfolioLookup]);

    // Dynamische kleurschaal berekend uit zichtbare waarden in de huidige kaart-viewport
    // (met vaste meerjarige referentie tijdens WOZ-afspelen en vaste officiële RVO-kleuren voor energielabels)
    const dynamicPriceScale = React.useMemo(() => {
      const visibleValues: number[] = [];
      const allPortfolioValues: number[] = [];

      if (overviewPoints.length > 0) {
        for (const pt of overviewPoints) {
          if (pt.hasUnreadMutation) continue;
          const val = computeMetricValueEuro(
            {
              koopsomCents: pt.unlockedKoopsomCents,
              wozWaardeEuro: pt.wozWaardeEuro,
              perceelOppervlakteM2: pt.perceelOppervlakteM2,
              woonOppervlakteM2: pt.woonOppervlakteM2,
              energielabel:
                pt.energielabel ??
                portfolioLookup[pt.kadastraleAanduiding]?.energielabel,
            },
            activeColorMetric
          );
          if (val == null || val <= 0) continue;

          allPortfolioValues.push(val);

          if (viewportLngLatBounds) {
            const [west, south, east, north] = viewportLngLatBounds;
            const [lng, lat] = pt.centroidLngLat;
            if (lng >= west && lng <= east && lat >= south && lat <= north) {
              visibleValues.push(val);
            }
          }
        }
      } else {
        for (const [code, val] of Object.entries(activeMetricPriceMap)) {
          if (!mutationParcels[code] && val > 0) {
            allPortfolioValues.push(val);
          }
        }
      }

      const liveScale = computeDynamicPriceScale(
        visibleValues,
        allPortfolioValues,
        activeColorMetric
      );

      if (
        activeColorMetric === "woz" &&
        wozScaleReferenceValues &&
        wozScaleReferenceValues.length >= 2
      ) {
        const anchored = computeDynamicPriceScale(
          wozScaleReferenceValues,
          wozScaleReferenceValues,
          "woz"
        );
        return {
          ...anchored,
          medianValue: liveScale.medianValue,
          medianLabel: liveScale.medianLabel,
          averageValue: liveScale.averageValue,
          averageLabel: liveScale.averageLabel,
          sampleCount: liveScale.sampleCount,
        };
      }

      return liveScale;
    }, [
      overviewPoints,
      portfolioLookup,
      viewportLngLatBounds,
      activeMetricPriceMap,
      mutationParcels,
      activeColorMetric,
      wozScaleReferenceValues,
    ]);

    const visualState = React.useMemo<ParcelLayerVisualState>(
      () => ({
        selectedIds,
        followedIds,
        unlockedPriceMap: activeMetricPriceMap,
        mutationIds,
        priceStops: dynamicPriceScale.stops,
      }),
      [
        selectedIds,
        followedIds,
        activeMetricPriceMap,
        mutationIds,
        dynamicPriceScale.stops,
      ]
    );

    // Refs voor stabiele MapLibre callbacks zonder re-init
    const visualStateRef = React.useRef<ParcelLayerVisualState>(visualState);
    const activeColorMetricRef = React.useRef<PriceColorMetric>(activeColorMetric);
    const overviewPointsRef = React.useRef<OverviewParcelPoint[]>(overviewPoints);
    const areaOverlaysRef = React.useRef<MapAreaOverlayItem[]>(areaOverlays);
    const playbackPopPointsRef =
      React.useRef<PlaybackPopPoint[]>(playbackPopPoints);
    const interactionModeRef = React.useRef<InteractionMode>(interactionMode);
    const basemapModeRef = React.useRef<BasemapMode>(basemapMode);
    const mutationParcelsRef = React.useRef(mutationParcels);
    const portfolioLookupRef = React.useRef(portfolioLookup);
    const onToggleParcelRef = React.useRef(onToggleParcel);
    const onClickOverviewParcelRef = React.useRef(onClickOverviewParcel);
    const onSelectParcelsBatchRef = React.useRef(onSelectParcelsBatch);
    const onOneClickUnlockMutationRef = React.useRef(onOneClickUnlockMutation);
    const onViewportChangeRef = React.useRef(onViewportChange);
    const onViewportBoundsChangeRef = React.useRef(onViewportBoundsChange);

    visualStateRef.current = visualState;
    activeColorMetricRef.current = activeColorMetric;
    overviewPointsRef.current = overviewPoints;
    areaOverlaysRef.current = areaOverlays;
    playbackPopPointsRef.current = playbackPopPoints;
    interactionModeRef.current = interactionMode;
    basemapModeRef.current = basemapMode;
    mutationParcelsRef.current = mutationParcels;
    portfolioLookupRef.current = portfolioLookup;
    onToggleParcelRef.current = onToggleParcel;
    onClickOverviewParcelRef.current = onClickOverviewParcel;
    onSelectParcelsBatchRef.current = onSelectParcelsBatch;
    onOneClickUnlockMutationRef.current = onOneClickUnlockMutation;
    onViewportChangeRef.current = onViewportChange;
    onViewportBoundsChangeRef.current = onViewportBoundsChange;

    const [zoom, setZoom] = React.useState<number>(DEFAULT_MAP_VIEW.zoom);
    const [isStyleLoading, setIsStyleLoading] = React.useState<boolean>(true);
    const [mapError, setMapError] = React.useState<string | null>(null);
    const [hoveredInfo, setHoveredInfo] = React.useState<HoveredInfo | null>(null);
    const [hoveredCluster, setHoveredCluster] =
      React.useState<HoveredClusterInfo | null>(null);
    const [marquee, setMarquee] = React.useState<MarqueeRect | null>(null);
    const [isLocating, setIsLocating] = React.useState<boolean>(false);
    const [linkCopied, setLinkCopied] = React.useState<boolean>(false);
    const [utilityNotice, setUtilityNotice] = React.useState<string | null>(null);

    const boxStartRef = React.useRef<{ x: number; y: number } | null>(null);
    const suppressNextClickRef = React.useRef<boolean>(false);
    const noticeTimerRef = React.useRef<number | null>(null);
    const activeSpotlightRef = React.useRef<SpotlightTarget | null>(null);
    const spotlightRafRef = React.useRef<number | null>(null);
    const spotlightTimerRef = React.useRef<number | null>(null);

    const showUtilityNotice = React.useCallback((msg: string) => {
      setUtilityNotice(msg);
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      noticeTimerRef.current = window.setTimeout(() => {
        setUtilityNotice(null);
      }, 2800);
    }, []);

    React.useEffect(() => {
      return () => {
        if (noticeTimerRef.current !== null) {
          window.clearTimeout(noticeTimerRef.current);
        }
        if (spotlightRafRef.current !== null) {
          window.cancelAnimationFrame(spotlightRafRef.current);
        }
        if (spotlightTimerRef.current !== null) {
          window.clearTimeout(spotlightTimerRef.current);
        }
      };
    }, []);

    const handleLocateUser = React.useCallback(() => {
      const map = mapRef.current;
      if (!map) return;
      if (typeof navigator === "undefined" || !navigator.geolocation) {
        showUtilityNotice("Locatiebepaling wordt niet ondersteund door deze browser.");
        return;
      }
      setIsLocating(true);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setIsLocating(false);
          const lng = pos.coords.longitude;
          const lat = pos.coords.latitude;
          if (!isValidNetherlandsLngLat(lng, lat)) {
            showUtilityNotice("Je huidige locatie ligt buiten Nederland.");
            return;
          }
          map.flyTo({
            center: [lng, lat],
            zoom: 17.6,
            speed: 1.5,
            curve: 1.25,
            essential: true,
          });
        },
        () => {
          setIsLocating(false);
          showUtilityNotice("Locatietoegang geweigerd of niet beschikbaar.");
        },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 30_000 }
      );
    }, [showUtilityNotice]);

    const handleFitPortfolio = React.useCallback(() => {
      const map = mapRef.current;
      const points = overviewPointsRef.current;
      if (!map || points.length === 0) return;

      if (points.length === 1) {
        map.flyTo({
          center: points[0].centroidLngLat,
          zoom: 17.8,
          speed: 1.5,
          essential: true,
        });
        return;
      }

      let minLng = Infinity;
      let minLat = Infinity;
      let maxLng = -Infinity;
      let maxLat = -Infinity;
      for (const pt of points) {
        const [lng, lat] = pt.centroidLngLat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }

      if (!Number.isFinite(minLng)) return;

      const isMobile =
        typeof window !== "undefined" && window.innerWidth < 768;
      map.fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        {
          padding: isMobile
            ? { top: 84, bottom: 140, left: 40, right: 56 }
            : { top: 84, bottom: 110, left: 64, right: 84 },
          maxZoom: 17.8,
          duration: 700,
          essential: true,
        }
      );
    }, []);

    const handleShareLink = React.useCallback(async () => {
      const map = mapRef.current;
      if (!map) return;
      const c = map.getCenter();
      const view = { center: [c.lng, c.lat] as [number, number], zoom: map.getZoom() };
      syncUrlWithMapView(view);
      const shareUrl = buildShareableMapUrl(view);

      let copied = false;
      if (navigator.clipboard && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(shareUrl);
          copied = true;
        } catch {
          copied = false;
        }
      }

      if (!copied) {
        try {
          const el = document.createElement("textarea");
          el.value = shareUrl;
          el.setAttribute("readonly", "");
          el.style.position = "fixed";
          el.style.opacity = "0";
          document.body.appendChild(el);
          el.select();
          copied = document.execCommand("copy");
          el.remove();
        } catch {
          copied = false;
        }
      }

      if (copied) {
        setLinkCopied(true);
        showUtilityNotice("Deelbare kaartlink gekopieerd");
        window.setTimeout(() => setLinkCopied(false), 2000);
      } else {
        showUtilityNotice("URL bijgewerkt — kopieer uit adresbalk");
      }
    }, [showUtilityNotice]);

    const clearSpotlightVisuals = React.useCallback((map: MapLibreMap | null) => {
      activeSpotlightRef.current = null;
      if (!map) return;
      try {
        syncSpotlightTarget(map, null);
        if (map.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW)) {
          map.setPaintProperty(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW, "fill-opacity", 0);
        }
        if (map.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE)) {
          map.setPaintProperty(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE, "line-opacity", 0);
        }
        if (map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER)) {
          map.setPaintProperty(SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER, "circle-opacity", 0);
          map.setPaintProperty(
            SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER,
            "circle-stroke-opacity",
            0
          );
        }
        if (map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.RING_INNER)) {
          map.setPaintProperty(SPOTLIGHT_BEACON_LAYER_IDS.RING_INNER, "circle-opacity", 0);
          map.setPaintProperty(
            SPOTLIGHT_BEACON_LAYER_IDS.RING_INNER,
            "circle-stroke-opacity",
            0
          );
        }
        if (map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT)) {
          map.setPaintProperty(SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT, "circle-opacity", 0);
          map.setPaintProperty(
            SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT,
            "circle-stroke-opacity",
            0
          );
        }
        if (map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.LABEL)) {
          map.setPaintProperty(SPOTLIGHT_BEACON_LAYER_IDS.LABEL, "text-opacity", 0);
        }
      } catch {
        // Map mogelijk al opgeruimd tijdens unmount
      }
    }, []);

    const triggerSpotlight = React.useCallback(
      (target: SpotlightTarget & { fly?: boolean; zoom?: number }) => {
        const map = mapRef.current;
        if (!map) return;

        if (spotlightRafRef.current !== null) {
          window.cancelAnimationFrame(spotlightRafRef.current);
          spotlightRafRef.current = null;
        }
        if (spotlightTimerRef.current !== null) {
          window.clearTimeout(spotlightTimerRef.current);
          spotlightTimerRef.current = null;
        }

        const shouldFly = target.fly !== false;
        if (shouldFly) {
          map.flyTo({
            center: target.centroidLngLat,
            zoom: Math.max(target.zoom ?? 18.2, MIN_PARCEL_INTERACTION_ZOOM + 0.4),
            speed: 1.55,
            curve: 1.25,
            essential: true,
          });
        }

        const normalizedTarget: SpotlightTarget = {
          code: target.code,
          centroidLngLat: target.centroidLngLat,
          label: target.label ?? null,
          koopsomCents: target.koopsomCents ?? null,
        };
        activeSpotlightRef.current = normalizedTarget;

        const applyStaticSpotlight = () => {
          if (!map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT)) return;
          syncSpotlightTarget(map, normalizedTarget);
          if (map.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW)) {
            map.setPaintProperty(
              BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW,
              "fill-opacity",
              0.48
            );
          }
          if (map.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE)) {
            map.setPaintProperty(
              BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE,
              "line-width",
              8
            );
            map.setPaintProperty(
              BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE,
              "line-opacity",
              0.88
            );
          }
          if (map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT)) {
            map.setPaintProperty(
              SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT,
              "circle-opacity",
              1
            );
            map.setPaintProperty(
              SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT,
              "circle-stroke-opacity",
              1
            );
          }
          if (map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.LABEL)) {
            map.setPaintProperty(
              SPOTLIGHT_BEACON_LAYER_IDS.LABEL,
              "text-opacity",
              1
            );
          }
        };

        const prefersReducedMotion =
          typeof window !== "undefined" &&
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

        if (prefersReducedMotion) {
          applyStaticSpotlight();
          spotlightTimerRef.current = window.setTimeout(() => {
            clearSpotlightVisuals(mapRef.current);
          }, 1500);
          return;
        }

        const TOTAL_DURATION_MS = 2300;
        const PULSE_DURATION_MS = 1900;
        const startTime = performance.now();
        let initializedOnStyle = false;

        const animateSpotlight = (now: number) => {
          const activeMap = mapRef.current;
          if (!activeMap || activeSpotlightRef.current !== normalizedTarget) {
            return;
          }

          const elapsed = now - startTime;
          if (elapsed >= TOTAL_DURATION_MS) {
            spotlightRafRef.current = null;
            clearSpotlightVisuals(activeMap);
            return;
          }

          if (
            activeMap.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER) ||
            activeMap.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW)
          ) {
            if (!initializedOnStyle) {
              syncSpotlightTarget(activeMap, normalizedTarget);
              initializedOnStyle = true;
            }

            // 1. BRK Polygoon 2-slag lichtgloed (0..1900ms)
            const pulseT = Math.min(1, elapsed / PULSE_DURATION_MS);
            const beat1 =
              pulseT < 0.48
                ? Math.sin((pulseT / 0.48) * Math.PI)
                : 0;
            const beat2 =
              pulseT >= 0.42
                ? Math.sin(((pulseT - 0.42) / 0.58) * Math.PI) * 0.72
                : 0;
            const glowIntensity = Math.max(beat1, beat2);

            if (activeMap.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW)) {
              activeMap.setPaintProperty(
                BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW,
                "fill-opacity",
                glowIntensity * 0.72
              );
            }
            if (activeMap.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE)) {
              activeMap.setPaintProperty(
                BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE,
                "line-width",
                4.5 + glowIntensity * 8.5
              );
              activeMap.setPaintProperty(
                BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE,
                "line-opacity",
                glowIntensity * 0.92
              );
            }

            // 2. Dubbele uitdijende sonar-golven rond het perceelmiddelpunt (zichtbaar op ALLE zoomniveaus)
            const wave1 = (elapsed % 950) / 950;
            const wave1Eased = 1 - (1 - wave1) * (1 - wave1);
            const wave1Envelope = elapsed < PULSE_DURATION_MS ? 1 - pulseT * 0.35 : 0;

            const wave2Elapsed = Math.max(0, elapsed - 340);
            const wave2 = (wave2Elapsed % 950) / 950;
            const wave2Eased = 1 - (1 - wave2) * (1 - wave2);
            const wave2Envelope =
              elapsed >= 340 && elapsed < PULSE_DURATION_MS
                ? 1 - pulseT * 0.35
                : 0;

            if (activeMap.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER)) {
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER,
                "circle-radius",
                10 + wave1Eased * 48
              );
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER,
                "circle-opacity",
                (1 - wave1Eased) * 0.28 * wave1Envelope
              );
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER,
                "circle-stroke-opacity",
                (1 - wave1Eased) * 0.9 * wave1Envelope
              );
            }

            if (activeMap.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.RING_INNER)) {
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.RING_INNER,
                "circle-radius",
                8 + wave2Eased * 36
              );
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.RING_INNER,
                "circle-opacity",
                (1 - wave2Eased) * 0.34 * wave2Envelope
              );
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.RING_INNER,
                "circle-stroke-opacity",
                (1 - wave2Eased) * 0.85 * wave2Envelope
              );
            }

            // 3. Ankerpunt & zwevend adreslabel (blijft scherp t/m 1750ms, fadet vloeiend uit t/m 2300ms)
            const fadeOut =
              elapsed < 1750
                ? Math.min(1, elapsed / 140)
                : Math.max(0, 1 - (elapsed - 1750) / 550);

            if (activeMap.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT)) {
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT,
                "circle-radius",
                6 + glowIntensity * 2.5
              );
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT,
                "circle-opacity",
                fadeOut * 0.95
              );
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT,
                "circle-stroke-opacity",
                fadeOut
              );
            }
            if (activeMap.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.LABEL)) {
              activeMap.setPaintProperty(
                SPOTLIGHT_BEACON_LAYER_IDS.LABEL,
                "text-opacity",
                fadeOut
              );
            }
          }

          spotlightRafRef.current = window.requestAnimationFrame(animateSpotlight);
        };

        spotlightRafRef.current = window.requestAnimationFrame(animateSpotlight);
      },
      [clearSpotlightVisuals]
    );

    React.useImperativeHandle(
      ref,
      () => ({
        flyTo: (center: [number, number], targetZoom = 17.8) => {
          const map = mapRef.current;
          if (!map) return;
          map.flyTo({
            center,
            zoom: Math.max(targetZoom, MIN_PARCEL_INTERACTION_ZOOM + 0.4),
            speed: 1.5,
            curve: 1.3,
            essential: true,
          });
        },
        spotlightParcel: triggerSpotlight,
        fitBounds: (bbox, padding) => {
          const map = mapRef.current;
          if (!map) return;
          const isMobile =
            typeof window !== "undefined" && window.innerWidth < 768;
          const defaultPadding = isMobile
            ? { top: 76, bottom: 280, left: 24, right: 24 }
            : { top: 88, bottom: 88, left: 64, right: 390 };
          map.fitBounds(
            [
              [bbox[0], bbox[1]],
              [bbox[2], bbox[3]],
            ],
            {
              padding: padding ?? defaultPadding,
              maxZoom: 17.8,
              duration: 750,
              essential: true,
            }
          );
        },
        zoomToParcelLevel: () => {
          const map = mapRef.current;
          if (!map) return;
          map.easeTo({
            zoom: 17.4,
            duration: 550,
            essential: true,
          });
        },
      }),
      [triggerSpotlight]
    );

    // Initialiseer MapLibre GL JS (EPSG:3857) eenmalig
    React.useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const abortController = new AbortController();
      let mapInstance: MapLibreMap | null = null;
      let viewportTimer: number | null = null;
      let disposed = false;

      const emitViewportDebounced = (map: MapLibreMap, immediate = false) => {
        if (!onViewportChangeRef.current) return;
        if (viewportTimer !== null) window.clearTimeout(viewportTimer);
        if (immediate) {
          onViewportChangeRef.current(extractViewportBBox3857(map));
          return;
        }
        viewportTimer = window.setTimeout(() => {
          if (!disposed && mapRef.current === map) {
            onViewportChangeRef.current?.(extractViewportBBox3857(map));
          }
        }, 160);
      };

      const initMap = async () => {
        try {
          setIsStyleLoading(true);
          setMapError(null);

          const initialMode = basemapModeRef.current;
          const initialStyle = await loadBasemapStyle(
            initialMode,
            abortController.signal
          );
          if (disposed) return;

          setWorkerUrl("/maplibre-gl-worker.mjs");

          const savedView = loadSavedMapView();
          setZoom(savedView.zoom);

          const map = new MapLibreMap({
            container,
            style: initialStyle,
            center: savedView.center,
            zoom: savedView.zoom,
            minZoom: DEFAULT_MAP_VIEW.minZoom,
            maxZoom: DEFAULT_MAP_VIEW.maxZoom,
            boxZoom: false,
            attributionControl: false,
            pitchWithRotate: false,
          });

          mapInstance = map;
          mapRef.current = map;
          appliedBasemapRef.current = initialMode;
          selectabilityIndexRef.current =
            createViewportParcelSelectabilityIndex(map);

          const persistCurrentView = (syncUrl = false) => {
            const c = map.getCenter();
            const view = { center: [c.lng, c.lat] as [number, number], zoom: map.getZoom() };
            saveMapView(view);
            if (syncUrl) {
              syncUrlWithMapView(view);
            }
          };

          const syncViewportBounds = () => {
            if (disposed || mapRef.current !== map) return;
            const b = map.getBounds();
            const nextBounds: [number, number, number, number] = [
              b.getWest(),
              b.getSouth(),
              b.getEast(),
              b.getNorth(),
            ];
            setViewportLngLatBounds(nextBounds);
            onViewportBoundsChangeRef.current?.(nextBounds);
          };

          map.on("style.load", () => {
            if (disposed || mapRef.current !== map) return;
            selectabilityIndexRef.current?.invalidate();
            ensureBrkCadastralLayers(
              map,
              basemapModeRef.current,
              visualStateRef.current
            );
            ensureOverviewLayers(
              map,
              basemapModeRef.current,
              overviewPointsRef.current,
              visualStateRef.current.priceStops,
              activeColorMetricRef.current
            );
            ensureAreaOverlayLayers(
              map,
              basemapModeRef.current,
              areaOverlaysRef.current
            );
            ensurePlaybackPopLayers(
              map,
              basemapModeRef.current,
              playbackPopPointsRef.current
            );
            ensureSpotlightBeaconLayers(
              map,
              basemapModeRef.current,
              activeSpotlightRef.current
            );
            setIsStyleLoading(false);
            syncViewportBounds();
            emitViewportDebounced(map, true);
          });

          map.on("sourcedata", (ev) => {
            if (ev.sourceId === BRK_SOURCE_ID && ev.isSourceLoaded) {
              selectabilityIndexRef.current?.invalidate();
            }
          });

          map.on("zoom", () => {
            setZoom(map.getZoom());
          });

          map.on("moveend", () => {
            selectabilityIndexRef.current?.invalidate();
            persistCurrentView(true);
            syncViewportBounds();
            emitViewportDebounced(map, false);
          });

          // Multi-zoom Overzicht: Cluster hover & click (zoomt vloeiend in op de data)
          map.on("mousemove", OVERVIEW_LAYER_IDS.CLUSTER_CIRCLE, (e) => {
            if (boxStartRef.current) return;
            const feature = e.features?.[0];
            if (!feature) return;
            map.getCanvas().style.cursor = "pointer";
            const props = feature.properties as Record<string, unknown>;
            setHoveredInfo(null);
            setHoveredCluster({
              pointCount: Number(props.point_count ?? 0),
              unlockedCount: Number(props.unlocked_count ?? 0),
              hasMutation: Number(props.has_mutation ?? 0) > 0,
            });
          });

          map.on("mouseleave", OVERVIEW_LAYER_IDS.CLUSTER_CIRCLE, () => {
            map.getCanvas().style.cursor =
              interactionModeRef.current === "box" ? "crosshair" : "";
            setHoveredCluster(null);
          });

          map.on("click", OVERVIEW_LAYER_IDS.CLUSTER_CIRCLE, (e) => {
            const feature = e.features?.[0];
            if (!feature) return;
            const clusterId = Number(feature.properties?.cluster_id);
            const coords =
              feature.geometry.type === "Point"
                ? (feature.geometry.coordinates as [number, number])
                : ([e.lngLat.lng, e.lngLat.lat] as [number, number]);

            const source = map.getSource(OVERVIEW_SOURCE_ID) as
              | GeoJSONSource
              | undefined;
            if (!source || Number.isNaN(clusterId)) {
              map.flyTo({ center: coords, zoom: 17.4, speed: 1.4, essential: true });
              return;
            }

            void source
              .getClusterExpansionZoom(clusterId)
              .then((expansionZoom) => {
                // Zodra een cluster dicht bij wijkniveau zit, zoom direct door naar kadastraal niveau (z17.4)
                const nextZoom =
                  expansionZoom >= 14.5 ? 17.4 : Math.max(expansionZoom + 0.8, map.getZoom() + 2);
                map.easeTo({
                  center: coords,
                  zoom: nextZoom,
                  duration: 600,
                  essential: true,
                });
              })
              .catch(() => {
                map.easeTo({ center: coords, zoom: 17.4, duration: 600, essential: true });
              });
          });

          // Multi-zoom Overzicht: Losse perceelpunten hover & click (bij zoom < 17)
          map.on("mousemove", OVERVIEW_LAYER_IDS.POINT_CIRCLE, (e) => {
            if (boxStartRef.current) return;
            const feature = e.features?.[0];
            if (!feature) return;
            map.getCanvas().style.cursor = "pointer";
            setHoveredCluster(null);

            const props = feature.properties as Record<string, unknown>;
            const code = String(props.kadastraleAanduiding ?? "");
            if (!code) return;

            const mutationParcel = mutationParcelsRef.current[code];
            const portfolioEntry = portfolioLookupRef.current[code];
            const koopsomCents = Number(props.koopsomCents ?? 0);
            const propWozEuro = Number(props.wozWaardeEuro ?? 0);
            const propPerceelM2 = Number(props.perceelOppervlakteM2 ?? 0);
            const propWoonM2 = Number(props.woonOppervlakteM2 ?? 0);

            setHoveredInfo({
              kadastraleAanduiding: code,
              gemeente: String(props.bagAdres ?? "") || undefined,
              perceelOppervlakteM2:
                portfolioEntry?.perceelOppervlakteM2 ??
                (propPerceelM2 > 0 ? propPerceelM2 : null),
              woonOppervlakteM2:
                portfolioEntry?.woonOppervlakteM2 ??
                (propWoonM2 > 0 ? propWoonM2 : null),
              energielabel:
                portfolioEntry?.energielabel ??
                (String(props.energielabel ?? "") || null),
              energielabelGeldigTot:
                portfolioEntry?.energielabelGeldigTot ?? null,
              bouwjaar: portfolioEntry?.bouwjaar ?? null,
              wozWaardeEuro:
                portfolioEntry?.wozWaardeEuro ??
                (propWozEuro > 0 ? propWozEuro : null),
              wozPeildatum:
                portfolioEntry?.wozPeildatum ??
                (String(props.wozPeildatum ?? "") || null),
              unlockedKoopsomCents:
                portfolioEntry?.unlockedKoopsomCents ??
                (koopsomCents > 0 ? koopsomCents : null),
              unlockedTransactiedatum:
                portfolioEntry?.unlockedTransactiedatum ??
                (String(props.transactiedatum ?? "") || null),
              latestTransactiedatum:
                portfolioEntry?.latestTransactiedatum ??
                (String(props.latestTransactiedatum ?? "") ||
                  String(props.transactiedatum ?? "") ||
                  null),
              mutationParcel,
              isOverviewPoint: true,
            });
          });

          map.on("mouseleave", OVERVIEW_LAYER_IDS.POINT_CIRCLE, () => {
            map.getCanvas().style.cursor =
              interactionModeRef.current === "box" ? "crosshair" : "";
            setHoveredInfo(null);
          });

          map.on("click", OVERVIEW_LAYER_IDS.POINT_CIRCLE, (e) => {
            const feature = e.features?.[0];
            if (!feature) return;
            const code = String(feature.properties?.kadastraleAanduiding ?? "");
            if (code && onClickOverviewParcelRef.current) {
              onClickOverviewParcelRef.current(code);
              return;
            }
            const coords =
              feature.geometry.type === "Point"
                ? (feature.geometry.coordinates as [number, number])
                : ([e.lngLat.lng, e.lngLat.lat] as [number, number]);

            map.flyTo({
              center: coords,
              zoom: 17.8,
              speed: 1.5,
              curve: 1.25,
              essential: true,
            });
          });

          const clearParcelHoverState = () => {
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
          };

          const isParcelInteractive = (
            feature: Parameters<typeof parseBrkParcelFeature>[0],
            parsed: SelectedParcel
          ): boolean => {
            const code = parsed.kadastraleAanduiding;
            // Reeds gevolgde, gekochte, geselecteerde of mutatie-percelen blijven altijd benaderbaar
            if (
              portfolioLookupRef.current[code] ||
              mutationParcelsRef.current[code] ||
              visualStateRef.current.followedIds.includes(code) ||
              visualStateRef.current.selectedIds.includes(code)
            ) {
              return true;
            }
            return (
              selectabilityIndexRef.current?.isParcelSelectable(feature, parsed) ??
              false
            );
          };

          // 60fps GPU Hover via feature-state + mutatie/koopsom readout (bij zoom >= 17)
          // Straten, water, parken en ander onbebouwd openbaar gebied reageren niet op hover.
          map.on("mousemove", BRK_LAYER_IDS.PERCEEL_FILL, (e) => {
            if (boxStartRef.current) return;
            const feature = e.features?.[0];
            if (!feature) return;

            const parsed = parseBrkParcelFeature(feature, [
              e.lngLat.lng,
              e.lngLat.lat,
            ]);
            if (!parsed || !isParcelInteractive(feature, parsed)) {
              clearParcelHoverState();
              return;
            }

            map.getCanvas().style.cursor =
              interactionModeRef.current === "box" ? "crosshair" : "pointer";
            setHoveredCluster(null);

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

            const mutationParcel =
              mutationParcelsRef.current[parsed.kadastraleAanduiding];
            const portfolioEntry =
              portfolioLookupRef.current[parsed.kadastraleAanduiding];
            setHoveredInfo({
              kadastraleAanduiding: parsed.kadastraleAanduiding,
              gemeente: parsed.kadastraleGemeente,
              perceelOppervlakteM2:
                parsed.oppervlakte ??
                portfolioEntry?.perceelOppervlakteM2 ??
                null,
              woonOppervlakteM2: portfolioEntry?.woonOppervlakteM2 ?? null,
              energielabel: portfolioEntry?.energielabel ?? null,
              energielabelGeldigTot:
                portfolioEntry?.energielabelGeldigTot ?? null,
              bouwjaar: portfolioEntry?.bouwjaar ?? null,
              wozWaardeEuro: portfolioEntry?.wozWaardeEuro ?? null,
              wozPeildatum: portfolioEntry?.wozPeildatum ?? null,
              unlockedKoopsomCents: portfolioEntry?.unlockedKoopsomCents ?? null,
              unlockedTransactiedatum:
                portfolioEntry?.unlockedTransactiedatum ?? null,
              latestTransactiedatum:
                portfolioEntry?.latestTransactiedatum ??
                portfolioEntry?.unlockedTransactiedatum ??
                null,
              mutationParcel,
            });
          });

          map.on("mouseleave", BRK_LAYER_IDS.PERCEEL_FILL, () => {
            clearParcelHoverState();
          });

          // Zero-latency Click Selectie & 1-klik aankoop voor knipperende mutaties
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

            const parsed = parseBrkParcelFeature(first, [
              e.lngLat.lng,
              e.lngLat.lat,
            ]);
            if (!parsed) return;

            // Straten, water en openbare percelen zonder bebouwing niet selecteerbaar maken
            if (!isParcelInteractive(first, parsed)) return;

            // Eén klik op een knipperend mutatie-perceel koopt direct de koopsom (1 credit)
            const pendingMutation =
              mutationParcelsRef.current[parsed.kadastraleAanduiding];
            if (pendingMutation && onOneClickUnlockMutationRef.current) {
              onOneClickUnlockMutationRef.current(pendingMutation);
              return;
            }

            onToggleParcelRef.current?.(parsed, durationMs);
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

      const handlePageHide = () => {
        if (mapInstance) {
          const c = mapInstance.getCenter();
          saveMapView({ center: [c.lng, c.lat], zoom: mapInstance.getZoom() });
        }
      };
      window.addEventListener("pagehide", handlePageHide);

      void initMap();

      return () => {
        disposed = true;
        window.removeEventListener("pagehide", handlePageHide);
        if (viewportTimer !== null) window.clearTimeout(viewportTimer);
        abortController.abort();
        selectabilityIndexRef.current = null;
        if (mapInstance) {
          const c = mapInstance.getCenter();
          saveMapView({ center: [c.lng, c.lat], zoom: mapInstance.getZoom() });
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

    // Synchroniseer geselecteerde, gevolgde, ontgrendelde (incl. dynamische kleurschaal) en knipperende percelen op de GPU (0ms)
    React.useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      syncParcelSelectionLayers(map, basemapMode, visualState);
    }, [basemapMode, visualState]);

    // Synchroniseer multi-zoom overzichtspunten & clusters (zoom < 17)
    React.useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      syncOverviewPoints(map, overviewPoints, activeColorMetric);
    }, [overviewPoints, activeColorMetric]);

    // Synchroniseer gebiedsgrenzen (steden, wijken, buurten, PC4, PC6) op de GPU
    React.useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      syncAreaOverlays(map, areaOverlays);
    }, [areaOverlays]);

    // Synchroniseer tijdlijn-afspeel pop-in punten + 60fps GPU ripple-ring animatie
    React.useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      syncPlaybackPopPoints(map, playbackPopPoints);
    }, [playbackPopPoints]);

    React.useEffect(() => {
      if (playbackPopPoints.length === 0) return;

      let frameId = 0;
      const startTime = performance.now();
      let lastPaint = 0;

      const animatePopRipple = (now: number) => {
        if (now - lastPaint >= 40) {
          lastPaint = now;
          const map = mapRef.current;
          if (map && map.isStyleLoaded()) {
            const elapsed = (now - startTime) / 1000;
            const t = (elapsed % 1.15) / 1.15; // 0..1 uitdijende golf
            const eased = 1 - (1 - t) * (1 - t); // ease-out

            if (map.getLayer(PLAYBACK_POP_LAYER_IDS.RING)) {
              map.setPaintProperty(
                PLAYBACK_POP_LAYER_IDS.RING,
                "circle-radius",
                9 + eased * 34
              );
              map.setPaintProperty(
                PLAYBACK_POP_LAYER_IDS.RING,
                "circle-opacity",
                (1 - eased) * 0.55
              );
              map.setPaintProperty(
                PLAYBACK_POP_LAYER_IDS.RING,
                "circle-stroke-opacity",
                (1 - eased) * 0.85
              );
            }
          }
        }
        frameId = window.requestAnimationFrame(animatePopRipple);
      };

      frameId = window.requestAnimationFrame(animatePopRipple);
      return () => window.cancelAnimationFrame(frameId);
    }, [playbackPopPoints]);

    // 60fps GPU Pulse-animatie voor percelen met `has_unread_mutation = true` (zowel z >= 17 als z < 17!)
    React.useEffect(() => {
      if (mutationIds.length === 0) return;

      let frameId = 0;
      const startTime = performance.now();

      const animate = (now: number) => {
        const map = mapRef.current;
        if (map && map.isStyleLoaded()) {
          const elapsed = (now - startTime) / 1000;
          const wave = (Math.sin(elapsed * Math.PI * 1.65) + 1) / 2; // 0..1

          if (map.getLayer(BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE)) {
            map.setPaintProperty(
              BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE,
              "fill-opacity",
              0.16 + wave * 0.42
            );
          }
          if (map.getLayer(BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE_OUTLINE)) {
            map.setPaintProperty(
              BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE_OUTLINE,
              "line-width",
              2.2 + wave * 2.2
            );
            map.setPaintProperty(
              BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE_OUTLINE,
              "line-opacity",
              0.55 + wave * 0.45
            );
          }
          // Pulse ook cluster- & punthalo's op overzichts-zoomniveau (z < 17)
          if (map.getLayer(OVERVIEW_LAYER_IDS.CLUSTER_HALO)) {
            map.setPaintProperty(OVERVIEW_LAYER_IDS.CLUSTER_HALO, "circle-opacity", [
              "case",
              [">", ["get", "has_mutation"], 0],
              0.18 + wave * 0.42,
              0.18,
            ]);
          }
          if (map.getLayer(OVERVIEW_LAYER_IDS.POINT_HALO)) {
            map.setPaintProperty(OVERVIEW_LAYER_IDS.POINT_HALO, "circle-opacity", [
              "case",
              ["==", ["get", "hasMutation"], 1],
              0.2 + wave * 0.48,
              0.16,
            ]);
          }
        }
        frameId = window.requestAnimationFrame(animate);
      };

      frameId = window.requestAnimationFrame(animate);
      return () => window.cancelAnimationFrame(frameId);
    }, [mutationIds.length]);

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
      if (e.button !== 0 || !onSelectParcelsBatchRef.current) return;
      const shouldBoxSelect = interactionMode === "box" || e.shiftKey;
      if (!shouldBoxSelect) return;

      const map = mapRef.current;
      const container = containerRef.current;
      if (!map || !container) return;

      const rect = container.getBoundingClientRect();
      const startX = e.clientX - rect.left;
      const startY = e.clientY - rect.top;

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

      if (interactionModeRef.current !== "box") {
        map.dragPan.enable();
      }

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

      const selectabilityIndex = selectabilityIndexRef.current;
      const uniqueByCode = new Map<string, SelectedParcel>();
      let skippedNonSaleableCount = 0;

      for (const feature of rendered) {
        const parsed = parseBrkParcelFeature(feature);
        if (!parsed || uniqueByCode.has(parsed.kadastraleAanduiding)) continue;

        const isBuilt = selectabilityIndex
          ? selectabilityIndex.isParcelSelectable(feature, parsed)
          : true;
        if (!isBuilt) {
          skippedNonSaleableCount++;
          continue;
        }
        uniqueByCode.set(parsed.kadastraleAanduiding, parsed);
      }

      if (uniqueByCode.size > 0) {
        onSelectParcelsBatchRef.current?.(
          Array.from(uniqueByCode.values()),
          durationMs
        );
      } else if (skippedNonSaleableCount > 0) {
        showUtilityNotice(
          "Geen bebouwde percelen in selectie (straten en openbaar gebied zijn uitgesloten)."
        );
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
          <div className="pointer-events-none absolute top-16 left-1/2 z-20 -translate-x-1/2">
            <div className="flex items-center gap-2 rounded-full border border-slate-200/80 bg-white/95 px-3.5 py-1.5 text-xs font-medium text-slate-600 shadow-sm backdrop-blur-md">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" strokeWidth={1.75} />
              Kaart laden...
            </div>
          </div>
        )}

        {mapError && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-50/90 p-6 backdrop-blur-xs">
            <div className="max-w-md rounded-2xl border border-red-200/80 bg-white p-5 text-center shadow-lg">
              <AlertCircle className="mx-auto mb-2.5 h-6 w-6 text-red-500" strokeWidth={1.75} />
              <p className="text-sm font-semibold text-slate-900">
                Kaart kon niet worden geladen
              </p>
              <p className="mt-1 text-xs text-slate-600">{mapError}</p>
            </div>
          </div>
        )}

        {/* Hover Banner voor knipperend mutatie-perceel (AVG & Kadaster-compliant tekst) */}
        {hoveredInfo?.mutationParcel && (
          <div className="pointer-events-none absolute top-16 left-1/2 z-30 w-[min(92%,460px)] -translate-x-1/2">
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-300/80 bg-white/98 px-3.5 py-2.5 text-xs text-slate-800 shadow-[0_12px_32px_rgba(15,23,42,0.12)] backdrop-blur-md">
              <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" strokeWidth={1.75} />
              <div className="leading-snug">
                <span className="font-mono font-semibold text-slate-900">
                  {hoveredInfo.kadastraleAanduiding}
                </span>
                {" · "}
                Nieuwe verkooptransactie op{" "}
                <strong className="font-semibold text-slate-900">
                  {formatDutchDate(
                    hoveredInfo.mutationParcel.latestTransactiedatum ??
                      hoveredInfo.mutationParcel.actualiteitRechtensituatie
                  )}
                </strong>
                .{" "}
                <span className="text-slate-500">
                  {hoveredInfo.isOverviewPoint
                    ? "Klik om in te zoomen."
                    : "Klik voor koopsom (1 credit)."}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Linksonder: Zoom-pill (bij z < 17) + Compacte Legenda + Hover Readout */}
        <div className="pointer-events-none absolute bottom-12 left-3 z-20 flex max-w-[calc(100%-4.5rem)] flex-col items-start gap-2 sm:bottom-3 sm:max-w-[calc(100%-15rem)]">
          {!isStyleLoading && !mapError && isBelowParcelZoom && (
            <button
              type="button"
              onClick={() => mapRef.current?.easeTo({ zoom: 17.4, duration: 550 })}
              className="pointer-events-auto flex items-center gap-2 rounded-xl border border-slate-200/80 bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-700 shadow-[0_4px_16px_rgba(15,23,42,0.08)] backdrop-blur-md transition-colors hover:border-slate-300 hover:text-slate-950 cursor-pointer"
            >
              <ZoomIn className="h-3.5 w-3.5 shrink-0 text-slate-500" strokeWidth={1.75} />
              <span>
                {overviewPoints.length > 0
                  ? `${overviewPoints.length} ${
                      overviewPoints.length === 1 ? "perceel" : "percelen"
                    } in overzicht · Zoom in`
                  : "Zoom in voor perceelgrenzen"}
              </span>
            </button>
          )}

          {hoveredCluster ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-white/95 px-3 py-1.5 text-xs shadow-[0_4px_16px_rgba(15,23,42,0.08)] backdrop-blur-md">
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  hoveredCluster.hasMutation
                    ? "bg-amber-500"
                    : hoveredCluster.unlockedCount > 0
                      ? "bg-emerald-600"
                      : "bg-blue-600"
                )}
              />
              <span className="font-medium text-slate-900">
                {hoveredCluster.pointCount} percelen
              </span>
              {hoveredCluster.unlockedCount > 0 && (
                <span className="text-emerald-700">
                  {hoveredCluster.unlockedCount} ontgrendeld
                </span>
              )}
              {hoveredCluster.hasMutation && (
                <span className="font-medium text-amber-700">
                  · Nieuwe mutatie
                </span>
              )}
            </div>
          ) : hoveredInfo ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-white/95 px-3 py-1.5 text-xs shadow-[0_4px_16px_rgba(15,23,42,0.08)] backdrop-blur-md">
              {(() => {
                const isHoveredSelected = selectedIds.includes(
                  hoveredInfo.kadastraleAanduiding
                );
                const isHoveredFollowed = followedIds.includes(
                  hoveredInfo.kadastraleAanduiding
                );
                return (
                  <>
                    <span
                      className={cn(
                        "h-2 w-2 rounded-full",
                        hoveredInfo.mutationParcel
                          ? "bg-amber-500"
                          : hoveredInfo.unlockedKoopsomCents != null
                            ? "bg-emerald-600"
                            : isHoveredSelected && !isHoveredFollowed
                              ? "bg-violet-600 ring-2 ring-violet-200"
                              : isHoveredFollowed
                                ? "bg-blue-600"
                                : "bg-violet-400"
                      )}
                    />
                    <span className="font-mono text-[11px] font-medium text-slate-900">
                      {hoveredInfo.kadastraleAanduiding}
                    </span>
                    {isHoveredSelected && (
                      <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700">
                        Aangeklikt
                      </span>
                    )}
                    {isHoveredFollowed && (
                      <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                        Gevolgd
                      </span>
                    )}
                  </>
                );
              })()}
              <EnergyLabelBadge
                label={hoveredInfo.energielabel}
                validUntil={hoveredInfo.energielabelGeldigTot}
              />
              {hoveredInfo.gemeente && (
                <span className="text-slate-500">{hoveredInfo.gemeente}</span>
              )}
              {hoveredInfo.bouwjaar ? (
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {hoveredInfo.bouwjaar}
                </span>
              ) : null}
              {hoveredInfo.perceelOppervlakteM2 ? (
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  Perceel {formatAreaM2(hoveredInfo.perceelOppervlakteM2)}
                </span>
              ) : null}
              {hoveredInfo.woonOppervlakteM2 ? (
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  Binnen {formatAreaM2(hoveredInfo.woonOppervlakteM2)}
                </span>
              ) : null}
              {hoveredInfo.wozWaardeEuro != null && hoveredInfo.wozWaardeEuro > 0 ? (
                <span
                  className={cn(
                    "font-mono text-[11px] tabular-nums",
                    activeColorMetric === "woz"
                      ? "font-semibold text-emerald-700"
                      : "font-medium text-blue-700/90"
                  )}
                >
                  WOZ {formatEuro(hoveredInfo.wozWaardeEuro)}
                  {hoveredInfo.wozPeildatum
                    ? ` (${hoveredInfo.wozPeildatum.slice(0, 4)})`
                    : ""}
                </span>
              ) : null}
              {hoveredInfo.unlockedKoopsomCents != null ? (
                <span className="font-mono text-[11px] font-semibold text-emerald-700 tabular-nums">
                  {formatEuroFromCents(hoveredInfo.unlockedKoopsomCents)}
                  {(() => {
                    const m2Area =
                      activeColorMetric === "per_m2_perceel"
                        ? hoveredInfo.perceelOppervlakteM2
                        : hoveredInfo.woonOppervlakteM2 ??
                          hoveredInfo.perceelOppervlakteM2;
                    const perM2 = computeEuroPerM2(
                      hoveredInfo.unlockedKoopsomCents,
                      m2Area
                    );
                    if (perM2 == null) return "";
                    const unitTag =
                      activeColorMetric === "per_m2_perceel" ||
                      (!hoveredInfo.woonOppervlakteM2 &&
                        hoveredInfo.perceelOppervlakteM2)
                        ? " perc."
                        : " bin.";
                    return ` (${formatEuroPerM2(perM2)}${unitTag})`;
                  })()}
                  {hoveredInfo.unlockedTransactiedatum
                    ? ` · ${formatDutchDate(hoveredInfo.unlockedTransactiedatum)}`
                    : ""}
                </span>
              ) : hoveredInfo.latestTransactiedatum ? (
                <span className="font-mono text-[11px] font-medium text-slate-700 tabular-nums">
                  Laatste transactie {formatDutchDate(hoveredInfo.latestTransactiedatum)}
                </span>
              ) : null}
            </div>
          ) : null}

          {showLegend && (
            <div
              id="map-price-legend"
              title={
                activeColorMetric === "energielabel"
                  ? dynamicPriceScale.scope === "viewport"
                    ? `Officiële RVO-labelkleuren (G t/m A++++) · ${dynamicPriceScale.sampleCount} ${
                        dynamicPriceScale.sampleCount === 1
                          ? "gelabeld perceel"
                          : "gelabelde percelen"
                      } in beeld${
                        dynamicPriceScale.medianLabel
                          ? ` · Mediaan: ${dynamicPriceScale.medianLabel}`
                          : ""
                      }`
                    : "Officiële RVO-energielabelkleuren (G rood t/m A++++ donkergroen)"
                  : dynamicPriceScale.scope === "viewport"
                    ? `Dynamische kleurschaal (${PRICE_COLOR_METRIC_META[activeColorMetric].description}) o.b.v. ${dynamicPriceScale.sampleCount} ${
                        dynamicPriceScale.sampleCount === 1
                          ? "zichtbaar perceel"
                          : "zichtbare percelen"
                      } in beeld${
                        dynamicPriceScale.averageLabel
                          ? ` · Gemiddelde: ${dynamicPriceScale.averageLabel}`
                          : ""
                      }`
                    : `Kleurschaal: ${PRICE_COLOR_METRIC_META[activeColorMetric].description}`
              }
              className="pointer-events-auto inline-flex flex-col items-start gap-1.5 rounded-xl border border-slate-200/80 bg-white/95 px-2.5 py-1.5 text-[11px] text-slate-600 shadow-[0_2px_12px_rgba(15,23,42,0.06)] backdrop-blur-md"
            >
              {/* Rij 1: 5-weg kleurschaal-kiezer (Koopsom / €/m² binnen / €/m² perceel / WOZ / Label) + live mediaan */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <div
                  role="radiogroup"
                  aria-label="Kleur bepalen op"
                  className="flex items-center rounded-lg bg-slate-100/90 p-0.5"
                >
                  {COLOR_METRIC_ORDER.map((metric) => {
                    const active = activeColorMetric === metric;
                    return (
                      <button
                        key={metric}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        data-color-metric={metric}
                        onClick={() => handleChangeColorMetric(metric)}
                        title={PRICE_COLOR_METRIC_META[metric].description}
                        className={cn(
                          "rounded-md px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap transition-all cursor-pointer",
                          active
                            ? "bg-slate-900 text-white shadow-xs"
                            : "text-slate-600 hover:text-slate-950"
                        )}
                      >
                        {PRICE_COLOR_METRIC_META[metric].shortLabel}
                      </button>
                    );
                  })}
                </div>

                {dynamicPriceScale.scope === "viewport" &&
                  dynamicPriceScale.medianLabel && (
                    <span
                      id="map-viewport-median"
                      className="inline-flex items-center gap-1 text-[10.5px] text-slate-500 tabular-nums"
                    >
                      <span>Mediaan</span>
                      <strong className="font-mono font-semibold text-slate-900">
                        {dynamicPriceScale.medianLabel}
                      </strong>
                      <span className="text-slate-400">
                        ({dynamicPriceScale.sampleCount})
                      </span>
                    </span>
                  )}
              </div>

              {/* Rij 2: Status + kleurschaal-gradient (dynamisch of officiële RVO-labelkleuren) */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-violet-600 ring-2 ring-violet-200" />
                  Aangeklikt
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-blue-600" />
                  Gevolgd
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  Mutatie
                </span>
                <span className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      "font-mono text-[10px] tabular-nums",
                      activeColorMetric === "energielabel"
                        ? "font-semibold text-red-600"
                        : "text-slate-500"
                    )}
                  >
                    {dynamicPriceScale.minLabel}
                  </span>
                  <span
                    className={cn(
                      "h-2 rounded-full ring-1 ring-slate-900/10",
                      activeColorMetric === "energielabel"
                        ? "w-16 sm:w-20"
                        : "w-14 sm:w-16"
                    )}
                    style={{
                      background:
                        activeColorMetric === "energielabel"
                          ? ENERGY_LABEL_LEGEND_GRADIENT
                          : PRICE_LEGEND_GRADIENT,
                    }}
                  />
                  <span className="font-mono text-[10px] font-semibold text-emerald-900 tabular-nums">
                    {dynamicPriceScale.maxLabel}
                  </span>
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Korte statusmelding bij GPS / Deel-link */}
        {utilityNotice && (
          <div
            role="status"
            className="pointer-events-none absolute right-14 bottom-12 z-30 rounded-lg border border-slate-200/80 bg-slate-900/92 px-2.5 py-1.5 text-[11px] font-medium text-white shadow-md backdrop-blur-md"
          >
            {utilityNotice}
          </div>
        )}

        {/* Rechtsonder: GPS + Portefeuille-overzicht + Deel link + Zoom-knoppen */}
        <div className="pointer-events-auto absolute right-3 bottom-11 z-20 flex flex-col gap-1.5">
          <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200/80 bg-white/95 shadow-[0_4px_16px_rgba(15,23,42,0.08)] backdrop-blur-md">
            <button
              type="button"
              id="map-btn-locate"
              onClick={handleLocateUser}
              disabled={isLocating}
              aria-label="Naar mijn huidige locatie"
              title="Naar mijn huidige locatie (GPS)"
              className="flex h-8 w-8 items-center justify-center text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-950 disabled:opacity-60 cursor-pointer"
            >
              {isLocating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
              ) : (
                <LocateFixed className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
            </button>

            {overviewPoints.length > 0 && (
              <>
                <div className="h-px bg-slate-100" />
                <button
                  type="button"
                  id="map-btn-fit-portfolio"
                  onClick={handleFitPortfolio}
                  aria-label="Toon al mijn gevolgde percelen in beeld"
                  title="Toon heel mijn portefeuille in beeld"
                  className="flex h-8 w-8 items-center justify-center text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-950 cursor-pointer"
                >
                  <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              </>
            )}

            <div className="h-px bg-slate-100" />
            <button
              type="button"
              id="map-btn-share"
              onClick={() => void handleShareLink()}
              aria-label="Kopieer deelbare kaartlink"
              title="Kopieer deelbare kaartlink"
              className={cn(
                "flex h-8 w-8 items-center justify-center transition-colors cursor-pointer",
                linkCopied
                  ? "bg-emerald-50 text-emerald-700"
                  : "text-slate-600 hover:bg-slate-50 hover:text-slate-950"
              )}
            >
              {linkCopied ? (
                <Check className="h-3.5 w-3.5" strokeWidth={2} />
              ) : (
                <Share2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
            </button>
          </div>

          <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200/80 bg-white/95 shadow-[0_4px_16px_rgba(15,23,42,0.08)] backdrop-blur-md">
            <button
              type="button"
              onClick={() => mapRef.current?.zoomIn({ duration: 220 })}
              aria-label="Inzoomen"
              title="Inzoomen"
              className="flex h-8 w-8 items-center justify-center text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-950 cursor-pointer"
            >
              <Plus className="h-4 w-4" strokeWidth={1.75} />
            </button>
            <div className="h-px bg-slate-100" />
            <button
              type="button"
              onClick={() => mapRef.current?.zoomOut({ duration: 220 })}
              aria-label="Uitzoomen"
              title="Uitzoomen"
              className="flex h-8 w-8 items-center justify-center text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-950 cursor-pointer"
            >
              <Minus className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>

        {/* VERPLICHTE BRONVERMELDING (Kadaster Algemene Leveringsvoorwaarden CC-BY) */}
        <div
          id="kadaster-attribution"
          className="pointer-events-auto absolute right-3 bottom-3 z-20 rounded-lg border border-slate-200/70 bg-white/90 px-2.5 py-1 text-[10px] font-medium text-slate-500 backdrop-blur-sm"
        >
          Kaartgegevens: © Kadaster (CC-BY) | BAG
        </div>
      </div>
    );
  }
);
