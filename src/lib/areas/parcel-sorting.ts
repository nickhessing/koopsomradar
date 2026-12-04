import type { PortfolioParcelItem } from "@/lib/data/types";
import type { AreaLevel, GeoJsonPolygonGeometry } from "./types";
import {
  getEffectiveTransactionDate,
  isDateInPeriod,
  isPeriodFilterActive,
  type PeriodFilterValue,
} from "@/lib/period-filter";

export interface AreaParcelDiscoveryItem {
  kadastraleAanduiding: string;
  bagAdres: string;
  postcode?: string;
  huisnummer?: string;
  adresseerbaarobjectId?: string;
  perceelOppervlakteM2?: number | null;
  woonOppervlakteM2?: number | null;
  latestTransactiedatum?: string | null;
  centroidLngLat: [number, number];
}

export type AreaParcelTier =
  | "bought_mutation"
  | "bought"
  | "mutation"
  | "area_parcel";

export interface PrioritizedAreaParcel {
  kadastraleAanduiding: string;
  bagAdres: string;
  postcode: string | null;
  huisnummer: string | null;
  perceelOppervlakteM2: number | null;
  woonOppervlakteM2: number | null;
  bouwjaar?: number | null;
  gebruiksdoel?: string | null;
  woningtype?: string | null;
  energielabel?: string | null;
  energielabelGeldigTot?: string | null;
  omschrijving?: string | null;
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  wozHistory?: Array<{ peildatum: string; waardeEuro: number }>;
  wozFetchedAt?: string | null;
  centroidLngLat: [number, number];
  tier: AreaParcelTier;
  isFollowed: boolean;
  unlockedKoopsomCents: number | null;
  unlockedTransactiedatum: string | null;
  latestTransactiedatum: string | null;
  hasUnreadMutation: boolean;
  actualiteitRechtensituatie: string | null;
}

export interface PrioritizedAreaParcelGroup {
  tier: AreaParcelTier;
  label: string;
  items: PrioritizedAreaParcel[];
}

export const TIER_ORDER: Record<AreaParcelTier, number> = {
  bought_mutation: 1,
  bought: 2,
  mutation: 3,
  area_parcel: 4,
};

export const TIER_LABELS: Record<AreaParcelTier, string> = {
  bought_mutation: "Eerder gekocht · nieuwe mutatie",
  bought: "Eerder gekocht",
  mutation: "Mutatie in dit gebied",
  area_parcel: "Alle percelen in dit gebied",
};

/**
 * Ray-casting point-in-ring check in [lng, lat].
 */
function pointInRing(point: [number, number], ring: number[][]): boolean {
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + Number.EPSILON) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonCoords(
  point: [number, number],
  rings: number[][][]
): boolean {
  if (rings.length === 0) return false;
  if (!pointInRing(point, rings[0])) return false;
  // Eventuele gaten (inner rings) uitsluiten
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(point, rings[i])) return false;
  }
  return true;
}

export function isPointInGeometry(
  point: [number, number],
  geometry: GeoJsonPolygonGeometry | null | undefined,
  bbox?: [number, number, number, number]
): boolean {
  if (bbox) {
    const [minLng, minLat, maxLng, maxLat] = bbox;
    if (
      point[0] < minLng ||
      point[0] > maxLng ||
      point[1] < minLat ||
      point[1] > maxLat
    ) {
      return false;
    }
  }
  if (!geometry) return Boolean(bbox);

  if (geometry.type === "Polygon") {
    return pointInPolygonCoords(point, geometry.coordinates as number[][][]);
  }
  const polys = geometry.coordinates as number[][][][];
  for (const poly of polys) {
    if (pointInPolygonCoords(point, poly)) return true;
  }
  return false;
}

/**
 * Controleert of een portefeuille-perceel binnen een geselecteerd gebied valt
 * (via postcode-match voor PC4/PC6 én exacte point-in-polygon voor alle CBS-lagen).
 */
export function isParcelInsideArea(
  parcel: Pick<PortfolioParcelItem, "centroidLngLat" | "postcode">,
  area: {
    areaCode: string;
    level: AreaLevel;
    geometry: GeoJsonPolygonGeometry | null;
    bbox: [number, number, number, number];
  }
): boolean {
  const pcClean = (parcel.postcode ?? "").replace(/\s+/g, "").toUpperCase();
  if (area.level === "postcode6") {
    const pc6 = area.areaCode.replace(/^PC6-/, "").toUpperCase();
    if (pcClean && pcClean === pc6) return true;
  } else if (area.level === "postcode4") {
    const pc4 = area.areaCode.replace(/^PC4-/, "").toUpperCase();
    if (pcClean && pcClean.startsWith(pc4)) return true;
  }

  return isPointInGeometry(parcel.centroidLngLat, area.geometry, area.bbox);
}

/**
 * Combineert gebruikers-portefeuillepercelen binnen een gebied met live PDOK-percelen
 * in de exacte 4-traps prioriteitsvolgorde:
 * 1. Eerder gekocht + nieuwe mutatie
 * 2. Eerder gekocht (ontgrendeld)
 * 3. Mutatie in dit gebied (nog niet gekocht)
 * 4. Alle overige percelen in dit gebied
 */
export function buildPrioritizedAreaParcels(params: {
  area: {
    areaCode: string;
    level: AreaLevel;
    geometry: GeoJsonPolygonGeometry | null;
    bbox: [number, number, number, number];
  };
  portfolioParcels: PortfolioParcelItem[];
  discoveredParcels: AreaParcelDiscoveryItem[];
  ephemeralUnlocks?: Record<
    string,
    {
      koopsomCents: number;
      transactiedatum: string | null;
      perceelOppervlakteM2?: number | null;
      woonOppervlakteM2?: number | null;
      wozWaardeEuro?: number | null;
      wozPeildatum?: string | null;
    }
  >;
  searchFilter?: string;
  periodFilter?: PeriodFilterValue;
}): {
  all: PrioritizedAreaParcel[];
  groups: PrioritizedAreaParcelGroup[];
  counts: Record<AreaParcelTier, number>;
} {
  const {
    area,
    portfolioParcels,
    discoveredParcels,
    ephemeralUnlocks = {},
    searchFilter = "",
    periodFilter,
  } = params;

  const portfolioByCode = new Map<string, PortfolioParcelItem>();
  for (const p of portfolioParcels) {
    portfolioByCode.set(p.kadastraleAanduiding, p);
  }

  const discoveredByCode = new Map<string, AreaParcelDiscoveryItem>();
  for (const d of discoveredParcels) {
    discoveredByCode.set(d.kadastraleAanduiding, d);
  }

  const merged = new Map<string, PrioritizedAreaParcel>();

  const classify = (item: {
    unlockedKoopsomCents: number | null;
    hasUnreadMutation: boolean;
  }): AreaParcelTier => {
    if (item.unlockedKoopsomCents != null && item.hasUnreadMutation) {
      return "bought_mutation";
    }
    if (item.unlockedKoopsomCents != null) {
      return "bought";
    }
    if (item.hasUnreadMutation) {
      return "mutation";
    }
    return "area_parcel";
  };

  // 1. Voeg eerst alle eigen portefeuille-percelen toe die binnen dit gebied vallen
  for (const p of portfolioParcels) {
    if (!isParcelInsideArea(p, area)) continue;
    const ephem = ephemeralUnlocks[p.kadastraleAanduiding];
    const disc = discoveredByCode.get(p.kadastraleAanduiding);
    const unlockedKoopsomCents =
      ephem?.koopsomCents ?? p.unlockedKoopsomCents ?? null;
    const unlockedTransactiedatum =
      ephem?.transactiedatum ?? p.unlockedTransactiedatum ?? null;
    const latestTransactiedatum =
      p.latestTransactiedatum ??
      disc?.latestTransactiedatum ??
      unlockedTransactiedatum ??
      null;
    const hasUnreadMutation = ephem ? false : p.hasUnreadMutation;

    merged.set(p.kadastraleAanduiding, {
      kadastraleAanduiding: p.kadastraleAanduiding,
      bagAdres: p.bagAdres ?? p.kadastraleAanduiding,
      postcode: p.postcode,
      huisnummer: p.huisnummer,
      perceelOppervlakteM2:
        p.perceelOppervlakteM2 ??
        ephem?.perceelOppervlakteM2 ??
        disc?.perceelOppervlakteM2 ??
        null,
      woonOppervlakteM2:
        p.woonOppervlakteM2 ??
        ephem?.woonOppervlakteM2 ??
        disc?.woonOppervlakteM2 ??
        null,
      bouwjaar: p.bouwjaar ?? null,
      gebruiksdoel: p.gebruiksdoel ?? null,
      woningtype: p.woningtype ?? null,
      energielabel: p.energielabel ?? null,
      energielabelGeldigTot: p.energielabelGeldigTot ?? null,
      omschrijving: p.omschrijving ?? null,
      wozWaardeEuro: ephem?.wozWaardeEuro ?? p.wozWaardeEuro ?? null,
      wozPeildatum: ephem?.wozPeildatum ?? p.wozPeildatum ?? null,
      wozHistory: p.wozHistory,
      wozFetchedAt: p.wozFetchedAt ?? null,
      centroidLngLat: p.centroidLngLat,
      tier: classify({ unlockedKoopsomCents, hasUnreadMutation }),
      isFollowed: p.isFollowed,
      unlockedKoopsomCents,
      unlockedTransactiedatum,
      latestTransactiedatum,
      hasUnreadMutation,
      actualiteitRechtensituatie: p.actualiteitRechtensituatie,
    });
  }

  // 2. Voeg live PDOK-percelen uit dit gebied toe (en verrijk indien al in portefeuille)
  for (const d of discoveredParcels) {
    if (merged.has(d.kadastraleAanduiding)) continue;
    const existingPortfolio = portfolioByCode.get(d.kadastraleAanduiding);
    const ephem = ephemeralUnlocks[d.kadastraleAanduiding];

    const unlockedKoopsomCents =
      ephem?.koopsomCents ?? existingPortfolio?.unlockedKoopsomCents ?? null;
    const unlockedTransactiedatum =
      ephem?.transactiedatum ??
      existingPortfolio?.unlockedTransactiedatum ??
      null;
    const latestTransactiedatum =
      existingPortfolio?.latestTransactiedatum ??
      d.latestTransactiedatum ??
      unlockedTransactiedatum ??
      null;
    const hasUnreadMutation = ephem
      ? false
      : (existingPortfolio?.hasUnreadMutation ?? false);

    merged.set(d.kadastraleAanduiding, {
      kadastraleAanduiding: d.kadastraleAanduiding,
      bagAdres: existingPortfolio?.bagAdres ?? d.bagAdres,
      postcode: existingPortfolio?.postcode ?? d.postcode ?? null,
      huisnummer: existingPortfolio?.huisnummer ?? d.huisnummer ?? null,
      perceelOppervlakteM2:
        existingPortfolio?.perceelOppervlakteM2 ??
        ephem?.perceelOppervlakteM2 ??
        d.perceelOppervlakteM2 ??
        null,
      woonOppervlakteM2:
        existingPortfolio?.woonOppervlakteM2 ??
        ephem?.woonOppervlakteM2 ??
        d.woonOppervlakteM2 ??
        null,
      bouwjaar: existingPortfolio?.bouwjaar ?? null,
      gebruiksdoel: existingPortfolio?.gebruiksdoel ?? null,
      woningtype: existingPortfolio?.woningtype ?? null,
      energielabel: existingPortfolio?.energielabel ?? null,
      energielabelGeldigTot: existingPortfolio?.energielabelGeldigTot ?? null,
      omschrijving: existingPortfolio?.omschrijving ?? null,
      wozWaardeEuro:
        ephem?.wozWaardeEuro ?? existingPortfolio?.wozWaardeEuro ?? null,
      wozPeildatum:
        ephem?.wozPeildatum ?? existingPortfolio?.wozPeildatum ?? null,
      wozHistory: existingPortfolio?.wozHistory,
      wozFetchedAt: existingPortfolio?.wozFetchedAt ?? null,
      centroidLngLat: d.centroidLngLat,
      tier: classify({ unlockedKoopsomCents, hasUnreadMutation }),
      isFollowed: existingPortfolio?.isFollowed ?? false,
      unlockedKoopsomCents,
      unlockedTransactiedatum,
      latestTransactiedatum,
      hasUnreadMutation,
      actualiteitRechtensituatie:
        existingPortfolio?.actualiteitRechtensituatie ?? null,
    });
  }

  const q = searchFilter.trim().toLowerCase();
  const filterByPeriod = Boolean(periodFilter && isPeriodFilterActive(periodFilter));
  const list = Array.from(merged.values())
    .filter((item) => {
      if (filterByPeriod && periodFilter) {
        const effDate = getEffectiveTransactionDate(item);
        if (!isDateInPeriod(effDate, periodFilter)) return false;
      }
      if (!q) return true;
      return (
        item.bagAdres.toLowerCase().includes(q) ||
        item.kadastraleAanduiding.toLowerCase().includes(q) ||
        (item.postcode ?? "").toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      const diff = TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
      if (diff !== 0) return diff;
      // Binnen tier 4: gevolgde percelen bovenaan, daarna alfabetisch op adres
      if (a.isFollowed !== b.isFollowed) {
        return Number(b.isFollowed) - Number(a.isFollowed);
      }
      return a.bagAdres.localeCompare(b.bagAdres, "nl");
    });

  const counts: Record<AreaParcelTier, number> = {
    bought_mutation: 0,
    bought: 0,
    mutation: 0,
    area_parcel: 0,
  };

  const buckets = new Map<AreaParcelTier, PrioritizedAreaParcel[]>();
  for (const item of list) {
    counts[item.tier]++;
    const arr = buckets.get(item.tier) ?? [];
    arr.push(item);
    buckets.set(item.tier, arr);
  }

  const orderedTiers: AreaParcelTier[] = [
    "bought_mutation",
    "bought",
    "mutation",
    "area_parcel",
  ];

  const groups: PrioritizedAreaParcelGroup[] = orderedTiers
    .filter((t) => (buckets.get(t)?.length ?? 0) > 0)
    .map((t) => ({
      tier: t,
      label: TIER_LABELS[t],
      items: buckets.get(t)!,
    }));

  return { all: list, groups, counts };
}
