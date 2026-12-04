import pLimit from "p-limit";
import { getCachedJson, setCachedJson } from "@/lib/redis";

const ALTUM_BASE_URL =
  process.env.ALTUM_API_BASE_URL?.replace(/\/+$/, "") || "https://api.altum.ai";
const ALTUM_PING_CACHE_TTL_SECONDS = 24 * 60 * 60; // 24 uur (binnen fair-use limiet ~10k/dag)
const ALTUM_TIMEOUT_MS = 4500;

export interface AltumAddressInput {
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
}

export interface AltumPingResult {
  kadastraleAanduiding: string;
  /** Laatste geregistreerde transactiedatum (ISO YYYY-MM-DD) zonder de koopsom op te halen */
  latestTransactiedatum: string | null;
  hasTransaction: boolean;
  source: "altum_live" | "altum_cache" | "mock";
}

export interface AltumTransactionDetailResult {
  kadastraleAanduiding: string;
  koopsomCents: number;
  transactiedatum: string;
  indexedKoopsomCents: number | null;
  source: "altum_live" | "mock";
}

interface ParsedDutchAddress {
  postcode: string;
  housenumber: number;
  houseaddition?: string;
}

// L1 proces-cache voor directe herhaalde lookups
const localPingCache = new Map<string, AltumPingResult>();

/**
 * Identieke FNV-1a hash als in `KadasterService`, zodat mock-pingdatums en
 * mock-koopsomdatums per perceel exact op elkaar aansluiten.
 */
function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0);
}

export function getAltumMode(): "live" | "mock" {
  const explicit = process.env.ALTUM_API_MODE?.toLowerCase();
  if (explicit === "mock") return "mock";
  if (process.env.ALTUM_API_KEY && process.env.ALTUM_API_KEY.trim().length > 0) {
    return "live";
  }
  return "mock";
}

/**
 * Converteert Altum `YYYYMMDD` (bijv. "20210602") of ISO-string naar `YYYY-MM-DD`.
 */
export function parseAltumDateToIso(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // YYYYMMDD
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) {
    const [, y, m, d] = compact;
    const iso = `${y}-${m}-${d}`;
    const parsed = Date.parse(`${iso}T00:00:00Z`);
    return Number.isNaN(parsed) ? null : iso;
  }

  // YYYY-MM-DD...
  const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) {
    const parsed = Date.parse(`${isoMatch[1]}T00:00:00Z`);
    return Number.isNaN(parsed) ? null : isoMatch[1];
  }

  return null;
}

/**
 * Haalt postcode (6 tekens zonder spatie), huisnummer (number) en optionele toevoeging
 * uit losse velden of een samengesteld BAG-adres (bijv. "Keizersgracht 412A, 1016 GC Amsterdam").
 */
export function parseDutchAddressForAltum(
  input: Pick<AltumAddressInput, "postcode" | "huisnummer" | "bagAdres">
): ParsedDutchAddress | null {
  let rawPostcode = (input.postcode ?? "").replace(/\s+/g, "").toUpperCase();
  let rawHuisnummer = (input.huisnummer ?? "").trim();

  if (!rawPostcode && input.bagAdres) {
    const pcMatch = input.bagAdres.match(/\b([1-9]\d{3})\s*([A-Za-z]{2})\b/);
    if (pcMatch) {
      rawPostcode = `${pcMatch[1]}${pcMatch[2].toUpperCase()}`;
    }
  }

  if (!rawHuisnummer && input.bagAdres) {
    // Pak straat + huisnummer deel vóór de komma
    const streetPart = input.bagAdres.split(",")[0]?.trim() ?? "";
    const nrMatch = streetPart.match(/\s(\d+[A-Za-z0-9\-\s]*)$/);
    if (nrMatch) {
      rawHuisnummer = nrMatch[1].trim();
    }
  }

  if (!/^[1-9]\d{3}[A-Z]{2}$/.test(rawPostcode) || !rawHuisnummer) {
    return null;
  }

  const parts = rawHuisnummer.match(/^(\d+)\s*[-/]?\s*(.*)$/);
  if (!parts) return null;

  const housenumber = Number.parseInt(parts[1], 10);
  if (!Number.isFinite(housenumber) || housenumber <= 0) return null;

  const addition = parts[2]?.trim();
  return {
    postcode: rawPostcode,
    housenumber,
    ...(addition ? { houseaddition: addition } : {}),
  };
}

/**
 * Deterministische demo-transactiedatum (identiek aan `KadasterService` mock-koopsom).
 */
export function generateMockPingResult(
  kadastraleAanduiding: string
): AltumPingResult {
  const code = kadastraleAanduiding.trim().toUpperCase();
  const h = deterministicHash(code);
  const daysAgo = 14 + (h % 2200);
  const txDate = new Date(Date.now() - daysAgo * 86_400_000);
  return {
    kadastraleAanduiding: code,
    latestTransactiedatum: txDate.toISOString().slice(0, 10),
    hasTransaction: true,
    source: "mock",
  };
}

async function fetchLiveAltumPing(
  input: AltumAddressInput,
  signal?: AbortSignal
): Promise<AltumPingResult> {
  const code = input.kadastraleAanduiding.trim().toUpperCase();
  const apiKey = process.env.ALTUM_API_KEY?.trim();
  if (!apiKey) {
    return generateMockPingResult(code);
  }

  const parsedAddress = parseDutchAddressForAltum(input);
  if (!parsedAddress) {
    return {
      kadastraleAanduiding: code,
      latestTransactiedatum: null,
      hasTransaction: false,
      source: "altum_live",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ALTUM_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      return {
        kadastraleAanduiding: code,
        latestTransactiedatum: null,
        hasTransaction: false,
        source: "altum_live",
      };
    }
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(`${ALTUM_BASE_URL}/v2/transaction/ping`, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(parsedAddress),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!res.ok) {
      // 404 of "niet gevonden" betekent dat er geen woningtransactie sinds 1993 bekend is
      return {
        kadastraleAanduiding: code,
        latestTransactiedatum: null,
        hasTransaction: false,
        source: "altum_live",
      };
    }

    const data = (await res.json()) as {
      output?: string;
      Output?: string;
      date?: string | number | null;
      Date?: string | number | null;
    };

    const isoDate = parseAltumDateToIso(data.date ?? data.Date);
    return {
      kadastraleAanduiding: code,
      latestTransactiedatum: isoDate,
      hasTransaction: isoDate != null,
      source: "altum_live",
    };
  } catch {
    return {
      kadastraleAanduiding: code,
      latestTransactiedatum: null,
      hasTransaction: false,
      source: "altum_live",
    };
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

async function fetchLiveAltumTransaction(
  input: AltumAddressInput
): Promise<AltumTransactionDetailResult | null> {
  const code = input.kadastraleAanduiding.trim().toUpperCase();
  const apiKey = process.env.ALTUM_API_KEY?.trim();
  if (!apiKey) return null;

  const parsedAddress = parseDutchAddressForAltum(input);
  if (!parsedAddress) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ALTUM_TIMEOUT_MS + 2000);

  try {
    const res = await fetch(`${ALTUM_BASE_URL}/v2/transaction`, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(parsedAddress),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!res.ok) {
      throw new Error(`Altum AI transaction API fout (${res.status})`);
    }

    const raw = (await res.json()) as unknown;
    // Altum V2 kan een lijst van transacties of een object met transacties teruggeven;
    // pak altijd de meest recente transactie op basis van `transaction_date`.
    const entries: Array<Record<string, unknown>> = Array.isArray(raw)
      ? (raw as Array<Record<string, unknown>>)
      : raw && typeof raw === "object"
        ? Array.isArray((raw as { transactions?: unknown }).transactions)
          ? ((raw as { transactions: Array<Record<string, unknown>> }).transactions)
          : [raw as Record<string, unknown>]
        : [];

    const valid = entries
      .map((entry) => {
        const isoDate = parseAltumDateToIso(
          entry.transaction_date ?? entry.TransactionDate
        );
        const priceEuro = Number(
          entry.transaction_price ?? entry.TransactionPrice ?? NaN
        );
        const indexedEuro = Number(
          entry.transaction_price_indexed ?? entry.TransactionPriceIndexed ?? NaN
        );
        return {
          isoDate,
          priceEuro,
          indexedEuro: Number.isFinite(indexedEuro) ? indexedEuro : null,
        };
      })
      .filter((e) => e.isoDate && Number.isFinite(e.priceEuro) && e.priceEuro > 0)
      .sort((a, b) => (b.isoDate ?? "").localeCompare(a.isoDate ?? ""));

    const latest = valid[0];
    if (!latest || !latest.isoDate) return null;

    return {
      kadastraleAanduiding: code,
      koopsomCents: Math.round(latest.priceEuro * 100),
      transactiedatum: latest.isoDate,
      indexedKoopsomCents:
        latest.indexedEuro != null ? Math.round(latest.indexedEuro * 100) : null,
      source: "altum_live",
    };
  } finally {
    clearTimeout(timer);
  }
}

export const AltumTransactionService = {
  getMode: getAltumMode,
  isLive: () => getAltumMode() === "live",

  /**
   * 0-credits beschikbaarheids- & datumcheck via Altum AI `POST /v2/transaction/ping`.
   * Retourneert de laatste geregistreerde transactiedatum (YYYY-MM-DD) zonder koopsom.
   */
  async ping(
    input: AltumAddressInput,
    signal?: AbortSignal
  ): Promise<AltumPingResult> {
    const code = input.kadastraleAanduiding.trim().toUpperCase();
    const mode = getAltumMode();

    const local = localPingCache.get(code);
    if (local && (mode === "mock" || local.source !== "mock")) {
      return local;
    }

    const cacheKey = `cache:altum:ping:v2:${mode}:${code}`;
    const cached = await getCachedJson<AltumPingResult>(cacheKey);
    if (cached) {
      const hit: AltumPingResult = {
        ...cached,
        source: mode === "live" ? "altum_cache" : "mock",
      };
      localPingCache.set(code, hit);
      return hit;
    }

    const result =
      mode === "live"
        ? await fetchLiveAltumPing(input, signal)
        : generateMockPingResult(code);

    localPingCache.set(code, result);
    await setCachedJson(cacheKey, result, ALTUM_PING_CACHE_TTL_SECONDS);
    return result;
  },

  /**
   * Rate-limited batch-ping voor max. 50 percelen tegelijk.
   */
  async pingBatch(
    inputs: AltumAddressInput[],
    signal?: AbortSignal
  ): Promise<Map<string, AltumPingResult>> {
    const out = new Map<string, AltumPingResult>();
    if (inputs.length === 0) return out;

    const dedup = new Map<string, AltumAddressInput>();
    for (const item of inputs) {
      const code = item.kadastraleAanduiding.trim().toUpperCase();
      if (!code || dedup.has(code)) continue;
      dedup.set(code, { ...item, kadastraleAanduiding: code });
    }

    const limit = pLimit(5);
    await Promise.all(
      Array.from(dedup.values()).map((item) =>
        limit(async () => {
          const res = await AltumTransactionService.ping(item, signal);
          out.set(res.kadastraleAanduiding, res);
        })
      )
    );

    return out;
  },

  /**
   * Betaalde Altum AI `POST /v2/transaction` voor het ophalen van de koopsom
   * (alleen in live-modus met `ALTUM_API_KEY`).
   */
  async getTransactionDetail(
    input: AltumAddressInput
  ): Promise<AltumTransactionDetailResult | null> {
    if (getAltumMode() !== "live") return null;
    return fetchLiveAltumTransaction(input);
  },
};
