import pLimit from "p-limit";
import { getRuntimeDatabaseUrl } from "@/lib/env";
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
  source: "altum_live" | "altum_cache" | "mock" | "unconfigured";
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

export function getAltumMode(): "live" | "mock" | "unconfigured" {
  const explicit = process.env.ALTUM_API_MODE?.toLowerCase();
  if (explicit === "mock") return "mock";
  if (process.env.ALTUM_API_KEY && process.env.ALTUM_API_KEY.trim().length > 0) {
    return "live";
  }
  // Op een productie-/database-omgeving nooit nep-transactiedatums verzinnen zonder API-key
  if (getRuntimeDatabaseUrl()) {
    return "unconfigured";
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
 * Deterministische demo-transactiedatum (uitsluitend voor lokale demo zonder database).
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

/**
 * Herkent of een eerder opgeslagen `latest_transactiedatum` op een niet-ontgrendeld
 * perceel exact overeenkomt met de oude deterministische mock-hash (`daysAgo = 14 + hash % 2200`)
 * zodat oude mock-datums (zoals 16 jun 2024 voor WSN01-B-9606) zichzelf direct opschonen.
 */
export function isLegacyMockTransactionDate(
  kadastraleAanduiding: string,
  isoDate: string | null | undefined,
  referenceIso?: string | null
): boolean {
  if (!isoDate) return false;
  const code = kadastraleAanduiding.trim().toUpperCase();
  if (!code) return false;
  const txMs = Date.parse(`${isoDate.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(txMs)) return false;

  const expectedDaysAgo = 14 + (deterministicHash(code) % 2200);
  const refMs =
    referenceIso && !Number.isNaN(Date.parse(referenceIso))
      ? Date.parse(referenceIso)
      : Date.now();
  const actualDaysAgo = (refMs - txMs) / 86_400_000;
  // Tolerantie van ±7 dagen rondom het moment van opslaan of vandaag
  if (Math.abs(actualDaysAgo - expectedDaysAgo) <= 7) {
    return true;
  }
  const fromNowDaysAgo = (Date.now() - txMs) / 86_400_000;
  return Math.abs(fromNowDaysAgo - expectedDaysAgo) <= 7;
}

/**
 * Controleert of een door `/v2/transaction/ping` teruggegeven `date`-veld in werkelijkheid
 * de datum van vandaag (standaard `valuation_date`) echoot in plaats van een historische verkoopdatum.
 */
function isEchoedTodayDate(isoDate: string, nowMs: number = Date.now()): boolean {
  const ts = Date.parse(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(ts)) return true;
  // Kadaster-leveringen hebben standaard registratievertraging; een ping-datum
  // binnen ±3 dagen van vandaag of in de toekomst is de query-/peildatum, niet de koopdatum.
  const diffDays = (nowMs - ts) / 86_400_000;
  return diffDays <= 3;
}

function detectAvailabilityFromOutput(rawOutput: unknown): boolean | null {
  if (typeof rawOutput !== "string") return null;
  const lower = rawOutput.toLowerCase();
  if (
    lower.includes("not available") ||
    lower.includes("no transaction") ||
    lower.includes("niet beschikbaar") ||
    lower.includes("geen transactie")
  ) {
    return false;
  }
  if (lower.includes("available") || lower.includes("beschikbaar")) {
    return true;
  }
  return null;
}

/**
 * Veilige live diagnose voor `/api/health?probe=2241BT-9` (bevat nooit secrets).
 */
export async function probeAltumPingLive(
  postcode: string,
  housenumber: number,
  houseaddition?: string
): Promise<{
  mode: "live" | "mock" | "unconfigured";
  endpoint?: string;
  httpStatus?: number;
  v1FallbackStatus?: number;
  ok: boolean;
  output?: string | null;
  rawDate?: string | number | null;
  parsedIsoDate?: string | null;
  rejectedAsTodayEcho?: boolean;
  hint?: string;
  error?: string;
}> {
  const mode = getAltumMode();
  const apiKey = process.env.ALTUM_API_KEY?.trim();
  if (mode !== "live" || !apiKey) {
    return { mode, ok: false, error: "ALTUM_API_KEY niet actief in live-modus" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ALTUM_TIMEOUT_MS);
  const bodyJson = JSON.stringify({
    postcode: postcode.replace(/\s+/g, "").toUpperCase(),
    housenumber,
    ...(houseaddition ? { houseaddition } : {}),
  });
  const headers = {
    "x-api-key": apiKey,
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  try {
    let endpoint = "/v2/transaction/ping";
    let res = await fetch(`${ALTUM_BASE_URL}${endpoint}`, {
      method: "POST",
      headers,
      body: bodyJson,
      signal: controller.signal,
      cache: "no-store",
    });

    let v1FallbackStatus: number | undefined;
    if (res.status === 403) {
      const v1Res = await fetch(`${ALTUM_BASE_URL}/transaction/ping`, {
        method: "POST",
        headers,
        body: bodyJson,
        signal: controller.signal,
        cache: "no-store",
      });
      v1FallbackStatus = v1Res.status;
      if (v1Res.ok) {
        endpoint = "/transaction/ping";
        res = v1Res;
      }
    }

    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const rawDate = (data.date ?? data.Date ?? data.transaction_date ?? null) as
      | string
      | number
      | null;
    const parsedIsoDate = parseAltumDateToIso(rawDate);
    return {
      mode,
      endpoint,
      httpStatus: res.status,
      ...(v1FallbackStatus != null ? { v1FallbackStatus } : {}),
      ok: res.ok,
      output:
        typeof (data.output ?? data.Output ?? data.message) === "string"
          ? String(data.output ?? data.Output ?? data.message)
          : null,
      rawDate,
      parsedIsoDate,
      rejectedAsTodayEcho: parsedIsoDate
        ? isEchoedTodayDate(parsedIsoDate)
        : false,
      ...(res.status === 403
        ? {
            hint: "De Kadaster Transaction API (incl. ping) is niet actief op deze Altum API-key. Volgens Altum vereist dit een betaald Platform-abonnement met de Kadaster Transaction API ingeschakeld (niet beschikbaar in de gratis trial).",
          }
        : {}),
    };
  } catch (err) {
    return {
      mode,
      ok: false,
      error: (err as Error).message || "Netwerkfout bij Altum ping",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLiveAltumPing(
  input: AltumAddressInput,
  signal?: AbortSignal
): Promise<AltumPingResult> {
  const code = input.kadastraleAanduiding.trim().toUpperCase();
  const apiKey = process.env.ALTUM_API_KEY?.trim();
  if (!apiKey) {
    return {
      kadastraleAanduiding: code,
      latestTransactiedatum: null,
      hasTransaction: false,
      source: "unconfigured",
    };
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
    const reqInit: RequestInit = {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(parsedAddress),
      signal: controller.signal,
      cache: "no-store",
    };

    let res = await fetch(`${ALTUM_BASE_URL}/v2/transaction/ping`, reqInit);
    if (res.status === 403) {
      res = await fetch(`${ALTUM_BASE_URL}/transaction/ping`, reqInit);
    }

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
      transaction_date?: string | number | null;
      TransactionDate?: string | number | null;
      last_transaction_date?: string | number | null;
    };

    const outputAvailability = detectAvailabilityFromOutput(
      data.output ?? data.Output
    );
    const explicitTxDate = parseAltumDateToIso(
      data.transaction_date ?? data.TransactionDate ?? data.last_transaction_date
    );
    const rawPingDate = parseAltumDateToIso(data.date ?? data.Date);

    // Vertrouw een expliciet `transaction_date`-veld altijd; filter bij generieke `date`
    // geëchode peildatums (vandaag) weg zodat niet alle panden vandaag tonen.
    const verifiedTxDate =
      explicitTxDate ??
      (rawPingDate && !isEchoedTodayDate(rawPingDate) ? rawPingDate : null);

    const hasTransaction =
      outputAvailability !== null
        ? outputAvailability
        : Boolean(verifiedTxDate || rawPingDate);

    return {
      kadastraleAanduiding: code,
      latestTransactiedatum: hasTransaction ? verifiedTxDate : null,
      hasTransaction,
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
    const reqInit: RequestInit = {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(parsedAddress),
      signal: controller.signal,
      cache: "no-store",
    };

    let res = await fetch(`${ALTUM_BASE_URL}/v2/transaction`, reqInit);
    if (res.status === 403) {
      res = await fetch(`${ALTUM_BASE_URL}/transaction`, reqInit);
    }

    if (!res.ok) {
      throw new Error(`Altum AI transaction API fout (${res.status})`);
    }

    const raw = (await res.json()) as unknown;
    // Altum V1/V2 kan een kale array, `{ transactions: [...] }`, `{ output: [...] }`,
    // `{ Output: [...] }` of een enkel transactie-object teruggeven.
    let entries: Array<Record<string, unknown>> = [];
    if (Array.isArray(raw)) {
      entries = raw as Array<Record<string, unknown>>;
    } else if (raw && typeof raw === "object") {
      const obj = raw as Record<string, unknown>;
      const nestedArray =
        (Array.isArray(obj.transactions) && obj.transactions) ||
        (Array.isArray(obj.output) && obj.output) ||
        (Array.isArray(obj.Output) && obj.Output) ||
        (Array.isArray(obj.data) && obj.data) ||
        null;
      entries = nestedArray
        ? (nestedArray as Array<Record<string, unknown>>)
        : [obj];
    }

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
   * Controleert of een Kadaster-transactie beschikbaar is en retourneert uitsluitend
   * een geverifieerde historische transactiedatum (nooit een geëchode peildatum).
   */
  async ping(
    input: AltumAddressInput,
    signal?: AbortSignal
  ): Promise<AltumPingResult> {
    const code = input.kadastraleAanduiding.trim().toUpperCase();
    const mode = getAltumMode();

    if (mode === "unconfigured") {
      return {
        kadastraleAanduiding: code,
        latestTransactiedatum: null,
        hasTransaction: false,
        source: "unconfigured",
      };
    }

    const local = localPingCache.get(code);
    if (local && (mode === "mock" || local.source !== "mock")) {
      return local;
    }

    const cacheKey = `cache:altum:ping:v4:${mode}:${code}`;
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
   * Detecteert daarnaast of een live ping-batch voor alle panden exact dezelfde
   * database-peildatum retourneert en voorkomt dat die onterecht als verkoopdatum wordt getoond.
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

    // Extra vangnet in live-modus: als >= 3 verschillende percelen in één batch exact
    // dezelfde ping-datum teruggeven (bijv. maandelijkse Kadaster-snapshotdatum van Altum),
    // is dit een algemene peildatum en niet de individuele verkoopdatum van elk pand.
    if (getAltumMode() === "live") {
      const datedEntries = Array.from(out.values()).filter(
        (r) => r.latestTransactiedatum != null
      );
      if (datedEntries.length >= 3) {
        const uniqueDates = new Set(
          datedEntries.map((r) => r.latestTransactiedatum)
        );
        if (uniqueDates.size === 1) {
          for (const entry of datedEntries) {
            const sanitized: AltumPingResult = {
              ...entry,
              latestTransactiedatum: null,
            };
            out.set(entry.kadastraleAanduiding, sanitized);
            localPingCache.set(entry.kadastraleAanduiding, sanitized);
          }
        }
      }
    }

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
