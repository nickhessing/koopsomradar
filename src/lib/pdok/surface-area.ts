import pLimit from "p-limit";
import { getCachedJson, setCachedJson } from "@/lib/redis";

const BRK_PERCEEL_URL =
  "https://api.pdok.nl/kadaster/brk-kadastrale-kaart/ogc/v1/collections/perceel/items";
const BAG_WFS_URL = "https://service.pdok.nl/lv/bag/wfs/v2_0";
const PDOK_FREE_URL =
  "https://api.pdok.nl/bzk/locatieserver/search/v3_1/free";

const SURFACE_CACHE_TTL_SECONDS = 24 * 60 * 60; // 24 uur (kadastrale & BAG m² wijzigen zelden)
const FETCH_TIMEOUT_MS = 3500;

export interface ParcelSurfaceAreaInput {
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
  adresseerbaarobjectId?: string | null;
  centroidLngLat?: [number, number] | null;
  /** Eventueel al bekend uit BRK Vector Tile (`kadastrale_grootte_waarde`) */
  perceelOppervlakteM2?: number | null;
  /** Eventueel al bekend uit BAG */
  woonOppervlakteM2?: number | null;
}

export interface ParcelSurfaceAreaResult {
  kadastraleAanduiding: string;
  perceelOppervlakteM2: number | null;
  woonOppervlakteM2: number | null;
  bagAdres?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
}

// Proces-lokale L1 cache voor 0ms lookups binnen dezelfde Node-instance
const localSurfaceCache = new Map<string, ParcelSurfaceAreaResult>();
const localBagIdCache = new Map<string, number | null>();

function normalizePositiveInt(val: unknown): number | null {
  const num =
    typeof val === "number"
      ? val
      : typeof val === "string"
        ? Number.parseFloat(val)
        : NaN;
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function fetchJsonWithTimeout<T>(
  url: string,
  externalSignal?: AbortSignal,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      return null;
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      method: "GET",
      signal: controller.signal,
      headers: { Accept: "application/geo+json, application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Parseert een Nederlandse kadastrale aanduiding (bijv. "ASD04-F-7143")
 * naar AKR-code, sectie en perceelnummer.
 */
function parseKadastraleAanduiding(
  code: string
): { akr: string; sectie: string; perceelnummer: string } | null {
  const parts = code.trim().toUpperCase().split("-");
  if (parts.length !== 3) return null;
  const [akr, sectie, perceelnummer] = parts;
  if (!akr || !sectie || !/^\d+$/.test(perceelnummer)) return null;
  return { akr, sectie, perceelnummer };
}

/**
 * Haalt officiële kadastrale perceeloppervlakte (m²) op via PDOK BRK OGC API Features.
 */
export async function fetchBrkPerceelOppervlakteM2(
  kadastraleAanduiding: string,
  signal?: AbortSignal
): Promise<number | null> {
  const parsed = parseKadastraleAanduiding(kadastraleAanduiding);
  if (!parsed) return null;

  const params = new URLSearchParams({
    f: "json",
    limit: "1",
    akr_kadastrale_gemeente_code_waarde: parsed.akr,
    sectie: parsed.sectie,
    perceelnummer: parsed.perceelnummer,
  });

  const data = await fetchJsonWithTimeout<{
    features?: Array<{
      properties?: { kadastrale_grootte_waarde?: number | string };
    }>;
  }>(`${BRK_PERCEEL_URL}?${params.toString()}`, signal);

  return normalizePositiveInt(
    data?.features?.[0]?.properties?.kadastrale_grootte_waarde
  );
}

/**
 * Haalt BAG verblijfsobject-oppervlaktes (binnenruimte in m²) in één batch op
 * op basis van officiële BAG `identificatie` IDs (`adresseerbaarobject_id`).
 */
export async function fetchBagOppervlaktesByIds(
  identificaties: string[],
  signal?: AbortSignal
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const toFetch: string[] = [];
  const seen = new Set<string>();

  for (const raw of identificaties) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    if (localBagIdCache.has(id)) {
      const cached = localBagIdCache.get(id);
      if (cached != null) result.set(id, cached);
    } else {
      toFetch.push(id);
    }
  }

  if (toFetch.length === 0) return result;

  // Query in chunks van maximaal 20 IDs per WFS-verzoek
  const CHUNK_SIZE = 20;
  for (let i = 0; i < toFetch.length; i += CHUNK_SIZE) {
    const chunk = toFetch.slice(i, i + CHUNK_SIZE);
    const clauses = chunk
      .map(
        (id) =>
          `<PropertyIsEqualTo><PropertyName>identificatie</PropertyName><Literal>${escapeXml(id)}</Literal></PropertyIsEqualTo>`
      )
      .join("");
    const filterXml =
      chunk.length === 1
        ? `<Filter>${clauses}</Filter>`
        : `<Filter><Or>${clauses}</Or></Filter>`;

    const params = new URLSearchParams({
      service: "WFS",
      version: "2.0.0",
      request: "GetFeature",
      typeNames: "bag:verblijfsobject",
      outputFormat: "application/json",
      count: String(chunk.length + 5),
      filter: filterXml,
    });

    const data = await fetchJsonWithTimeout<{
      features?: Array<{
        properties?: {
          identificatie?: string;
          oppervlakte?: number | string;
        };
      }>;
    }>(`${BAG_WFS_URL}?${params.toString()}`, signal);

    const foundIds = new Set<string>();
    for (const feat of data?.features ?? []) {
      const id = feat.properties?.identificatie?.trim();
      const opp = normalizePositiveInt(feat.properties?.oppervlakte);
      if (id && opp != null) {
        foundIds.add(id);
        localBagIdCache.set(id, opp);
        result.set(id, opp);
      }
    }

    for (const id of chunk) {
      if (!foundIds.has(id) && data !== null) {
        localBagIdCache.set(id, null);
      }
    }
  }

  return result;
}

/**
 * Parseert huisnummer (bijv. "196", "92H", "12-3", "12 A") naar nummer + optionele letter/toevoeging.
 */
function parseHuisnummer(raw: string): {
  nr: string;
  suffix: string;
} | null {
  const cleaned = raw.trim();
  const match = cleaned.match(/^(\d+)\s*[-/]?\s*([a-zA-Z0-9]*)$/);
  if (!match) return null;
  return {
    nr: match[1],
    suffix: (match[2] ?? "").trim().toUpperCase(),
  };
}

/**
 * Extraheert postcode + huisnummer uit een Nederlands BAG-adres als losse velden ontbreken.
 */
function extractPostcodeAndNumber(bagAdres?: string | null): {
  postcode: string | null;
  huisnummer: string | null;
} {
  if (!bagAdres) return { postcode: null, huisnummer: null };
  const pcMatch = bagAdres.match(/\b(\d{4}\s?[A-Za-z]{2})\b/);
  const postcode = pcMatch ? pcMatch[1].replace(/\s+/g, "").toUpperCase() : null;
  const beforeComma = bagAdres.split(",")[0] ?? "";
  const nrMatch = beforeComma.match(/\b(\d+\s*[-/]?[A-Za-z0-9]{0,4})\s*$/);
  const huisnummer = nrMatch ? nrMatch[1].trim() : null;
  return { postcode, huisnummer };
}

/**
 * Haalt BAG verblijfsobject-oppervlakte (m²) op via postcode + huisnummer.
 */
async function fetchBagOppervlakteByAddress(
  postcodeRaw: string,
  huisnummerRaw: string,
  signal?: AbortSignal
): Promise<number | null> {
  const postcode = postcodeRaw.replace(/\s+/g, "").toUpperCase();
  if (!/^\d{4}[A-Z]{2}$/.test(postcode)) return null;

  const parsedNr = parseHuisnummer(huisnummerRaw);
  if (!parsedNr) return null;

  const filterXml = `<Filter><And><PropertyIsEqualTo><PropertyName>postcode</PropertyName><Literal>${escapeXml(postcode)}</Literal></PropertyIsEqualTo><PropertyIsEqualTo><PropertyName>huisnummer</PropertyName><Literal>${escapeXml(parsedNr.nr)}</Literal></PropertyIsEqualTo></And></Filter>`;

  const params = new URLSearchParams({
    service: "WFS",
    version: "2.0.0",
    request: "GetFeature",
    typeNames: "bag:verblijfsobject",
    outputFormat: "application/json",
    count: "20",
    filter: filterXml,
  });

  const data = await fetchJsonWithTimeout<{
    features?: Array<{
      properties?: {
        oppervlakte?: number | string;
        huisletter?: string;
        toevoeging?: string;
      };
    }>;
  }>(`${BAG_WFS_URL}?${params.toString()}`, signal);

  const features = data?.features ?? [];
  if (features.length === 0) return null;

  // 1. Probeer exacte match op huisletter / toevoeging
  if (parsedNr.suffix) {
    for (const f of features) {
      const combined = `${f.properties?.huisletter ?? ""}${f.properties?.toevoeging ?? ""}`
        .replace(/\s+/g, "")
        .toUpperCase();
      if (combined === parsedNr.suffix) {
        const opp = normalizePositiveInt(f.properties?.oppervlakte);
        if (opp != null) return opp;
      }
    }
  } else {
    // Geen letter/toevoeging opgegeven -> voorkeur voor exact hoofdnummer zonder toevoeging
    const exactMain = features.find(
      (f) => !f.properties?.huisletter && !f.properties?.toevoeging
    );
    if (exactMain) {
      const opp = normalizePositiveInt(exactMain.properties?.oppervlakte);
      if (opp != null) return opp;
    }
  }

  // 2. Anders: sommeer de verblijfsobjecten op dit huisnummer (bijv. gesplitst pand)
  let total = 0;
  for (const f of features) {
    const opp = normalizePositiveInt(f.properties?.oppervlakte);
    if (opp != null) total += opp;
  }
  return total > 0 ? total : null;
}

/**
 * Zoekt via PDOK Locatieserver alle gekoppelde BAG-adressen en `adresseerbaarobject_id`s
 * voor een kadastraal perceel (`fq=gekoppeld_perceel:...`).
 */
async function fetchLinkedBagAddressesForParcel(
  kadastraleAanduiding: string,
  signal?: AbortSignal
): Promise<{
  bagIds: string[];
  bagAdres?: string;
  postcode?: string;
  huisnummer?: string;
}> {
  const params = new URLSearchParams({
    q: "*:*",
    rows: "15",
    fl: "weergavenaam,postcode,huis_nlt,huisnummer,adresseerbaarobject_id",
  });
  params.append("fq", "type:adres");
  params.append("fq", `gekoppeld_perceel:${kadastraleAanduiding.trim().toUpperCase()}`);

  const data = await fetchJsonWithTimeout<{
    response?: {
      docs?: Array<{
        weergavenaam?: string;
        postcode?: string;
        huis_nlt?: string;
        huisnummer?: number;
        adresseerbaarobject_id?: string;
      }>;
    };
  }>(`${PDOK_FREE_URL}?${params.toString()}`, signal);

  const docs = data?.response?.docs ?? [];
  const bagIds = Array.from(
    new Set(
      docs
        .map((d) => d.adresseerbaarobject_id?.trim())
        .filter((id): id is string => Boolean(id))
    )
  ).slice(0, 12);

  const primary = docs[0];
  return {
    bagIds,
    bagAdres: primary?.weergavenaam,
    postcode: primary?.postcode,
    huisnummer:
      primary?.huis_nlt ??
      (primary?.huisnummer != null ? String(primary.huisnummer) : undefined),
  };
}

/**
 * Ruimtelijke fallback: zoekt dichtstbijzijnde BAG verblijfsobject rond de perceel-centroid.
 */
async function fetchBagOppervlakteByCentroid(
  lngLat: [number, number],
  signal?: AbortSignal
): Promise<number | null> {
  const [lng, lat] = lngLat;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;

  const delta = 0.0002; // ~18 meter rond centroid
  const bbox = `${lat - delta},${lng - delta},${lat + delta},${lng + delta},urn:ogc:def:crs:EPSG::4326`;
  const params = new URLSearchParams({
    service: "WFS",
    version: "2.0.0",
    request: "GetFeature",
    typeNames: "bag:verblijfsobject",
    outputFormat: "application/json",
    srsName: "EPSG:4326",
    count: "8",
    bbox,
  });

  const data = await fetchJsonWithTimeout<{
    features?: Array<{
      geometry?: { type?: string; coordinates?: number[] };
      properties?: { oppervlakte?: number | string };
    }>;
  }>(`${BAG_WFS_URL}?${params.toString()}`, signal);

  const features = data?.features ?? [];
  if (features.length === 0) return null;

  let bestOpp: number | null = null;
  let bestDist = Infinity;

  for (const f of features) {
    const opp = normalizePositiveInt(f.properties?.oppervlakte);
    if (opp == null) continue;
    const coords = f.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) {
      const dx = coords[0] - lng;
      const dy = coords[1] - lat;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist) {
        bestDist = d2;
        bestOpp = opp;
      }
    } else if (bestOpp == null) {
      bestOpp = opp;
    }
  }

  return bestOpp;
}

/**
 * Verrijkt één perceel met officiële perceel-m² (Kadaster BRK) én binnenruimte-m² (BAG).
 * Gebruikt L1 (in-memory) + L2 (Redis) cache zodat herhaalde opvragingen 0ms kosten.
 */
export async function enrichParcelSurfaceAreas(
  input: ParcelSurfaceAreaInput,
  signal?: AbortSignal
): Promise<ParcelSurfaceAreaResult> {
  const code = input.kadastraleAanduiding.trim().toUpperCase();
  const existingPerceel = normalizePositiveInt(input.perceelOppervlakteM2);
  const existingWoon = normalizePositiveInt(input.woonOppervlakteM2);

  if (existingPerceel != null && existingWoon != null) {
    return {
      kadastraleAanduiding: code,
      perceelOppervlakteM2: existingPerceel,
      woonOppervlakteM2: existingWoon,
      bagAdres: input.bagAdres,
      postcode: input.postcode,
      huisnummer: input.huisnummer,
    };
  }

  // L1 & L2 cache-check
  const cacheKey = `cache:pdok:surface:v1:${code}`;
  const l1Hit = localSurfaceCache.get(code);
  if (l1Hit) {
    return {
      ...l1Hit,
      perceelOppervlakteM2: existingPerceel ?? l1Hit.perceelOppervlakteM2,
      woonOppervlakteM2: existingWoon ?? l1Hit.woonOppervlakteM2,
      bagAdres: input.bagAdres ?? l1Hit.bagAdres,
      postcode: input.postcode ?? l1Hit.postcode,
      huisnummer: input.huisnummer ?? l1Hit.huisnummer,
    };
  }

  const l2Hit = await getCachedJson<ParcelSurfaceAreaResult>(cacheKey);
  if (l2Hit) {
    localSurfaceCache.set(code, l2Hit);
    return {
      ...l2Hit,
      perceelOppervlakteM2: existingPerceel ?? l2Hit.perceelOppervlakteM2,
      woonOppervlakteM2: existingWoon ?? l2Hit.woonOppervlakteM2,
      bagAdres: input.bagAdres ?? l2Hit.bagAdres,
      postcode: input.postcode ?? l2Hit.postcode,
      huisnummer: input.huisnummer ?? l2Hit.huisnummer,
    };
  }

  // 1. Perceel m² (BRK OGC API) en binnenruimte m² (BAG WFS) parallel ophalen
  const extracted = extractPostcodeAndNumber(input.bagAdres);
  let resolvedPostcode = input.postcode ?? extracted.postcode;
  let resolvedHuisnummer = input.huisnummer ?? extracted.huisnummer;
  let resolvedBagAdres = input.bagAdres ?? null;

  const perceelPromise =
    existingPerceel != null
      ? Promise.resolve(existingPerceel)
      : fetchBrkPerceelOppervlakteM2(code, signal);

  const woonPromise = (async (): Promise<number | null> => {
    if (existingWoon != null) return existingWoon;

    // A. Direct op BAG verblijfsobject-ID indien al bekend
    if (input.adresseerbaarobjectId) {
      const map = await fetchBagOppervlaktesByIds(
        [input.adresseerbaarobjectId],
        signal
      );
      const hit = map.get(input.adresseerbaarobjectId.trim());
      if (hit != null) return hit;
    }

    // B. Exact op postcode + huisnummer
    if (resolvedPostcode && resolvedHuisnummer) {
      const byAddress = await fetchBagOppervlakteByAddress(
        resolvedPostcode,
        resolvedHuisnummer,
        signal
      );
      if (byAddress != null) return byAddress;
    }

    // C. Gekoppelde BAG-adressen voor dit kadastrale perceel via Locatieserver -> BAG WFS
    const linked = await fetchLinkedBagAddressesForParcel(code, signal);
    if (!resolvedBagAdres && linked.bagAdres) resolvedBagAdres = linked.bagAdres;
    if (!resolvedPostcode && linked.postcode) resolvedPostcode = linked.postcode;
    if (!resolvedHuisnummer && linked.huisnummer) {
      resolvedHuisnummer = linked.huisnummer;
    }

    if (linked.bagIds.length > 0) {
      const oppMap = await fetchBagOppervlaktesByIds(linked.bagIds, signal);
      let total = 0;
      for (const id of linked.bagIds) {
        const opp = oppMap.get(id);
        if (opp != null) total += opp;
      }
      if (total > 0) return total;
    }

    // D. Ruimtelijke fallback rond centroid
    if (input.centroidLngLat) {
      return fetchBagOppervlakteByCentroid(input.centroidLngLat, signal);
    }

    return null;
  })();

  const [perceelOppervlakteM2, woonOppervlakteM2] = await Promise.all([
    perceelPromise,
    woonPromise,
  ]);

  const result: ParcelSurfaceAreaResult = {
    kadastraleAanduiding: code,
    perceelOppervlakteM2,
    woonOppervlakteM2,
    bagAdres: resolvedBagAdres,
    postcode: resolvedPostcode,
    huisnummer: resolvedHuisnummer,
  };

  // Cache alleen als we ten minste één oppervlakte hebben gevonden
  if (perceelOppervlakteM2 != null || woonOppervlakteM2 != null) {
    localSurfaceCache.set(code, result);
    await setCachedJson(cacheKey, result, SURFACE_CACHE_TTL_SECONDS);
  }

  return result;
}

/**
 * Verrijkt een batch percelen met gecontroleerde concurrency (`p-limit(6)`).
 */
export async function enrichParcelsSurfaceAreasBatch(
  inputs: ParcelSurfaceAreaInput[],
  signal?: AbortSignal
): Promise<Map<string, ParcelSurfaceAreaResult>> {
  const unique = new Map<string, ParcelSurfaceAreaInput>();
  for (const item of inputs) {
    const code = item.kadastraleAanduiding.trim().toUpperCase();
    if (code && !unique.has(code)) {
      unique.set(code, { ...item, kadastraleAanduiding: code });
    }
  }

  const limit = pLimit(6);
  const results = await Promise.all(
    Array.from(unique.values()).map((item) =>
      limit(() => enrichParcelSurfaceAreas(item, signal))
    )
  );

  const map = new Map<string, ParcelSurfaceAreaResult>();
  for (const r of results) {
    map.set(r.kadastraleAanduiding, r);
  }
  return map;
}
