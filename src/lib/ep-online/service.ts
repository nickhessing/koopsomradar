import pLimit from "p-limit";
import { getCachedJson, setCachedJson } from "@/lib/redis";
import { parseDutchAddressForAltum } from "@/lib/altum/service";

const EP_ONLINE_BASE_URL =
  process.env.EP_ONLINE_API_BASE_URL?.replace(/\/+$/, "") ||
  "https://public.ep-online.nl/api/v5";
const EP_ONLINE_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 dagen (labels zijn 10 jaar geldig)
const EP_ONLINE_TIMEOUT_MS = 4500;

export interface EpOnlineLookupInput {
  kadastraleAanduiding: string;
  bagVerblijfsobjectId?: string | null;
  bagAdres?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
  gebruiksdoel?: string | null;
  bouwjaar?: number | null;
}

export interface EpOnlineLabelResult {
  kadastraleAanduiding: string;
  /** Officieel Nederlands energielabel (A++++ t/m G), of null indien niet geregistreerd */
  energielabel: string | null;
  /** Vervaldatum van het energielabel (ISO YYYY-MM-DD) */
  energielabelGeldigTot: string | null;
  /** Gebouwtype uit EP-Online (bijv. "Vrijstaande woning", "Tussenwoning", "Appartement") */
  woningtype: string | null;
  /** Bron van het resultaat */
  source: "ep_online_live" | "ep_online_cache" | "mock";
}

interface RawEpOnlineRecord {
  Energieklasse?: string;
  energieklasse?: string;
  Geldig_tot?: string;
  geldig_tot?: string;
  Registratiedatum?: string;
  registratiedatum?: string;
  Gebouwtype?: string;
  gebouwtype?: string;
  Gebouwklasse?: string;
  gebouwklasse?: string;
}

// L1 proces-cache voor directe 0ms lookups binnen dezelfde server-instance
const localEpCache = new Map<string, EpOnlineLabelResult>();

function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0);
}

export function getEpOnlineMode(): "live" | "mock" {
  const explicit = process.env.EP_ONLINE_API_MODE?.toLowerCase();
  if (explicit === "mock") return "mock";
  if (
    process.env.EP_ONLINE_API_KEY &&
    process.env.EP_ONLINE_API_KEY.trim().length > 0
  ) {
    return "live";
  }
  return "mock";
}

function normalizeIsoDate(raw: unknown): string | null {
  if (!raw) return null;
  const str = String(raw).trim();
  const compact = str.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const iso = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  return null;
}

function normalizeEnergyLabel(raw: unknown): string | null {
  if (!raw) return null;
  const cleaned = String(raw).trim().toUpperCase().replace(/\s+/g, "");
  if (/^(A\+{0,5}|[B-G])$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

function normalizeWoningtype(raw: unknown): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  // Normaliseer RVO gebouwtypen naar nette leesbare vorm
  const lower = s.toLowerCase();
  if (lower.includes("vrijstaand")) return "Vrijstaande woning";
  if (lower.includes("twee") && lower.includes("kap")) {
    return "Twee-onder-een-kapwoning";
  }
  if (lower.includes("hoek")) return "Hoekwoning";
  if (lower.includes("tussen") || lower.includes("rij")) return "Tussenwoning";
  if (lower.includes("appartement") || lower.includes("flat") || lower.includes("galerij") || lower.includes("portiek") || lower.includes("maisonnette")) {
    return "Appartement";
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function pickBestEpRecord(payload: unknown): RawEpOnlineRecord | null {
  const list: RawEpOnlineRecord[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object"
      ? [payload as RawEpOnlineRecord]
      : [];
  if (list.length === 0) return null;

  // Kies het meest recent geregistreerde geldige energielabel
  const sorted = [...list].sort((a, b) => {
    const da = normalizeIsoDate(a.Registratiedatum ?? a.registratiedatum) ?? "";
    const db = normalizeIsoDate(b.Registratiedatum ?? b.registratiedatum) ?? "";
    return db.localeCompare(da);
  });
  return sorted[0] ?? null;
}

function buildMockEpOnlineResult(input: EpOnlineLookupInput): EpOnlineLabelResult {
  const code = input.kadastraleAanduiding.trim().toUpperCase();
  const h = deterministicHash(code);
  const labels = ["A++", "A+", "A", "B", "B", "C", "C", "D", "E"];
  const woonTypes = [
    "Tussenwoning",
    "Hoekwoning",
    "Appartement",
    "Twee-onder-een-kapwoning",
    "Vrijstaande woning",
  ];

  // Recente bouwjaren krijgen realistischer hogere energielabels
  let labelIdx = h % labels.length;
  if (input.bouwjaar != null) {
    if (input.bouwjaar >= 2018) labelIdx = h % 3; // A++, A+, A
    else if (input.bouwjaar >= 2000) labelIdx = 2 + (h % 2); // A, B
    else if (input.bouwjaar < 1945) labelIdx = 4 + (h % 5); // B..E
  }

  const isUtiliteit =
    input.gebruiksdoel != null &&
    !input.gebruiksdoel.toLowerCase().includes("woon");
  const woningtype = isUtiliteit
    ? "Utiliteitsgebouw"
    : woonTypes[(h >> 3) % woonTypes.length];

  const validYear = 2031 + (h % 5);
  const validMonth = String(1 + ((h >> 5) % 12)).padStart(2, "0");
  const validDay = String(1 + ((h >> 9) % 28)).padStart(2, "0");

  return {
    kadastraleAanduiding: code,
    energielabel: labels[labelIdx],
    energielabelGeldigTot: `${validYear}-${validMonth}-${validDay}`,
    woningtype,
    source: "mock",
  };
}

async function fetchEpOnlineJson(
  url: string,
  apiKey: string,
  externalSignal?: AbortSignal
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EP_ONLINE_TIMEOUT_MS);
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
      headers: {
        Authorization: apiKey,
        Accept: "application/json",
      },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return await res.json();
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
 * Haalt het officiële Nederlandse energielabel + gebouwtype op uit het gratis
 * RVO EP-Online register (Public API v5). Gebruikt L1 + 30-dagen Redis cache.
 */
async function lookupSingle(
  input: EpOnlineLookupInput,
  signal?: AbortSignal
): Promise<EpOnlineLabelResult> {
  const code = input.kadastraleAanduiding.trim().toUpperCase();
  const mode = getEpOnlineMode();
  const cacheKey = `cache:eponline:v1:${mode}:${code}`;

  const l1 = localEpCache.get(cacheKey);
  if (l1) return { ...l1, source: mode === "live" ? "ep_online_cache" : "mock" };

  const l2 = await getCachedJson<EpOnlineLabelResult>(cacheKey);
  if (l2) {
    localEpCache.set(cacheKey, l2);
    return { ...l2, source: mode === "live" ? "ep_online_cache" : "mock" };
  }

  if (mode === "mock") {
    const mockRes = buildMockEpOnlineResult(input);
    localEpCache.set(cacheKey, mockRes);
    return mockRes;
  }

  const apiKey = process.env.EP_ONLINE_API_KEY!.trim();
  let rawPayload: unknown | null = null;

  // 1. Meest nauwkeurige route: officieel 16-cijferig BAG adresseerbaarobject_id
  if (input.bagVerblijfsobjectId && /^\d{16}$/.test(input.bagVerblijfsobjectId.trim())) {
    const vboId = encodeURIComponent(input.bagVerblijfsobjectId.trim());
    rawPayload = await fetchEpOnlineJson(
      `${EP_ONLINE_BASE_URL}/PandEnergielabel/AdresseerbaarObject/${vboId}`,
      apiKey,
      signal
    );
  }

  // 2. Fallback: officiële adres-endpoint (postcode + huisnummer + eventuele letter/toevoeging)
  if (!rawPayload) {
    const parsed = parseDutchAddressForAltum(input);
    if (parsed) {
      const qs = new URLSearchParams({
        postcode: parsed.postcode,
        huisnummer: String(parsed.housenumber),
      });
      if (parsed.houseaddition) {
        if (/^[A-Za-z]$/.test(parsed.houseaddition)) {
          qs.set("huisletter", parsed.houseaddition);
        } else {
          qs.set("huisnummertoevoeging", parsed.houseaddition);
        }
      }
      rawPayload = await fetchEpOnlineJson(
        `${EP_ONLINE_BASE_URL}/PandEnergielabel/Adres?${qs.toString()}`,
        apiKey,
        signal
      );
    }
  }

  const best = pickBestEpRecord(rawPayload);
  const result: EpOnlineLabelResult = {
    kadastraleAanduiding: code,
    energielabel: normalizeEnergyLabel(best?.Energieklasse ?? best?.energieklasse),
    energielabelGeldigTot: normalizeIsoDate(best?.Geldig_tot ?? best?.geldig_tot),
    woningtype: normalizeWoningtype(best?.Gebouwtype ?? best?.gebouwtype),
    source: "ep_online_live",
  };

  localEpCache.set(cacheKey, result);
  await setCachedJson(cacheKey, result, EP_ONLINE_CACHE_TTL_SECONDS);
  return result;
}

export const EpOnlineService = {
  getMode: getEpOnlineMode,

  async lookupBatch(
    inputs: EpOnlineLookupInput[],
    signal?: AbortSignal
  ): Promise<Map<string, EpOnlineLabelResult>> {
    const unique = new Map<string, EpOnlineLookupInput>();
    for (const item of inputs) {
      const code = item.kadastraleAanduiding.trim().toUpperCase();
      if (code && !unique.has(code)) {
        unique.set(code, { ...item, kadastraleAanduiding: code });
      }
    }

    const mode = getEpOnlineMode();
    const map = new Map<string, EpOnlineLabelResult>();
    const remaining: EpOnlineLookupInput[] = [];

    for (const [code, item] of unique.entries()) {
      const cacheKey = `cache:eponline:v1:${mode}:${code}`;
      const l1 = localEpCache.get(cacheKey);
      if (l1) {
        map.set(code, { ...l1, source: mode === "live" ? "ep_online_cache" : "mock" });
      } else {
        remaining.push(item);
      }
    }

    // 1. In live-modus: eerst 1 snelle 0ms batch-query tegen onze lokale `ep_energy_labels` mirror
    let stillMissing = remaining;
    if (mode === "live" && remaining.length > 0) {
      const { lookupEpLabelsFromMirrorBatch } = await import("./bulk-sync");
      const mirrorHits = await lookupEpLabelsFromMirrorBatch(remaining);
      if (mirrorHits.size > 0) {
        const nextMissing: EpOnlineLookupInput[] = [];
        for (const item of remaining) {
          const code = item.kadastraleAanduiding;
          const hit = mirrorHits.get(code);
          if (hit) {
            const res: EpOnlineLabelResult = {
              kadastraleAanduiding: code,
              energielabel: hit.energielabel,
              energielabelGeldigTot: hit.energielabelGeldigTot,
              woningtype: hit.woningtype,
              source: "ep_online_cache",
            };
            localEpCache.set(`cache:eponline:v1:${mode}:${code}`, res);
            map.set(code, res);
          } else {
            nextMissing.push(item);
          }
        }
        stillMissing = nextMissing;
      }
    }

    // 2. Alleen echte cache-misses opvragen bij Redis / live RVO API v5
    if (stillMissing.length > 0) {
      const limit = pLimit(6);
      const results = await Promise.all(
        stillMissing.map((item) => limit(() => lookupSingle(item, signal)))
      );

      const liveToMirror: Array<{
        input: EpOnlineLookupInput;
        res: EpOnlineLabelResult;
      }> = [];

      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        map.set(r.kadastraleAanduiding, r);
        if (r.source === "ep_online_live" && r.energielabel) {
          liveToMirror.push({ input: stillMissing[i], res: r });
        }
      }

      // 3. Organische write-through naar lokale `ep_energy_labels` mirror
      if (liveToMirror.length > 0) {
        void import("./bulk-sync")
          .then(({ buildMirrorRecordFromLookup, upsertEpLabelsMirrorBulk }) => {
            const records = liveToMirror
              .map(({ input, res }) => {
                const parsed = parseDutchAddressForAltum(input);
                return buildMirrorRecordFromLookup({
                  bagVerblijfsobjectId: input.bagVerblijfsobjectId,
                  postcode: parsed?.postcode ?? input.postcode ?? null,
                  huisnummer: parsed
                    ? `${parsed.housenumber}${parsed.houseaddition ?? ""}`
                    : input.huisnummer ?? null,
                  energielabel: res.energielabel,
                  energielabelGeldigTot: res.energielabelGeldigTot,
                  woningtype: res.woningtype,
                });
              })
              .filter((r): r is NonNullable<typeof r> => r !== null);
            return upsertEpLabelsMirrorBulk(records);
          })
          .catch(() => {});
      }
    }

    return map;
  },
};
