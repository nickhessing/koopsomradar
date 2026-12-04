import crypto from "crypto";
import type {
  DataSourceName,
  DetectedParcelEvent,
  EmailCadence,
  NotificationPreferences,
  SourceFetchStatus,
} from "./types";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Berekent een stabiele, deterministische SHA-256 content-hash voor Change Data Capture (CDC).
 * Alleen wanneer deze hash verandert t.o.v. de opgeslagen `parcel_source_state.content_hash`,
 * is de bronpayload inhoudelijk gewijzigd.
 */
export function computeSourcePayloadHash(
  source: DataSourceName,
  payload: Record<string, unknown>
): string {
  const canonicalKeys = Object.keys(payload).sort();
  const normalized: Record<string, unknown> = { __source: source };
  for (const key of canonicalKeys) {
    const val = payload[key];
    if (val !== undefined) {
      normalized[key] = val;
    }
  }
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(normalized))
    .digest("hex")
    .slice(0, 32);
}

/**
 * Nederlandse WOZ-kalender:
 * Gemeenten publiceren nieuwe WOZ-beschikkingen (peildatum 1 januari van vorig jaar)
 * jaarlijks tussen 1 februari en 30 april.
 * - Vóór 1 februari van jaar Y is het laatst verwachte peiljaar `Y - 2` (bijv. jan 2026 -> 2024).
 * - Vanaf 1 februari van jaar Y is het laatst verwachte peiljaar `Y - 1` (bijv. mrt 2026 -> 2025).
 */
export function getExpectedLatestWozYear(now: Date = new Date()): number {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth(); // 0 = jan, 1 = feb
  return month >= 1 ? year - 1 : year - 2;
}

function isInWozPublicationWindow(now: Date): boolean {
  const month = now.getUTCMonth(); // 1 = feb, 2 = mrt, 3 = apr, 4 = mei
  return month >= 1 && month <= 4;
}

/**
 * Berekent het optimale volgende verversingsmoment (`next_refresh_at`) per databron
 * op basis van domeinregels, actualiteit, populariteit en fout-backoff.
 *
 * Voorkomt onnodige API-calls (tot ~85% reductie op WOZ en BAG/EP-Online) zonder
 * vertraging bij relevante wijzigingen.
 */
export function computeNextRefreshAt(params: {
  source: DataSourceName;
  status: SourceFetchStatus;
  now?: Date;
  consecutiveFailures?: number;
  /** Aantal actieve volgers voor dit perceel (hoger = snellere mutatie-check) */
  followerCount?: number;
  /** Laatste transactiedatum (YYYY-MM-DD) voor adaptieve verversing na recente verkoop */
  latestTransactiedatum?: string | null;
  /** Hoogst bekende WOZ-peildatum (YYYY-MM-DD) voor kalendergestuurde WOZ-scheduling */
  latestWozPeildatum?: string | null;
  /** Vervaldatum energielabel (YYYY-MM-DD) */
  energielabelGeldigTot?: string | null;
  /** True wanneer BAG-verblijfsobject-ID al succesvol is gekoppeld */
  hasBagVerblijfsobjectId?: boolean;
}): Date {
  const now = params.now ?? new Date();
  const failures = Math.max(0, params.consecutiveFailures ?? 0);

  // 1. Rate-limit of tijdelijke fout -> nette exponentiële backoff
  if (params.status === "rate_limited") {
    const minutes = Math.min(240, 30 * Math.pow(2, Math.min(failures, 3)));
    return new Date(now.getTime() + minutes * 60 * 1000);
  }

  if (params.status === "error") {
    const backoffHours = Math.min(72, Math.pow(2, Math.min(failures, 6)));
    return new Date(now.getTime() + backoffHours * HOUR_MS);
  }

  // 2. Per-bron slimme domeinregels
  switch (params.source) {
    case "altum_ping": {
      if (params.status === "not_found") {
        // Onbekend/niet-adresseerbaar perceel niet dagelijks blijven pingen
        const days = Math.min(7, 2 + failures);
        return new Date(now.getTime() + days * DAY_MS);
      }

      const followers = params.followerCount ?? 1;
      const recentlySold = isWithinDays(params.latestTransactiedatum, 30, now);
      // Hoge prioriteit (recente verkoop of >= 3 volgers) -> 12 uur; standaard -> 24 uur
      const intervalHours = recentlySold || followers >= 3 ? 12 : 24;
      return new Date(now.getTime() + intervalHours * HOUR_MS);
    }

    case "altum_woz": {
      if (params.status === "not_found") {
        return new Date(now.getTime() + 90 * DAY_MS);
      }

      const expectedYear = getExpectedLatestWozYear(now);
      const knownYear = extractIsoYear(params.latestWozPeildatum);

      if (knownYear !== null && knownYear >= expectedYear) {
        // Actuele jaarbeschikking al binnen! Niet meer aanroepen tot 15 februari van volgend publicatiejaar.
        const nextPubYear =
          now.getUTCMonth() >= 1
            ? now.getUTCFullYear() + 1
            : now.getUTCFullYear();
        return new Date(Date.UTC(nextPubYear, 1, 15, 7, 0, 0));
      }

      // Binnen het gemeentelijke publicatievenster (feb–mei) elke 14 dagen controleren
      if (isInWozPublicationWindow(now)) {
        return new Date(now.getTime() + 14 * DAY_MS);
      }

      // Buiten publicatievenster maar waarde is nog ouder: 60 dagen wachten
      return new Date(now.getTime() + 60 * DAY_MS);
    }

    case "ep_online": {
      if (params.status === "not_found") {
        return new Date(now.getTime() + 90 * DAY_MS);
      }

      // Na een recente verkoop registreren kopers vaak binnen 30-90 dagen een nieuw energielabel
      if (isWithinDays(params.latestTransactiedatum, 45, now)) {
        return new Date(now.getTime() + 30 * DAY_MS);
      }

      const validUntilMs = params.energielabelGeldigTot
        ? Date.parse(params.energielabelGeldigTot)
        : Number.NaN;
      if (
        Number.isFinite(validUntilMs) &&
        validUntilMs > now.getTime() + 30 * DAY_MS
      ) {
        return new Date(now.getTime() + 180 * DAY_MS);
      }

      return new Date(now.getTime() + 90 * DAY_MS);
    }

    case "pdok_bag": {
      if (params.status === "not_found" || !params.hasBagVerblijfsobjectId) {
        const days = Math.min(30, 7 * Math.pow(2, Math.min(failures, 2)));
        return new Date(now.getTime() + days * DAY_MS);
      }
      return new Date(now.getTime() + 180 * DAY_MS);
    }
  }
}

function extractIsoYear(iso: string | null | undefined): number | null {
  if (!iso || iso.length < 4) return null;
  const parsed = Number.parseInt(iso.slice(0, 4), 10);
  return Number.isFinite(parsed) && parsed >= 1900 && parsed <= 2100
    ? parsed
    : null;
}

function isWithinDays(
  isoDate: string | null | undefined,
  days: number,
  now: Date
): boolean {
  if (!isoDate) return false;
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return false;
  const diff = now.getTime() - ts;
  return diff >= 0 && diff <= days * DAY_MS;
}

/**
 * Haalt het huidige uur (0–23) en de weekdag (0 = zo .. 6 = za) op in tijdzone `Europe/Amsterdam`.
 */
export function getAmsterdamClock(date: Date = new Date()): {
  hour: number;
  minute: number;
  dayOfWeek: number;
} {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Amsterdam",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  }).formatToParts(date);

  const hourRaw = Number.parseInt(
    parts.find((p) => p.type === "hour")?.value ?? "0",
    10
  );
  const minute = Number.parseInt(
    parts.find((p) => p.type === "minute")?.value ?? "0",
    10
  );
  const weekdayStr = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  return {
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute,
    dayOfWeek: weekdayMap[weekdayStr] ?? 1,
  };
}

/**
 * Bepaalt of een tijdstip binnen de geconfigureerde stille uren valt (Europe/Amsterdam).
 * Ondersteunt zowel nachtvensters (`22 -> 7`) als dagvensters (`12 -> 14`).
 */
export function isWithinQuietHours(
  now: Date,
  quietStart: number | null | undefined,
  quietEnd: number | null | undefined
): boolean {
  if (quietStart == null || quietEnd == null) return false;
  if (quietStart === quietEnd) return false;

  const { hour } = getAmsterdamClock(now);
  if (quietStart > quietEnd) {
    // Nachtvenster over middernacht (bijv. 22:00 – 07:00)
    return hour >= quietStart || hour < quietEnd;
  }
  return hour >= quietStart && hour < quietEnd;
}

/**
 * Berekent het eerstvolgende toegestane verzendmoment voor een directe melding,
 * rekening houdend met stille uren in `Europe/Amsterdam`.
 */
export function computeNextAllowedSendTime(
  now: Date,
  prefs: Pick<NotificationPreferences, "quietHoursStart" | "quietHoursEnd">
): Date {
  if (!isWithinQuietHours(now, prefs.quietHoursStart, prefs.quietHoursEnd)) {
    return now;
  }

  const endHour = prefs.quietHoursEnd ?? 7;
  // Stap vooruit per uur tot we buiten het stille venster zijn (max 24 iteraties, DST-veilig)
  let candidate = new Date(now.getTime());
  candidate.setUTCMinutes(0, 0, 0);
  for (let i = 1; i <= 25; i++) {
    candidate = new Date(candidate.getTime() + HOUR_MS);
    const clock = getAmsterdamClock(candidate);
    if (clock.hour === endHour) {
      return candidate;
    }
  }
  return new Date(now.getTime() + 8 * HOUR_MS);
}

/**
 * Berekent het geplande verzendmoment voor een e-mailbericht o.b.v. de gekozen cadans.
 */
export function computeScheduledDeliveryTime(
  now: Date,
  cadence: EmailCadence,
  prefs: Pick<
    NotificationPreferences,
    "quietHoursStart" | "quietHoursEnd" | "digestHourCet"
  >
): Date {
  if (cadence === "instant") {
    return computeNextAllowedSendTime(now, prefs);
  }

  const targetHour = Math.max(0, Math.min(23, prefs.digestHourCet ?? 7));

  if (cadence === "daily_digest") {
    // Zoek de eerstvolgende keer dat Amsterdam-klok `targetHour:30` raakt
    const base = new Date(now.getTime());
    base.setUTCMinutes(30, 0, 0);
    for (let h = 0; h <= 25; h++) {
      const candidate = new Date(base.getTime() + h * HOUR_MS);
      if (candidate.getTime() <= now.getTime()) continue;
      if (getAmsterdamClock(candidate).hour === targetHour) {
        return candidate;
      }
    }
    return new Date(now.getTime() + DAY_MS);
  }

  // weekly_digest -> eerstvolgende maandag om `targetHour:30` CET/CEST
  const base = new Date(now.getTime());
  base.setUTCMinutes(30, 0, 0);
  for (let h = 0; h <= 24 * 8; h++) {
    const candidate = new Date(base.getTime() + h * HOUR_MS);
    if (candidate.getTime() <= now.getTime()) continue;
    const clock = getAmsterdamClock(candidate);
    if (clock.dayOfWeek === 1 && clock.hour === targetHour) {
      return candidate;
    }
  }
  return new Date(now.getTime() + 7 * DAY_MS);
}

/**
 * Filtert events op basis van gebruikersvoorkeuren en ruisdrempels
 * (zoals minimale WOZ-stijging/-daling in procenten).
 */
export function shouldNotifyUserForEvent(
  event: Pick<DetectedParcelEvent, "eventType" | "newValue">,
  prefs: Pick<
    NotificationPreferences,
    | "notifyTransactions"
    | "notifyWozUpdates"
    | "notifyEnergielabelChanges"
    | "minWozChangePct"
  >
): boolean {
  switch (event.eventType) {
    case "transaction_detected":
      return prefs.notifyTransactions;

    case "woz_updated": {
      if (!prefs.notifyWozUpdates) return false;
      const minPct = Math.max(0, prefs.minWozChangePct ?? 0);
      if (minPct <= 0) return true;
      const deltaPctRaw = event.newValue?.deltaPct;
      if (typeof deltaPctRaw !== "number" || !Number.isFinite(deltaPctRaw)) {
        return true;
      }
      return Math.abs(deltaPctRaw) >= minPct;
    }

    case "energielabel_changed":
      return prefs.notifyEnergielabelChanges;

    case "surface_area_changed":
      // Alleen relevant voor historie/audit, niet als push-ruis
      return false;
  }
}
