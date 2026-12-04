import pLimit from "p-limit";
import { getAltumMode, parseDutchAddressForAltum } from "@/lib/altum/service";
import { getCachedJson, setCachedJson } from "@/lib/redis";

const ALTUM_BASE_URL =
  process.env.ALTUM_API_BASE_URL?.replace(/\/+$/, "") || "https://api.altum.ai";
/** WOZ-waarden worden jaarlijks door gemeenten vastgesteld; 90 dagen Redis-cache voorkomt onnodige herhaalde calls */
const ALTUM_WOZ_CACHE_TTL_SECONDS = 90 * 24 * 60 * 60;
const ALTUM_WOZ_TIMEOUT_MS = 5500;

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
  /** Waardepeildatum (ISO YYYY-MM-DD, meestal 1 januari voorgaand jaar) */
  wozPeildatum: string | null;
  source: "altum_live" | "altum_cache" | "mock" | "unconfigured";
}

interface RawWozEntry {
  Date?: string | null;
  date?: string | null;
  Value?: string | number | null;
  value?: string | number | null;
}

const localWozCache = new Map<string, AltumWozResult>();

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

function parseLatestWozFromPayload(payload: unknown): {
  wozWaardeEuro: number | null;
  wozPeildatum: string | null;
} {
  if (!payload || typeof payload !== "object") {
    return { wozWaardeEuro: null, wozPeildatum: null };
  }
  const root = payload as Record<string, unknown>;
  const output = (root.Output ?? root.output ?? root) as Record<string, unknown>;
  const list = (output?.wozvalue ?? output?.WozValue ?? output?.woz_values) as
    | RawWozEntry[]
    | undefined;

  if (!Array.isArray(list) || list.length === 0) {
    return { wozWaardeEuro: null, wozPeildatum: null };
  }

  const parsed = list
    .map((entry) => {
      const peildatum = parseWozDateToIso(entry.Date ?? entry.date);
      const rawVal = entry.Value ?? entry.value;
      const numeric =
        typeof rawVal === "number"
          ? rawVal
          : rawVal != null
            ? Number(String(rawVal).replace(/[^\d.]/g, ""))
            : NaN;
      return {
        peildatum,
        euro: Number.isFinite(numeric) && numeric > 1000 ? Math.round(numeric) : null,
      };
    })
    .filter((e) => e.euro != null)
    .sort((a, b) => (b.peildatum ?? "").localeCompare(a.peildatum ?? ""));

  const latest = parsed[0];
  if (!latest || latest.euro == null) {
    return { wozWaardeEuro: null, wozPeildatum: null };
  }
  return {
    wozWaardeEuro: latest.euro,
    wozPeildatum: latest.peildatum,
  };
}

function generateMockWozResult(code: string): AltumWozResult {
  const h = deterministicHash(`woz:${code}`);
  const euro = 285_000 + (h % 140) * 5_000;
  return {
    kadastraleAanduiding: code,
    wozWaardeEuro: euro,
    wozPeildatum: "2025-01-01",
    source: "mock",
  };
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
      source: "unconfigured",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ALTUM_WOZ_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      return {
        kadastraleAanduiding: code,
        wozWaardeEuro: null,
        wozPeildatum: null,
        source: "altum_live",
      };
    }
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    let payload: unknown = null;

    // 1. Primaire route: POST /woz op postcode + huisnummer (+ toevoeging)
    const parsedAddr = parseDutchAddressForAltum(input);
    if (parsedAddr) {
      const res = await fetch(`${ALTUM_BASE_URL}/woz`, {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          postcode: parsedAddr.postcode,
          housenumber: String(parsedAddr.housenumber),
          ...(parsedAddr.houseaddition
            ? { addition: parsedAddr.houseaddition }
            : {}),
          cache: 1,
        }),
        signal: controller.signal,
        cache: "no-store",
      });
      if (res.ok) {
        payload = await res.json().catch(() => null);
      }
    }

    // 2. Fallback: GET /woz?bag_id={16-cijferig BAG-ID}
    const vboId = input.bagVerblijfsobjectId?.trim();
    if (!payload && vboId && /^\d{16}$/.test(vboId)) {
      const res = await fetch(
        `${ALTUM_BASE_URL}/woz?bag_id=${encodeURIComponent(vboId)}`,
        {
          method: "GET",
          headers: {
            "x-api-key": apiKey,
            Accept: "application/json",
          },
          signal: controller.signal,
          cache: "no-store",
        }
      );
      if (res.ok) {
        payload = await res.json().catch(() => null);
      }
    }

    const { wozWaardeEuro, wozPeildatum } = parseLatestWozFromPayload(payload);
    return {
      kadastraleAanduiding: code,
      wozWaardeEuro,
      wozPeildatum,
      source: "altum_live",
    };
  } catch {
    return {
      kadastraleAanduiding: code,
      wozWaardeEuro: null,
      wozPeildatum: null,
      source: "altum_live",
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
    const parsed = parseLatestWozFromPayload(data);
    return {
      mode,
      httpStatus: res.status,
      ok: res.ok,
      wozWaardeEuro: parsed.wozWaardeEuro,
      wozPeildatum: parsed.wozPeildatum,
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
   * Haalt de officiële gemeentelijke WOZ-waarde op voor één woning via Altum AI `/woz`.
   * Wordt alleen aangeroepen wanneer een woning gevolgd of gekocht wordt, en centraal opgeslagen.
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
        source: "unconfigured",
      };
    }

    const local = localWozCache.get(code);
    if (local && (mode === "mock" || local.source !== "mock")) {
      return local;
    }

    const cacheKey = `cache:altum:woz:v1:${mode}:${code}`;
    const cached = await getCachedJson<AltumWozResult>(cacheKey);
    if (cached) {
      const hit: AltumWozResult = {
        ...cached,
        source: mode === "live" ? "altum_cache" : "mock",
      };
      localWozCache.set(code, hit);
      return hit;
    }

    const result =
      mode === "live"
        ? await fetchLiveAltumWoz(input, signal)
        : generateMockWozResult(code);

    localWozCache.set(code, result);
    if (result.wozWaardeEuro != null || mode === "mock") {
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

    const limit = pLimit(4);
    await Promise.all(
      Array.from(dedup.values()).map((item) =>
        limit(async () => {
          const res = await AltumWozService.lookup(item, signal);
          out.set(res.kadastraleAanduiding, res);
        })
      )
    );

    return out;
  },
};
