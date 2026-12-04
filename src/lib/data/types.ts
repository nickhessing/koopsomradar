export type SubscriptionTier = "free" | "pro";

export const TIER_LIMITS: Record<
  SubscriptionTier,
  { maxFollowedParcels: number; canExportCsv: boolean; label: string }
> = {
  free: {
    maxFollowedParcels: 25,
    canExportCsv: false,
    label: "Gratis",
  },
  pro: {
    maxFollowedParcels: 500,
    canExportCsv: true,
    label: "Pro",
  },
};

export interface UserAccountSummary {
  id: string;
  email: string;
  name: string;
  creditsBalance: number;
  subscriptionTier: SubscriptionTier;
  followedCount: number;
  maxFollowedLimit: number;
  unreadMutationsCount: number;
  canExportCsv: boolean;
  storageMode: "postgis" | "demo";
  kadasterMode: "mock" | "live";
}

export interface WozHistoryPoint {
  /** Waardepeildatum (ISO YYYY-MM-DD, meestal YYYY-01-01) */
  peildatum: string;
  /** Officiële gemeentelijke WOZ-waarde in hele euro's */
  waardeEuro: number;
}

export interface PortfolioParcelItem {
  parcelId: string;
  kadastraleAanduiding: string;
  bagAdres: string | null;
  postcode: string | null;
  huisnummer: string | null;
  /** Kadastrale perceeloppervlakte in m² (BRK) */
  perceelOppervlakteM2: number | null;
  /** Gebruiksoppervlakte / binnenruimte in m² (BAG verblijfsobject) */
  woonOppervlakteM2: number | null;
  /** Officieel 16-cijferig BAG verblijfsobject-ID */
  bagVerblijfsobjectId?: string | null;
  /** Bouwjaar uit BAG pand */
  bouwjaar?: number | null;
  /** Gebruiksdoel uit BAG (bijv. woonfunctie) */
  gebruiksdoel?: string | null;
  /** Woning-/gebouwtype uit RVO EP-Online */
  woningtype?: string | null;
  /** Officieel Nederlands energielabel (A++++ t/m G) uit RVO EP-Online */
  energielabel?: string | null;
  /** Geldigheidsdatum energielabel (ISO YYYY-MM-DD) */
  energielabelGeldigTot?: string | null;
  /** Feitelijke perceelomschrijving op basis van BAG, BRK & EP-Online */
  omschrijving?: string | null;
  /** Officiële gemeentelijke WOZ-waarde in hele euro's (opgehaald bij volgen of kopen) */
  wozWaardeEuro?: number | null;
  /** Waardepeildatum van de laatste WOZ-waarde (ISO YYYY-MM-DD) */
  wozPeildatum?: string | null;
  /** Volledige chronologische WOZ-reeks (oplopend op peildatum) voor tijdfilter & afspelen */
  wozHistory?: WozHistoryPoint[];
  /** Tijdstip waarop WOZ-waarden zijn opgehaald (null = nog in wachtrij voor batch-ophaling) */
  wozFetchedAt?: string | null;
  /** Tijdstip laatste centrale database-verrijking */
  enrichedAt?: string | null;
  centroidLngLat: [number, number];
  centroidMercator: { x: number; y: number };
  /** Uitsluitend gevuld indien door deze gebruiker ontgrendeld (eurocenten) */
  unlockedKoopsomCents: number | null;
  unlockedTransactiedatum: string | null;
  unlockedRechtensituatieDatum: string | null;
  /** Laatste geregistreerde transactiedatum (ISO YYYY-MM-DD) via Altum ping (0 credits) of ontgrendeling */
  latestTransactiedatum: string | null;
  actualiteitRechtensituatie: string | null;
  isFollowed: boolean;
  hasUnreadMutation: boolean;
  followedAt: string | null;
}

export interface ViewportBBox3857 {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface FollowParcelInput {
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
  bagVerblijfsobjectId?: string | null;
  perceelOppervlakteM2?: number | null;
  woonOppervlakteM2?: number | null;
  bouwjaar?: number | null;
  gebruiksdoel?: string | null;
  woningtype?: string | null;
  energielabel?: string | null;
  energielabelGeldigTot?: string | null;
  omschrijving?: string | null;
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  wozHistory?: WozHistoryPoint[];
  latestTransactiedatum?: string | null;
  centroidMercator: { x: number; y: number };
  centroidLngLat?: [number, number];
}

export interface BulkUnlockParcelInput {
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
  bagVerblijfsobjectId?: string | null;
  perceelOppervlakteM2?: number | null;
  woonOppervlakteM2?: number | null;
  centroidMercator?: { x: number; y: number };
  centroidLngLat?: [number, number];
}

export interface BulkUnlockItemResult {
  kadastraleAanduiding: string;
  status: "already_unlocked" | "unlocked_from_cache" | "unlocked_from_kadaster" | "failed";
  creditsCharged: number;
  koopsomCents: number | null;
  transactiedatum: string | null;
  rechtensituatieDatum: string | null;
  perceelOppervlakteM2?: number | null;
  woonOppervlakteM2?: number | null;
  bouwjaar?: number | null;
  gebruiksdoel?: string | null;
  woningtype?: string | null;
  energielabel?: string | null;
  energielabelGeldigTot?: string | null;
  omschrijving?: string | null;
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  wozHistory?: WozHistoryPoint[];
  wozFetchedAt?: string | null;
  error?: string;
}

export interface BulkUnlockResponse {
  creditsChargedTotal: number;
  creditsRefundedTotal: number;
  newCreditsBalance: number;
  alreadyUnlockedCount: number;
  newlyUnlockedCount: number;
  failedCount: number;
  results: BulkUnlockItemResult[];
}
