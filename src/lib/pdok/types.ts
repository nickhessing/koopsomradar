export interface PdokSuggestDoc {
  id: string;
  type: "adres" | "perceel" | "weg" | "postcode" | "woonplaats" | "gemeente" | string;
  weergavenaam: string;
  adrestype?: string;
  score: number;
}

export interface PdokSuggestResponse {
  response: {
    numFound: number;
    docs: PdokSuggestDoc[];
  };
  highlighting?: Record<string, { suggest?: string[] }>;
}

export interface PdokLookupDoc {
  id: string;
  type: string;
  weergavenaam: string;
  centroide_ll?: string;
  centroide_rd?: string;
  gekoppeld_perceel?: string[];
  kadastrale_aanduiding?: string;
  straatnaam?: string;
  huisnummer?: number;
  huisletter?: string;
  huisnummertoevoeging?: string;
  huis_nlt?: string;
  postcode?: string;
  woonplaatsnaam?: string;
  gemeentenaam?: string;
  provincienaam?: string;
  nummeraanduiding_id?: string;
  adresseerbaarobject_id?: string;
  /** Verrijkt vanuit BRK / BAG */
  perceelOppervlakteM2?: number | null;
  woonOppervlakteM2?: number | null;
}

export interface PdokLookupResponse {
  response: {
    numFound: number;
    docs: PdokLookupDoc[];
  };
}

export interface SelectedParcel {
  kadastraleAanduiding: string;
  identificatieLokaalId?: string;
  kadastraleGemeente?: string;
  akrGemeenteCode?: string;
  sectie?: string;
  perceelnummer?: number;
  /** Kadastrale perceeloppervlakte in m² (BRK) */
  oppervlakte?: number;
  /** Gebruiksoppervlakte / binnenruimte in m² (BAG verblijfsobject) */
  woonOppervlakteM2?: number | null;
  adresseerbaarobjectId?: string;
  soortGrootte?: string;
  bagAdres?: string;
  postcode?: string;
  huisnummer?: string;
  /** Laatste geregistreerde transactiedatum (YYYY-MM-DD) via Altum ping */
  latestTransactiedatum?: string | null;
  /** Bouwjaar uit BAG pand */
  bouwjaar?: number | null;
  /** BAG gebruiksdoel (bijv. woonfunctie) */
  gebruiksdoel?: string | null;
  /** Woning-/gebouwtype (RVO EP-Online) */
  woningtype?: string | null;
  /** Officieel Nederlands energielabel (A++++ t/m G) */
  energielabel?: string | null;
  /** Vervaldatum energielabel (ISO YYYY-MM-DD) */
  energielabelGeldigTot?: string | null;
  /** Gegenereerde feitelijke perceelomschrijving */
  omschrijving?: string | null;
  /** Officiële WOZ-waarde in hele euro's (opgehaald bij volgen/ontgrendelen) */
  wozWaardeEuro?: number | null;
  /** WOZ-waardepeildatum (ISO YYYY-MM-DD) */
  wozPeildatum?: string | null;
  centroidLngLat: [number, number];
  centroidMercator: { x: number; y: number };
  selectedAt: number;
  /** Optimistic UI status (Fase 1 lokale demo-status, Fase 2 gekoppeld aan API) */
  optimisticFollowed?: boolean;
}
