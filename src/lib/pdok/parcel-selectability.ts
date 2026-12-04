/**
 * Bepaalt client-side (0ms netwerkvertraging) of een kadastraal perceel een
 * bebouwd/verhandelbaar object betreft (woning, appartement, bedrijfspand,
 * garage/bijgebouw) in plaats van een niet-verhandelbaar openbaar object
 * zoals een straat, stoep, watergang, rotonde, spoorbaan, park of berm.
 *
 * Werking:
 * De PDOK BRK Kadastrale Kaart vector tiles leveren in dezelfde tegel zowel
 * `source-layer: "perceel"` (kadastrale percelen) als `source-layer: "pand"`
 * (officiële BAG-bebouwingscontouren). Straten, water, parken en bermen hebben
 * geen betekenisvolle BAG-bebouwing binnen hun perceelgrens.
 */

export interface PolygonGeometryLike {
  type: string;
  coordinates?: unknown;
}

export interface PreparedPolygon {
  /** Ring 0 = buitenring, ring 1..n = gaten (holes) in GeoJSON [lng, lat] */
  rings: number[][][];
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
  approxAreaM2: number;
}

const METERS_PER_DEG_LAT = 111_320;
const GRID_FRACTIONS = [0.1, 0.3, 0.5, 0.7, 0.9] as const;

function metersPerDegLng(latDeg: number): number {
  return METERS_PER_DEG_LAT * Math.max(0.1, Math.cos((latDeg * Math.PI) / 180));
}

function ringApproxAreaM2(ring: number[][]): number {
  if (ring.length < 3) return 0;
  let sumLat = 0;
  for (let i = 0; i < ring.length; i++) {
    sumLat += ring[i][1];
  }
  const midLat = sumLat / ring.length;
  const kx = metersPerDegLng(midLat);
  const ky = METERS_PER_DEG_LAT;

  let area2 = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0] * kx;
    const yi = ring[i][1] * ky;
    const xj = ring[j][0] * kx;
    const yj = ring[j][1] * ky;
    area2 += xj * yi - xi * yj;
  }
  return Math.abs(area2) * 0.5;
}

function prepareSinglePolygon(rawRings: unknown): PreparedPolygon | null {
  if (!Array.isArray(rawRings) || rawRings.length === 0) return null;
  const outer = rawRings[0];
  if (!Array.isArray(outer) || outer.length < 3) return null;

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  const rings: number[][][] = [];
  for (let r = 0; r < rawRings.length; r++) {
    const rawRing = rawRings[r];
    if (!Array.isArray(rawRing) || rawRing.length < 3) continue;
    const cleanRing: number[][] = [];
    for (let i = 0; i < rawRing.length; i++) {
      const pt = rawRing[i];
      if (
        Array.isArray(pt) &&
        pt.length >= 2 &&
        typeof pt[0] === "number" &&
        typeof pt[1] === "number" &&
        Number.isFinite(pt[0]) &&
        Number.isFinite(pt[1])
      ) {
        cleanRing.push([pt[0], pt[1]]);
        if (r === 0) {
          if (pt[0] < minLng) minLng = pt[0];
          if (pt[0] > maxLng) maxLng = pt[0];
          if (pt[1] < minLat) minLat = pt[1];
          if (pt[1] > maxLat) maxLat = pt[1];
        }
      }
    }
    if (cleanRing.length >= 3) {
      rings.push(cleanRing);
    }
  }

  if (rings.length === 0 || !Number.isFinite(minLng)) return null;

  let areaM2 = ringApproxAreaM2(rings[0]);
  for (let r = 1; r < rings.length; r++) {
    areaM2 -= ringApproxAreaM2(rings[r]);
  }

  return {
    rings,
    minLng,
    minLat,
    maxLng,
    maxLat,
    approxAreaM2: Math.max(0, areaM2),
  };
}

/**
 * Extraheert genormaliseerde `PreparedPolygon`-instanties met bbox en oppervlakte
 * uit een GeoJSON Polygon of MultiPolygon.
 */
export function extractPreparedPolygons(
  geometry: PolygonGeometryLike | null | undefined
): PreparedPolygon[] {
  if (!geometry || !geometry.coordinates) return [];

  if (geometry.type === "Polygon") {
    const poly = prepareSinglePolygon(geometry.coordinates);
    return poly ? [poly] : [];
  }

  if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
    const out: PreparedPolygon[] = [];
    for (const rawPoly of geometry.coordinates) {
      const poly = prepareSinglePolygon(rawPoly);
      if (poly) out.push(poly);
    }
    return out;
  }

  return [];
}

function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    const intersects =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Punt-in-polygoon test inclusief ondersteuning voor gaten (holes), zodat
 * bebouwing in het binnengebied van een U-vormig of omsluitend straatperceel
 * nooit als overlap met de straat wordt geteld.
 */
export function pointInPreparedPolygon(
  lng: number,
  lat: number,
  poly: PreparedPolygon
): boolean {
  if (
    lng < poly.minLng ||
    lng > poly.maxLng ||
    lat < poly.minLat ||
    lat > poly.maxLat
  ) {
    return false;
  }
  if (!pointInRing(lng, lat, poly.rings[0])) return false;
  for (let r = 1; r < poly.rings.length; r++) {
    if (pointInRing(lng, lat, poly.rings[r])) {
      return false;
    }
  }
  return true;
}

/**
 * Schat de werkelijke overlappende oppervlakte in m² tussen een perceelpolygoon
 * en een BAG-pandpolygoon. Filtert dunne randoverstekken/geveltoleranties (< 1,2 m)
 * zodat straten die tegen voorgevels aanliggen 0 m² overlap geven.
 */
export function estimatePolygonOverlapM2(
  parcelPoly: PreparedPolygon,
  pandPoly: PreparedPolygon
): number {
  const interMinLng = Math.max(parcelPoly.minLng, pandPoly.minLng);
  const interMaxLng = Math.min(parcelPoly.maxLng, pandPoly.maxLng);
  if (interMaxLng <= interMinLng) return 0;

  const interMinLat = Math.max(parcelPoly.minLat, pandPoly.minLat);
  const interMaxLat = Math.min(parcelPoly.maxLat, pandPoly.maxLat);
  if (interMaxLat <= interMinLat) return 0;

  const midLat = (interMinLat + interMaxLat) * 0.5;
  const widthM = (interMaxLng - interMinLng) * metersPerDegLng(midLat);
  const heightM = (interMaxLat - interMinLat) * METERS_PER_DEG_LAT;

  // Dun overstek / geveltolerantie op straatgrens (< 1,2m of < 4 m²) negeren
  if (widthM < 1.2 || heightM < 1.2) return 0;
  const interBboxAreaM2 = widthM * heightM;
  if (interBboxAreaM2 < 4) return 0;

  let hits = 0;
  const dLng = interMaxLng - interMinLng;
  const dLat = interMaxLat - interMinLat;

  for (let ix = 0; ix < GRID_FRACTIONS.length; ix++) {
    const lng = interMinLng + dLng * GRID_FRACTIONS[ix];
    for (let iy = 0; iy < GRID_FRACTIONS.length; iy++) {
      const lat = interMinLat + dLat * GRID_FRACTIONS[iy];
      if (
        pointInPreparedPolygon(lng, lat, pandPoly) &&
        pointInPreparedPolygon(lng, lat, parcelPoly)
      ) {
        hits++;
      }
    }
  }

  if (hits === 0) return 0;
  const totalSamples = GRID_FRACTIONS.length * GRID_FRACTIONS.length;
  return (hits / totalSamples) * interBboxAreaM2;
}

/**
 * Bepaalt of een kadastraal perceel (mogelijk opgebouwd uit meerdere tegelfragmenten)
 * betekenisvolle BAG-bebouwing bevat en dus selecteerbaar / te volgen / te kopen is.
 */
export function isParcelBuiltWithPand(
  parcelPolys: PreparedPolygon[],
  pandPolys: PreparedPolygon[],
  reportedParcelAreaM2?: number | null
): boolean {
  if (parcelPolys.length === 0 || pandPolys.length === 0) return false;

  // Gecombineerde bbox van alle tegelfragmenten van dit perceel
  let pMinLng = Infinity;
  let pMinLat = Infinity;
  let pMaxLng = -Infinity;
  let pMaxLat = -Infinity;
  let renderedParcelAreaM2 = 0;

  for (const poly of parcelPolys) {
    if (poly.minLng < pMinLng) pMinLng = poly.minLng;
    if (poly.minLat < pMinLat) pMinLat = poly.minLat;
    if (poly.maxLng > pMaxLng) pMaxLng = poly.maxLng;
    if (poly.maxLat > pMaxLat) pMaxLat = poly.maxLat;
    renderedParcelAreaM2 += poly.approxAreaM2;
  }

  const effectiveParcelAreaM2 = Math.max(
    renderedParcelAreaM2,
    typeof reportedParcelAreaM2 === "number" && Number.isFinite(reportedParcelAreaM2)
      ? reportedParcelAreaM2
      : 0
  );

  // Grote openbare percelen (straten, parken, water ≥ 2.500 m²) kunnen incidenteel
  // een klein nutshuisje/transformatorhuisje bevatten; voor echte landgoederen of
  // boerderijen geldt ruim ≥ 25 m² bebouwing.
  const minRequiredAreaM2 = effectiveParcelAreaM2 >= 2500 ? 25 : 8;

  let totalOverlapM2 = 0;
  let maxPandCoverageRatio = 0;

  for (let b = 0; b < pandPolys.length; b++) {
    const pand = pandPolys[b];
    if (
      pand.maxLng <= pMinLng ||
      pand.minLng >= pMaxLng ||
      pand.maxLat <= pMinLat ||
      pand.minLat >= pMaxLat
    ) {
      continue;
    }

    let pandOverlapOnParcel = 0;
    for (let p = 0; p < parcelPolys.length; p++) {
      const overlap = estimatePolygonOverlapM2(parcelPolys[p], pand);
      if (overlap > 0) {
        pandOverlapOnParcel += overlap;
      }
    }

    if (pandOverlapOnParcel > 0) {
      totalOverlapM2 += pandOverlapOnParcel;
      const ratio = pandOverlapOnParcel / Math.max(1, pand.approxAreaM2);
      if (ratio > maxPandCoverageRatio) {
        maxPandCoverageRatio = ratio;
      }

      if (totalOverlapM2 >= minRequiredAreaM2) {
        return true;
      }
    }
  }

  // Klein zelfstandig bijgebouw / garagebox (4–8 m²) dat grotendeels binnen het perceel ligt
  if (
    effectiveParcelAreaM2 < 2500 &&
    totalOverlapM2 >= 4 &&
    maxPandCoverageRatio >= 0.35
  ) {
    return true;
  }

  return false;
}
