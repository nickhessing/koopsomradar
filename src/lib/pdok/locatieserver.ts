import type {
  PdokLookupDoc,
  PdokLookupResponse,
  PdokSuggestDoc,
  PdokSuggestResponse,
} from "./types";

const PDOK_BASE_URL = "https://api.pdok.nl/bzk/locatieserver/search/v3_1";

/**
 * Eenvoudige in-memory LRU cache (client-side) om herhaalde requests bij
 * backspace/opnieuw typen direct in 0ms te serveren.
 */
const MAX_CACHE_ENTRIES = 150;
const suggestCache = new Map<string, PdokSuggestDoc[]>();
const lookupCache = new Map<string, PdokLookupDoc>();

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

/**
 * Parset een WKT POINT-string van PDOK (`POINT(4.8937175 52.37329259)`) naar [lng, lat].
 */
export function parseWktPoint(wkt?: string): [number, number] | null {
  if (!wkt) return null;
  const match = wkt.match(/POINT\s*\(\s*([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s*\)/i);
  if (!match) return null;
  const lng = Number.parseFloat(match[1]);
  const lat = Number.parseFloat(match[2]);
  if (Number.isNaN(lng) || Number.isNaN(lat)) return null;
  return [lng, lat];
}

/**
 * Vraagt razendsnel adres-, perceel-, postcode- en wegsuggesties op bij de
 * gratis PDOK Locatieserver v3.1 met volledige AbortController-ondersteuning.
 */
export async function fetchPdokSuggestions(
  query: string,
  signal?: AbortSignal
): Promise<PdokSuggestDoc[]> {
  const normalized = query.trim().toLowerCase();
  if (normalized.length < 2) return [];

  const cached = suggestCache.get(normalized);
  if (cached) return cached;

  const params = new URLSearchParams({
    q: query.trim(),
    rows: "8",
    fq: "type:(adres OR perceel OR postcode OR weg OR woonplaats)",
    bq: "type:adres^2.0 type:perceel^1.8 type:postcode^1.2",
  });

  const response = await fetch(`${PDOK_BASE_URL}/suggest?${params.toString()}`, {
    method: "GET",
    signal,
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(`PDOK Locatieserver fout (${response.status})`);
  }

  const data = (await response.json()) as PdokSuggestResponse;
  const docs = data.response?.docs ?? [];
  setBoundedCache(suggestCache, normalized, docs);
  return docs;
}

/**
 * Haalt volledige BAG- en kadastrale koppeling (`centroide_ll`, `gekoppeld_perceel`)
 * op voor een geselecteerd suggestie-ID.
 */
export async function fetchPdokLookup(
  id: string,
  signal?: AbortSignal
): Promise<PdokLookupDoc | null> {
  const cached = lookupCache.get(id);
  if (cached) return cached;

  const params = new URLSearchParams({ id });
  const response = await fetch(`${PDOK_BASE_URL}/lookup?${params.toString()}`, {
    method: "GET",
    signal,
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(`PDOK Lookup fout (${response.status})`);
  }

  const data = (await response.json()) as PdokLookupResponse;
  const doc = data.response?.docs?.[0] ?? null;
  if (doc) {
    setBoundedCache(lookupCache, id, doc);
  }
  return doc;
}
