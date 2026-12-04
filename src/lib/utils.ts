import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Converteert WGS84 (EPSG:4326 lon/lat) naar Web Mercator (EPSG:3857 x/y meters)
 * zodat client-side geselecteerde percelen direct met de uniforme PostGIS-projectie
 * kunnen worden opgeslagen.
 */
export function lngLatToWebMercator(
  lng: number,
  lat: number
): { x: number; y: number } {
  const MAX_LAT = 85.05112878;
  const clampedLat = Math.max(Math.min(lat, MAX_LAT), -MAX_LAT);
  const R = 6378137.0;
  const x = (lng * Math.PI * R) / 180.0;
  const y = R * Math.log(Math.tan(Math.PI / 4 + (clampedLat * Math.PI) / 360.0));
  return { x, y };
}

/**
 * Converteert Web Mercator (EPSG:3857 x/y meters) terug naar WGS84 [lng, lat].
 */
export function webMercatorToLngLat(x: number, y: number): [number, number] {
  const R = 6378137.0;
  const lng = (x * 180.0) / (Math.PI * R);
  const lat = ((2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180.0) / Math.PI;
  return [lng, lat];
}

/**
 * Formatteert kadastrale oppervlakte in m² volgens Nederlandse notatie.
 */
export function formatAreaM2(area?: number | null): string {
  if (area == null || Number.isNaN(area) || area <= 0) return "—";
  return `${Math.round(area).toLocaleString("nl-NL")} m²`;
}

/**
 * Formatteert een bedrag in eurocenten naar Nederlandse euro-weergave.
 */
export function formatEuroFromCents(cents: number | bigint): string {
  const euros = Number(cents) / 100;
  return new Intl.NumberFormat("nl-NL", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  }).format(euros);
}

/**
 * Formatteert een bedrag in hele euro's naar Nederlandse euro-weergave (bijv. WOZ-waarde).
 */
export function formatEuro(euros: number): string {
  return new Intl.NumberFormat("nl-NL", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  }).format(euros);
}

/**
 * Berekent prijs per m² in hele euro's vanuit koopsom (eurocenten) en oppervlakte (m²).
 */
export function computeEuroPerM2(
  koopsomCents?: number | bigint | null,
  areaM2?: number | null
): number | null {
  if (
    koopsomCents == null ||
    areaM2 == null ||
    !Number.isFinite(areaM2) ||
    areaM2 <= 0
  ) {
    return null;
  }
  const euros = Number(koopsomCents) / 100;
  if (!Number.isFinite(euros) || euros <= 0) return null;
  return Math.round(euros / areaM2);
}

/**
 * Formatteert een bedrag per m² naar compacte Nederlandse notatie (bijv. € 4.250/m²).
 */
export function formatEuroPerM2(eurosPerM2?: number | null): string {
  if (eurosPerM2 == null || !Number.isFinite(eurosPerM2) || eurosPerM2 <= 0) {
    return "—";
  }
  return `€ ${Math.round(eurosPerM2).toLocaleString("nl-NL")}/m²`;
}

/**
 * Formatteert een ISO datumstring (YYYY-MM-DD) naar Nederlandse datum (bijv. 28 nov 2026).
 */
export function formatDutchDate(isoDate?: string | null): string {
  if (!isoDate) return "—";
  const trimmed = isoDate.trim();
  const dateOnlyMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})$/);
  const parsed = new Date(
    dateOnlyMatch ? `${dateOnlyMatch[1]}T12:00:00Z` : trimmed
  );
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return new Intl.DateTimeFormat("nl-NL", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Europe/Amsterdam",
  }).format(parsed);
}
