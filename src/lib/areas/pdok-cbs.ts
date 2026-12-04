import pLimit from "p-limit";
import { parseWktPoint } from "@/lib/pdok/locatieserver";
import {
  fetchBagOppervlaktesByIds,
  fetchBrkPerceelOppervlakteM2,
} from "@/lib/pdok/surface-area";
import type {
  AreaBreadcrumb,
  AreaChildItem,
  AreaDetails,
  AreaLevel,
  AreaLinkedParcel,
  AreaStats,
  GeoJsonPolygonGeometry,
  SearchLevelFilter,
  UnifiedSearchResult,
} from "./types";

const CBS_WB_BASE =
  "https://api.pdok.nl/cbs/wijken-en-buurten-2024/ogc/v1/collections";
const CBS_PC4_BASE =
  "https://api.pdok.nl/cbs/postcode4/ogc/v1/collections/postcode4/items";
const PDOK_FREE_URL =
  "https://api.pdok.nl/bzk/locatieserver/search/v3_1/free";
const PDOK_SUGGEST_URL =
  "https://api.pdok.nl/bzk/locatieserver/search/v3_1/suggest";
const PDOK_LOOKUP_URL =
  "https://api.pdok.nl/bzk/locatieserver/search/v3_1/lookup";

const CBS_PC4_LATEST_YEAR = 2024;

interface GeoJsonFeature {
  id?: string | number;
  geometry?: GeoJsonPolygonGeometry | null;
  properties?: Record<string, unknown>;
}

interface GeoJsonFeatureCollection {
  features?: GeoJsonFeature[];
}

function cleanCbsNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  // CBS gebruikt negatieve sentinel-waarden (-99997, -99995) voor ontbrekende data
  if (value < 0) return null;
  return value;
}

function escapeCqlLiteral(input: string): string {
  return input.replace(/'/g, "''").replace(/[%_]/g, "");
}

/**
 * Berekent [minLng, minLat, maxLng, maxLat] en het middelpunt van een GeoJSON Polygon / MultiPolygon.
 */
export function computeGeometryBounds(
  geometry: GeoJsonPolygonGeometry | null | undefined
): {
  bbox: [number, number, number, number];
  centroid: [number, number];
} | null {
  if (!geometry) return null;

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  const visitRing = (ring: number[][]) => {
    for (const pt of ring) {
      const lng = pt[0];
      const lat = pt[1];
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  };

  if (geometry.type === "Polygon") {
    for (const ring of geometry.coordinates as number[][][]) {
      visitRing(ring);
    }
  } else if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates as number[][][][]) {
      for (const ring of poly) {
        visitRing(ring);
      }
    }
  }

  if (!Number.isFinite(minLng)) return null;

  return {
    bbox: [minLng, minLat, maxLng, maxLat],
    centroid: [(minLng + maxLng) / 2, (minLat + maxLat) / 2],
  };
}

/**
 * Vereenvoudigt zeer gedetailleerde CBS-polygonen (bijv. gemeentegrenzen met duizenden vertices)
 * met een snelle stride-decimatie zodat de GeoJSON klein blijft voor opslag en 60fps MapLibre rendering.
 */
function decimateRing(ring: number[][], maxVertices: number): number[][] {
  if (ring.length <= maxVertices) return ring;
  const step = Math.ceil(ring.length / maxVertices);
  const out: number[][] = [];
  for (let i = 0; i < ring.length - 1; i += step) {
    out.push([
      Math.round(ring[i][0] * 1e5) / 1e5,
      Math.round(ring[i][1] * 1e5) / 1e5,
    ]);
  }
  const first = out[0];
  if (first) {
    out.push([first[0], first[1]]);
  }
  return out.length >= 4 ? out : ring;
}

export function simplifyGeometry(
  geometry: GeoJsonPolygonGeometry | null | undefined,
  maxVerticesPerRing = 160
): GeoJsonPolygonGeometry | null {
  if (!geometry) return null;

  if (geometry.type === "Polygon") {
    const coords = (geometry.coordinates as number[][][]).map((ring) =>
      decimateRing(ring, maxVerticesPerRing)
    );
    return { type: "Polygon", coordinates: coords };
  }

  const coords = (geometry.coordinates as number[][][][]).map((poly) =>
    poly.map((ring) => decimateRing(ring, maxVerticesPerRing))
  );
  return { type: "MultiPolygon", coordinates: coords };
}

/**
 * Bouwt een strakke afgeronde bounding-polygon rond BAG-adressen van een Postcode 6 gebied.
 */
function buildPolygonFromPoints(
  points: [number, number][]
): {
  geometry: GeoJsonPolygonGeometry;
  bbox: [number, number, number, number];
  centroid: [number, number];
} | null {
  if (points.length === 0) return null;

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  let sumLng = 0;
  let sumLat = 0;

  for (const [lng, lat] of points) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    sumLng += lng;
    sumLat += lat;
  }

  // Kleine marge (~22 meter) zodat ook een enkele straat / adresreeks een zichtbaar PC6-kader vormt
  const padLng = 0.00032;
  const padLat = 0.0002;
  const bMinLng = minLng - padLng;
  const bMaxLng = maxLng + padLng;
  const bMinLat = minLat - padLat;
  const bMaxLat = maxLat + padLat;

  const geometry: GeoJsonPolygonGeometry = {
    type: "Polygon",
    coordinates: [
      [
        [bMinLng, bMinLat],
        [bMaxLng, bMinLat],
        [bMaxLng, bMaxLat],
        [bMinLng, bMaxLat],
        [bMinLng, bMinLat],
      ],
    ],
  };

  return {
    geometry,
    bbox: [bMinLng, bMinLat, bMaxLng, bMaxLat],
    centroid: [sumLng / points.length, sumLat / points.length],
  };
}

async function fetchJsonSafe<T>(
  url: string,
  signal?: AbortSignal,
  revalidate = 600
): Promise<T | null> {
  try {
    const res = await fetch(url, {
      method: "GET",
      signal,
      headers: { Accept: "application/geo+json, application/json" },
      next: { revalidate },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// =============================================================================
// 1. Unified Hierarchical Search (Stad -> Wijk -> Buurt -> PC4 -> PC6 -> Adres)
// =============================================================================

export async function searchAreaHierarchy(
  rawQuery: string,
  levelFilter: SearchLevelFilter = "all",
  signal?: AbortSignal
): Promise<UnifiedSearchResult[]> {
  const query = rawQuery.trim();
  if (query.length < 2) return [];

  const compactUpper = query.replace(/\s+/g, "").toUpperCase();
  const isPc4Exact = /^\d{4}$/.test(compactUpper);
  const isPc6Like = /^\d{4}[A-Z]{1,2}$/.test(compactUpper);
  const isDigitsOnly = /^\d{2,4}$/.test(compactUpper);
  const escaped = escapeCqlLiteral(query);

  const shouldSearchGemeente =
    !isDigitsOnly &&
    !isPc6Like &&
    (levelFilter === "all" || levelFilter === "gemeente");
  const shouldSearchWijk =
    !isDigitsOnly &&
    !isPc6Like &&
    (levelFilter === "all" || levelFilter === "wijk");
  const shouldSearchBuurt =
    !isDigitsOnly &&
    !isPc6Like &&
    (levelFilter === "all" || levelFilter === "buurt");
  const shouldSearchPc4 =
    isPc4Exact && (levelFilter === "all" || levelFilter === "postcode4");
  const shouldSearchPc6 =
    (isPc4Exact || isPc6Like || levelFilter === "postcode6") &&
    (levelFilter === "all" || levelFilter === "postcode6");
  const shouldSearchPdokAdres =
    levelFilter === "all" || levelFilter === "adres" || levelFilter === "straat";

  const tasks: Promise<UnifiedSearchResult[]>[] = [];

  // A. CBS 2024 Gemeenten (Steden)
  if (shouldSearchGemeente) {
    tasks.push(
      (async () => {
        const params = new URLSearchParams({
          f: "json",
          limit: levelFilter === "gemeente" ? "16" : "8",
          filter: `CASEI(gemeentenaam) LIKE CASEI('%${escaped}%')`,
        });
        const data = await fetchJsonSafe<GeoJsonFeatureCollection>(
          `${CBS_WB_BASE}/gemeenten/items?${params.toString()}`,
          signal,
          3600
        );
        const byCode = new Map<string, UnifiedSearchResult>();
        for (const f of data?.features ?? []) {
          const code = String(f.properties?.gemeentecode ?? "");
          const name = String(f.properties?.gemeentenaam ?? "");
          const isWater = String(f.properties?.water ?? "").toUpperCase() === "JA";
          if (!code || !name || isWater) continue;
          if (!byCode.has(code)) {
            byCode.set(code, {
              id: `area:gemeente:${code}`,
              kind: "area",
              level: "gemeente",
              code,
              title: name,
              subtitle: `Gemeente · ${code}`,
              woningvoorraad: cleanCbsNumber(f.properties?.woningvoorraad),
            });
          }
        }
        const out = Array.from(byCode.values());
        // Sorteer exacte / prefix matches eerst
        const qLower = query.toLowerCase();
        out.sort((a, b) => {
          const aStarts = a.title.toLowerCase().startsWith(qLower) ? 0 : 1;
          const bStarts = b.title.toLowerCase().startsWith(qLower) ? 0 : 1;
          return aStarts - bStarts || a.title.localeCompare(b.title, "nl");
        });
        return out.slice(0, levelFilter === "gemeente" ? 8 : 3);
      })()
    );
  }

  // B. CBS 2024 Wijken
  if (shouldSearchWijk) {
    tasks.push(
      (async () => {
        const params = new URLSearchParams({
          f: "json",
          limit: levelFilter === "wijk" ? "8" : "4",
          filter: `CASEI(wijknaam) LIKE CASEI('%${escaped}%')`,
        });
        const data = await fetchJsonSafe<GeoJsonFeatureCollection>(
          `${CBS_WB_BASE}/wijken/items?${params.toString()}`,
          signal,
          3600
        );
        const out: UnifiedSearchResult[] = [];
        for (const f of data?.features ?? []) {
          const code = String(f.properties?.wijkcode ?? "");
          const name = String(f.properties?.wijknaam ?? "");
          const gemeente = String(f.properties?.gemeentenaam ?? "");
          if (!code || !name || name.toLowerCase() === "groot water") continue;
          out.push({
            id: `area:wijk:${code}`,
            kind: "area",
            level: "wijk",
            code,
            title: name,
            subtitle: gemeente ? `Wijk · ${gemeente}` : "Wijk",
            woningvoorraad: cleanCbsNumber(f.properties?.woningvoorraad),
          });
        }
        return out;
      })()
    );
  }

  // C. CBS 2024 Buurten
  if (shouldSearchBuurt) {
    tasks.push(
      (async () => {
        const params = new URLSearchParams({
          f: "json",
          limit: levelFilter === "buurt" ? "8" : "3",
          filter: `CASEI(buurtnaam) LIKE CASEI('%${escaped}%')`,
        });
        const data = await fetchJsonSafe<GeoJsonFeatureCollection>(
          `${CBS_WB_BASE}/buurten/items?${params.toString()}`,
          signal,
          3600
        );
        const out: UnifiedSearchResult[] = [];
        for (const f of data?.features ?? []) {
          const code = String(f.properties?.buurtcode ?? "");
          const name = String(f.properties?.buurtnaam ?? "");
          const gemeente = String(f.properties?.gemeentenaam ?? "");
          if (!code || !name) continue;
          out.push({
            id: `area:buurt:${code}`,
            kind: "area",
            level: "buurt",
            code,
            title: name,
            subtitle: gemeente ? `Buurt · ${gemeente}` : "Buurt",
            woningvoorraad: cleanCbsNumber(f.properties?.woningvoorraad),
          });
        }
        return out;
      })()
    );
  }

  // D. CBS 2024 Postcode 4 (exact 4 cijfers, bijv. "1012")
  if (shouldSearchPc4) {
    tasks.push(
      (async () => {
        const params = new URLSearchParams({
          f: "json",
          postcode: compactUpper,
          jaarcode: String(CBS_PC4_LATEST_YEAR),
          limit: "1",
        });
        const [cbsData, pdokSample] = await Promise.all([
          fetchJsonSafe<GeoJsonFeatureCollection>(
            `${CBS_PC4_BASE}?${params.toString()}`,
            signal,
            3600
          ),
          fetchJsonSafe<{
            response?: {
              docs?: Array<{ woonplaatsnaam?: string; gemeentenaam?: string }>;
            };
          }>(
            `${PDOK_FREE_URL}?${new URLSearchParams({
              q: `postcode:${compactUpper}*`,
              fq: "type:postcode",
              rows: "1",
              fl: "woonplaatsnaam,gemeentenaam",
            }).toString()}`,
            signal,
            3600
          ),
        ]);

        const feat = cbsData?.features?.[0];
        if (!feat) return [];

        const city =
          pdokSample?.response?.docs?.[0]?.woonplaatsnaam ??
          pdokSample?.response?.docs?.[0]?.gemeentenaam ??
          "";

        return [
          {
            id: `area:postcode4:PC4-${compactUpper}`,
            kind: "area",
            level: "postcode4",
            code: compactUpper,
            title: `Postcode ${compactUpper}`,
            subtitle: city ? `Postcode 4 · ${city}` : "Postcode 4 gebied",
            woningvoorraad: cleanCbsNumber(feat.properties?.aantal_woningen),
          },
        ];
      })()
    );
  }

  // E. PDOK Postcode 6 (bijv. "1012JS" of binnen "1012")
  if (shouldSearchPc6) {
    tasks.push(
      (async () => {
        const qExpr = isPc4Exact
          ? `postcode:${compactUpper}*`
          : isPc6Like
            ? `postcode:${compactUpper}*`
            : query;
        const params = new URLSearchParams({
          q: qExpr,
          fq: "type:postcode",
          rows: levelFilter === "postcode6" ? "8" : "4",
          fl: "id,postcode,straatnaam,woonplaatsnaam,weergavenaam",
        });
        const data = await fetchJsonSafe<{
          response?: {
            docs?: Array<{
              id: string;
              postcode?: string;
              straatnaam?: string;
              woonplaatsnaam?: string;
              weergavenaam?: string;
            }>;
          };
        }>(`${PDOK_FREE_URL}?${params.toString()}`, signal, 600);

        const seen = new Set<string>();
        const out: UnifiedSearchResult[] = [];
        for (const doc of data?.response?.docs ?? []) {
          const pc6 = (doc.postcode ?? "").toUpperCase();
          if (!pc6 || seen.has(pc6)) continue;
          seen.add(pc6);
          out.push({
            id: `area:postcode6:PC6-${pc6}`,
            kind: "area",
            level: "postcode6",
            code: pc6,
            title: pc6,
            subtitle: [doc.straatnaam, doc.woonplaatsnaam]
              .filter(Boolean)
              .join(", ") || doc.weergavenaam || "Postcode 6",
          });
        }
        return out;
      })()
    );
  }

  // F. PDOK Locatieserver Adressen, Percelen & Straten
  if (shouldSearchPdokAdres) {
    tasks.push(
      (async () => {
        const fq =
          levelFilter === "straat"
            ? "type:weg"
            : levelFilter === "adres"
              ? "type:(adres OR perceel)"
              : "type:(adres OR perceel OR weg)";
        const params = new URLSearchParams({
          q: query,
          rows: levelFilter === "adres" || levelFilter === "straat" ? "8" : "6",
          fq,
          bq: "type:adres^2.0 type:weg^1.8 type:perceel^1.6",
        });
        const data = await fetchJsonSafe<{
          response?: {
            docs?: Array<{
              id: string;
              type: string;
              weergavenaam: string;
            }>;
          };
        }>(`${PDOK_SUGGEST_URL}?${params.toString()}`, signal, 300);

        return (data?.response?.docs ?? []).map((doc) => {
          if (doc.type === "weg") {
            const streetCode = `STR-${doc.id}`;
            return {
              id: `area:straat:${streetCode}`,
              kind: "area" as const,
              level: "straat" as const,
              code: streetCode,
              title: doc.weergavenaam,
              subtitle: "Straat · Koopsom-bundel mogelijk",
            };
          }
          return {
            id: `pdok:${doc.id}`,
            kind: "pdok" as const,
            level: (doc.type === "perceel" ? "perceel" : "adres") as
              | "adres"
              | "perceel",
            code: doc.id,
            title: doc.weergavenaam,
            subtitle:
              doc.type === "perceel" ? "Kadastraal perceel" : "BAG-adres",
            pdokId: doc.id,
          };
        });
      })()
    );
  }

  const settled = await Promise.all(tasks);
  return settled.flat();
}

// =============================================================================
// 2. Area Lookup (exacte CBS/PDOK geometrie, breadcrumbs & statistieken)
// =============================================================================

export async function lookupAreaDetails(
  level: AreaLevel,
  rawCode: string,
  signal?: AbortSignal
): Promise<AreaDetails | null> {
  const code = rawCode.trim().toUpperCase();
  if (!code) return null;

  if (level === "gemeente") {
    const params = new URLSearchParams({
      f: "json",
      limit: "5",
      gemeentecode: code,
    });
    const data = await fetchJsonSafe<GeoJsonFeatureCollection>(
      `${CBS_WB_BASE}/gemeenten/items?${params.toString()}`,
      signal,
      86400
    );
    const features = data?.features ?? [];
    const feat =
      features.find(
        (f) => String(f.properties?.water ?? "").toUpperCase() === "NEE"
      ) ??
      features.find(
        (f) => cleanCbsNumber(f.properties?.woningvoorraad) != null
      ) ??
      features[0];
    if (!feat) return null;

    const geometry = simplifyGeometry(feat.geometry, 220);
    const bounds = computeGeometryBounds(geometry);
    if (!bounds) return null;

    const name = String(feat.properties?.gemeentenaam ?? code);
    const stats: AreaStats = {
      woningvoorraad: cleanCbsNumber(feat.properties?.woningvoorraad),
      aantalInwoners: cleanCbsNumber(feat.properties?.aantal_inwoners),
      gemiddeldeWozEuro: cleanCbsNumber(feat.properties?.gemiddelde_woningwaarde)
        ? Number(feat.properties?.gemiddelde_woningwaarde) * 1000
        : null,
    };

    return {
      areaCode: code,
      level: "gemeente",
      name,
      subtitle: `Gemeente · ${code}`,
      parentCode: null,
      parentName: null,
      gemeenteCode: code,
      gemeenteName: name,
      breadcrumbs: [{ level: "gemeente", code, name }],
      centroidLngLat: bounds.centroid,
      bbox: bounds.bbox,
      geometry,
      stats,
    };
  }

  if (level === "wijk") {
    const params = new URLSearchParams({
      f: "json",
      limit: "1",
      wijkcode: code,
    });
    const data = await fetchJsonSafe<GeoJsonFeatureCollection>(
      `${CBS_WB_BASE}/wijken/items?${params.toString()}`,
      signal,
      86400
    );
    const feat = data?.features?.[0];
    if (!feat) return null;

    const geometry = simplifyGeometry(feat.geometry, 160);
    const bounds = computeGeometryBounds(geometry);
    if (!bounds) return null;

    const name = String(feat.properties?.wijknaam ?? code);
    const gemeenteCode = String(feat.properties?.gemeentecode ?? "") || null;
    const gemeenteName = String(feat.properties?.gemeentenaam ?? "") || null;
    const wozK = cleanCbsNumber(feat.properties?.gemiddelde_woningwaarde);

    const breadcrumbs: AreaBreadcrumb[] = [];
    if (gemeenteCode && gemeenteName) {
      breadcrumbs.push({
        level: "gemeente",
        code: gemeenteCode,
        name: gemeenteName,
      });
    }
    breadcrumbs.push({ level: "wijk", code, name });

    return {
      areaCode: code,
      level: "wijk",
      name,
      subtitle: gemeenteName ? `Wijk · ${gemeenteName}` : "Wijk",
      parentCode: gemeenteCode,
      parentName: gemeenteName,
      gemeenteCode,
      gemeenteName,
      breadcrumbs,
      centroidLngLat: bounds.centroid,
      bbox: bounds.bbox,
      geometry,
      stats: {
        woningvoorraad: cleanCbsNumber(feat.properties?.woningvoorraad),
        aantalInwoners: cleanCbsNumber(feat.properties?.aantal_inwoners),
        gemiddeldeWozEuro: wozK != null ? wozK * 1000 : null,
      },
    };
  }

  if (level === "buurt") {
    const params = new URLSearchParams({
      f: "json",
      limit: "1",
      buurtcode: code,
    });
    const data = await fetchJsonSafe<GeoJsonFeatureCollection>(
      `${CBS_WB_BASE}/buurten/items?${params.toString()}`,
      signal,
      86400
    );
    const feat = data?.features?.[0];
    if (!feat) return null;

    const geometry = simplifyGeometry(feat.geometry, 150);
    const bounds = computeGeometryBounds(geometry);
    if (!bounds) return null;

    const name = String(feat.properties?.buurtnaam ?? code);
    const wijkCode = String(feat.properties?.wijkcode ?? "") || null;
    const gemeenteCode = String(feat.properties?.gemeentecode ?? "") || null;
    const gemeenteName = String(feat.properties?.gemeentenaam ?? "") || null;
    const wozK = cleanCbsNumber(feat.properties?.gemiddelde_woningwaarde);

    // Haal de wijknaam op voor volledige CBS-breadcrumb (Gemeente > Wijk > Buurt)
    let wijkName: string | null = null;
    if (wijkCode) {
      const wData = await fetchJsonSafe<GeoJsonFeatureCollection>(
        `${CBS_WB_BASE}/wijken/items?${new URLSearchParams({
          f: "json",
          limit: "1",
          wijkcode: wijkCode,
        }).toString()}`,
        signal,
        86400
      );
      wijkName = String(wData?.features?.[0]?.properties?.wijknaam ?? "") || null;
    }

    const breadcrumbs: AreaBreadcrumb[] = [];
    if (gemeenteCode && gemeenteName) {
      breadcrumbs.push({
        level: "gemeente",
        code: gemeenteCode,
        name: gemeenteName,
      });
    }
    if (wijkCode && wijkName) {
      breadcrumbs.push({ level: "wijk", code: wijkCode, name: wijkName });
    }
    breadcrumbs.push({ level: "buurt", code, name });

    return {
      areaCode: code,
      level: "buurt",
      name,
      subtitle: [wijkName, gemeenteName].filter(Boolean).join(", ") || "Buurt",
      parentCode: wijkCode ?? gemeenteCode,
      parentName: wijkName ?? gemeenteName,
      gemeenteCode,
      gemeenteName,
      breadcrumbs,
      centroidLngLat: bounds.centroid,
      bbox: bounds.bbox,
      geometry,
      stats: {
        woningvoorraad: cleanCbsNumber(feat.properties?.woningvoorraad),
        aantalInwoners: cleanCbsNumber(feat.properties?.aantal_inwoners),
        gemiddeldeWozEuro: wozK != null ? wozK * 1000 : null,
      },
    };
  }

  if (level === "postcode4") {
    const pc4Digits = code.replace(/^PC4-/, "");
    const [cbsData, pdokSample] = await Promise.all([
      fetchJsonSafe<GeoJsonFeatureCollection>(
        `${CBS_PC4_BASE}?${new URLSearchParams({
          f: "json",
          postcode: pc4Digits,
          jaarcode: String(CBS_PC4_LATEST_YEAR),
          limit: "1",
        }).toString()}`,
        signal,
        86400
      ),
      fetchJsonSafe<{
        response?: {
          docs?: Array<{
            woonplaatsnaam?: string;
            gemeentenaam?: string;
            gemeentecode?: string;
          }>;
        };
      }>(
        `${PDOK_FREE_URL}?${new URLSearchParams({
          q: `postcode:${pc4Digits}*`,
          fq: "type:postcode",
          rows: "1",
          fl: "woonplaatsnaam,gemeentenaam,gemeentecode",
        }).toString()}`,
        signal,
        86400
      ),
    ]);

    const feat = cbsData?.features?.[0];
    if (!feat) return null;

    const geometry = simplifyGeometry(feat.geometry, 160);
    const bounds = computeGeometryBounds(geometry);
    if (!bounds) return null;

    const sampleDoc = pdokSample?.response?.docs?.[0];
    const gemeenteName =
      sampleDoc?.gemeentenaam ?? sampleDoc?.woonplaatsnaam ?? null;
    const rawGemCode = sampleDoc?.gemeentecode;
    const gemeenteCode = rawGemCode
      ? rawGemCode.startsWith("GM")
        ? rawGemCode
        : `GM${rawGemCode}`
      : null;

    const breadcrumbs: AreaBreadcrumb[] = [];
    if (gemeenteCode && gemeenteName) {
      breadcrumbs.push({
        level: "gemeente",
        code: gemeenteCode,
        name: gemeenteName,
      });
    }
    breadcrumbs.push({
      level: "postcode4",
      code: pc4Digits,
      name: `Postcode ${pc4Digits}`,
    });

    const wozK = cleanCbsNumber(feat.properties?.gemiddelde_woz_waarde_woning);

    return {
      areaCode: `PC4-${pc4Digits}`,
      level: "postcode4",
      name: `Postcode ${pc4Digits}`,
      subtitle: gemeenteName ? `Postcode 4 · ${gemeenteName}` : "Postcode 4",
      parentCode: gemeenteCode,
      parentName: gemeenteName,
      gemeenteCode,
      gemeenteName,
      breadcrumbs,
      centroidLngLat: bounds.centroid,
      bbox: bounds.bbox,
      geometry,
      stats: {
        woningvoorraad: cleanCbsNumber(feat.properties?.aantal_woningen),
        aantalInwoners: cleanCbsNumber(feat.properties?.aantal_inwoners),
        gemiddeldeWozEuro: wozK != null ? wozK * 1000 : null,
      },
    };
  }

  if (level === "straat") {
    const rawWegId = rawCode.trim().replace(/^STR-/i, "").toLowerCase();
    const lookupRes = await fetchJsonSafe<{
      response?: {
        docs?: Array<{
          id?: string;
          straatnaam?: string;
          woonplaatsnaam?: string;
          gemeentenaam?: string;
          gemeentecode?: string;
          centroide_ll?: string;
        }>;
      };
    }>(
      `${PDOK_LOOKUP_URL}?${new URLSearchParams({ id: rawWegId }).toString()}`,
      signal,
      3600
    );

    const wegDoc = lookupRes?.response?.docs?.[0];
    const straatnaam = wegDoc?.straatnaam;
    const woonplaatsnaam = wegDoc?.woonplaatsnaam;
    if (!straatnaam) return null;

    const safeStreet = straatnaam.replace(/"/g, "");
    const safeCity = (woonplaatsnaam ?? "").replace(/"/g, "");
    const addrParams = new URLSearchParams({
      q: "*:*",
      rows: "100",
      fl: "weergavenaam,gekoppeld_perceel,centroide_ll,postcode,huis_nlt,huisnummer,adresseerbaarobject_id",
    });
    addrParams.append("fq", "type:adres");
    addrParams.append("fq", `straatnaam:"${safeStreet}"`);
    if (safeCity) {
      addrParams.append("fq", `woonplaatsnaam:"${safeCity}"`);
    }

    const addrRes = await fetchJsonSafe<{
      response?: {
        numFound?: number;
        docs?: Array<{
          weergavenaam?: string;
          gekoppeld_perceel?: string[];
          centroide_ll?: string;
          postcode?: string;
          huis_nlt?: string;
          huisnummer?: number;
          adresseerbaarobject_id?: string;
        }>;
      };
    }>(`${PDOK_FREE_URL}?${addrParams.toString()}`, signal, 3600);

    const addrDocs = addrRes?.response?.docs ?? [];
    const points: [number, number][] = [];
    const linkedByParcelCode = new Map<string, AreaLinkedParcel>();

    for (const doc of addrDocs) {
      const pt = parseWktPoint(doc.centroide_ll);
      if (pt) points.push(pt);
      for (const rawParcelCode of doc.gekoppeld_perceel ?? []) {
        const pCode = rawParcelCode.trim();
        if (!pCode || linkedByParcelCode.has(pCode) || !pt) continue;
        linkedByParcelCode.set(pCode, {
          kadastraleAanduiding: pCode,
          bagAdres: doc.weergavenaam ?? straatnaam,
          postcode: doc.postcode,
          huisnummer:
            doc.huis_nlt ??
            (doc.huisnummer ? String(doc.huisnummer) : undefined),
          adresseerbaarobjectId: doc.adresseerbaarobject_id,
          centroidLngLat: pt,
        });
      }
    }

    const fallbackPt = parseWktPoint(wegDoc?.centroide_ll);
    if (points.length === 0 && fallbackPt) {
      points.push(fallbackPt);
    }

    const polyInfo = buildPolygonFromPoints(points);
    if (!polyInfo) return null;

    const gemeenteName = wegDoc?.gemeentenaam ?? woonplaatsnaam ?? null;
    const rawGemCode = wegDoc?.gemeentecode;
    const gemeenteCode = rawGemCode
      ? rawGemCode.startsWith("GM")
        ? rawGemCode
        : `GM${rawGemCode}`
      : null;

    const areaCode = `STR-${rawWegId}`;
    const breadcrumbs: AreaBreadcrumb[] = [];
    if (gemeenteCode && gemeenteName) {
      breadcrumbs.push({
        level: "gemeente",
        code: gemeenteCode,
        name: gemeenteName,
      });
    }
    breadcrumbs.push({ level: "straat", code: areaCode, name: straatnaam });

    return {
      areaCode,
      level: "straat",
      name: straatnaam,
      subtitle: woonplaatsnaam ?? gemeenteName ?? "Straat",
      parentCode: gemeenteCode,
      parentName: gemeenteName,
      gemeenteCode,
      gemeenteName,
      breadcrumbs,
      centroidLngLat: polyInfo.centroid,
      bbox: polyInfo.bbox,
      geometry: polyInfo.geometry,
      stats: {
        woningvoorraad: addrRes?.response?.numFound ?? addrDocs.length,
      },
      linkedParcels: Array.from(linkedByParcelCode.values()),
    };
  }

  // Postcode 6 (via PDOK Locatieserver BAG adressen + gekoppelde percelen)
  const pc6 = code.replace(/^PC6-/, "");
  const pc4Digits = pc6.slice(0, 4);

  const [pcDocRes, addrRes] = await Promise.all([
    fetchJsonSafe<{
      response?: {
        docs?: Array<{
          straatnaam?: string;
          woonplaatsnaam?: string;
          gemeentenaam?: string;
          gemeentecode?: string;
          centroide_ll?: string;
        }>;
      };
    }>(
      `${PDOK_FREE_URL}?${new URLSearchParams({
        q: `postcode:${pc6}`,
        fq: "type:postcode",
        rows: "1",
        fl: "straatnaam,woonplaatsnaam,gemeentenaam,gemeentecode,centroide_ll",
      }).toString()}`,
      signal,
      3600
    ),
    fetchJsonSafe<{
      response?: {
        numFound?: number;
        docs?: Array<{
          weergavenaam?: string;
          gekoppeld_perceel?: string[];
          centroide_ll?: string;
          postcode?: string;
          huis_nlt?: string;
          huisnummer?: number;
        }>;
      };
    }>(
      `${PDOK_FREE_URL}?${new URLSearchParams({
        q: `postcode:${pc6}`,
        fq: "type:adres",
        rows: "100",
        fl: "weergavenaam,gekoppeld_perceel,centroide_ll,postcode,huis_nlt,huisnummer",
      }).toString()}`,
      signal,
      3600
    ),
  ]);

  const pcDoc = pcDocRes?.response?.docs?.[0];
  const addrDocs = addrRes?.response?.docs ?? [];
  if (!pcDoc && addrDocs.length === 0) return null;

  const points: [number, number][] = [];
  const linkedByParcelCode = new Map<string, AreaLinkedParcel>();

  for (const doc of addrDocs) {
    const pt = parseWktPoint(doc.centroide_ll);
    if (pt) points.push(pt);

    const parcelCodes = doc.gekoppeld_perceel ?? [];
    for (const rawParcelCode of parcelCodes) {
      const pCode = rawParcelCode.trim();
      if (!pCode || linkedByParcelCode.has(pCode) || !pt) continue;
      linkedByParcelCode.set(pCode, {
        kadastraleAanduiding: pCode,
        bagAdres: doc.weergavenaam ?? `${pc6}`,
        postcode: doc.postcode ?? pc6,
        huisnummer:
          doc.huis_nlt ?? (doc.huisnummer ? String(doc.huisnummer) : undefined),
        centroidLngLat: pt,
      });
    }
  }

  const fallbackPt = parseWktPoint(pcDoc?.centroide_ll);
  if (points.length === 0 && fallbackPt) {
    points.push(fallbackPt);
  }

  const polyInfo = buildPolygonFromPoints(points);
  if (!polyInfo) return null;

  const gemeenteName = pcDoc?.gemeentenaam ?? pcDoc?.woonplaatsnaam ?? null;
  const rawGemCode = pcDoc?.gemeentecode;
  const gemeenteCode = rawGemCode
    ? rawGemCode.startsWith("GM")
      ? rawGemCode
      : `GM${rawGemCode}`
    : null;

  const breadcrumbs: AreaBreadcrumb[] = [];
  if (gemeenteCode && gemeenteName) {
    breadcrumbs.push({
      level: "gemeente",
      code: gemeenteCode,
      name: gemeenteName,
    });
  }
  if (/^\d{4}$/.test(pc4Digits)) {
    breadcrumbs.push({
      level: "postcode4",
      code: pc4Digits,
      name: `Postcode ${pc4Digits}`,
    });
  }
  breadcrumbs.push({ level: "postcode6", code: pc6, name: pc6 });

  const subtitle =
    [pcDoc?.straatnaam, pcDoc?.woonplaatsnaam].filter(Boolean).join(", ") ||
    "Postcode 6";

  return {
    areaCode: `PC6-${pc6}`,
    level: "postcode6",
    name: pc6,
    subtitle,
    parentCode: `PC4-${pc4Digits}`,
    parentName: `Postcode ${pc4Digits}`,
    gemeenteCode,
    gemeenteName,
    breadcrumbs,
    centroidLngLat: polyInfo.centroid,
    bbox: polyInfo.bbox,
    geometry: polyInfo.geometry,
    stats: {
      woningvoorraad: addrRes?.response?.numFound ?? addrDocs.length,
    },
    linkedParcels: Array.from(linkedByParcelCode.values()),
  };
}

// =============================================================================
// 3. Drill-Down Children (Gemeente -> Wijken, Wijk -> Buurten, PC4 -> PC6, PC6 -> Adressen)
// =============================================================================

export async function fetchAreaChildren(
  level: AreaLevel,
  rawCode: string,
  signal?: AbortSignal
): Promise<AreaChildItem[]> {
  const code = rawCode.trim().toUpperCase();

  if (level === "gemeente") {
    const params = new URLSearchParams({
      f: "json",
      gemeentecode: code,
      limit: "100",
    });
    const data = await fetchJsonSafe<GeoJsonFeatureCollection>(
      `${CBS_WB_BASE}/wijken/items?${params.toString()}`,
      signal,
      86400
    );
    return (data?.features ?? [])
      .map((f) => {
        const wijkCode = String(f.properties?.wijkcode ?? "");
        const wijkNaam = String(f.properties?.wijknaam ?? "");
        return {
          areaCode: wijkCode,
          level: "wijk" as const,
          name: wijkNaam,
          subtitle: wijkCode,
          woningvoorraad: cleanCbsNumber(f.properties?.woningvoorraad),
        };
      })
      .filter(
        (item) =>
          item.areaCode &&
          item.name &&
          item.name.toLowerCase() !== "groot water"
      )
      .sort((a, b) => a.name.localeCompare(b.name, "nl"));
  }

  if (level === "wijk") {
    const params = new URLSearchParams({
      f: "json",
      wijkcode: code,
      limit: "100",
    });
    const data = await fetchJsonSafe<GeoJsonFeatureCollection>(
      `${CBS_WB_BASE}/buurten/items?${params.toString()}`,
      signal,
      86400
    );
    return (data?.features ?? [])
      .map((f) => {
        const buurtCode = String(f.properties?.buurtcode ?? "");
        const buurtNaam = String(f.properties?.buurtnaam ?? "");
        return {
          areaCode: buurtCode,
          level: "buurt" as const,
          name: buurtNaam,
          subtitle: buurtCode,
          woningvoorraad: cleanCbsNumber(f.properties?.woningvoorraad),
        };
      })
      .filter((item) => item.areaCode && item.name)
      .sort((a, b) => a.name.localeCompare(b.name, "nl"));
  }

  if (level === "postcode4") {
    const pc4Digits = code.replace(/^PC4-/, "");
    const params = new URLSearchParams({
      q: `postcode:${pc4Digits}*`,
      fq: "type:postcode",
      rows: "60",
      fl: "postcode,straatnaam,woonplaatsnaam",
    });
    const data = await fetchJsonSafe<{
      response?: {
        docs?: Array<{
          postcode?: string;
          straatnaam?: string;
          woonplaatsnaam?: string;
        }>;
      };
    }>(`${PDOK_FREE_URL}?${params.toString()}`, signal, 3600);

    const seen = new Set<string>();
    const out: AreaChildItem[] = [];
    for (const doc of data?.response?.docs ?? []) {
      const pc6 = (doc.postcode ?? "").toUpperCase();
      if (!pc6 || seen.has(pc6)) continue;
      seen.add(pc6);
      out.push({
        areaCode: pc6,
        level: "postcode6",
        name: pc6,
        subtitle: doc.straatnaam ?? doc.woonplaatsnaam ?? undefined,
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, "nl"));
  }

  if (level === "straat") {
    const rawWegId = rawCode.trim().replace(/^STR-/i, "").toLowerCase();
    const lookupRes = await fetchJsonSafe<{
      response?: {
        docs?: Array<{
          straatnaam?: string;
          woonplaatsnaam?: string;
        }>;
      };
    }>(
      `${PDOK_LOOKUP_URL}?${new URLSearchParams({ id: rawWegId }).toString()}`,
      signal,
      3600
    );
    const wegDoc = lookupRes?.response?.docs?.[0];
    if (!wegDoc?.straatnaam) return [];

    const params = new URLSearchParams({
      q: "*:*",
      rows: "60",
      fl: "postcode,straatnaam,woonplaatsnaam",
    });
    params.append("fq", "type:postcode");
    params.append("fq", `straatnaam:"${wegDoc.straatnaam.replace(/"/g, "")}"`);
    if (wegDoc.woonplaatsnaam) {
      params.append(
        "fq",
        `woonplaatsnaam:"${wegDoc.woonplaatsnaam.replace(/"/g, "")}"`
      );
    }

    const data = await fetchJsonSafe<{
      response?: {
        docs?: Array<{
          postcode?: string;
          straatnaam?: string;
          woonplaatsnaam?: string;
        }>;
      };
    }>(`${PDOK_FREE_URL}?${params.toString()}`, signal, 3600);

    const seen = new Set<string>();
    const out: AreaChildItem[] = [];
    for (const doc of data?.response?.docs ?? []) {
      const pc6 = (doc.postcode ?? "").toUpperCase();
      if (!pc6 || seen.has(pc6)) continue;
      seen.add(pc6);
      out.push({
        areaCode: `PC6-${pc6}`,
        level: "postcode6",
        name: pc6,
        subtitle: doc.straatnaam ?? doc.woonplaatsnaam ?? undefined,
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, "nl"));
  }

  if (level === "postcode6") {
    const pc6 = code.replace(/^PC6-/, "");
    const params = new URLSearchParams({
      q: `postcode:${pc6}`,
      fq: "type:adres",
      rows: "50",
      fl: "id,weergavenaam,gekoppeld_perceel,centroide_ll",
    });
    const data = await fetchJsonSafe<{
      response?: {
        docs?: Array<{
          id: string;
          weergavenaam?: string;
          gekoppeld_perceel?: string[];
          centroide_ll?: string;
        }>;
      };
    }>(`${PDOK_FREE_URL}?${params.toString()}`, signal, 3600);

    return (data?.response?.docs ?? [])
      .filter((d) => d.weergavenaam)
      .map((d) => ({
        areaCode: d.id,
        level: "adres" as const,
        name: d.weergavenaam ?? pc6,
        subtitle: d.gekoppeld_perceel?.[0],
        pdokId: d.id,
        centroidLngLat: parseWktPoint(d.centroide_ll) ?? undefined,
        linkedParcelCodes: d.gekoppeld_perceel ?? [],
      }));
  }

  return [];
}

// =============================================================================
// 4. Percelen ophalen binnen een willekeurig gebied (Stad, Wijk, Buurt, PC4, PC6, Straat)
// =============================================================================

export async function fetchAreaParcels(options: {
  level: AreaLevel;
  code: string;
  query?: string;
  start?: number;
  limit?: number;
  signal?: AbortSignal;
}): Promise<{
  parcels: AreaLinkedParcel[];
  totalFound: number;
  hasMore: boolean;
}> {
  const { level, query, start = 0, limit = 40, signal } = options;
  const rawCode = options.code.trim();
  const code = rawCode.toUpperCase();

  const extraFqs: string[] = [];
  if (level === "gemeente") {
    const gemNum = code.replace(/^GM/, "");
    extraFqs.push(`gemeentecode:${gemNum}`);
  } else if (level === "wijk") {
    extraFqs.push(`wijkcode:${code}`);
  } else if (level === "buurt") {
    extraFqs.push(`buurtcode:${code}`);
  } else if (level === "postcode4") {
    const pc4 = code.replace(/^PC4-/, "");
    extraFqs.push(`postcode:${pc4}*`);
  } else if (level === "postcode6") {
    const pc6 = code.replace(/^PC6-/, "");
    extraFqs.push(`postcode:${pc6}`);
  } else if (level === "straat") {
    const rawWegId = rawCode.replace(/^STR-/i, "").toLowerCase();
    const lookupRes = await fetchJsonSafe<{
      response?: {
        docs?: Array<{
          straatnaam?: string;
          woonplaatsnaam?: string;
        }>;
      };
    }>(
      `${PDOK_LOOKUP_URL}?${new URLSearchParams({ id: rawWegId }).toString()}`,
      signal,
      3600
    );
    const wegDoc = lookupRes?.response?.docs?.[0];
    if (!wegDoc?.straatnaam) {
      return { parcels: [], totalFound: 0, hasMore: false };
    }
    extraFqs.push(`straatnaam:"${wegDoc.straatnaam.replace(/"/g, "")}"`);
    if (wegDoc.woonplaatsnaam) {
      extraFqs.push(
        `woonplaatsnaam:"${wegDoc.woonplaatsnaam.replace(/"/g, "")}"`
      );
    }
  }

  if (extraFqs.length === 0) {
    return { parcels: [], totalFound: 0, hasMore: false };
  }

  // Vraag iets meer BAG-adressen op zodat na deduplicatie per perceel een volle set overblijft
  const fetchRows = Math.min(100, Math.max(limit * 2, 60));
  const params = new URLSearchParams({
    q: query && query.trim().length >= 2 ? query.trim() : "*:*",
    rows: String(fetchRows),
    start: String(start),
    fl: "weergavenaam,gekoppeld_perceel,centroide_ll,postcode,huis_nlt,huisnummer,adresseerbaarobject_id",
  });
  params.append("fq", "type:adres");
  for (const fq of extraFqs) {
    params.append("fq", fq);
  }

  const data = await fetchJsonSafe<{
    response?: {
      numFound?: number;
      docs?: Array<{
        weergavenaam?: string;
        gekoppeld_perceel?: string[];
        centroide_ll?: string;
        postcode?: string;
        huis_nlt?: string;
        huisnummer?: number;
        adresseerbaarobject_id?: string;
      }>;
    };
  }>(`${PDOK_FREE_URL}?${params.toString()}`, signal, 600);

  const docs = data?.response?.docs ?? [];
  const totalFound = data?.response?.numFound ?? 0;

  const byParcelCode = new Map<string, AreaLinkedParcel>();
  for (const doc of docs) {
    const pt = parseWktPoint(doc.centroide_ll);
    if (!pt) continue;
    for (const rawParcel of doc.gekoppeld_perceel ?? []) {
      const pCode = rawParcel.trim();
      if (!pCode || byParcelCode.has(pCode)) continue;
      byParcelCode.set(pCode, {
        kadastraleAanduiding: pCode,
        bagAdres: doc.weergavenaam ?? pCode,
        postcode: doc.postcode,
        huisnummer:
          doc.huis_nlt ?? (doc.huisnummer ? String(doc.huisnummer) : undefined),
        adresseerbaarobjectId: doc.adresseerbaarobject_id,
        centroidLngLat: pt,
      });
      if (byParcelCode.size >= limit) break;
    }
    if (byParcelCode.size >= limit) break;
  }

  const parcels = Array.from(byParcelCode.values());

  // Verrijk parallel: 1-2 gebatchte BAG WFS calls voor binnenruimte-m² + BRK perceel-m²
  const bagIds = parcels
    .map((p) => p.adresseerbaarobjectId)
    .filter((id): id is string => Boolean(id));

  const brkLimit = pLimit(8);
  const [bagAreaMap, brkAreas] = await Promise.all([
    fetchBagOppervlaktesByIds(bagIds, signal),
    Promise.all(
      parcels.map((p) =>
        brkLimit(() =>
          fetchBrkPerceelOppervlakteM2(p.kadastraleAanduiding, signal)
        )
      )
    ),
  ]);

  for (let i = 0; i < parcels.length; i++) {
    const p = parcels[i];
    p.perceelOppervlakteM2 = brkAreas[i] ?? null;
    p.woonOppervlakteM2 = p.adresseerbaarobjectId
      ? (bagAreaMap.get(p.adresseerbaarobjectId) ?? null)
      : null;
  }

  return {
    parcels,
    totalFound,
    hasMore: start + docs.length < totalFound,
  };
}

