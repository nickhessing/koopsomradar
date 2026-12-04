import { AltumTransactionService } from "@/lib/altum/service";
import { EpOnlineService } from "@/lib/ep-online/service";
import { enrichParcelsSurfaceAreasBatch } from "@/lib/pdok/surface-area";
import { formatDutchDate } from "@/lib/utils";

/** Maximale leeftijd voordat gedeelde gebouwkenmerken (BAG/EP-Online) opnieuw gecontroleerd worden (30 dagen) */
export const ENRICHMENT_FRESHNESS_MS = 30 * 24 * 60 * 60 * 1000;
/** Maximale leeftijd voordat de gratis transactiedatum-ping opnieuw gecontroleerd wordt (24 uur) */
export const TX_PING_FRESHNESS_MS = 24 * 60 * 60 * 1000;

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
  latestTransactiedatum: string | null;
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
  latestTransactiedatum: string | null;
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

function formatGebruiksdoelNl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (lower === "woonfunctie") return "woonfunctie";
  return lower;
}

/**
 * Genereert een feitelijke, heldere Nederlandse perceel- en objectomschrijving op basis
 * van officiële openbare registers (PDOK BRK, BAG, RVO EP-Online) en laatste transactiedatum.
 */
export function buildParcelSummaryText(facts: {
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  woningtype?: string | null;
  gebruiksdoel?: string | null;
  bouwjaar?: number | null;
  woonOppervlakteM2?: number | null;
  perceelOppervlakteM2?: number | null;
  energielabel?: string | null;
  energielabelGeldigTot?: string | null;
  latestTransactiedatum?: string | null;
}): string | null {
  const shortAdres = facts.bagAdres?.split(",")[0]?.trim() || null;
  const subject = shortAdres
    ? `${shortAdres} (${facts.kadastraleAanduiding})`
    : `Perceel ${facts.kadastraleAanduiding}`;

  const sentences: string[] = [];

  // Zin 1: type / functie + bouwjaar + oppervlakten
  const objectLabel = facts.woningtype
    ? `een ${facts.woningtype.toLowerCase()}`
    : facts.gebruiksdoel
      ? `een object met ${formatGebruiksdoelNl(facts.gebruiksdoel)}`
      : "een kadastraal perceel";

  const bouwjaarPart =
    facts.bouwjaar != null && facts.bouwjaar >= 1500
      ? ` uit ${facts.bouwjaar}`
      : "";

  const sizeParts: string[] = [];
  if (facts.woonOppervlakteM2 != null && facts.woonOppervlakteM2 > 0) {
    sizeParts.push(
      `${facts.woonOppervlakteM2.toLocaleString("nl-NL")} m² binnenruimte`
    );
  }
  if (facts.perceelOppervlakteM2 != null && facts.perceelOppervlakteM2 > 0) {
    sizeParts.push(
      `een perceel van ${facts.perceelOppervlakteM2.toLocaleString("nl-NL")} m²`
    );
  }

  const hasDetail =
    Boolean(facts.woningtype) ||
    Boolean(facts.gebruiksdoel) ||
    facts.bouwjaar != null ||
    sizeParts.length > 0;

  if (hasDetail) {
    const sizeText =
      sizeParts.length === 2
        ? ` met ${sizeParts[0]} en ${sizeParts[1]}`
        : sizeParts.length === 1
          ? ` met ${sizeParts[0]}`
          : "";
    sentences.push(`${subject} is ${objectLabel}${bouwjaarPart}${sizeText}.`);
  }

  // Zin 2: officieel RVO energielabel
  if (facts.energielabel) {
    const validText = facts.energielabelGeldigTot
      ? ` (geldig t/m ${formatDutchDate(facts.energielabelGeldigTot)})`
      : "";
    sentences.push(`Geregistreerd energielabel: ${facts.energielabel}${validText}.`);
  }

  // Zin 3: laatst bekende transactiedatum
  if (facts.latestTransactiedatum) {
    sentences.push(
      `Laatste geregistreerde verkoopdatum: ${formatDutchDate(facts.latestTransactiedatum)}.`
    );
  }

  return sentences.length > 0 ? sentences.join(" ") : null;
}

/**
 * Database-first perceelverrijking gedeeld over alle gebruikers:
 * 1. Controleert eerst `existingByCode` uit onze eigen database (`parcels`).
 * 2. Alleen percelen waarvan kenmerken (BAG/EP-Online) of transactiedatum ontbreken
 *    of verlopen zijn worden eenmalig gratis opgehaald bij de officiële bronnen.
 * 3. Levert complete resultaten terug om direct centraal in `parcels` op te slaan.
 */
export async function enrichParcelsDatabaseFirst(
  inputs: ParcelEnrichmentInput[],
  existingByCode: Map<string, CachedParcelEnrichmentRecord>,
  options?: {
    includeTransactionPing?: boolean;
    signal?: AbortSignal;
  }
): Promise<Map<string, EnrichedParcelData>> {
  const includePing = options?.includeTransactionPing ?? true;
  const signal = options?.signal;
  const nowIso = new Date().toISOString();

  const deduped = new Map<string, ParcelEnrichmentInput>();
  for (const item of inputs) {
    const code = item.kadastraleAanduiding.trim().toUpperCase();
    if (code && !deduped.has(code)) {
      deduped.set(code, { ...item, kadastraleAanduiding: code });
    }
  }

  const needStaticEnrichment: ParcelEnrichmentInput[] = [];
  const needTxPing: ParcelEnrichmentInput[] = [];
  const result = new Map<string, EnrichedParcelData>();

  for (const [code, input] of deduped.entries()) {
    const cached = existingByCode.get(code);
    const hasFreshStatic =
      Boolean(cached) &&
      isFreshIso(cached!.enrichedAt, ENRICHMENT_FRESHNESS_MS) &&
      Boolean(cached!.omschrijving);
    const hasFreshPing =
      !includePing ||
      (Boolean(cached) &&
        isFreshIso(cached!.lastCheckedAt, TX_PING_FRESHNESS_MS));

    if (hasFreshStatic && hasFreshPing && cached) {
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

  // Stap 2: RVO EP-Online v5 (energielabel + woningtype) en Altum 0-cr ping parallel
  const [epMap, pingMap] = await Promise.all([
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
  ]);

  for (const [code, input] of deduped.entries()) {
    if (result.has(code)) continue;
    const cached = existingByCode.get(code);
    const pdok = pdokMap.get(code);
    const ep = epMap.get(code);
    const ping = pingMap.get(code);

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
    const latestTransactiedatum =
      ping?.latestTransactiedatum ?? cached?.latestTransactiedatum ?? null;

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
        latestTransactiedatum,
      }) ?? cached?.omschrijving ?? null;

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
      latestTransactiedatum,
      enrichedAt: pdok || ep ? nowIso : cached?.enrichedAt ?? nowIso,
      lastCheckedAt: ping ? nowIso : cached?.lastCheckedAt ?? nowIso,
      fromDatabaseCache: false,
    });
  }

  return result;
}
