import pLimit from "p-limit";
import { getAltumMode, parseDutchAddressForAltum } from "@/lib/altum/service";
import type { WozHistoryPoint } from "@/lib/data/types";
import { getCachedJson, setCachedJson } from "@/lib/redis";

const ALTUM_BASE_URL =
  process.env.ALTUM_API_BASE_URL?.replace(/\/+$/, "") || "https://api.altum.ai";
/** WOZ-waarden worden jaarlijks door gemeenten vastgesteld; 90 dagen Redis-cache voorkomt onnodige herhaalde calls */
const ALTUM_WOZ_CACHE_TTL_SECONDS = 90 * 24 * 60 * 60;
/** Koude LV-WOZ aanvragen via Altum kunnen 4–8s duren; 9,5s voorkomt onnodige timeouts */
const ALTUM_WOZ_TIMEOUT_MS = 9500;

export interface AltumWozInput {
  kadastraleAanduiding: string;
  bagVerblijfsobjectId?: string | null;
  bagAdres?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
}

export interface AltumWozResult {
  kadastraleAanduiding: string;
  /** Actuele officiële gemeentelijke WOZ-waarde in hele euro's */
  wozWaardeEuro: number | null;
  /** Waardepeildatum van de laatste WOZ-waarde (ISO YYYY-MM-DD, meestal 1 januari voorgaand jaar) */
  wozPeildatum: string | null;
  /** Volledige chronologische reeks WOZ-waarden over tijd (oplopend op peildatum) */
  wozHistory: WozHistoryPoint[];
  /** ISO-timestamp waarop de WOZ-waarden zijn opgehaald */
  fetchedAt: string | null;
  source: "altum_live" | "altum_cache" | "mock" | "unconfigured";
  /** True wanneer Altum HTTP 429/503 teruggaf — pauzeert batch beleefd */
  rateLimited?: boolean;
  /** True bij tijdelijke timeout/5xx — wordt opnieuw geprobeerd zonder andere percelen af te breken */
  transientError?: boolean;
  /** Aanbevolen wachttijd in ms bij rate limit */
  retryAfterMs?: number;
}

interface RawWozEntry {
  Date?: string | null;
  date?: string | null;
  Value?: string | number | null;
  value?: string | number | null;
}

const localWozCache = new Map<string, AltumWozResult>();

function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        resolve();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function parseRetryAfterMs(res: Response): number {
  const raw = res.headers.get("retry-after");
  if (!raw) return 2500;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(10_000, Math.max(1000, Math.round(seconds * 1000)));
  }
  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) {
    return Math.min(10_000, Math.max(1000, dateMs - Date.now()));
  }
  return 2500;
}

function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0);
}

/**
 * Converteert Altum WOZ-datum (`DD-MM-YYYY` zoals `"01-01-2025"`, `YYYY-MM-DD` of `YYYYMMDD`)
 * naar ISO `YYYY-MM-DD`.
 */
export function parseWozDateToIso(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // DD-MM-YYYY (standaard formaat van Altum `/woz`)
  const dmy = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) {
    const iso = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    const ts = Date.parse(`${iso}T12:00:00Z`);
    return Number.isNaN(ts) ? null : iso;
  }

  // YYYY-MM-DD...
  const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) {
    const ts = Date.parse(`${isoMatch[1]}T12:00:00Z`);
    return Number.isNaN(ts) ? null : isoMatch[1];
  }

  // YYYYMMDD
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) {
    const iso = `${compact[1]}-${compact[2]}-${compact[3]}`;
    const ts = Date.parse(`${iso}T12:00:00Z`);
    return Number.isNaN(ts) ? null : iso;
  }

  return null;
}

/**
 * Extraheert de volledige chronologische WOZ-reeks (oplopend op peildatum) én
 * de meest recente bekende WOZ-waarde uit een Altum `/woz` response.
 */
export function parseWozHistoryFromPayload(payload: unknown): {
  wozWaardeEuro: number | null;
  wozPeildatum: string | null;
  wozHistory: WozHistoryPoint[];
} {
  if (!payload || typeof payload !== "object") {
    return { wozWaardeEuro: null, wozPeildatum: null, wozHistory: [] };
  }
  const root = payload as Record<string, unknown>;
  const output = (root.Output ?? root.output ?? root) as Record<string, unknown>;
  const list = (output?.wozvalue ?? output?.WozValue ?? output?.woz_values) as
    | RawWozEntry[]
    | undefined;

  if (!Array.isArray(list) || list.length === 0) {
    return { wozWaardeEuro: null, wozPeildatum: null, wozHistory: [] };
  }

  const byDate = new Map<string, number>();
  for (const entry of list) {
    const peildatum = parseWozDateToIso(entry.Date ?? entry.date);
    if (!peildatum) continue;
    const rawVal = entry.Value ?? entry.value;
    const numeric =
      typeof rawVal === "number"
        ? rawVal
        : rawVal != null
          ? Number(String(rawVal).replace(/[^\d.]/g, ""))
          : NaN;
    if (Number.isFinite(numeric) && numeric > 1000) {
      byDate.set(peildatum, Math.round(numeric));
    }
  }

  const wozHistory: WozHistoryPoint[] = Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([peildatum, waardeEuro]) => ({ peildatum, waardeEuro }));

  if (wozHistory.length === 0) {
    return { wozWaardeEuro: null, wozPeildatum: null, wozHistory: [] };
  }

  const latest = wozHistory[wozHistory.length - 1];
  return {
    wozWaardeEuro: latest.waardeEuro,
    wozPeildatum: latest.peildatum,
    wozHistory,
  };
}

/**
 * Realistische Nederlandse WOZ-indexreeks (2016 t/m 2025) voor demo-/mock-modus
 * zodat ook zonder live API-key de historische WOZ-ontwikkeling op de kaart werkt.
 */
const MOCK_WOZ_YEAR_FACTORS: Array<{ year: number; factor: number }> = [
  { year: 2016, factor: 0.56 },
  { year: 2017, factor: 0.60 },
  { year: 2018, factor: 0.65 },
  { year: 2019, factor: 0.71 },
  { year: 2020, factor: 0.76 },
  { year: 2021, factor: 0.83 },
  { year: 2022, factor: 0.92 },
  { year: 2023, factor: 0.95 },
  { year: 2024, factor: 0.97 },
  { year: 2025, factor: 1.0 },
];

export function generateMockWozHistory(
  code: string,
  latestEuroOverride?: number
): WozHistoryPoint[] {
  const h = deterministicHash(`woz:${code}`);
  const latestEuro = latestEuroOverride ?? 285_000 + (h % 140) * 5_000;
  // Lichte perceel-specifieke groei-variatie (-3% .. +3%) voor natuurlijke spreiding
  const drift = (((h >> 8) % 7) - 3) * 0.008;
  return MOCK_WOZ_YEAR_FACTORS.map(({ year, factor }, idx) => {
    const progress = idx / (MOCK_WOZ_YEAR_FACTORS.length - 1);
    const adjustedFactor =
      idx === MOCK_WOZ_YEAR_FACTORS.length - 1
        ? 1
        : Math.max(0.45, Math.min(0.99, factor + drift * (1 - progress)));
    const rounded = Math.max(
      100_000,
      Math.round((latestEuro * adjustedFactor) / 1000) * 1000
    );
    return {
      peildatum: `${year}-01-01`,
      waardeEuro: rounded,
    };
  });
}

function generateMockWozResult(code: string): AltumWozResult {
  const wozHistory = generateMockWozHistory(code);
  const latest = wozHistory[wozHistory.length - 1];
  return {
    kadastraleAanduiding: code,
    wozWaardeEuro: latest.waardeEuro,
    wozPeildatum: latest.peildatum,
    wozHistory,
    fetchedAt: new Date().toISOString(),
    source: "mock",
  };
}

async function fetchWithPoliteRetry(
  url: string,
  init: RequestInit,
  signal?: AbortSignal
): Promise<{ res: Response | null; rateLimited: boolean; retryAfterMs?: number }> {
  const res = await fetch(url, init);
  if (res.status !== 429 && res.status !== 503) {
    return { res, rateLimited: false };
  }
  const waitMs = parseRetryAfterMs(res);
  // Eén beleefde retry met kleine jitter bij incidentele 429/503
  await sleepMs(Math.min(waitMs, 2500) + Math.floor(Math.random() * 250), signal);
  if (signal?.aborted) {
    return { res: null, rateLimited: true, retryAfterMs: waitMs };
  }
  const retryRes = await fetch(url, init);
  if (retryRes.status === 429 || retryRes.status === 503) {
    return {
      res: retryRes,
      rateLimited: true,
      retryAfterMs: parseRetryAfterMs(retryRes),
    };
  }
  return { res: retryRes, rateLimited: false };
}

async function fetchLiveAltumWoz(
  input: AltumWozInput,
  signal?: AbortSignal
): Promise<AltumWozResult> {
  const code = input.kadastraleAanduiding.trim().toUpperCase();
  const apiKey = process.env.ALTUM_API_KEY?.trim();
  if (!apiKey) {
    return {
      kadastraleAanduiding: code,
      wozWaardeEuro: null,
      wozPeildatum: null,
      wozHistory: [],
      fetchedAt: null,
      source: "unconfigured",
    };
  }

  const parsedAddr = parseDutchAddressForAltum(input);
  const vboId = input.bagVerblijfsobjectId?.trim();
  const hasValidVboId = Boolean(vboId && /^\d{16}$/.test(vboId));

  // Perceel zonder BAG-adres of verblijfsobject-ID -> geen onnodige API-call én niet permanent als 'opgehaald' markeren
  if (!parsedAddr && !hasValidVboId) {
    return {
      kadastraleAanduiding: code,
      wozWaardeEuro: null,
      wozPeildatum: null,
      wozHistory: [],
      fetchedAt: null,
      source: "altum_live",
      transientError: true,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ALTUM_WOZ_TIMEOUT_MS + 3500);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      return {
        kadastraleAanduiding: code,
        wozWaardeEuro: null,
        wozPeildatum: null,
        wozHistory: [],
        fetchedAt: null,
        source: "altum_live",
        transientError: true,
      };
    }
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const postWozBody = async (
    bodyObj: Record<string, unknown>
  ): Promise<{
    payload: unknown | null;
    rateLimited?: boolean;
    retryAfterMs?: number;
    serverError?: boolean;
  }> => {
    const attempt = await fetchWithPoliteRetry(
      `${ALTUM_BASE_URL}/woz`,
      {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(bodyObj),
        signal: controller.signal,
        cache: "no-store",
      },
      controller.signal
    );
    if (attempt.rateLimited) {
      return {
        payload: null,
        rateLimited: true,
        retryAfterMs: attempt.retryAfterMs,
      };
    }
    if (!attempt.res) {
      return { payload: null, serverError: true };
    }
    if (attempt.res.status >= 500) {
      return { payload: null, serverError: true };
    }
    if (!attempt.res.ok) {
      return { payload: null };
    }
    const json = await attempt.res.json().catch(() => null);
    const parsed = parseWozHistoryFromPayload(json);
    return { payload: parsed.wozWaardeEuro != null ? json : null };
  };

  try {
    let payload: unknown = null;
    let sawServerError = false;

    // 1. Primaire route: POST /woz op postcode + huisnummer (+ toevoeging)
    if (parsedAddr) {
      const r1 = await postWozBody({
        postcode: parsedAddr.postcode,
        housenumber: String(parsedAddr.housenumber),
        ...(parsedAddr.houseaddition
          ? { addition: parsedAddr.houseaddition }
          : {}),
        cache: 1,
      });
      if (r1.rateLimited) {
        return {
          kadastraleAanduiding: code,
          wozWaardeEuro: null,
          wozPeildatum: null,
          wozHistory: [],
          fetchedAt: null,
          source: "altum_live",
          rateLimited: true,
          retryAfterMs: r1.retryAfterMs,
        };
      }
      if (r1.serverError) sawServerError = true;
      payload = r1.payload;

      // 1b. Als er een toevoeging/huisletter was en die geen match gaf: probeer `houseaddition` en daarna het hoofdnummer
      if (!payload && parsedAddr.houseaddition) {
        const r1b = await postWozBody({
          postcode: parsedAddr.postcode,
          housenumber: String(parsedAddr.housenumber),
          houseaddition: parsedAddr.houseaddition,
          cache: 1,
        });
        if (r1b.rateLimited) {
          return {
            kadastraleAanduiding: code,
            wozWaardeEuro: null,
            wozPeildatum: null,
            wozHistory: [],
            fetchedAt: null,
            source: "altum_live",
            rateLimited: true,
            retryAfterMs: r1b.retryAfterMs,
          };
        }
        if (r1b.serverError) sawServerError = true;
        payload = r1b.payload;

        if (!payload) {
          const r1c = await postWozBody({
            postcode: parsedAddr.postcode,
            housenumber: String(parsedAddr.housenumber),
            cache: 1,
          });
          if (r1c.rateLimited) {
            return {
              kadastraleAanduiding: code,
              wozWaardeEuro: null,
              wozPeildatum: null,
              wozHistory: [],
              fetchedAt: null,
              source: "altum_live",
              rateLimited: true,
              retryAfterMs: r1c.retryAfterMs,
            };
          }
          if (r1c.serverError) sawServerError = true;
          payload = r1c.payload;
        }
      }
    }

    // 2. Fallback: GET /woz?bag_id={16-cijferig BAG-ID}
    if (!payload && hasValidVboId && vboId) {
      const attempt = await fetchWithPoliteRetry(
        `${ALTUM_BASE_URL}/woz?bag_id=${encodeURIComponent(vboId)}`,
        {
          method: "GET",
          headers: {
            "x-api-key": apiKey,
            Accept: "application/json",
          },
          signal: controller.signal,
          cache: "no-store",
        },
        controller.signal
      );
      if (attempt.rateLimited) {
        return {
          kadastraleAanduiding: code,
          wozWaardeEuro: null,
          wozPeildatum: null,
          wozHistory: [],
          fetchedAt: null,
          source: "altum_live",
          rateLimited: true,
          retryAfterMs: attempt.retryAfterMs,
        };
      }
      if (attempt.res && attempt.res.status >= 500) {
        sawServerError = true;
      } else if (attempt.res?.ok) {
        payload = await attempt.res.json().catch(() => null);
      }
    }

    const { wozWaardeEuro, wozPeildatum, wozHistory } =
      parseWozHistoryFromPayload(payload);

    // Bij een tijdelijke 5xx serverfout zonder resultaat NIET permanent als leeg markeren
    if (wozWaardeEuro == null && sawServerError) {
      return {
        kadastraleAanduiding: code,
        wozWaardeEuro: null,
        wozPeildatum: null,
        wozHistory: [],
        fetchedAt: null,
        source: "altum_live",
        transientError: true,
      };
    }

    return {
      kadastraleAanduiding: code,
      wozWaardeEuro,
      wozPeildatum,
      wozHistory,
      fetchedAt: new Date().toISOString(),
      source: "altum_live",
    };
  } catch {
    // Enkele timeout/netwerkfout: markeer als transientError zonder de hele batch stil te leggen
    return {
      kadastraleAanduiding: code,
      wozWaardeEuro: null,
      wozPeildatum: null,
      wozHistory: [],
      fetchedAt: null,
      source: "altum_live",
      transientError: true,
    };
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Veilige live WOZ-diagnose voor `/api/health?probe=2241BT-9`.
 */
export async function probeAltumWozLive(
  postcode: string,
  housenumber: number,
  houseaddition?: string
): Promise<{
  mode: "live" | "mock" | "unconfigured";
  httpStatus?: number;
  ok: boolean;
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  historyCount?: number;
  earliestPeildatum?: string | null;
  error?: string;
}> {
  const mode = getAltumMode();
  const apiKey = process.env.ALTUM_API_KEY?.trim();
  if (mode !== "live" || !apiKey) {
    return { mode, ok: false, error: "ALTUM_API_KEY niet actief in live-modus" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ALTUM_WOZ_TIMEOUT_MS);
  try {
    const res = await fetch(`${ALTUM_BASE_URL}/woz`, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        postcode: postcode.replace(/\s+/g, "").toUpperCase(),
        housenumber: String(housenumber),
        ...(houseaddition ? { addition: houseaddition } : {}),
        cache: 1,
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    const data = await res.json().catch(() => null);
    const parsed = parseWozHistoryFromPayload(data);
    return {
      mode,
      httpStatus: res.status,
      ok: res.ok,
      wozWaardeEuro: parsed.wozWaardeEuro,
      wozPeildatum: parsed.wozPeildatum,
      historyCount: parsed.wozHistory.length,
      earliestPeildatum: parsed.wozHistory[0]?.peildatum ?? null,
    };
  } catch (err) {
    return {
      mode,
      ok: false,
      error: (err as Error).message || "Netwerkfout bij Altum WOZ API",
    };
  } finally {
    clearTimeout(timer);
  }
}

export const AltumWozService = {
  getMode: getAltumMode,

  /**
   * Haalt de volledige historische WOZ-reeks op voor één woning via Altum AI `/woz`.
   * Wordt uitsluitend aangeroepen wanneer een woning gevolgd of gekocht wordt, en
   * centraal opgeslagen in zowel PostgreSQL (`parcel_woz_history`) als Redis.
   */
  async lookup(
    input: AltumWozInput,
    signal?: AbortSignal
  ): Promise<AltumWozResult> {
    const code = input.kadastraleAanduiding.trim().toUpperCase();
    const mode = getAltumMode();

    if (mode === "unconfigured") {
      return {
        kadastraleAanduiding: code,
        wozWaardeEuro: null,
        wozPeildatum: null,
        wozHistory: [],
        fetchedAt: null,
        source: "unconfigured",
      };
    }

    const local = localWozCache.get(code);
    if (local && local.wozWaardeEuro != null && (mode === "mock" || local.source !== "mock")) {
      return local;
    }

    // v2 cache-sleutel bevat volledige historische `wozHistory` + `fetchedAt`
    const cacheKey = `cache:altum:woz:v2:${mode}:${code}`;
    const cached = await getCachedJson<AltumWozResult>(cacheKey);
    if (cached && cached.wozWaardeEuro != null && Array.isArray(cached.wozHistory)) {
      const hit: AltumWozResult = {
        ...cached,
        fetchedAt: cached.fetchedAt ?? new Date().toISOString(),
        source: mode === "live" ? "altum_cache" : "mock",
      };
      localWozCache.set(code, hit);
      return hit;
    }

    const result =
      mode === "live"
        ? await fetchLiveAltumWoz(input, signal)
        : generateMockWozResult(code);

    if (!result.rateLimited && !result.transientError && (result.wozWaardeEuro != null || mode === "mock")) {
      localWozCache.set(code, result);
      await setCachedJson(cacheKey, result, ALTUM_WOZ_CACHE_TTL_SECONDS);
    }
    return result;
  },

  async lookupBatch(
    inputs: AltumWozInput[],
    signal?: AbortSignal
  ): Promise<Map<string, AltumWozResult>> {
    const out = new Map<string, AltumWozResult>();
    if (inputs.length === 0) return out;

    const dedup = new Map<string, AltumWozInput>();
    for (const item of inputs) {
      const code = item.kadastraleAanduiding.trim().toUpperCase();
      if (!code || dedup.has(code)) continue;
      dedup.set(code, { ...item, kadastraleAanduiding: code });
    }

    // Beleefde concurrency (3 parallel) + lichte pacing + circuit-breaker bij HTTP 429
    // zodat we Altum API-voorwaarden en rate-limits altijd respecteren.
    const limit = pLimit(3);
    let circuitBrokenRetryMs: number | null = null;
    let liveCallIndex = 0;

    await Promise.all(
      Array.from(dedup.values()).map((item) =>
        limit(async () => {
          const code = item.kadastraleAanduiding;
          if (circuitBrokenRetryMs != null) {
            out.set(code, {
              kadastraleAanduiding: code,
              wozWaardeEuro: null,
              wozPeildatum: null,
              wozHistory: [],
              fetchedAt: null,
              source: "altum_live",
              rateLimited: true,
              retryAfterMs: circuitBrokenRetryMs,
            });
            return;
          }

          if (liveCallIndex > 0 && getAltumMode() === "live") {
            await sleepMs(60, signal);
          }
          liveCallIndex++;

          const res = await AltumWozService.lookup(item, signal);
          if (res.rateLimited) {
            circuitBrokenRetryMs = res.retryAfterMs ?? 3000;
          }
          out.set(res.kadastraleAanduiding, res);
        })
      )
    );

    return out;
  },
};
