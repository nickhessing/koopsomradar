import type {
  ExpressionSpecification,
  GeoJSONSource,
  Map as MapLibreMap,
  MapGeoJSONFeature,
  StyleSpecification,
} from "maplibre-gl";
import { lngLatToWebMercator } from "@/lib/utils";
import {
  extractPreparedPolygons,
  isParcelBuiltWithPand,
  type PreparedPolygon,
} from "./parcel-selectability";
import type { SelectedParcel } from "./types";
import {
  ENERGY_LABEL_COLOR_STOPS,
  ENERGY_LABEL_COLORS,
  ENERGY_LABEL_LEGEND_GRADIENT,
  ENERGY_LABEL_ORDER,
  energyLabelToScore,
  scoreToEnergyLabel,
} from "./energy-label-scale";

export type BasemapMode = "brt" | "luchtfoto";
export type InteractionMode = "click" | "box";

/**
 * PDOK OGC API Vector Tiles & WMTS Endpoints — uniform EPSG:3857 (Web Mercator)
 * Let op: OGC API Tiles gebruiken {z}/{y}/{x}?f=mvt; WMTS gebruikt {z}/{x}/{y}.jpeg
 */
export const PDOK_ENDPOINTS = {
  BRT_STANDARD_STYLE:
    "https://api.pdok.nl/kadaster/brt-achtergrondkaart/ogc/v1/styles/standaard__webmercatorquad?f=mapbox",
  BRT_LUCHTFOTO_LABELS_STYLE:
    "https://api.pdok.nl/kadaster/brt-achtergrondkaart/ogc/v1/styles/luchtfoto_labels__webmercatorquad?f=mapbox",
  LUCHTFOTO_WMTS_TILES:
    "https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/{z}/{x}/{y}.jpeg",
  BRK_VECTOR_TILES:
    "https://api.pdok.nl/kadaster/brk-kadastrale-kaart/ogc/v1/tiles/WebMercatorQuad/{z}/{y}/{x}?f=mvt",
  BRK_GLYPHS:
    "https://api.pdok.nl/kadaster/brt-achtergrondkaart/ogc/v1/resources/fonts/{fontstack}/{range}.pbf",
} as const;

export const BRK_SOURCE_ID = "pdok-brk";
export const LUCHTFOTO_SOURCE_ID = "pdok-luchtfoto";
export const OVERVIEW_SOURCE_ID = "koopsom-overview-points";

export const BRK_LAYER_IDS = {
  PERCEEL_FILL: "brk-perceel-fill",
  PERCEEL_MUTATION_PULSE: "brk-perceel-mutation-pulse",
  PERCEEL_SPOTLIGHT_GLOW: "brk-perceel-spotlight-glow",
  PAND_FILL: "brk-pand-fill",
  PAND_LINE: "brk-pand-line",
  GRENS_VOORLOPIG: "brk-grens-voorlopig",
  GRENS_DEFINITIEF: "brk-grens-definitief",
  PERCEEL_SELECTED_OUTLINE: "brk-perceel-selected-outline",
  PERCEEL_ACTIVE_SELECTION_HALO: "brk-perceel-active-selection-halo",
  PERCEEL_ACTIVE_SELECTION_OUTLINE: "brk-perceel-active-selection-outline",
  PERCEEL_SPOTLIGHT_STROKE: "brk-perceel-spotlight-stroke",
  PERCEEL_MUTATION_PULSE_OUTLINE: "brk-perceel-mutation-pulse-outline",
  PERCEEL_LABEL: "brk-perceel-label",
} as const;

export const SPOTLIGHT_BEACON_SOURCE_ID = "koopsom-spotlight-beacon";

export const SPOTLIGHT_BEACON_LAYER_IDS = {
  RING_OUTER: "koopsom-spotlight-ring-outer",
  RING_INNER: "koopsom-spotlight-ring-inner",
  CORE_DOT: "koopsom-spotlight-core-dot",
  LABEL: "koopsom-spotlight-label",
} as const;

export const OVERVIEW_LAYER_IDS = {
  CLUSTER_HALO: "overview-cluster-halo",
  CLUSTER_CIRCLE: "overview-cluster-circle",
  CLUSTER_COUNT: "overview-cluster-count",
  POINT_HALO: "overview-point-halo",
  POINT_CIRCLE: "overview-point-circle",
  POINT_PRICE_LABEL: "overview-point-price-label",
} as const;

/**
 * Standaard startpositie: Amsterdam Centrum (Dam / Grachtengordel) op kadastraal
 * zoomniveau zodat kadastrale percelen direct zichtbaar en klikbaar zijn.
 */
export const DEFAULT_MAP_VIEW = {
  center: [4.8937, 52.3733] as [number, number],
  zoom: 17.4,
  minZoom: 6.5,
  maxZoom: 21,
};

/**
 * Minimale kaart-zoom waarop BRK zoom-17 vector tiles worden geladen.
 */
export const MIN_PARCEL_INTERACTION_ZOOM = 17;

export const QUICK_JUMP_CITIES = [
  { label: "Amsterdam", center: [4.8937, 52.3733] as [number, number], zoom: 17.4 },
  { label: "Utrecht", center: [5.1214, 52.0907] as [number, number], zoom: 17.4 },
  { label: "Rotterdam", center: [4.4777, 51.9244] as [number, number], zoom: 17.4 },
  { label: "Den Haag", center: [4.3113, 52.0786] as [number, number], zoom: 17.4 },
] as const;

/**
 * 5-traps cartografische groen-emeraldschaal met hoog contrast zodat ook
 * kleine prijsverschillen (bijv. huizen tussen € 400k en € 500k) direct
 * duidelijk zichtbaar zijn op de kaart.
 */
export const PRICE_RAMP_COLORS = [
  "#d9f99d", // 0%   — licht limoen-mint (laagste in beeld)
  "#86efac", // 25%  — fris lichtgroen
  "#22c55e", // 50%  — helder emerald
  "#15803d", // 75%  — diep bosgroen
  "#064e3b", // 100% — donker emerald-den (hoogste in beeld)
] as const;

export const PRICE_LEGEND_GRADIENT =
  "linear-gradient(90deg, #d9f99d 0%, #86efac 25%, #22c55e 50%, #15803d 75%, #064e3b 100%)";

export {
  ENERGY_LABEL_COLOR_STOPS,
  ENERGY_LABEL_COLORS,
  ENERGY_LABEL_LEGEND_GRADIENT,
  ENERGY_LABEL_ORDER,
  energyLabelToScore,
  scoreToEnergyLabel,
};

export type PriceColorMetric =
  | "koopsom"
  | "per_m2_woon"
  | "per_m2_perceel"
  | "woz"
  | "energielabel";

export const PRICE_COLOR_METRIC_META: Record<
  PriceColorMetric,
  { label: string; shortLabel: string; description: string }
> = {
  koopsom: {
    label: "Koopsom",
    shortLabel: "Koopsom",
    description: "Totale koopsom",
  },
  per_m2_woon: {
    label: "Per m² binnen",
    shortLabel: "€/m² binnen",
    description: "Koopsom per m² binnenruimte (BAG)",
  },
  per_m2_perceel: {
    label: "Per m² perceel",
    shortLabel: "€/m² perceel",
    description: "Koopsom per m² perceeloppervlakte (BRK)",
  },
  woz: {
    label: "WOZ-waarde",
    shortLabel: "WOZ",
    description: "Officiële gemeentelijke WOZ-waarde",
  },
  energielabel: {
    label: "Energielabel",
    shortLabel: "Label",
    description: "Officieel RVO-energielabel (G t/m A++++)",
  },
};

export interface PriceColorStop {
  euro: number;
  color: string;
}

export interface DynamicPriceScale {
  metric: PriceColorMetric;
  stops: PriceColorStop[];
  minEuro: number;
  maxEuro: number;
  minLabel: string;
  midLabel: string;
  maxLabel: string;
  medianValue: number | null;
  medianLabel: string | null;
  averageValue: number | null;
  averageLabel: string | null;
  sampleCount: number;
  scope: "viewport" | "portfolio" | "default";
}

export function formatCompactEuro(euros: number): string {
  if (euros >= 1_000_000) {
    const m = (euros / 1_000_000)
      .toFixed(2)
      .replace(".", ",")
      .replace(/,00$/, "")
      .replace(/(,\d)0$/, "$1");
    return `€ ${m}M`;
  }
  if (euros >= 1_000) {
    return `€ ${Math.round(euros / 1_000)}k`;
  }
  return `€ ${Math.round(euros)}`;
}

export function formatCompactMetricValue(
  value: number,
  metric: PriceColorMetric
): string {
  if (metric === "energielabel") {
    return scoreToEnergyLabel(value);
  }
  if (metric === "koopsom" || metric === "woz") {
    return formatCompactEuro(value);
  }
  return `€ ${Math.round(value).toLocaleString("nl-NL")}/m²`;
}

export function computeMetricValueEuro(
  params: {
    koopsomCents?: number | null;
    wozWaardeEuro?: number | null;
    perceelOppervlakteM2?: number | null;
    woonOppervlakteM2?: number | null;
    energielabel?: string | null;
  },
  metric: PriceColorMetric
): number | null {
  if (metric === "energielabel") {
    return energyLabelToScore(params.energielabel);
  }

  if (metric === "woz") {
    const woz = params.wozWaardeEuro;
    if (woz == null || !Number.isFinite(woz) || woz <= 0) return null;
    return Math.round(woz);
  }

  if (params.koopsomCents == null || params.koopsomCents <= 0) return null;
  const euros = params.koopsomCents / 100;
  if (!Number.isFinite(euros) || euros <= 0) return null;

  if (metric === "koopsom") {
    return euros;
  }
  if (metric === "per_m2_woon") {
    const area = params.woonOppervlakteM2;
    if (area == null || !Number.isFinite(area) || area <= 0) return null;
    return Math.round(euros / area);
  }
  const area = params.perceelOppervlakteM2;
  if (area == null || !Number.isFinite(area) || area <= 0) return null;
  return Math.round(euros / area);
}

function buildFiveStops(minVal: number, maxVal: number): PriceColorStop[] {
  const safeMin = Math.max(1, Math.round(minVal));
  const safeMax = Math.max(safeMin + 4, Math.round(maxVal));
  const span = safeMax - safeMin;
  return [
    { euro: safeMin, color: PRICE_RAMP_COLORS[0] },
    { euro: Math.round(safeMin + span * 0.25), color: PRICE_RAMP_COLORS[1] },
    { euro: Math.round(safeMin + span * 0.5), color: PRICE_RAMP_COLORS[2] },
    { euro: Math.round(safeMin + span * 0.75), color: PRICE_RAMP_COLORS[3] },
    { euro: safeMax, color: PRICE_RAMP_COLORS[4] },
  ];
}

function buildDefaultScale(metric: PriceColorMetric): DynamicPriceScale {
  if (metric === "energielabel") {
    return {
      metric,
      stops: ENERGY_LABEL_COLOR_STOPS,
      minEuro: 1,
      maxEuro: ENERGY_LABEL_ORDER.length,
      minLabel: "G",
      midLabel: "C",
      maxLabel: "A++++",
      medianValue: null,
      medianLabel: null,
      averageValue: null,
      averageLabel: null,
      sampleCount: 0,
      scope: "default",
    };
  }

  const [minEuro, maxEuro] =
    metric === "per_m2_woon"
      ? [2_500, 7_500]
      : metric === "per_m2_perceel"
        ? [500, 3_500]
        : metric === "woz"
          ? [200_000, 1_100_000]
          : [150_000, 1_250_000];
  const midEuro = Math.round((minEuro + maxEuro) / 2);
  return {
    metric,
    stops: buildFiveStops(minEuro, maxEuro),
    minEuro,
    maxEuro,
    minLabel: formatCompactMetricValue(minEuro, metric),
    midLabel: formatCompactMetricValue(midEuro, metric),
    maxLabel: formatCompactMetricValue(maxEuro, metric),
    medianValue: null,
    medianLabel: null,
    averageValue: null,
    averageLabel: null,
    sampleCount: 0,
    scope: "default",
  };
}

export const DEFAULT_PRICE_SCALE: DynamicPriceScale = buildDefaultScale("koopsom");

function computeMedianAndAverage(
  sorted: number[],
  metric: PriceColorMetric
): {
  medianValue: number;
  medianLabel: string;
  averageValue: number;
  averageLabel: string;
} {
  const mid = Math.floor(sorted.length / 2);
  const medianValue =
    sorted.length % 2 === 1
      ? sorted[mid]
      : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const averageValue = Math.round(sum / sorted.length);
  return {
    medianValue,
    medianLabel: formatCompactMetricValue(medianValue, metric),
    averageValue,
    averageLabel: formatCompactMetricValue(averageValue, metric),
  };
}

/**
 * Berekent een dynamische, uitschieter-bestendige kleurschaal op basis van de
 * koopsommen, €/m² binnenruimte, €/m² perceel, WOZ-waarden of officiële energielabels
 * die zichtbaar zijn binnen de huidige kaart-viewport.
 *
 * Voor energielabels wordt altijd de vaste officiële RVO-kleurschaal (G rood t/m A++++ diepgroen)
 * aangehouden zodat een A-label altijd groen en een G-label altijd rood blijft.
 */
export function computeDynamicPriceScale(
  viewportValues: number[],
  fallbackPortfolioValues: number[] = [],
  metric: PriceColorMetric = "koopsom"
): DynamicPriceScale {
  const cleanViewport = viewportValues
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);

  const cleanFallback = fallbackPortfolioValues
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);

  const active = cleanViewport.length > 0 ? cleanViewport : cleanFallback;
  const scope: DynamicPriceScale["scope"] =
    cleanViewport.length > 0
      ? "viewport"
      : cleanFallback.length > 0
        ? "portfolio"
        : "default";

  if (metric === "energielabel") {
    const base = buildDefaultScale("energielabel");
    if (active.length === 0) return base;
    const summary = computeMedianAndAverage(active, "energielabel");
    return {
      ...base,
      ...summary,
      sampleCount: active.length,
      scope,
    };
  }

  if (active.length === 0) {
    return buildDefaultScale(metric);
  }

  const summary = computeMedianAndAverage(active, metric);

  let rawMin: number;
  let rawMax: number;

  if (active.length >= 6) {
    // 5e–95e percentiel voorkomt dat één extreme uitschieter normale woningen platdrukt
    const lowIdx = Math.floor((active.length - 1) * 0.05);
    const highIdx = Math.ceil((active.length - 1) * 0.95);
    rawMin = active[lowIdx];
    rawMax = active[highIdx];
  } else {
    rawMin = active[0];
    rawMax = active[active.length - 1];
  }

  if (metric === "koopsom" || metric === "woz") {
    // Enkele woning of vrijwel identieke prijzen -> symmetrische band (±15%, min € 25k)
    if (rawMax - rawMin < 10_000) {
      const center = (rawMin + rawMax) / 2;
      const delta = Math.max(25_000, Math.round((center * 0.15) / 5_000) * 5_000);
      rawMin = Math.max(25_000, center - delta);
      rawMax = center + delta;
    }

    const rawSpan = rawMax - rawMin;
    const step =
      rawSpan <= 150_000
        ? 5_000
        : rawSpan <= 600_000
          ? 10_000
          : 25_000;

    const minEuro = Math.max(step, Math.floor(rawMin / step) * step);
    const maxEuro = Math.max(minEuro + step * 4, Math.ceil(rawMax / step) * step);
    const midEuro = Math.round((minEuro + maxEuro) / 2);

    return {
      metric,
      stops: buildFiveStops(minEuro, maxEuro),
      minEuro,
      maxEuro,
      minLabel: formatCompactMetricValue(minEuro, metric),
      midLabel: formatCompactMetricValue(midEuro, metric),
      maxLabel: formatCompactMetricValue(maxEuro, metric),
      ...summary,
      sampleCount: active.length,
      scope,
    };
  }

  // Per-m² schaal (binnenruimte of perceel)
  if (rawMax - rawMin < 10) {
    const center = (rawMin + rawMax) / 2;
    const delta = Math.max(
      center < 100 ? 10 : 50,
      Math.round(center * 0.15)
    );
    rawMin = Math.max(5, center - delta);
    rawMax = center + delta;
  }

  const rawSpan = rawMax - rawMin;
  const step =
    rawSpan <= 60
      ? 5
      : rawSpan <= 250
        ? 10
        : rawSpan <= 1_000
          ? 25
          : rawSpan <= 3_000
            ? 100
            : 250;

  const minVal = Math.max(step, Math.floor(rawMin / step) * step);
  const maxVal = Math.max(minVal + step * 4, Math.ceil(rawMax / step) * step);
  const midVal = Math.round((minVal + maxVal) / 2);

  return {
    metric,
    stops: buildFiveStops(minVal, maxVal),
    minEuro: minVal,
    maxEuro: maxVal,
    minLabel: formatCompactMetricValue(minVal, metric),
    midLabel: formatCompactMetricValue(midVal, metric),
    maxLabel: formatCompactMetricValue(maxVal, metric),
    ...summary,
    sampleCount: active.length,
    scope,
  };
}

export interface OverviewParcelPoint {
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  centroidLngLat: [number, number];
  /** Ontgrendelde koopsom in eurocenten, of null */
  unlockedKoopsomCents?: number | null;
  unlockedTransactiedatum?: string | null;
  /** Laatste geregistreerde transactiedatum (ISO YYYY-MM-DD) via Altum ping */
  latestTransactiedatum?: string | null;
  /** Officiële gemeentelijke WOZ-waarde in hele euro's */
  wozWaardeEuro?: number | null;
  /** WOZ-waardepeildatum (ISO YYYY-MM-DD) */
  wozPeildatum?: string | null;
  /** Kadastrale perceeloppervlakte in m² (BRK) */
  perceelOppervlakteM2?: number | null;
  /** Binnenruimte / woonoppervlakte in m² (BAG verblijfsobject) */
  woonOppervlakteM2?: number | null;
  /** Officieel RVO EP-Online energielabel (bijv. "A++", "C", "G") */
  energielabel?: string | null;
  hasUnreadMutation?: boolean;
  isFollowed?: boolean;
  isSelected?: boolean;
}

export interface ParcelLayerVisualState {
  selectedIds: string[];
  followedIds: string[];
  /** Map van kadastraleAanduiding -> actieve kleurschaal-waarde (EUR of EUR/m²) */
  unlockedPriceMap?: Record<string, number>;
  /** Kadastrale aanduidingen met `has_unread_mutation = true` */
  mutationIds?: string[];
  /** Dynamische 5-staps prijsschaal o.b.v. zichtbare kaart-viewport */
  priceStops?: PriceColorStop[];
}

/**
 * MapLibre expressie die uit de live PDOK BRK MVT-eigenschappen de canonieke
 * kadastrale aanduiding opbouwt (bijv. "ASD04-F-6417"), identiek aan PDOK
 * Locatieserver `gekoppeld_perceel`.
 */
export const KADASTRALE_AANDUIDING_EXPR: ExpressionSpecification = [
  "concat",
  ["coalesce", ["get", "akr_kadastrale_gemeente_code_waarde"], ""],
  "-",
  ["coalesce", ["get", "sectie"], ""],
  "-",
  ["to-string", ["coalesce", ["get", "perceelnummer"], ""]],
];

function buildUnlockedPriceMatchExpression(
  unlockedPriceMap: Record<string, number>
): ExpressionSpecification | null {
  const entries = Object.entries(unlockedPriceMap).filter(
    ([code, price]) => Boolean(code) && Number.isFinite(price) && price > 0
  );
  if (entries.length === 0) return null;

  const expr: unknown[] = ["match", KADASTRALE_AANDUIDING_EXPR];
  for (const [code, priceEuro] of entries) {
    expr.push(code, priceEuro);
  }
  expr.push(-1);
  return expr as ExpressionSpecification;
}

export function buildPriceInterpolateExpression(
  valueExpr: ExpressionSpecification,
  stops: PriceColorStop[] = DEFAULT_PRICE_SCALE.stops
): ExpressionSpecification {
  const activeStops =
    stops.length >= 2 ? stops : DEFAULT_PRICE_SCALE.stops;
  const expr: unknown[] = ["interpolate", ["linear"], valueExpr];
  for (const s of activeStops) {
    expr.push(s.euro, s.color);
  }
  return expr as ExpressionSpecification;
}

export function buildOverviewPointColorExpression(
  stops: PriceColorStop[] = DEFAULT_PRICE_SCALE.stops
): ExpressionSpecification {
  return [
    "case",
    ["==", ["get", "hasMutation"], 1],
    "#f59e0b",
    ["==", ["get", "hasMetricValue"], 1],
    buildPriceInterpolateExpression(["get", "priceEuro"], stops),
    ["==", ["get", "isUnlocked"], 1],
    "#94a3b8",
    ["==", ["get", "isFollowed"], 1],
    "#2563eb",
    ["==", ["get", "isSelected"], 1],
    "#7c3aed",
    "#2563eb",
  ] as ExpressionSpecification;
}

/**
 * Data-driven GPU Styling in MapLibre:
 * - Knipperend perceel (`has_unread_mutation`): opvallende amber basis onder de pulse-laag
 * - Ontgrendelde koopsom: dynamische 5-staps GPU `interpolate` o.b.v. zichtbare kaart-viewport
 * - Gevolgd zonder koopsom: helder blauw `#2563eb`
 * - Aangeklikt / geselecteerd perceel: opvallend paars/violet `#8b5cf6` (duidelijk anders dan blauw)
 *   + dubbele contrast-selectierand (wit + dik paars) bovenop elke vulling (ook bij gevolgde/ontgrendelde percelen)
 * - Hover via `feature-state`: subtiel lichtpaars `#a78bfa`
 */
export function buildParcelFillColorExpression(
  state: ParcelLayerVisualState
): ExpressionSpecification {
  const {
    selectedIds,
    followedIds,
    unlockedPriceMap = {},
    mutationIds = [],
    priceStops = DEFAULT_PRICE_SCALE.stops,
  } = state;

  const cases: unknown[] = ["case"];

  if (mutationIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", mutationIds]],
      "#f59e0b"
    );
  }

  const priceMatch = buildUnlockedPriceMatchExpression(unlockedPriceMap);
  if (priceMatch) {
    cases.push(
      [">=", priceMatch, 0],
      buildPriceInterpolateExpression(priceMatch, priceStops)
    );
  }

  if (followedIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", followedIds]],
      "#2563eb"
    );
  }

  if (selectedIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", selectedIds]],
      "#8b5cf6"
    );
  }

  cases.push(
    ["boolean", ["feature-state", "hover"], false],
    "#a78bfa",
    "rgba(139, 92, 246, 0)"
  );

  return cases as ExpressionSpecification;
}

export function buildParcelFillOpacityExpression(
  state: ParcelLayerVisualState
): ExpressionSpecification {
  const {
    selectedIds,
    followedIds,
    unlockedPriceMap = {},
    mutationIds = [],
  } = state;

  const cases: unknown[] = ["case"];

  if (mutationIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", mutationIds]],
      0.26
    );
  }

  const unlockedCodes = Object.keys(unlockedPriceMap);
  if (unlockedCodes.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", unlockedCodes]],
      0.56
    );
  }

  if (followedIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", followedIds]],
      0.28
    );
  }

  if (selectedIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", selectedIds]],
      0.38
    );
  }

  cases.push(
    ["boolean", ["feature-state", "hover"], false],
    0.2,
    0.0
  );

  return cases as ExpressionSpecification;
}

export function buildSelectedOutlineFilter(
  state: ParcelLayerVisualState
): ExpressionSpecification {
  const unlockedCodes = Object.keys(state.unlockedPriceMap ?? {});
  const combined = Array.from(
    new Set([...state.followedIds, ...unlockedCodes])
  );
  if (combined.length === 0) {
    return ["==", KADASTRALE_AANDUIDING_EXPR, "__NONE__"];
  }
  return ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", combined]];
}

export function buildActiveSelectionFilter(
  selectedIds: string[] = []
): ExpressionSpecification {
  if (selectedIds.length === 0) {
    return ["==", KADASTRALE_AANDUIDING_EXPR, "__NONE__"];
  }
  return ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", selectedIds]];
}

export function buildSelectedOutlineColorExpression(
  state: ParcelLayerVisualState,
  isAerial: boolean
): ExpressionSpecification | string {
  const followedStroke = isAerial ? "#60a5fa" : "#1d4ed8";
  const unlockedCodes = Object.keys(state.unlockedPriceMap ?? {});
  const cases: unknown[] = ["case"];

  if (unlockedCodes.length > 0) {
    const isEnergyLabelScale =
      state.priceStops != null &&
      state.priceStops.length === ENERGY_LABEL_COLOR_STOPS.length &&
      state.priceStops[0]?.color === ENERGY_LABEL_COLOR_STOPS[0].color;
    const priceMatch = isEnergyLabelScale
      ? buildUnlockedPriceMatchExpression(state.unlockedPriceMap ?? {})
      : null;

    if (priceMatch && state.priceStops) {
      cases.push(
        [">=", priceMatch, 0],
        buildPriceInterpolateExpression(priceMatch, state.priceStops)
      );
    } else {
      cases.push(
        ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", unlockedCodes]],
        isAerial ? "#4ade80" : "#15803d"
      );
    }
  }

  if (cases.length === 1) {
    return followedStroke;
  }

  cases.push(followedStroke);
  return cases as ExpressionSpecification;
}

export function buildMutationPulseFilter(
  mutationIds: string[] = []
): ExpressionSpecification {
  if (mutationIds.length === 0) {
    return ["==", KADASTRALE_AANDUIDING_EXPR, "__NONE__"];
  }
  return ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", mutationIds]];
}

const basemapStyleCache = new Map<BasemapMode, StyleSpecification>();
const basemapStyleInflight = new Map<BasemapMode, Promise<StyleSpecification>>();

function cloneStyleSpec(style: StyleSpecification): StyleSpecification {
  if (typeof structuredClone === "function") {
    return structuredClone(style);
  }
  return JSON.parse(JSON.stringify(style)) as StyleSpecification;
}

/**
 * Haalt het officiële PDOK BRT / Luchtfoto style JSON op en schoont ongeldige
 * PDOK-properties op zodat MapLibre v6 deze foutloos rendert.
 * Gecachet in browsergeheugen zodat wisselen tussen `/` en `/dashboard` 0ms duurt.
 */
export async function loadBasemapStyle(
  mode: BasemapMode,
  signal?: AbortSignal
): Promise<StyleSpecification> {
  const cached = basemapStyleCache.get(mode);
  if (cached) {
    return cloneStyleSpec(cached);
  }

  let pending = basemapStyleInflight.get(mode);
  if (!pending) {
    const styleUrl =
      mode === "luchtfoto"
        ? PDOK_ENDPOINTS.BRT_LUCHTFOTO_LABELS_STYLE
        : PDOK_ENDPOINTS.BRT_STANDARD_STYLE;

    pending = (async () => {
      const response = await fetch(styleUrl);
      if (!response.ok) {
        throw new Error(`Kon PDOK kaartstijl niet laden (${response.status})`);
      }

      const style = (await response.json()) as StyleSpecification;

      if (mode === "luchtfoto") {
        const cleanLabelLayers = (style.layers ?? [])
          .filter((layer) => layer.type === "symbol")
          .map((layer) => {
            if (!("paint" in layer) || !layer.paint) return layer;
            const sanitizedPaint = {
              ...(layer.paint as Record<string, unknown>),
            };
            delete sanitizedPaint["fill-opacity"];
            delete sanitizedPaint["fill-color"];
            delete sanitizedPaint["fill-outline-color"];
            return {
              ...layer,
              paint: sanitizedPaint,
            } as typeof layer;
          });

        style.sources = {
          ...style.sources,
          [LUCHTFOTO_SOURCE_ID]: {
            type: "raster",
            tiles: [PDOK_ENDPOINTS.LUCHTFOTO_WMTS_TILES],
            tileSize: 256,
            minzoom: 6,
            maxzoom: 19,
            attribution: "Kaartgegevens: © Kadaster (CC-BY) | BAG",
          },
        };

        style.layers = [
          {
            id: "pdok-luchtfoto-raster",
            type: "raster",
            source: LUCHTFOTO_SOURCE_ID,
            paint: {
              "raster-saturation": -0.05,
              "raster-contrast": 0.04,
            },
          },
          ...cleanLabelLayers,
        ];
      }

      basemapStyleCache.set(mode, style);
      return style;
    })().finally(() => {
      basemapStyleInflight.delete(mode);
    });

    basemapStyleInflight.set(mode, pending);
  }

  const resolved = await pending;
  if (signal?.aborted) {
    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    throw abortErr;
  }
  return cloneStyleSpec(resolved);
}

/**
 * Warmt de PDOK basemap-stijl geruisloos voor op de achtergrond.
 */
export function prefetchBasemapStyle(mode: BasemapMode): void {
  if (typeof window === "undefined") return;
  if (basemapStyleCache.has(mode) || basemapStyleInflight.has(mode)) return;
  void loadBasemapStyle(mode).catch(() => {
    // Geruisloos negeren bij prefetch
  });
}

/**
 * Voegt de PDOK BRK Kadastrale Kaart vector tiles bron en alle interactieve
 * perceel-, prijsintensiteit-, mutatie-pulse-, grens-, pand- en nummerlagen toe.
 */
export function ensureBrkCadastralLayers(
  map: MapLibreMap,
  basemapMode: BasemapMode,
  state: ParcelLayerVisualState
) {
  if (!map.getSource(BRK_SOURCE_ID)) {
    map.addSource(BRK_SOURCE_ID, {
      type: "vector",
      tiles: [PDOK_ENDPOINTS.BRK_VECTOR_TILES],
      minzoom: 17,
      maxzoom: 17,
      promoteId: { perceel: "identificatie_lokaal_id" },
    });
  }

  const isAerial = basemapMode === "luchtfoto";

  if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_FILL)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PERCEEL_FILL,
      type: "fill",
      source: BRK_SOURCE_ID,
      "source-layer": "perceel",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      paint: {
        "fill-color": buildParcelFillColorExpression(state),
        "fill-opacity": buildParcelFillOpacityExpression(state),
      },
    });
  }

  if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE,
      type: "fill",
      source: BRK_SOURCE_ID,
      "source-layer": "perceel",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: buildMutationPulseFilter(state.mutationIds),
      paint: {
        "fill-color": "#f59e0b",
        "fill-opacity": 0.35,
      },
    });
  }

  // Korte UX-spotlight laag voor het direct laten oplichten van een aangeklikt perceel uit een lijst
  if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW,
      type: "fill",
      source: BRK_SOURCE_ID,
      "source-layer": "perceel",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: ["==", KADASTRALE_AANDUIDING_EXPR, "__NONE__"],
      paint: {
        "fill-color": isAerial ? "#e9d5ff" : "#c084fc",
        "fill-opacity": 0,
      },
    });
  }

  // Onzichtbare BAG-pand vullaag zodat MapLibre alle bebouwingspolygonen in de
  // vector-tegels indexeert voor 0ms onderscheid tussen bebouwde percelen en straten/water/bermen.
  if (!map.getLayer(BRK_LAYER_IDS.PAND_FILL)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PAND_FILL,
      type: "fill",
      source: BRK_SOURCE_ID,
      "source-layer": "pand",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      paint: {
        "fill-color": "#0f172a",
        "fill-opacity": 0.001,
      },
    });
  }

  if (!map.getLayer(BRK_LAYER_IDS.PAND_LINE)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PAND_LINE,
      type: "line",
      source: BRK_SOURCE_ID,
      "source-layer": "pand",
      minzoom: 16.5,
      paint: {
        "line-color": isAerial ? "rgba(255, 255, 255, 0.42)" : "rgba(100, 116, 139, 0.4)",
        "line-width": 0.85,
      },
    });
  }

  if (!map.getLayer(BRK_LAYER_IDS.GRENS_VOORLOPIG)) {
    map.addLayer({
      id: BRK_LAYER_IDS.GRENS_VOORLOPIG,
      type: "line",
      source: BRK_SOURCE_ID,
      "source-layer": "kadastrale_grens",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: ["==", ["get", "type_grens_waarde"], "Voorlopig"],
      paint: {
        "line-color": isAerial ? "#fbbf24" : "#d97706",
        "line-width": 1.4,
        "line-dasharray": [3, 2],
      },
    });
  }

  if (!map.getLayer(BRK_LAYER_IDS.GRENS_DEFINITIEF)) {
    map.addLayer({
      id: BRK_LAYER_IDS.GRENS_DEFINITIEF,
      type: "line",
      source: BRK_SOURCE_ID,
      "source-layer": "kadastrale_grens",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: ["!=", ["get", "type_grens_waarde"], "Voorlopig"],
      paint: {
        "line-color": isAerial ? "rgba(248, 250, 252, 0.85)" : "rgba(15, 23, 42, 0.52)",
        "line-width": ["interpolate", ["linear"], ["zoom"], 16, 0.8, 18, 1.35, 20, 1.8],
      },
    });
  }

  if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_SELECTED_OUTLINE)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PERCEEL_SELECTED_OUTLINE,
      type: "line",
      source: BRK_SOURCE_ID,
      "source-layer": "perceel",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: buildSelectedOutlineFilter(state),
      paint: {
        "line-color": buildSelectedOutlineColorExpression(state, isAerial),
        "line-width": ["interpolate", ["linear"], ["zoom"], 16, 1.8, 18, 2.4, 20, 3.0],
      },
    });
  }

  // Dubbele selectie-accentrand: witte contrastrand + opvallende paarse rand zodat
  // aangeklikte percelen altijd direct loskomen van gevolgde (blauwe) en ontgrendelde (groene) percelen.
  if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_HALO)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_HALO,
      type: "line",
      source: BRK_SOURCE_ID,
      "source-layer": "perceel",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: buildActiveSelectionFilter(state.selectedIds),
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": isAerial
          ? "rgba(15, 23, 42, 0.9)"
          : "rgba(255, 255, 255, 0.94)",
        "line-width": ["interpolate", ["linear"], ["zoom"], 16, 5.2, 18, 6.4, 20, 7.6],
      },
    });
  }

  if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_OUTLINE)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_OUTLINE,
      type: "line",
      source: BRK_SOURCE_ID,
      "source-layer": "perceel",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: buildActiveSelectionFilter(state.selectedIds),
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": isAerial ? "#c084fc" : "#7c3aed",
        "line-width": ["interpolate", ["linear"], ["zoom"], 16, 3.0, 18, 3.8, 20, 4.6],
      },
    });
  }

  // Uitdijende lichtgevende rand tijdens de 1,9s spotlight-animatie
  if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE,
      type: "line",
      source: BRK_SOURCE_ID,
      "source-layer": "perceel",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: ["==", KADASTRALE_AANDUIDING_EXPR, "__NONE__"],
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": isAerial ? "#e9d5ff" : "#a855f7",
        "line-width": 6,
        "line-blur": 4,
        "line-opacity": 0,
      },
    });
  }

  if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE_OUTLINE)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE_OUTLINE,
      type: "line",
      source: BRK_SOURCE_ID,
      "source-layer": "perceel",
      minzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: buildMutationPulseFilter(state.mutationIds),
      paint: {
        "line-color": "#d97706",
        "line-width": 3.4,
        "line-opacity": 0.95,
      },
    });
  }

  if (!map.getLayer(BRK_LAYER_IDS.PERCEEL_LABEL)) {
    map.addLayer({
      id: BRK_LAYER_IDS.PERCEEL_LABEL,
      type: "symbol",
      source: BRK_SOURCE_ID,
      "source-layer": "perceel_label",
      minzoom: 17.2,
      layout: {
        "text-field": ["to-string", ["get", "perceelnummer"]],
        "text-font": ["Liberation Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 17.2, 10, 19, 12.5],
        "text-allow-overlap": false,
      },
      paint: {
        "text-color": isAerial ? "#f8fafc" : "#1e293b",
        "text-halo-color": isAerial ? "rgba(15, 23, 42, 0.85)" : "rgba(255, 255, 255, 0.92)",
        "text-halo-width": 1.4,
      },
    });
  }
}

/**
 * Werkt de GPU paint & filter expressies (prijsintensiteit, selectie en mutatie-pulse)
 * bij zonder de kaartstijl te herladen (0ms).
 */
export function syncParcelSelectionLayers(
  map: MapLibreMap,
  basemapMode: BasemapMode,
  state: ParcelLayerVisualState
) {
  const isAerial = basemapMode === "luchtfoto";

  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_FILL)) {
    map.setPaintProperty(
      BRK_LAYER_IDS.PERCEEL_FILL,
      "fill-color",
      buildParcelFillColorExpression(state)
    );
    map.setPaintProperty(
      BRK_LAYER_IDS.PERCEEL_FILL,
      "fill-opacity",
      buildParcelFillOpacityExpression(state)
    );
  }

  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_SELECTED_OUTLINE)) {
    map.setFilter(
      BRK_LAYER_IDS.PERCEEL_SELECTED_OUTLINE,
      buildSelectedOutlineFilter(state)
    );
    map.setPaintProperty(
      BRK_LAYER_IDS.PERCEEL_SELECTED_OUTLINE,
      "line-color",
      buildSelectedOutlineColorExpression(state, isAerial)
    );
  }

  const activeSelectionFilter = buildActiveSelectionFilter(state.selectedIds);
  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_HALO)) {
    map.setFilter(
      BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_HALO,
      activeSelectionFilter
    );
    map.setPaintProperty(
      BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_HALO,
      "line-color",
      isAerial ? "rgba(15, 23, 42, 0.9)" : "rgba(255, 255, 255, 0.94)"
    );
  }
  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_OUTLINE)) {
    map.setFilter(
      BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_OUTLINE,
      activeSelectionFilter
    );
    map.setPaintProperty(
      BRK_LAYER_IDS.PERCEEL_ACTIVE_SELECTION_OUTLINE,
      "line-color",
      isAerial ? "#c084fc" : "#7c3aed"
    );
  }

  const mutationFilter = buildMutationPulseFilter(state.mutationIds);
  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE)) {
    map.setFilter(BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE, mutationFilter);
  }
  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE_OUTLINE)) {
    map.setFilter(BRK_LAYER_IDS.PERCEEL_MUTATION_PULSE_OUTLINE, mutationFilter);
  }

  // Synchroniseer ook de uitgezoomde overzichtspunten & clusters met de dynamische viewport-kleurschaal
  if (map.getLayer(OVERVIEW_LAYER_IDS.POINT_CIRCLE)) {
    map.setPaintProperty(
      OVERVIEW_LAYER_IDS.POINT_CIRCLE,
      "circle-color",
      buildOverviewPointColorExpression(state.priceStops)
    );
  }
  if (map.getLayer(OVERVIEW_LAYER_IDS.CLUSTER_CIRCLE)) {
    map.setPaintProperty(
      OVERVIEW_LAYER_IDS.CLUSTER_CIRCLE,
      "circle-color",
      buildClusterCircleColorExpression(state.priceStops)
    );
  }
}

export function buildClusterCircleColorExpression(
  stops: PriceColorStop[] = DEFAULT_PRICE_SCALE.stops
): ExpressionSpecification {
  const s = stops.length >= 2 ? stops : DEFAULT_PRICE_SCALE.stops;
  const isEnergyLabelScale =
    s.length === ENERGY_LABEL_COLOR_STOPS.length &&
    s[0]?.color === ENERGY_LABEL_COLOR_STOPS[0].color;

  if (isEnergyLabelScale) {
    return [
      "case",
      [">", ["get", "has_mutation"], 0],
      "#d97706",
      [">", ["get", "unlocked_count"], 0],
      buildPriceInterpolateExpression(["get", "max_price_euro"], s),
      "#2563eb",
    ] as ExpressionSpecification;
  }

  const mid = s[Math.floor(s.length / 2)];
  const last = s[s.length - 1];
  return [
    "case",
    [">", ["get", "has_mutation"], 0],
    "#d97706",
    [">", ["get", "unlocked_count"], 0],
    [
      "interpolate",
      ["linear"],
      ["get", "max_price_euro"],
      s[0].euro,
      "#22c55e",
      mid.euro,
      "#15803d",
      last.euro,
      "#064e3b",
    ],
    "#2563eb",
  ] as ExpressionSpecification;
}

/**
 * Bouwt een lichtgewicht GeoJSON FeatureCollection van alle perceel-centroids
 * (zonder polygonen) voor 60fps GPU-clustering en overzichtspunten bij zoom < 17.
 */
export function buildOverviewGeoJson(
  points: OverviewParcelPoint[],
  metric: PriceColorMetric = "koopsom"
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {
    type: "FeatureCollection",
    features: points.map((p) => {
      const hasPrice =
        p.unlockedKoopsomCents != null && p.unlockedKoopsomCents > 0;
      const koopsomEuro = hasPrice ? p.unlockedKoopsomCents! / 100 : 0;
      const metricVal = computeMetricValueEuro(
        {
          koopsomCents: p.unlockedKoopsomCents,
          wozWaardeEuro: p.wozWaardeEuro,
          perceelOppervlakteM2: p.perceelOppervlakteM2,
          woonOppervlakteM2: p.woonOppervlakteM2,
          energielabel: p.energielabel,
        },
        metric
      );
      const hasMetricValue = metricVal != null && metricVal > 0;

      return {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: p.centroidLngLat,
        },
        properties: {
          kadastraleAanduiding: p.kadastraleAanduiding,
          bagAdres: p.bagAdres ?? "",
          hasMutation: p.hasUnreadMutation ? 1 : 0,
          isUnlocked: hasPrice ? 1 : 0,
          hasMetricValue: hasMetricValue ? 1 : 0,
          isFollowed: p.isFollowed ? 1 : 0,
          isSelected: p.isSelected ? 1 : 0,
          priceEuro: hasMetricValue ? metricVal : 0,
          priceLabel: hasMetricValue
            ? formatCompactMetricValue(metricVal, metric)
            : hasPrice
              ? formatCompactEuro(koopsomEuro)
              : "",
          koopsomCents: p.unlockedKoopsomCents ?? 0,
          wozWaardeEuro: p.wozWaardeEuro ?? 0,
          wozPeildatum: p.wozPeildatum ?? "",
          energielabel: p.energielabel ?? "",
          perceelOppervlakteM2: p.perceelOppervlakteM2 ?? 0,
          woonOppervlakteM2: p.woonOppervlakteM2 ?? 0,
          transactiedatum: p.unlockedTransactiedatum ?? "",
          latestTransactiedatum:
            p.latestTransactiedatum ?? p.unlockedTransactiedatum ?? "",
        },
      };
    }),
  };
}

/**
 * Voegt de multi-zoom overzichtslagen (GPU clusters voor stad/land + gekleurde
 * perceelpunten & prijslabels voor wijkniveau, maxzoom: 17) toe zodat data op
 * elk zoomniveau intuïtief zichtbaar blijft en naadloos overgaat in BRK-polygonen.
 */
export function ensureOverviewLayers(
  map: MapLibreMap,
  basemapMode: BasemapMode,
  points: OverviewParcelPoint[],
  priceStops?: PriceColorStop[],
  metric: PriceColorMetric = "koopsom"
) {
  const isAerial = basemapMode === "luchtfoto";

  if (!map.getSource(OVERVIEW_SOURCE_ID)) {
    map.addSource(OVERVIEW_SOURCE_ID, {
      type: "geojson",
      data: buildOverviewGeoJson(points, metric),
      cluster: true,
      clusterMaxZoom: 14,
      clusterRadius: 46,
      clusterProperties: {
        has_mutation: ["max", ["get", "hasMutation"]],
        unlocked_count: ["+", ["get", "hasMetricValue"]],
        max_price_euro: ["max", ["get", "priceEuro"]],
      },
    });
  }

  // 1. Zachte glow/pulse-ring rond clusters (amber pulse als er een mutatie in het cluster zit)
  if (!map.getLayer(OVERVIEW_LAYER_IDS.CLUSTER_HALO)) {
    map.addLayer({
      id: OVERVIEW_LAYER_IDS.CLUSTER_HALO,
      type: "circle",
      source: OVERVIEW_SOURCE_ID,
      maxzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: ["has", "point_count"],
      paint: {
        "circle-radius": [
          "step",
          ["get", "point_count"],
          25,
          10,
          31,
          50,
          38,
        ],
        "circle-color": [
          "case",
          [">", ["get", "has_mutation"], 0],
          "#f59e0b",
          [">", ["get", "unlocked_count"], 0],
          "#16a34a",
          "#2563eb",
        ],
        "circle-opacity": [
          "case",
          [">", ["get", "has_mutation"], 0],
          0.32,
          0.18,
        ],
      },
    });
  }

  // 2. Hoofdcirkel van het cluster (kleur = mutatie > prijsintensiteit > blauw)
  if (!map.getLayer(OVERVIEW_LAYER_IDS.CLUSTER_CIRCLE)) {
    map.addLayer({
      id: OVERVIEW_LAYER_IDS.CLUSTER_CIRCLE,
      type: "circle",
      source: OVERVIEW_SOURCE_ID,
      maxzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: ["has", "point_count"],
      paint: {
        "circle-radius": [
          "step",
          ["get", "point_count"],
          17,
          10,
          22,
          50,
          27,
        ],
        "circle-color": buildClusterCircleColorExpression(priceStops),
        "circle-stroke-width": 2.5,
        "circle-stroke-color": "#ffffff",
      },
    });
  }

  // 3. Aantal percelen in het cluster
  if (!map.getLayer(OVERVIEW_LAYER_IDS.CLUSTER_COUNT)) {
    map.addLayer({
      id: OVERVIEW_LAYER_IDS.CLUSTER_COUNT,
      type: "symbol",
      source: OVERVIEW_SOURCE_ID,
      maxzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: ["has", "point_count"],
      layout: {
        "text-field": ["get", "point_count_abbreviated"],
        "text-font": ["Liberation Sans Bold"],
        "text-size": 12,
        "text-allow-overlap": true,
      },
      paint: {
        "text-color": "#ffffff",
      },
    });
  }

  // 4. Halo / pulse-ring rond losse perceelpunten (bij wijkzoom z < 17)
  if (!map.getLayer(OVERVIEW_LAYER_IDS.POINT_HALO)) {
    map.addLayer({
      id: OVERVIEW_LAYER_IDS.POINT_HALO,
      type: "circle",
      source: OVERVIEW_SOURCE_ID,
      maxzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          10,
          ["case", ["==", ["get", "isSelected"], 1], 14, 11],
          14,
          ["case", ["==", ["get", "isSelected"], 1], 19, 15],
          16.9,
          ["case", ["==", ["get", "isSelected"], 1], 24, 20],
        ],
        "circle-color": [
          "case",
          ["==", ["get", "isSelected"], 1],
          "#7c3aed",
          ["==", ["get", "hasMutation"], 1],
          "#f59e0b",
          ["==", ["get", "isUnlocked"], 1],
          "#16a34a",
          "#2563eb",
        ],
        "circle-opacity": [
          "case",
          ["==", ["get", "isSelected"], 1],
          0.34,
          ["==", ["get", "hasMutation"], 1],
          0.38,
          0.16,
        ],
      },
    });
  }

  // 5. Individuele perceelmarker met identieke kleurcode (amber / groenschaal / blauw / paars aangeklikt)
  if (!map.getLayer(OVERVIEW_LAYER_IDS.POINT_CIRCLE)) {
    map.addLayer({
      id: OVERVIEW_LAYER_IDS.POINT_CIRCLE,
      type: "circle",
      source: OVERVIEW_SOURCE_ID,
      maxzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          10,
          ["case", ["==", ["get", "isSelected"], 1], 7.5, 6],
          14,
          ["case", ["==", ["get", "isSelected"], 1], 9.5, 8],
          16.9,
          ["case", ["==", ["get", "isSelected"], 1], 12, 10.5],
        ],
        "circle-color": buildOverviewPointColorExpression(priceStops),
        "circle-stroke-width": [
          "case",
          ["==", ["get", "isSelected"], 1],
          3.4,
          2.2,
        ],
        "circle-stroke-color": [
          "case",
          ["==", ["get", "isSelected"], 1],
          isAerial ? "#c084fc" : "#7c3aed",
          "#ffffff",
        ],
      },
    });
  }

  // 6. Compacte prijslabels (€ 1,35M / € 685k) op wijkniveau (z 14.5 -> 16.99)
  if (!map.getLayer(OVERVIEW_LAYER_IDS.POINT_PRICE_LABEL)) {
    map.addLayer({
      id: OVERVIEW_LAYER_IDS.POINT_PRICE_LABEL,
      type: "symbol",
      source: OVERVIEW_SOURCE_ID,
      minzoom: 14.5,
      maxzoom: MIN_PARCEL_INTERACTION_ZOOM,
      filter: [
        "all",
        ["!", ["has", "point_count"]],
        ["==", ["get", "isUnlocked"], 1],
      ],
      layout: {
        "text-field": ["get", "priceLabel"],
        "text-font": ["Liberation Sans Bold"],
        "text-size": 11,
        "text-offset": [0, 1.45],
        "text-anchor": "top",
        "text-allow-overlap": false,
      },
      paint: {
        "text-color": isAerial ? "#dcfce7" : "#14532d",
        "text-halo-color": isAerial
          ? "rgba(15, 23, 42, 0.9)"
          : "rgba(255, 255, 255, 0.96)",
        "text-halo-width": 1.8,
      },
    });
  }
}

/**
 * Werkt de GeoJSON overzichtspunten direct op de GPU bij (0ms).
 */
export function syncOverviewPoints(
  map: MapLibreMap,
  points: OverviewParcelPoint[],
  metric: PriceColorMetric = "koopsom"
) {
  const source = map.getSource(OVERVIEW_SOURCE_ID) as GeoJSONSource | undefined;
  if (source && typeof source.setData === "function") {
    source.setData(buildOverviewGeoJson(points, metric));
  }
}

// =============================================================================
// Gebiedsgrenzen Overlay (Stad / Gemeente, Wijk, Buurt, PC4, PC6)
// =============================================================================

export const AREAS_SOURCE_ID = "areas-overlay-source";

export const AREAS_LAYER_IDS = {
  FILL: "areas-overlay-fill",
  OUTLINE: "areas-overlay-outline",
  ACTIVE_FILL: "areas-overlay-active-fill",
  ACTIVE_OUTLINE: "areas-overlay-active-outline",
} as const;

export interface MapAreaOverlayItem {
  areaCode: string;
  name: string;
  level: string;
  geometry: {
    type: "Polygon" | "MultiPolygon";
    coordinates: number[][][] | number[][][][];
  } | null;
  isActive?: boolean;
  isFollowed?: boolean;
}

export function buildAreasGeoJson(
  areas: MapAreaOverlayItem[]
): GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon> {
  return {
    type: "FeatureCollection",
    features: areas
      .filter((a) => a.geometry != null)
      .map((a) => ({
        type: "Feature",
        geometry: a.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon,
        properties: {
          areaCode: a.areaCode,
          name: a.name,
          level: a.level,
          isActive: a.isActive ? 1 : 0,
          isFollowed: a.isFollowed ? 1 : 0,
        },
      })),
  };
}

export function ensureAreaOverlayLayers(
  map: MapLibreMap,
  basemapMode: BasemapMode,
  areas: MapAreaOverlayItem[]
) {
  const isAerial = basemapMode === "luchtfoto";
  const data = buildAreasGeoJson(areas);

  const existingSource = map.getSource(AREAS_SOURCE_ID) as
    | GeoJSONSource
    | undefined;
  if (!existingSource) {
    map.addSource(AREAS_SOURCE_ID, {
      type: "geojson",
      data,
    });
  } else if (typeof existingSource.setData === "function") {
    existingSource.setData(data);
  }

  // Plaats gebiedsgrenzen onder de kadastrale perceellaag zodat groene/oranje percelen altijd scherp blijven
  const beforeId = map.getLayer(BRK_LAYER_IDS.PERCEEL_FILL)
    ? BRK_LAYER_IDS.PERCEEL_FILL
    : undefined;

  // 1. Gevolgde gebieden (subtiele blauwe/indigo tint)
  if (!map.getLayer(AREAS_LAYER_IDS.FILL)) {
    map.addLayer(
      {
        id: AREAS_LAYER_IDS.FILL,
        type: "fill",
        source: AREAS_SOURCE_ID,
        filter: [
          "all",
          ["==", ["get", "isFollowed"], 1],
          ["==", ["get", "isActive"], 0],
        ],
        paint: {
          "fill-color": isAerial ? "#60a5fa" : "#2563eb",
          "fill-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            9,
            0.14,
            15,
            0.09,
            17,
            0.03,
          ],
        },
      },
      beforeId
    );
  }

  if (!map.getLayer(AREAS_LAYER_IDS.OUTLINE)) {
    map.addLayer(
      {
        id: AREAS_LAYER_IDS.OUTLINE,
        type: "line",
        source: AREAS_SOURCE_ID,
        filter: [
          "all",
          ["==", ["get", "isFollowed"], 1],
          ["==", ["get", "isActive"], 0],
        ],
        paint: {
          "line-color": isAerial ? "#93c5fd" : "#2563eb",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1.5, 16, 2.2],
          "line-opacity": 0.8,
          "line-dasharray": [3, 2],
        },
      },
      beforeId
    );
  }

  // 2. Actief geselecteerd gebied (duidelijke omlijning)
  if (!map.getLayer(AREAS_LAYER_IDS.ACTIVE_FILL)) {
    map.addLayer(
      {
        id: AREAS_LAYER_IDS.ACTIVE_FILL,
        type: "fill",
        source: AREAS_SOURCE_ID,
        filter: ["==", ["get", "isActive"], 1],
        paint: {
          "fill-color": isAerial ? "#38bdf8" : "#0f172a",
          "fill-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            9,
            0.14,
            15,
            0.1,
            17.5,
            0.04,
          ],
        },
      },
      beforeId
    );
  }

  if (!map.getLayer(AREAS_LAYER_IDS.ACTIVE_OUTLINE)) {
    map.addLayer(
      {
        id: AREAS_LAYER_IDS.ACTIVE_OUTLINE,
        type: "line",
        source: AREAS_SOURCE_ID,
        filter: ["==", ["get", "isActive"], 1],
        paint: {
          "line-color": isAerial ? "#7dd3fc" : "#0f172a",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 16, 2.6],
          "line-opacity": 0.9,
        },
      },
      beforeId
    );
  }
}

export function syncAreaOverlays(
  map: MapLibreMap,
  areas: MapAreaOverlayItem[]
) {
  const source = map.getSource(AREAS_SOURCE_ID) as GeoJSONSource | undefined;
  if (source && typeof source.setData === "function") {
    source.setData(buildAreasGeoJson(areas));
  }
}

/**
 * Berekent een betrouwbaar middelpunt [lng, lat] uit een GeoJSON Polygon / MultiPolygon
 * geometrie van een gerenderde vector tile feature (zonder externe dependencies).
 */
function computeFeatureCentroidLngLat(
  feature: MapGeoJSONFeature,
  fallbackLngLat?: [number, number]
): [number, number] {
  const geom = feature.geometry;
  let sumLng = 0;
  let sumLat = 0;
  let count = 0;

  const accumulateRing = (ring: number[][]) => {
    for (let i = 0; i < ring.length; i++) {
      const coord = ring[i];
      if (coord && coord.length >= 2) {
        sumLng += coord[0];
        sumLat += coord[1];
        count++;
      }
    }
  };

  if (geom.type === "Polygon" && geom.coordinates[0]) {
    accumulateRing(geom.coordinates[0]);
  } else if (geom.type === "MultiPolygon") {
    for (const poly of geom.coordinates) {
      if (poly[0]) accumulateRing(poly[0]);
    }
  } else if (geom.type === "Point") {
    return [geom.coordinates[0], geom.coordinates[1]];
  }

  if (count > 0) {
    return [sumLng / count, sumLat / count];
  }
  return fallbackLngLat ?? DEFAULT_MAP_VIEW.center;
}

/**
 * Extraheert een gestructureerd `SelectedParcel` object direct uit een client-side
 * PDOK BRK MVT feature (0ms netwerkvertraging).
 */
export function parseBrkParcelFeature(
  feature: MapGeoJSONFeature,
  fallbackLngLat?: [number, number]
): SelectedParcel | null {
  const props = feature.properties as Record<string, unknown> | undefined;
  if (!props) return null;

  const akrCode = String(props.akr_kadastrale_gemeente_code_waarde ?? "").trim();
  const sectie = String(props.sectie ?? "").trim();
  const perceelnummerRaw = props.perceelnummer;
  const perceelnummer =
    typeof perceelnummerRaw === "number"
      ? perceelnummerRaw
      : Number.parseInt(String(perceelnummerRaw ?? ""), 10);

  if (!akrCode || !sectie || Number.isNaN(perceelnummer)) {
    return null;
  }

  const kadastraleAanduiding = `${akrCode}-${sectie}-${perceelnummer}`;
  const centroidLngLat = computeFeatureCentroidLngLat(feature, fallbackLngLat);
  const centroidMercator = lngLatToWebMercator(centroidLngLat[0], centroidLngLat[1]);

  const oppervlakteRaw = props.kadastrale_grootte_waarde;
  const oppervlakte =
    typeof oppervlakteRaw === "number"
      ? oppervlakteRaw
      : oppervlakteRaw != null
        ? Number.parseFloat(String(oppervlakteRaw))
        : undefined;

  return {
    kadastraleAanduiding,
    identificatieLokaalId: props.identificatie_lokaal_id
      ? String(props.identificatie_lokaal_id)
      : undefined,
    kadastraleGemeente: props.kadastrale_gemeente_waarde
      ? String(props.kadastrale_gemeente_waarde)
      : undefined,
    akrGemeenteCode: akrCode,
    sectie,
    perceelnummer,
    oppervlakte: oppervlakte && !Number.isNaN(oppervlakte) ? oppervlakte : undefined,
    soortGrootte: props.soort_grootte_waarde
      ? String(props.soort_grootte_waarde)
      : undefined,
    centroidLngLat,
    centroidMercator,
    selectedAt: Date.now(),
  };
}

export interface ViewportParcelSelectabilityIndex {
  isParcelSelectable: (
    feature: MapGeoJSONFeature,
    parsed: SelectedParcel
  ) => boolean;
  invalidate: () => void;
}

function extractAanduidingFromProps(
  props: Record<string, unknown> | undefined
): string | null {
  if (!props) return null;
  const akrCode = String(props.akr_kadastrale_gemeente_code_waarde ?? "").trim();
  const sectie = String(props.sectie ?? "").trim();
  const perceelnummerRaw = props.perceelnummer;
  const perceelnummer =
    typeof perceelnummerRaw === "number"
      ? perceelnummerRaw
      : Number.parseInt(String(perceelnummerRaw ?? ""), 10);
  if (!akrCode || !sectie || Number.isNaN(perceelnummer)) return null;
  return `${akrCode}-${sectie}-${perceelnummer}`;
}

/**
 * Bouwt een luie, per-viewport gecachete spatial index op de geladen PDOK BRK
 * vector tiles (`pand` vs. `perceel`). Maakt in ~0ms onderscheid tussen
 * bebouwde/verhandelbare percelen (woningen, bedrijfspanden, garages) en
 * openbare infrastructuur (straten, stoepen, watergangen, parken, bermen).
 */
export function createViewportParcelSelectabilityIndex(
  map: MapLibreMap
): ViewportParcelSelectabilityIndex {
  let preparedPands: PreparedPolygon[] | null = null;
  let parcelPolysByCode: Map<string, PreparedPolygon[]> | null = null;
  const verdictCache = new Map<string, boolean>();

  const ensureBuilt = () => {
    if (preparedPands !== null && parcelPolysByCode !== null) return;

    const pands: PreparedPolygon[] = [];
    const byCode = new Map<string, PreparedPolygon[]>();

    try {
      type QueryableFeature = {
        geometry?: { type: string; coordinates?: unknown } | null;
        properties?: Record<string, unknown> | null;
      };
      let pandFeatures: QueryableFeature[] = [];
      if (map.getSource(BRK_SOURCE_ID)) {
        pandFeatures = map.querySourceFeatures(BRK_SOURCE_ID, {
          sourceLayer: "pand",
        });
      }
      if (pandFeatures.length === 0 && map.getLayer(BRK_LAYER_IDS.PAND_FILL)) {
        pandFeatures = map.queryRenderedFeatures({
          layers: [BRK_LAYER_IDS.PAND_FILL],
        });
      }
      for (const f of pandFeatures) {
        const polys = extractPreparedPolygons(f.geometry);
        for (const poly of polys) {
          pands.push(poly);
        }
      }

      let perceelFeatures: QueryableFeature[] = [];
      if (map.getSource(BRK_SOURCE_ID)) {
        perceelFeatures = map.querySourceFeatures(BRK_SOURCE_ID, {
          sourceLayer: "perceel",
        });
      }
      if (
        perceelFeatures.length === 0 &&
        map.getLayer(BRK_LAYER_IDS.PERCEEL_FILL)
      ) {
        perceelFeatures = map.queryRenderedFeatures({
          layers: [BRK_LAYER_IDS.PERCEEL_FILL],
        });
      }
      for (const f of perceelFeatures) {
        const code = extractAanduidingFromProps(
          (f.properties ?? undefined) as Record<string, unknown> | undefined
        );
        if (!code) continue;
        const polys = extractPreparedPolygons(f.geometry);
        if (polys.length === 0) continue;
        const existing = byCode.get(code);
        if (existing) {
          for (const poly of polys) existing.push(poly);
        } else {
          byCode.set(code, polys);
        }
      }
    } catch {
      // Kaartstijl nog niet klaar; blijf veilig zonder crash
    }

    preparedPands = pands;
    parcelPolysByCode = byCode;
  };

  return {
    invalidate() {
      preparedPands = null;
      parcelPolysByCode = null;
      verdictCache.clear();
    },
    isParcelSelectable(feature, parsed) {
      const code = parsed.kadastraleAanduiding;
      const cached = verdictCache.get(code);
      if (cached !== undefined) return cached;

      ensureBuilt();
      const pands = preparedPands ?? [];
      if (pands.length === 0) {
        verdictCache.set(code, false);
        return false;
      }

      const combinedPolys = parcelPolysByCode?.get(code);
      const parcelPolys =
        combinedPolys && combinedPolys.length > 0
          ? combinedPolys
          : extractPreparedPolygons(feature.geometry);

      const selectable = isParcelBuiltWithPand(
        parcelPolys,
        pands,
        parsed.oppervlakte
      );
      verdictCache.set(code, selectable);
      return selectable;
    },
  };
}

// =============================================================================
// Tijdlijn Afspelen — GPU WebGL Pop-In Ripple & Label Overlay
// =============================================================================

export const PLAYBACK_POP_SOURCE_ID = "koopsom-playback-pop";

export const PLAYBACK_POP_LAYER_IDS = {
  RING: "koopsom-playback-pop-ring",
  DOT: "koopsom-playback-pop-dot",
  LABEL: "koopsom-playback-pop-label",
} as const;

export interface PlaybackPopPoint {
  code: string;
  label: string;
  centroidLngLat: [number, number];
  koopsomCents?: number | null;
  isMutation?: boolean;
  isUnlocked?: boolean;
}

function buildPlaybackPopGeoJson(
  points: PlaybackPopPoint[]
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {
    type: "FeatureCollection",
    features: points.map((p) => {
      const priceSuffix =
        p.koopsomCents != null && p.koopsomCents > 0
          ? ` · ${formatCompactEuro(p.koopsomCents / 100)}`
          : "";
      const shortName = p.label.split(",")[0]?.trim() || p.code;
      return {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: p.centroidLngLat,
        },
        properties: {
          code: p.code,
          displayLabel: `${shortName}${priceSuffix}`,
          tone: p.isMutation
            ? "mutation"
            : p.isUnlocked
              ? "unlocked"
              : "followed",
        },
      };
    }),
  };
}

export function ensurePlaybackPopLayers(
  map: MapLibreMap,
  basemapMode: BasemapMode,
  points: PlaybackPopPoint[]
) {
  const isAerial = basemapMode === "luchtfoto";
  const data = buildPlaybackPopGeoJson(points);

  if (!map.getSource(PLAYBACK_POP_SOURCE_ID)) {
    map.addSource(PLAYBACK_POP_SOURCE_ID, {
      type: "geojson",
      data,
    });
  } else {
    const src = map.getSource(PLAYBACK_POP_SOURCE_ID) as
      | GeoJSONSource
      | undefined;
    src?.setData(data);
  }

  const toneColorExpr: ExpressionSpecification = [
    "match",
    ["get", "tone"],
    "mutation",
    "#f59e0b",
    "unlocked",
    "#10b981",
    "#2563eb",
  ];

  if (!map.getLayer(PLAYBACK_POP_LAYER_IDS.RING)) {
    map.addLayer({
      id: PLAYBACK_POP_LAYER_IDS.RING,
      type: "circle",
      source: PLAYBACK_POP_SOURCE_ID,
      paint: {
        "circle-radius": 18,
        "circle-color": toneColorExpr,
        "circle-opacity": 0.45,
        "circle-stroke-width": 2,
        "circle-stroke-color": toneColorExpr,
        "circle-stroke-opacity": 0.75,
      },
    });
  }

  if (!map.getLayer(PLAYBACK_POP_LAYER_IDS.DOT)) {
    map.addLayer({
      id: PLAYBACK_POP_LAYER_IDS.DOT,
      type: "circle",
      source: PLAYBACK_POP_SOURCE_ID,
      paint: {
        "circle-radius": 8,
        "circle-color": toneColorExpr,
        "circle-stroke-width": 2.5,
        "circle-stroke-color": "#ffffff",
      },
    });
  }

  if (!map.getLayer(PLAYBACK_POP_LAYER_IDS.LABEL)) {
    map.addLayer({
      id: PLAYBACK_POP_LAYER_IDS.LABEL,
      type: "symbol",
      source: PLAYBACK_POP_SOURCE_ID,
      layout: {
        "text-field": ["get", "displayLabel"],
        "text-font": ["Liberation Sans Bold"],
        "text-size": 12,
        "text-offset": [0, -1.55],
        "text-anchor": "bottom",
        "text-allow-overlap": true,
      },
      paint: {
        "text-color": isAerial ? "#ffffff" : "#0f172a",
        "text-halo-color": isAerial
          ? "rgba(15, 23, 42, 0.92)"
          : "rgba(255, 255, 255, 0.98)",
        "text-halo-width": 2.2,
      },
    });
  }
}

export function syncPlaybackPopPoints(
  map: MapLibreMap,
  points: PlaybackPopPoint[]
) {
  const src = map.getSource(PLAYBACK_POP_SOURCE_ID) as
    | GeoJSONSource
    | undefined;
  if (src && typeof src.setData === "function") {
    src.setData(buildPlaybackPopGeoJson(points));
  }
}

// =============================================================================
// UX Spotlight-Beacon (sonar-golven + lichtgevend perceel + tijdelijk label)
// =============================================================================

export interface SpotlightTarget {
  code: string;
  centroidLngLat: [number, number];
  /** Korte weergavenaam (bijv. straat + huisnummer) voor het tijdelijke callout-label */
  label?: string | null;
  /** Optionele koopsom in eurocenten om compact naast het adres te tonen */
  koopsomCents?: number | null;
}

function buildSpotlightBeaconGeoJson(
  target: SpotlightTarget | null
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  if (!target) {
    return { type: "FeatureCollection", features: [] };
  }
  const shortName =
    (target.label ?? target.code).split(",")[0]?.trim() || target.code;
  const priceSuffix =
    target.koopsomCents != null && target.koopsomCents > 0
      ? ` · ${formatCompactEuro(target.koopsomCents / 100)}`
      : "";

  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: target.centroidLngLat,
        },
        properties: {
          code: target.code,
          displayLabel: `${shortName}${priceSuffix}`,
        },
      },
    ],
  };
}

export function ensureSpotlightBeaconLayers(
  map: MapLibreMap,
  basemapMode: BasemapMode,
  target: SpotlightTarget | null = null
) {
  const isAerial = basemapMode === "luchtfoto";
  const data = buildSpotlightBeaconGeoJson(target);

  if (!map.getSource(SPOTLIGHT_BEACON_SOURCE_ID)) {
    map.addSource(SPOTLIGHT_BEACON_SOURCE_ID, {
      type: "geojson",
      data,
    });
  } else {
    const src = map.getSource(SPOTLIGHT_BEACON_SOURCE_ID) as
      | GeoJSONSource
      | undefined;
    src?.setData(data);
  }

  if (!map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER)) {
    map.addLayer({
      id: SPOTLIGHT_BEACON_LAYER_IDS.RING_OUTER,
      type: "circle",
      source: SPOTLIGHT_BEACON_SOURCE_ID,
      paint: {
        "circle-radius": 14,
        "circle-color": isAerial ? "#c084fc" : "#8b5cf6",
        "circle-opacity": 0,
        "circle-stroke-width": 2.5,
        "circle-stroke-color": isAerial ? "#e9d5ff" : "#7c3aed",
        "circle-stroke-opacity": 0,
      },
    });
  }

  if (!map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.RING_INNER)) {
    map.addLayer({
      id: SPOTLIGHT_BEACON_LAYER_IDS.RING_INNER,
      type: "circle",
      source: SPOTLIGHT_BEACON_SOURCE_ID,
      paint: {
        "circle-radius": 10,
        "circle-color": isAerial ? "#d8b4fe" : "#a855f7",
        "circle-opacity": 0,
        "circle-stroke-width": 2,
        "circle-stroke-color": isAerial ? "#ffffff" : "#7c3aed",
        "circle-stroke-opacity": 0,
      },
    });
  }

  if (!map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT)) {
    map.addLayer({
      id: SPOTLIGHT_BEACON_LAYER_IDS.CORE_DOT,
      type: "circle",
      source: SPOTLIGHT_BEACON_SOURCE_ID,
      paint: {
        "circle-radius": 6.5,
        "circle-color": isAerial ? "#c084fc" : "#7c3aed",
        "circle-opacity": 0,
        "circle-stroke-width": 2.5,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-opacity": 0,
      },
    });
  }

  if (!map.getLayer(SPOTLIGHT_BEACON_LAYER_IDS.LABEL)) {
    map.addLayer({
      id: SPOTLIGHT_BEACON_LAYER_IDS.LABEL,
      type: "symbol",
      source: SPOTLIGHT_BEACON_SOURCE_ID,
      layout: {
        "text-field": ["get", "displayLabel"],
        "text-font": ["Liberation Sans Bold"],
        "text-size": 13,
        "text-offset": [0, -1.7],
        "text-anchor": "bottom",
        "text-allow-overlap": true,
      },
      paint: {
        "text-color": isAerial ? "#ffffff" : "#1e1b4b",
        "text-halo-color": isAerial
          ? "rgba(15, 23, 42, 0.96)"
          : "rgba(255, 255, 255, 1)",
        "text-halo-width": 3.2,
        "text-opacity": 0,
      },
    });
  }
}

export function syncSpotlightTarget(
  map: MapLibreMap,
  target: SpotlightTarget | null
) {
  const filter: ExpressionSpecification = target
    ? ["==", KADASTRALE_AANDUIDING_EXPR, target.code]
    : ["==", KADASTRALE_AANDUIDING_EXPR, "__NONE__"];

  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW)) {
    map.setFilter(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_GLOW, filter);
  }
  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE)) {
    map.setFilter(BRK_LAYER_IDS.PERCEEL_SPOTLIGHT_STROKE, filter);
  }

  const src = map.getSource(SPOTLIGHT_BEACON_SOURCE_ID) as
    | GeoJSONSource
    | undefined;
  if (src && typeof src.setData === "function") {
    src.setData(buildSpotlightBeaconGeoJson(target));
  }
}


