export type AreaLevel =
  | "gemeente"
  | "wijk"
  | "buurt"
  | "postcode4"
  | "postcode6"
  | "straat";

export type SearchLevelFilter = "all" | AreaLevel | "adres";

export const AREA_LEVEL_META: Record<
  AreaLevel,
  {
    label: string;
    shortLabel: string;
    pluralLabel: string;
    childLabel: string | null;
    order: number;
  }
> = {
  gemeente: {
    label: "Stad / Gemeente",
    shortLabel: "Stad",
    pluralLabel: "Steden & gemeenten",
    childLabel: "Wijken",
    order: 1,
  },
  wijk: {
    label: "Wijk",
    shortLabel: "Wijk",
    pluralLabel: "Wijken",
    childLabel: "Buurten",
    order: 2,
  },
  buurt: {
    label: "Buurt",
    shortLabel: "Buurt",
    pluralLabel: "Buurten",
    childLabel: null,
    order: 3,
  },
  postcode4: {
    label: "Postcode 4",
    shortLabel: "PC4",
    pluralLabel: "Postcode 4",
    childLabel: "Postcode 6",
    order: 4,
  },
  postcode6: {
    label: "Postcode 6",
    shortLabel: "PC6",
    pluralLabel: "Postcode 6",
    childLabel: "Adressen",
    order: 5,
  },
  straat: {
    label: "Straat",
    shortLabel: "Straat",
    pluralLabel: "Straten",
    childLabel: "Postcode 6",
    order: 6,
  },
};

export interface GeoJsonPolygonGeometry {
  type: "Polygon" | "MultiPolygon";
  coordinates: number[][][] | number[][][][];
}

export interface AreaStats {
  woningvoorraad?: number | null;
  aantalInwoners?: number | null;
  gemiddeldeWozEuro?: number | null;
}

export interface AreaLinkedParcel {
  kadastraleAanduiding: string;
  bagAdres: string;
  postcode?: string;
  huisnummer?: string;
  adresseerbaarobjectId?: string;
  perceelOppervlakteM2?: number | null;
  woonOppervlakteM2?: number | null;
  centroidLngLat: [number, number];
}

export interface AreaBreadcrumb {
  level: AreaLevel;
  code: string;
  name: string;
}

export interface AreaDetails {
  areaCode: string;
  level: AreaLevel;
  name: string;
  subtitle: string;
  parentCode: string | null;
  parentName: string | null;
  gemeenteCode: string | null;
  gemeenteName: string | null;
  breadcrumbs: AreaBreadcrumb[];
  centroidLngLat: [number, number];
  /** [minLng, minLat, maxLng, maxLat] */
  bbox: [number, number, number, number];
  geometry: GeoJsonPolygonGeometry | null;
  stats: AreaStats;
  /** Voor PC6: gekoppelde BAG-adressen en kadastrale percelen */
  linkedParcels?: AreaLinkedParcel[];
}

export interface AreaChildItem {
  areaCode: string;
  level: AreaLevel | "adres";
  name: string;
  subtitle?: string;
  woningvoorraad?: number | null;
  /** Alleen voor level === "adres" (bijv. binnen PC6) */
  pdokId?: string;
  centroidLngLat?: [number, number];
  linkedParcelCodes?: string[];
}

export interface FollowedAreaItem {
  id: string;
  areaCode: string;
  level: AreaLevel;
  name: string;
  subtitle: string;
  parentCode: string | null;
  parentName: string | null;
  gemeenteCode: string | null;
  gemeenteName: string | null;
  centroidLngLat: [number, number];
  bbox: [number, number, number, number];
  geometry: GeoJsonPolygonGeometry | null;
  stats: AreaStats;
  followedAt: string;
}

export interface UnifiedSearchResult {
  id: string;
  kind: "area" | "pdok";
  /** Gebruik voor groepering in de dropdown */
  level: AreaLevel | "weg" | "adres" | "perceel";
  code: string;
  title: string;
  subtitle: string;
  woningvoorraad?: number | null;
  /** Alleen voor kind === "pdok" */
  pdokId?: string;
}
