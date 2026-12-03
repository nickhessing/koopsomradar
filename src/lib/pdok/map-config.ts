import type {
  ExpressionSpecification,
  Map as MapLibreMap,
  MapGeoJSONFeature,
  StyleSpecification,
} from "maplibre-gl";
import { lngLatToWebMercator } from "@/lib/utils";
import type { SelectedParcel } from "./types";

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

export const BRK_LAYER_IDS = {
  PERCEEL_FILL: "brk-perceel-fill",
  PAND_LINE: "brk-pand-line",
  GRENS_VOORLOPIG: "brk-grens-voorlopig",
  GRENS_DEFINITIEF: "brk-grens-definitief",
  PERCEEL_SELECTED_OUTLINE: "brk-perceel-selected-outline",
  PERCEEL_LABEL: "brk-perceel-label",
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
  { label: "Amsterdam", center: [4.8937, 52.3733] as [number, number], zoom: 17.2 },
  { label: "Utrecht", center: [5.1214, 52.0907] as [number, number], zoom: 17.2 },
  { label: "Rotterdam", center: [4.4777, 51.9244] as [number, number], zoom: 17.2 },
  { label: "Den Haag", center: [4.3113, 52.0786] as [number, number], zoom: 17.2 },
] as const;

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

/**
 * Bouwt een client-side MapLibre fill-color expressie op basis van geselecteerde
 * en gevolgde percelen + GPU hover feature-state.
 */
export function buildParcelFillColorExpression(
  selectedIds: string[],
  followedIds: string[]
): ExpressionSpecification {
  const cases: unknown[] = ["case"];

  if (followedIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", followedIds]],
      "#1d4ed8"
    );
  }

  if (selectedIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", selectedIds]],
      "#2563eb"
    );
  }

  cases.push(
    ["boolean", ["feature-state", "hover"], false],
    "#3b82f6",
    "rgba(37, 99, 235, 0)"
  );

  return cases as ExpressionSpecification;
}

export function buildParcelFillOpacityExpression(
  selectedIds: string[],
  followedIds: string[]
): ExpressionSpecification {
  const cases: unknown[] = ["case"];

  if (followedIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", followedIds]],
      0.32
    );
  }

  if (selectedIds.length > 0) {
    cases.push(
      ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", selectedIds]],
      0.26
    );
  }

  cases.push(
    ["boolean", ["feature-state", "hover"], false],
    0.16,
    0.0
  );

  return cases as ExpressionSpecification;
}

export function buildSelectedOutlineFilter(
  selectedIds: string[],
  followedIds: string[]
): ExpressionSpecification {
  const combined = Array.from(new Set([...selectedIds, ...followedIds]));
  if (combined.length === 0) {
    return ["==", KADASTRALE_AANDUIDING_EXPR, "__NONE__"];
  }
  return ["in", KADASTRALE_AANDUIDING_EXPR, ["literal", combined]];
}

/**
 * Haalt het officiële PDOK BRT / Luchtfoto style JSON op en verrijkt deze met
 * de Luchtfoto WMTS rasterlaag indien luchtfoto-modus actief is.
 */
export async function loadBasemapStyle(
  mode: BasemapMode,
  signal?: AbortSignal
): Promise<StyleSpecification> {
  const styleUrl =
    mode === "luchtfoto"
      ? PDOK_ENDPOINTS.BRT_LUCHTFOTO_LABELS_STYLE
      : PDOK_ENDPOINTS.BRT_STANDARD_STYLE;

  const response = await fetch(styleUrl, { signal });
  if (!response.ok) {
    throw new Error(`Kon PDOK kaartstijl niet laden (${response.status})`);
  }

  const style = (await response.json()) as StyleSpecification;

  if (mode === "luchtfoto") {
    // PDOK's `luchtfoto_labels` style bevat ongeldige `fill-opacity` keys op
    // `line`/`symbol`-lagen; MapLibre v6 weigert deze strikt. We filteren tot
    // schone symbol-labels (zonder ongeldige fill-properties) bovenop de HR-luchtfoto.
    const cleanLabelLayers = (style.layers ?? [])
      .filter((layer) => layer.type === "symbol")
      .map((layer) => {
        if (!("paint" in layer) || !layer.paint) return layer;
        const sanitizedPaint = { ...(layer.paint as Record<string, unknown>) };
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

  return style;
}

/**
 * Voegt de PDOK BRK Kadastrale Kaart vector tiles bron en alle interactieve
 * perceel-, grens-, pand- en nummerlagen toe aan de MapLibre instantie.
 */
export function ensureBrkCadastralLayers(
  map: MapLibreMap,
  basemapMode: BasemapMode,
  selectedIds: string[],
  followedIds: string[]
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
        "fill-color": buildParcelFillColorExpression(selectedIds, followedIds),
        "fill-opacity": buildParcelFillOpacityExpression(selectedIds, followedIds),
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
      filter: buildSelectedOutlineFilter(selectedIds, followedIds),
      paint: {
        "line-color": isAerial ? "#60a5fa" : "#1d4ed8",
        "line-width": ["interpolate", ["linear"], ["zoom"], 16, 2.0, 18, 2.8, 20, 3.4],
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
 * Werkt de GPU paint & filter expressies bij zonder de kaartstijl te herladen (0ms).
 */
export function syncParcelSelectionLayers(
  map: MapLibreMap,
  selectedIds: string[],
  followedIds: string[]
) {
  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_FILL)) {
    map.setPaintProperty(
      BRK_LAYER_IDS.PERCEEL_FILL,
      "fill-color",
      buildParcelFillColorExpression(selectedIds, followedIds)
    );
    map.setPaintProperty(
      BRK_LAYER_IDS.PERCEEL_FILL,
      "fill-opacity",
      buildParcelFillOpacityExpression(selectedIds, followedIds)
    );
  }

  if (map.getLayer(BRK_LAYER_IDS.PERCEEL_SELECTED_OUTLINE)) {
    map.setFilter(
      BRK_LAYER_IDS.PERCEEL_SELECTED_OUTLINE,
      buildSelectedOutlineFilter(selectedIds, followedIds)
    );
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
