import {
  AltumTransactionService,
  isLegacyMockTransactionDate,
} from "@/lib/altum/service";
import { AltumWozService } from "@/lib/altum/woz";
import type { WozHistoryPoint } from "@/lib/data/types";
import { EpOnlineService } from "@/lib/ep-online/service";
import { enrichParcelsSurfaceAreasBatch } from "@/lib/pdok/surface-area";
import { buildParcelSummaryText, stripSaleDateSentence } from "./summary";

export { buildParcelSummaryText, stripSaleDateSentence } from "./summary";

/** Maximale leeftijd voordat gedeelde gebouwkenmerken (BAG/EP-Online) opnieuw gecontroleerd worden (30 dagen) */
export const ENRICHMENT_FRESHNESS_MS = 30 * 24 * 60 * 60 * 1000;
/** Maximale leeftijd voordat de gratis transactiedatum-ping opnieuw gecontroleerd wordt (24 uur) */
export const TX_PING_FRESHNESS_MS = 24 * 60 * 60 * 1000;
/** Maximale leeftijd voordat de WOZ-waarde opnieuw gecontroleerd wordt (180 dagen; jaarlijkse gemeentelijke vaststelling) */
export const WOZ_FRESHNESS_MS = 180 * 24 * 60 * 60 * 1000;

export interface CachedParcelEnrichmentRecord {
  kadastraleAanduiding: string;
  bagAdres: string | null;
  postcode: string | null;
  huisnummer: string | null;
  bagVerblijfsobjectId: string | null;
  perceelOppervlakteM2: number | null;
  woonOppervlakteM2: number | null;
  bouwjaar: number | null;
  gebruiksdoel: string | null;
  woningtype: string | null;
  energielabel: string | null;
  energielabelGeldigTot: string | null;
  omschrijving: string | null;
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  wozHistory?: WozHistoryPoint[];
  wozFetchedAt?: string | null;
  latestTransactiedatum: string | null;
  /** True wanneer het perceel een geverifieerde ontgrendeling in parcel_price_history heeft */
  hasVerifiedUnlock?: boolean;
  enrichedAt: string | null;
  lastCheckedAt: string | null;
}

export interface ParcelEnrichmentInput {
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
  bagVerblijfsobjectId?: string | null;
  centroidLngLat?: [number, number] | null;
  perceelOppervlakteM2?: number | null;
  woonOppervlakteM2?: number | null;
}

export interface EnrichedParcelData {
  kadastraleAanduiding: string;
  bagAdres: string | null;
  postcode: string | null;
  huisnummer: string | null;
  bagVerblijfsobjectId: string | null;
  perceelOppervlakteM2: number | null;
  woonOppervlakteM2: number | null;
  bouwjaar: number | null;
  gebruiksdoel: string | null;
  woningtype: string | null;
  energielabel: string | null;
  energielabelGeldigTot: string | null;
  omschrijving: string | null;
  wozWaardeEuro: number | null;
  wozPeildatum: string | null;
  wozHistory: WozHistoryPoint[];
  wozFetchedAt: string | null;
  /** True wanneer Altum WOZ tijdelijk een rate-limit (429) teruggaf */
  wozRateLimited?: boolean;
  wozRetryAfterMs?: number;
  latestTransactiedatum: string | null;
  /** True wanneer een live ping is uitgevoerd zodat de DB ook een NULL-reset mag opslaan */
  pingCheckedLive?: boolean;
  enrichedAt: string;
  lastCheckedAt: string;
  /** True wanneer alle gegevens direct uit de gedeelde database kwamen (0 externe API-calls) */
  fromDatabaseCache: boolean;
}

function isFreshIso(iso: string | null | undefined, maxAgeMs: number): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts < maxAgeMs;
}

/**
 * Database-first perceelverrijking gedeeld over alle gebruikers:
 * 1. Controleert eerst `existingByCode` uit onze eigen database (`parcels` + `parcel_woz_history`).
 * 2. Alleen percelen waarvan kenmerken (BAG/EP-Online), transactiedatum of (uitsluitend bij volgen/kopen)
 *    WOZ-historie ontbreken of verlopen zijn worden eenmalig opgehaald bij de officiële bronnen.
 * 3. Levert complete resultaten terug om direct centraal op te slaan.
 */
export async function enrichParcelsDatabaseFirst(
  inputs: ParcelEnrichmentInput[],
  existingByCode: Map<string, CachedParcelEnrichmentRecord>,
  options?: {
    includeTransactionPing?: boolean;
    /** Haal officiële WOZ-historie op (uitsluitend aanzetten bij volgen of kopen van percelen) */
    includeWoz?: boolean;
    signal?: AbortSignal;
  }
): Promise<Map<string, EnrichedParcelData>> {
  const includePing = options?.includeTransactionPing ?? true;
  const includeWoz = options?.includeWoz ?? false;
  const signal = options?.signal;
  const nowIso = new Date().toISOString();
  const isLiveAltum = AltumTransactionService.getMode() !== "mock";

  const deduped = new Map<string, ParcelEnrichmentInput>();
  for (const item of inputs) {
    const code = item.kadastraleAanduiding.trim().toUpperCase();
    if (code && !deduped.has(code)) {
      deduped.set(code, { ...item, kadastraleAanduiding: code });
    }
  }

  const needStaticEnrichment: ParcelEnrichmentInput[] = [];
  const needTxPing: ParcelEnrichmentInput[] = [];
  const needWoz: ParcelEnrichmentInput[] = [];
  const result = new Map<string, EnrichedParcelData>();

  for (const [code, input] of deduped.entries()) {
    const cached = existingByCode.get(code);
    const legacyMockDateDetected =
      isLiveAltum &&
      Boolean(cached) &&
      !cached!.hasVerifiedUnlock &&
      isLegacyMockTransactionDate(
        code,
        cached!.latestTransactiedatum,
        cached!.lastCheckedAt
      );

    const hasAddressForWoz = Boolean(
      (cached?.postcode && cached?.huisnummer) ||
        (input.postcode && input.huisnummer) ||
        cached?.bagVerblijfsobjectId ||
        input.bagVerblijfsobjectId
    );
    const hasFreshStatic =
      Boolean(cached) &&
      isFreshIso(cached!.enrichedAt, ENRICHMENT_FRESHNESS_MS) &&
      Boolean(cached!.omschrijving) &&
      (!includeWoz || hasAddressForWoz);
    const hasFreshPing =
      !includePing ||
      (Boolean(cached) &&
        !legacyMockDateDetected &&
        isFreshIso(cached!.lastCheckedAt, TX_PING_FRESHNESS_MS));
    const hasCachedHistoryIfValued =
      cached?.wozWaardeEuro == null ||
      (Array.isArray(cached.wozHistory) && cached.wozHistory.length > 0);
    const hasFreshWoz =
      !includeWoz ||
      (Boolean(cached) &&
        isFreshIso(cached!.wozFetchedAt, WOZ_FRESHNESS_MS) &&
        hasCachedHistoryIfValued);

    if (hasFreshStatic && hasFreshPing && hasFreshWoz && cached) {
      result.set(code, {
        kadastraleAanduiding: code,
        bagAdres: cached.bagAdres ?? input.bagAdres ?? null,
        postcode: cached.postcode ?? input.postcode ?? null,
        huisnummer: cached.huisnummer ?? input.huisnummer ?? null,
        bagVerblijfsobjectId:
          cached.bagVerblijfsobjectId ?? input.bagVerblijfsobjectId ?? null,
        perceelOppervlakteM2:
          cached.perceelOppervlakteM2 ?? input.perceelOppervlakteM2 ?? null,
        woonOppervlakteM2:
          cached.woonOppervlakteM2 ?? input.woonOppervlakteM2 ?? null,
        bouwjaar: cached.bouwjaar,
        gebruiksdoel: cached.gebruiksdoel,
        woningtype: cached.woningtype,
        energielabel: cached.energielabel,
        energielabelGeldigTot: cached.energielabelGeldigTot,
        omschrijving: cached.omschrijving,
        wozWaardeEuro: cached.wozWaardeEuro ?? null,
        wozPeildatum: cached.wozPeildatum ?? null,
        wozHistory: cached.wozHistory ?? [],
        wozFetchedAt: cached.wozFetchedAt ?? null,
        latestTransactiedatum: cached.latestTransactiedatum,
        enrichedAt: cached.enrichedAt ?? nowIso,
        lastCheckedAt: cached.lastCheckedAt ?? nowIso,
        fromDatabaseCache: true,
      });
      continue;
    }

    if (!hasFreshStatic) {
      needStaticEnrichment.push({
        ...input,
        bagAdres: input.bagAdres ?? cached?.bagAdres ?? null,
        postcode: input.postcode ?? cached?.postcode ?? null,
        huisnummer: input.huisnummer ?? cached?.huisnummer ?? null,
        bagVerblijfsobjectId:
          input.bagVerblijfsobjectId ?? cached?.bagVerblijfsobjectId ?? null,
        perceelOppervlakteM2:
          input.perceelOppervlakteM2 ?? cached?.perceelOppervlakteM2 ?? null,
        woonOppervlakteM2:
          input.woonOppervlakteM2 ?? cached?.woonOppervlakteM2 ?? null,
      });
    }
    if (!hasFreshPing) {
      needTxPing.push(input);
    }
    if (!hasFreshWoz) {
      needWoz.push(input);
    }
  }

  // Stap 1: PDOK BRK + BAG (perceel-m², binnenruimte-m², bouwjaar, gebruiksdoel, VBO-id)
  const pdokMap =
    needStaticEnrichment.length > 0
      ? await enrichParcelsSurfaceAreasBatch(
          needStaticEnrichment.map((i) => ({
            kadastraleAanduiding: i.kadastraleAanduiding,
            bagAdres: i.bagAdres,
            postcode: i.postcode,
            huisnummer: i.huisnummer,
            adresseerbaarobjectId: i.bagVerblijfsobjectId,
            centroidLngLat: i.centroidLngLat,
            perceelOppervlakteM2: i.perceelOppervlakteM2,
            woonOppervlakteM2: i.woonOppervlakteM2,
            requireBagMetadata: true,
          })),
          signal
        )
      : new Map();

  // Stap 2: RVO EP-Online v5, Altum 0-cr ping én (bij volgen/kopen) Altum WOZ parallel
  const [epMap, pingMap, wozMap] = await Promise.all([
    needStaticEnrichment.length > 0
      ? EpOnlineService.lookupBatch(
          needStaticEnrichment.map((i) => {
            const pdok = pdokMap.get(i.kadastraleAanduiding);
            const cached = existingByCode.get(i.kadastraleAanduiding);
            return {
              kadastraleAanduiding: i.kadastraleAanduiding,
              bagVerblijfsobjectId:
                i.bagVerblijfsobjectId ??
                pdok?.bagVerblijfsobjectId ??
                cached?.bagVerblijfsobjectId ??
                null,
              bagAdres: i.bagAdres ?? pdok?.bagAdres ?? cached?.bagAdres ?? null,
              postcode: i.postcode ?? pdok?.postcode ?? cached?.postcode ?? null,
              huisnummer:
                i.huisnummer ?? pdok?.huisnummer ?? cached?.huisnummer ?? null,
              gebruiksdoel: pdok?.gebruiksdoel ?? cached?.gebruiksdoel ?? null,
              bouwjaar: pdok?.bouwjaar ?? cached?.bouwjaar ?? null,
            };
          }),
          signal
        )
      : Promise.resolve(new Map()),
    needTxPing.length > 0
      ? AltumTransactionService.pingBatch(
          needTxPing.map((i) => {
            const pdok = pdokMap.get(i.kadastraleAanduiding);
            const cached = existingByCode.get(i.kadastraleAanduiding);
            return {
              kadastraleAanduiding: i.kadastraleAanduiding,
              bagAdres: i.bagAdres ?? pdok?.bagAdres ?? cached?.bagAdres ?? null,
              postcode: i.postcode ?? pdok?.postcode ?? cached?.postcode ?? null,
              huisnummer:
                i.huisnummer ?? pdok?.huisnummer ?? cached?.huisnummer ?? null,
            };
          }),
          signal
        )
      : Promise.resolve(new Map()),
    needWoz.length > 0
      ? AltumWozService.lookupBatch(
          needWoz.map((i) => {
            const pdok = pdokMap.get(i.kadastraleAanduiding);
            const cached = existingByCode.get(i.kadastraleAanduiding);
            return {
              kadastraleAanduiding: i.kadastraleAanduiding,
              bagVerblijfsobjectId:
                i.bagVerblijfsobjectId ??
                pdok?.bagVerblijfsobjectId ??
                cached?.bagVerblijfsobjectId ??
                null,
              bagAdres: i.bagAdres ?? pdok?.bagAdres ?? cached?.bagAdres ?? null,
              postcode: i.postcode ?? pdok?.postcode ?? cached?.postcode ?? null,
              huisnummer:
                i.huisnummer ?? pdok?.huisnummer ?? cached?.huisnummer ?? null,
            };
          }),
          signal
        )
      : Promise.resolve(new Map()),
  ]);

  for (const [code, input] of deduped.entries()) {
    if (result.has(code)) continue;
    const cached = existingByCode.get(code);
    const pdok = pdokMap.get(code);
    const ep = epMap.get(code);
    const ping = pingMap.get(code);
    const woz = wozMap.get(code);

    const bagAdres = input.bagAdres ?? pdok?.bagAdres ?? cached?.bagAdres ?? null;
    const postcode = input.postcode ?? pdok?.postcode ?? cached?.postcode ?? null;
    const huisnummer =
      input.huisnummer ?? pdok?.huisnummer ?? cached?.huisnummer ?? null;
    const bagVerblijfsobjectId =
      input.bagVerblijfsobjectId ??
      pdok?.bagVerblijfsobjectId ??
      cached?.bagVerblijfsobjectId ??
      null;
    const perceelOppervlakteM2 =
      input.perceelOppervlakteM2 ??
      pdok?.perceelOppervlakteM2 ??
      cached?.perceelOppervlakteM2 ??
      null;
    const woonOppervlakteM2 =
      input.woonOppervlakteM2 ??
      pdok?.woonOppervlakteM2 ??
      cached?.woonOppervlakteM2 ??
      null;
    const bouwjaar = pdok?.bouwjaar ?? cached?.bouwjaar ?? null;
    const gebruiksdoel = pdok?.gebruiksdoel ?? cached?.gebruiksdoel ?? null;
    const woningtype = ep?.woningtype ?? cached?.woningtype ?? null;
    const energielabel = ep?.energielabel ?? cached?.energielabel ?? null;
    const energielabelGeldigTot =
      ep?.energielabelGeldigTot ?? cached?.energielabelGeldigTot ?? null;
    const wozWaardeEuro =
      woz?.wozWaardeEuro ?? cached?.wozWaardeEuro ?? null;
    const wozPeildatum =
      woz?.wozPeildatum ?? cached?.wozPeildatum ?? null;
    const rawWozHistory =
      woz && woz.wozHistory.length > 0
        ? woz.wozHistory
        : (cached?.wozHistory ?? []);
    const wozHistory =
      rawWozHistory.length > 0
        ? rawWozHistory
        : wozWaardeEuro != null && wozWaardeEuro > 0
          ? [
              {
                peildatum:
                  wozPeildatum ?? `${new Date().getUTCFullYear() - 1}-01-01`,
                waardeEuro: Math.round(wozWaardeEuro),
              },
            ]
          : [];

    // Bij een verse live ping op een niet-ontgrendeld perceel nemen we de echte live uitkomst
    // (ook als die null is), zodat oude mock-datums zoals 16 jun 2024 nooit blijven hangen.
    const pingRanLive = Boolean(ping && ping.source !== "mock");
    let latestTransactiedatum: string | null;
    if (cached?.hasVerifiedUnlock) {
      latestTransactiedatum =
        ping?.latestTransactiedatum ?? cached.latestTransactiedatum ?? null;
    } else if (pingRanLive) {
      latestTransactiedatum = ping?.latestTransactiedatum ?? null;
    } else {
      const safeCachedDate =
        isLiveAltum &&
        isLegacyMockTransactionDate(
          code,
          cached?.latestTransactiedatum,
          cached?.lastCheckedAt
        )
          ? null
          : (cached?.latestTransactiedatum ?? null);
      latestTransactiedatum = ping?.latestTransactiedatum ?? safeCachedDate;
    }

    const fallbackCachedSummary =
      latestTransactiedatum == null
        ? stripSaleDateSentence(cached?.omschrijving)
        : (cached?.omschrijving ?? null);

    const omschrijving =
      buildParcelSummaryText({
        kadastraleAanduiding: code,
        bagAdres,
        woningtype,
        gebruiksdoel,
        bouwjaar,
        woonOppervlakteM2,
        perceelOppervlakteM2,
        energielabel,
        energielabelGeldigTot,
        wozWaardeEuro,
        wozPeildatum,
        latestTransactiedatum,
      }) ?? fallbackCachedSummary;

    result.set(code, {
      kadastraleAanduiding: code,
      bagAdres,
      postcode,
      huisnummer,
      bagVerblijfsobjectId,
      perceelOppervlakteM2,
      woonOppervlakteM2,
      bouwjaar,
      gebruiksdoel,
      woningtype,
      energielabel,
      energielabelGeldigTot,
      omschrijving,
      wozWaardeEuro,
      wozPeildatum,
      wozHistory,
      wozFetchedAt:
        woz &&
        woz.source !== "unconfigured" &&
        !woz.rateLimited &&
        !woz.transientError &&
        woz.fetchedAt != null
          ? woz.fetchedAt
          : (cached?.wozFetchedAt ?? null),
      wozRateLimited: Boolean(woz?.rateLimited),
      wozRetryAfterMs: woz?.retryAfterMs,
      latestTransactiedatum,
      pingCheckedLive: pingRanLive,
      enrichedAt: pdok || ep ? nowIso : cached?.enrichedAt ?? nowIso,
      lastCheckedAt: ping ? nowIso : cached?.lastCheckedAt ?? nowIso,
      fromDatabaseCache: false,
    });
  }

  return result;
}
