import { getCachedJson, setCachedJson, withKadasterLock } from "@/lib/redis";
import { AltumTransactionService } from "@/lib/altum/service";

/**
 * Strikt AVG- & Kadaster-compliant datamodel:
 * Geen namen van eigenaren of natuurlijke personen, geen ruwe API-dumps.
 */
export interface KadasterAlgemeenResult {
  kadastraleAanduiding: string;
  actualiteitRechtensituatie: string; // ISO datumtijd
  gebruiksdoel: string;
  oppervlakteM2: number;
}

export interface KadasterKoopsomResult {
  kadastraleAanduiding: string;
  /** Koopsom in eurocenten (BIGINT compatibel) */
  koopsomCents: number;
  /** Transactiedatum (YYYY-MM-DD) */
  transactiedatum: string;
  /** Peildatum rechtensituatie (YYYY-MM-DD) */
  rechtensituatieDatum: string;
  /** Herkomst voor diagnostiek */
  source: "mock" | "live" | "cache";
}

/**
 * Deterministische hash zodat mock-koopsommen per perceel stabiel en realistisch zijn.
 */
function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0);
}

function getApiMode(): "mock" | "live" {
  const mode = process.env.KADASTER_API_MODE?.toLowerCase();
  if (mode === "live" && process.env.KADASTER_API_KEY) {
    return "live";
  }
  return "mock";
}

function generateMockAlgemeen(
  kadastraleAanduiding: string
): KadasterAlgemeenResult {
  const h = deterministicHash(kadastraleAanduiding);
  const doelen = [
    "woonfunctie",
    "woonfunctie",
    "woonfunctie",
    "winkelfunctie",
    "kantoorfunctie",
    "overige gebruiksfunctie",
  ];
  const dayOffset = h % 240;
  const date = new Date(Date.now() - dayOffset * 86_400_000);
  return {
    kadastraleAanduiding,
    actualiteitRechtensituatie: date.toISOString(),
    gebruiksdoel: doelen[h % doelen.length],
    oppervlakteM2: 75 + (h % 620),
  };
}

function generateMockKoopsom(
  kadastraleAanduiding: string
): KadasterKoopsomResult {
  const h = deterministicHash(kadastraleAanduiding);

  // Realistische Nederlandse koopsommen tussen € 185.000 en € 1.450.000 (stappen van € 5.000)
  // Amsterdam (ASD) en grote steden krijgen licht hogere bandbreedte
  const isAmsterdam = kadastraleAanduiding.startsWith("ASD");
  const minEuro = isAmsterdam ? 345_000 : 185_000;
  const maxEuro = isAmsterdam ? 1_450_000 : 985_000;
  const steps = Math.floor((maxEuro - minEuro) / 5_000);
  const koopsomEuro = minEuro + (h % (steps + 1)) * 5_000;

  // Transactiedatum tussen 2019 en eind 2026
  const daysAgo = 14 + (h % 2200);
  const txDate = new Date(Date.now() - daysAgo * 86_400_000);
  const transactiedatum = txDate.toISOString().slice(0, 10);

  // Rechtensituatie datum is kort na levering
  const rechtDate = new Date(txDate.getTime() + 3 * 86_400_000);
  const rechtensituatieDatum = rechtDate.toISOString().slice(0, 10);

  return {
    kadastraleAanduiding,
    koopsomCents: koopsomEuro * 100,
    transactiedatum,
    rechtensituatieDatum,
    source: "mock",
  };
}

async function fetchLiveAlgemeen(
  kadastraleAanduiding: string
): Promise<KadasterAlgemeenResult> {
  const baseUrl =
    process.env.KADASTER_API_BASE_URL ??
    "https://api.kadaster.nl/lvbrk/objectinformatie/v1";
  const apiKey = process.env.KADASTER_API_KEY;
  if (!apiKey) {
    throw new Error("KADASTER_API_KEY ontbreekt voor live modus");
  }

  const res = await fetch(
    `${baseUrl}/algemeen?kadastraleAanduiding=${encodeURIComponent(kadastraleAanduiding)}`,
    {
      headers: {
        "X-Api-Key": apiKey,
        Accept: "application/json",
      },
      cache: "no-store",
    }
  );

  if (!res.ok) {
    throw new Error(`Kadaster algemeen API fout (${res.status})`);
  }

  const data = (await res.json()) as {
    actualiteitRechtensituatie?: string;
    gebruiksdoel?: string;
    oppervlakte?: number;
  };

  return {
    kadastraleAanduiding,
    actualiteitRechtensituatie:
      data.actualiteitRechtensituatie ?? new Date().toISOString(),
    gebruiksdoel: data.gebruiksdoel ?? "onbekend",
    oppervlakteM2: data.oppervlakte ?? 0,
  };
}

async function fetchLiveKoopsom(
  kadastraleAanduiding: string
): Promise<KadasterKoopsomResult> {
  const baseUrl =
    process.env.KADASTER_API_BASE_URL ??
    "https://api.kadaster.nl/lvbrk/objectinformatie/v1";
  const apiKey = process.env.KADASTER_API_KEY;
  if (!apiKey) {
    throw new Error("KADASTER_API_KEY ontbreekt voor live modus");
  }

  const res = await fetch(
    `${baseUrl}/koopsom?kadastraleAanduiding=${encodeURIComponent(kadastraleAanduiding)}`,
    {
      headers: {
        "X-Api-Key": apiKey,
        Accept: "application/json",
      },
      cache: "no-store",
    }
  );

  if (!res.ok) {
    throw new Error(`Kadaster koopsom API fout (${res.status})`);
  }

  // Dataminimalisatie: lees uitsluitend de functioneel noodzakelijke velden uit
  const data = (await res.json()) as {
    koopsom?: { bedrag?: number };
    transactiedatum?: string;
    actualiteitRechtensituatie?: string;
  };

  const bedragEuro = Number(data.koopsom?.bedrag ?? 0);
  const transactiedatum =
    data.transactiedatum?.slice(0, 10) ?? new Date().toISOString().slice(0, 10);
  const rechtensituatieDatum =
    data.actualiteitRechtensituatie?.slice(0, 10) ?? transactiedatum;

  return {
    kadastraleAanduiding,
    koopsomCents: Math.round(bedragEuro * 100),
    transactiedatum,
    rechtensituatieDatum,
    source: "live",
  };
}

const KOOPSOM_CACHE_TTL_SECONDS = 6 * 60 * 60; // 6 uur Redis cache

export const KadasterService = {
  getMode: getApiMode,

  /**
   * Gratis `algemeen` endpoint: actualiteitRechtensituatie, gebruiksdoel en oppervlakte.
   */
  async getAlgemeen(kadastraleAanduiding: string): Promise<KadasterAlgemeenResult> {
    const cacheKey = `cache:kadaster:algemeen:${kadastraleAanduiding}`;
    const cached = await getCachedJson<KadasterAlgemeenResult>(cacheKey);
    if (cached) return cached;

    const result =
      getApiMode() === "live"
        ? await fetchLiveAlgemeen(kadastraleAanduiding)
        : generateMockAlgemeen(kadastraleAanduiding);

    await setCachedJson(cacheKey, result, 60 * 60);
    return result;
  },

  /**
   * Betaald `koopsom` endpoint, strikt beschermd door Redis distributed lock
   * (`lock:kadaster:${kadastraleAanduiding}`) en korte result-cache tegen dubbele calls.
   * Gebruikt live Kadaster indien `KADASTER_API_MODE=live`, anders live Altum AI
   * (`POST /v2/transaction`) indien `ALTUM_API_KEY` is ingesteld, en valt anders terug op mock.
   */
  async getKoopsomLocked(
    kadastraleAanduiding: string,
    addressHint?: {
      bagAdres?: string | null;
      postcode?: string | null;
      huisnummer?: string | null;
    }
  ): Promise<KadasterKoopsomResult> {
    const cacheKey = `cache:kadaster:koopsom:${kadastraleAanduiding}`;

    // Snelle cache-check vóór lock
    const fastCached = await getCachedJson<KadasterKoopsomResult>(cacheKey);
    if (fastCached) {
      return { ...fastCached, source: "cache" };
    }

    return withKadasterLock(kadastraleAanduiding, async () => {
      // Double-checked locking: mogelijk heeft een gelijktijdige request de cache net gevuld
      const afterLockCached = await getCachedJson<KadasterKoopsomResult>(cacheKey);
      if (afterLockCached) {
        return { ...afterLockCached, source: "cache" };
      }

      let resolved: KadasterKoopsomResult;
      if (getApiMode() === "live") {
        resolved = await fetchLiveKoopsom(kadastraleAanduiding);
      } else if (AltumTransactionService.isLive() && addressHint) {
        const altumDetail = await AltumTransactionService.getTransactionDetail({
          kadastraleAanduiding,
          bagAdres: addressHint.bagAdres,
          postcode: addressHint.postcode,
          huisnummer: addressHint.huisnummer,
        });
        if (!altumDetail) {
          throw new Error(
            "Geen geregistreerde woningtransactie beschikbaar via Altum AI voor dit adres"
          );
        }
        resolved = {
          kadastraleAanduiding,
          koopsomCents: altumDetail.koopsomCents,
          transactiedatum: altumDetail.transactiedatum,
          rechtensituatieDatum: altumDetail.transactiedatum,
          source: "live",
        };
      } else {
        resolved = await new Promise<KadasterKoopsomResult>((resolve) => {
          // Korte realistische netwerksimulatie (35ms) voor mock-modus
          setTimeout(() => resolve(generateMockKoopsom(kadastraleAanduiding)), 35);
        });
      }

      await setCachedJson(cacheKey, resolved, KOOPSOM_CACHE_TTL_SECONDS);
      return resolved;
    });
  },
};

