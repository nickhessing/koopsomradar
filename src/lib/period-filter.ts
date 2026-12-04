export type PeriodPreset =
  | "all"
  | "30d"
  | "3m"
  | "1y"
  | "3y"
  | "5y"
  | "ytd"
  | "custom";

export interface PeriodFilterValue {
  preset: PeriodPreset;
  /** ISO datum YYYY-MM-DD (alleen gebruikt bij preset === "custom") */
  from: string | null;
  /** ISO datum YYYY-MM-DD (alleen gebruikt bij preset === "custom") */
  to: string | null;
}

export const DEFAULT_PERIOD_FILTER: PeriodFilterValue = {
  preset: "all",
  from: null,
  to: null,
};

export interface PeriodPresetMeta {
  value: Exclude<PeriodPreset, "custom">;
  label: string;
  shortLabel: string;
}

export const PERIOD_PRESETS: PeriodPresetMeta[] = [
  { value: "all", label: "Alle perioden", shortLabel: "Alles" },
  { value: "30d", label: "Laatste 30 dagen", shortLabel: "30 dgn" },
  { value: "3m", label: "Laatste 3 maanden", shortLabel: "3 mnd" },
  { value: "1y", label: "Laatste 12 maanden", shortLabel: "1 jr" },
  { value: "3y", label: "Laatste 3 jaar", shortLabel: "3 jr" },
  { value: "5y", label: "Laatste 5 jaar", shortLabel: "5 jr" },
  { value: "ytd", label: "Dit jaar", shortLabel: "Dit jaar" },
];

const SHORT_MONTHS_NL = [
  "jan",
  "feb",
  "mrt",
  "apr",
  "mei",
  "jun",
  "jul",
  "aug",
  "sep",
  "okt",
  "nov",
  "dec",
];

function toIsoDateOnly(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseIsoUtc(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const match = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const dt = new Date(
    Date.UTC(
      Number.parseInt(match[1], 10),
      Number.parseInt(match[2], 10) - 1,
      Number.parseInt(match[3], 10)
    )
  );
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function addMonthsUtc(date: Date, deltaMonths: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + deltaMonths;
  const d = date.getUTCDate();
  const target = new Date(Date.UTC(y, m, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target;
}

function addDaysUtc(date: Date, deltaDays: number): Date {
  return new Date(date.getTime() + deltaDays * 86_400_000);
}

/**
 * Normaliseert een datumstring (ISO datum of timestamp) naar `YYYY-MM-DD`.
 */
export function normalizeIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/**
 * Bepaalt het effectieve [from, to] datumvenster (inclusief, `YYYY-MM-DD`)
 * voor een gekozen preset of aangepaste periode.
 */
export function resolvePeriodBounds(
  filter: PeriodFilterValue,
  now: Date = new Date()
): { from: string | null; to: string | null } {
  const todayUtc = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  );
  const todayIso = toIsoDateOnly(todayUtc);

  switch (filter.preset) {
    case "all":
      return { from: null, to: null };
    case "30d":
      return { from: toIsoDateOnly(addDaysUtc(todayUtc, -30)), to: todayIso };
    case "3m":
      return { from: toIsoDateOnly(addMonthsUtc(todayUtc, -3)), to: todayIso };
    case "1y":
      return { from: toIsoDateOnly(addMonthsUtc(todayUtc, -12)), to: todayIso };
    case "3y":
      return { from: toIsoDateOnly(addMonthsUtc(todayUtc, -36)), to: todayIso };
    case "5y":
      return { from: toIsoDateOnly(addMonthsUtc(todayUtc, -60)), to: todayIso };
    case "ytd":
      return {
        from: `${todayUtc.getUTCFullYear()}-01-01`,
        to: todayIso,
      };
    case "custom": {
      const f = normalizeIsoDate(filter.from);
      const t = normalizeIsoDate(filter.to);
      if (f && t && f > t) {
        return { from: t, to: f };
      }
      return { from: f, to: t };
    }
  }
}

export function isPeriodFilterActive(filter: PeriodFilterValue): boolean {
  if (filter.preset === "all") return false;
  if (filter.preset === "custom") {
    return Boolean(normalizeIsoDate(filter.from) || normalizeIsoDate(filter.to));
  }
  return true;
}

/**
 * Controleert of een transactiedatum binnen de actieve periode valt.
 * Bij `preset === "all"` retourneert deze functie altijd `true`.
 */
export function isDateInPeriod(
  dateStr: string | null | undefined,
  filter: PeriodFilterValue,
  now?: Date
): boolean {
  if (!isPeriodFilterActive(filter)) return true;
  const iso = normalizeIsoDate(dateStr);
  if (!iso) return false;
  const { from, to } = resolvePeriodBounds(filter, now);
  if (from && iso < from) return false;
  if (to && iso > to) return false;
  return true;
}

/**
 * Pakt de meest actuele bekende transactiedatum van een perceel
 * (Altum ping `latestTransactiedatum` of ontgrendelde `unlockedTransactiedatum`).
 */
export function getEffectiveTransactionDate(item: {
  latestTransactiedatum?: string | null;
  unlockedTransactiedatum?: string | null;
}): string | null {
  const a = normalizeIsoDate(item.latestTransactiedatum);
  const b = normalizeIsoDate(item.unlockedTransactiedatum);
  if (a && b) return a >= b ? a : b;
  return a ?? b ?? null;
}

/**
 * Bepaalt of een aangepaste periode exact één heel kalenderjaar beslaat (bijv. 2025-01-01..2025-12-31).
 */
export function getFullYearSelection(filter: PeriodFilterValue): number | null {
  if (filter.preset !== "custom") return null;
  const f = normalizeIsoDate(filter.from);
  const t = normalizeIsoDate(filter.to);
  if (!f || !t) return null;
  const mFrom = f.match(/^(\d{4})-01-01$/);
  const mTo = t.match(/^(\d{4})-12-31$/);
  if (mFrom && mTo && mFrom[1] === mTo[1]) {
    return Number.parseInt(mFrom[1], 10);
  }
  return null;
}

export function selectFullYear(year: number): PeriodFilterValue {
  return {
    preset: "custom",
    from: `${year}-01-01`,
    to: `${year}-12-31`,
  };
}

/**
 * Schakelt met 1 klik (`‹` of `›`) naar de vorige of volgende periode.
 * - Vanaf "Alle perioden": `‹` springt direct naar het huidige jaar.
 * - Bij een kalenderjaar of "Dit jaar": schakelt per jaar (2026 ↔ 2025 ↔ 2024).
 * - Bij een relatieve of aangepaste periode: verschuift het venster met exact dezelfde duur.
 */
export function stepPeriodFilter(
  filter: PeriodFilterValue,
  direction: -1 | 1,
  now: Date = new Date()
): PeriodFilterValue {
  const currentYear = now.getFullYear();

  if (filter.preset === "all") {
    if (direction === -1) {
      return selectFullYear(currentYear);
    }
    return filter;
  }

  const fullYear = getFullYearSelection(filter);
  if (fullYear != null) {
    const targetYear = fullYear + direction;
    if (targetYear > currentYear) return DEFAULT_PERIOD_FILTER;
    return selectFullYear(Math.max(1993, targetYear));
  }

  if (filter.preset === "ytd") {
    if (direction === -1) return selectFullYear(currentYear - 1);
    return filter;
  }

  const bounds = resolvePeriodBounds(filter, now);
  const fromDt = parseIsoUtc(bounds.from);
  const toDt = parseIsoUtc(bounds.to);
  if (!fromDt || !toDt) return DEFAULT_PERIOD_FILTER;

  const spanDays = Math.max(
    1,
    Math.round((toDt.getTime() - fromDt.getTime()) / 86_400_000)
  );
  const todayUtc = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  );

  let nextFrom = addDaysUtc(fromDt, direction * (spanDays + 1));
  let nextTo = addDaysUtc(toDt, direction * (spanDays + 1));

  if (direction === 1 && nextTo.getTime() >= todayUtc.getTime()) {
    // Terug naar het heden: als het een preset was, herstel de preset
    if (filter.preset !== "custom") {
      return { preset: filter.preset, from: null, to: null };
    }
    const overflow = nextTo.getTime() - todayUtc.getTime();
    nextTo = todayUtc;
    nextFrom = new Date(nextFrom.getTime() - overflow);
  }

  return {
    preset: "custom",
    from: toIsoDateOnly(nextFrom),
    to: toIsoDateOnly(nextTo),
  };
}

export function canStepPeriodForward(
  filter: PeriodFilterValue,
  now: Date = new Date()
): boolean {
  if (filter.preset === "all") return false;
  const fullYear = getFullYearSelection(filter);
  if (fullYear != null) {
    return fullYear < now.getFullYear();
  }
  if (filter.preset !== "custom") return false;
  const toDt = parseIsoUtc(filter.to);
  if (!toDt) return false;
  const todayUtc = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  );
  return toDt.getTime() < todayUtc.getTime();
}

function formatCompactMonthYear(iso: string): string {
  const dt = parseIsoUtc(iso);
  if (!dt) return iso;
  const m = SHORT_MONTHS_NL[dt.getUTCMonth()];
  const y = String(dt.getUTCFullYear()).slice(-2);
  return `${m} '${y}`;
}

export function formatPeriodShortLabel(filter: PeriodFilterValue): string {
  if (filter.preset !== "custom") {
    const found = PERIOD_PRESETS.find((p) => p.value === filter.preset);
    return found?.label ?? "Alle perioden";
  }

  const fullYear = getFullYearSelection(filter);
  if (fullYear != null) return `Jaar ${fullYear}`;

  const f = normalizeIsoDate(filter.from);
  const t = normalizeIsoDate(filter.to);
  if (!f && !t) return "Alle perioden";

  // Check multi-year exact bounds (YYYY-01-01 .. YYYY-12-31)
  if (f && t && f.endsWith("-01-01") && t.endsWith("-12-31")) {
    return `${f.slice(0, 4)} – ${t.slice(0, 4)}`;
  }

  if (f && t) {
    return `${formatCompactMonthYear(f)} – ${formatCompactMonthYear(t)}`;
  }
  if (f) return `Vanaf ${formatCompactMonthYear(f)}`;
  return `T/m ${formatCompactMonthYear(t!)}`;
}

export interface TimelineYearBucket {
  year: number;
  count: number;
  /** Relatieve hoogte 0..1 t.o.v. drukste jaar */
  ratio: number;
}

/**
 * Bouwt een jaar-histogram voor de visuele tijdsbalk (minimaal 6 jaar t/m huidig jaar).
 */
export function buildTransactionHistogram(
  dates: Array<string | null | undefined>,
  now: Date = new Date()
): {
  minYear: number;
  maxYear: number;
  buckets: TimelineYearBucket[];
  totalDated: number;
} {
  const currentYear = now.getFullYear();
  const counts = new Map<number, number>();
  let earliestYear = currentYear - 7;
  let totalDated = 0;

  for (const raw of dates) {
    const iso = normalizeIsoDate(raw);
    if (!iso) continue;
    const yr = Number.parseInt(iso.slice(0, 4), 10);
    if (!Number.isFinite(yr) || yr < 1993 || yr > currentYear + 1) continue;
    totalDated++;
    counts.set(yr, (counts.get(yr) ?? 0) + 1);
    if (yr < earliestYear) earliestYear = yr;
  }

  // Begrens de tijdsbalk tot maximaal 12 jaar terug voor een overzichtelijk histogram
  const minYear = Math.max(currentYear - 11, Math.min(earliestYear, currentYear - 6));
  const maxYear = currentYear;

  let maxCount = 0;
  for (let y = minYear; y <= maxYear; y++) {
    const c = counts.get(y) ?? 0;
    if (c > maxCount) maxCount = c;
  }

  const buckets: TimelineYearBucket[] = [];
  for (let y = minYear; y <= maxYear; y++) {
    const count = counts.get(y) ?? 0;
    buckets.push({
      year: y,
      count,
      ratio: maxCount > 0 ? count / maxCount : 0,
    });
  }

  return { minYear, maxYear, buckets, totalDated };
}

// =============================================================================
// Tijdlijn-afspeelfunctie (Play-modus van eerste transactie t/m vandaag)
// =============================================================================

export interface TimelinePlaybackEvent {
  code: string;
  label: string;
  /** ISO datum YYYY-MM-DD */
  date: string;
  centroidLngLat: [number, number];
  koopsomCents?: number | null;
  isMutation?: boolean;
  isUnlocked?: boolean;
}

export interface TimelinePlaybackFrame {
  /** Huidige afspeeldatum (ISO YYYY-MM-DD) */
  dateIso: string;
  /** Genormaliseerde voortgang 0..1 langs de volledige tijdspanne */
  progress: number;
  /** Percelen die op exact deze stap nieuw tevoorschijn poppen */
  poppedEvents: TimelinePlaybackEvent[];
  /** Duur van deze stap bij 1x snelheid (ms): kort voor lege maanden, langer bij pop-in */
  baseDwellMs: number;
}

/**
 * Bouwt een vloeiende reeks chronologische afspeelstappen vanaf de allereerste
 * transactiedatum t/m vandaag, waarbij tussenliggende maanden soepel doorschuiven
 * en elke echte perceelverkoop exact op zijn datum even blijft hangen zodat hij
 * duidelijk op de kaart kan oppoppen.
 */
export function buildPlaybackFrames(
  rawEvents: TimelinePlaybackEvent[],
  now: Date = new Date()
): {
  startDate: string | null;
  endDate: string;
  events: TimelinePlaybackEvent[];
  frames: TimelinePlaybackFrame[];
} {
  const todayUtc = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  );
  const endDate = toIsoDateOnly(todayUtc);

  const normalized = rawEvents
    .map((e) => {
      const iso = normalizeIsoDate(e.date);
      return iso ? { ...e, date: iso } : null;
    })
    .filter((e): e is TimelinePlaybackEvent => Boolean(e))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (normalized.length === 0) {
    return { startDate: null, endDate, events: [], frames: [] };
  }

  const startDate = normalized[0].date;
  const effectiveEnd =
    normalized[normalized.length - 1].date > endDate
      ? normalized[normalized.length - 1].date
      : endDate;

  const startDt = parseIsoUtc(startDate)!;
  const endDt = parseIsoUtc(effectiveEnd)!;
  const totalSpanMs = Math.max(86_400_000, endDt.getTime() - startDt.getTime());

  // Groepeer events per exacte ISO-datum
  const eventsByDate = new Map<string, TimelinePlaybackEvent[]>();
  for (const ev of normalized) {
    const arr = eventsByDate.get(ev.date) ?? [];
    arr.push(ev);
    eventsByDate.set(ev.date, arr);
  }

  // Bepaal tussenstappen (1 maand bij <= 6 jaar, 2 maanden bij langere reeksen)
  const totalMonthsApprox = Math.max(
    1,
    Math.round(totalSpanMs / (30.4375 * 86_400_000))
  );
  const monthStride = totalMonthsApprox > 72 ? 2 : 1;

  const dateSet = new Set<string>();
  dateSet.add(startDate);
  dateSet.add(effectiveEnd);
  for (const evDate of eventsByDate.keys()) {
    dateSet.add(evDate);
  }

  let cursor = new Date(
    Date.UTC(startDt.getUTCFullYear(), startDt.getUTCMonth() + monthStride, 1)
  );
  while (cursor.getTime() < endDt.getTime()) {
    dateSet.add(toIsoDateOnly(cursor));
    cursor = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + monthStride, 1)
    );
  }

  const sortedDates = Array.from(dateSet).sort();
  const emptyStepsCount = sortedDates.filter((d) => !eventsByDate.has(d)).length;
  // Zorg dat lege maanden samen maximaal ~6 seconden duren (soepel & energiek)
  const emptyDwellMs = Math.max(
    75,
    Math.min(180, Math.round(5500 / Math.max(1, emptyStepsCount)))
  );

  const frames: TimelinePlaybackFrame[] = sortedDates.map((dateIso) => {
    const dt = parseIsoUtc(dateIso)!;
    const progress = Math.max(
      0,
      Math.min(1, (dt.getTime() - startDt.getTime()) / totalSpanMs)
    );
    const poppedEvents = eventsByDate.get(dateIso) ?? [];
    const baseDwellMs = poppedEvents.length > 0 ? 1150 : emptyDwellMs;
    return {
      dateIso,
      progress,
      poppedEvents,
      baseDwellMs,
    };
  });

  return {
    startDate,
    endDate: effectiveEnd,
    events: normalized,
    frames,
  };
}

// =============================================================================
// Historische WOZ-waarden over tijd (tijdsfilter + viewport-gebonden afspelen)
// =============================================================================

export interface WozValuePoint {
  peildatum: string;
  waardeEuro: number;
}

export interface ResolvedWozForPeriod {
  waardeEuro: number | null;
  peildatum: string | null;
  /** Oudste bekende WOZ (of beginwaarde) voor groei-indicatie */
  baselineWaardeEuro: number | null;
  baselinePeildatum: string | null;
}

export function normalizeWozHistory(item: {
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  wozHistory?: WozValuePoint[] | null;
}): WozValuePoint[] {
  const byDate = new Map<string, number>();

  if (Array.isArray(item.wozHistory)) {
    for (const pt of item.wozHistory) {
      const iso = normalizeIsoDate(pt.peildatum);
      if (iso && Number.isFinite(pt.waardeEuro) && pt.waardeEuro > 0) {
        byDate.set(iso, Math.round(pt.waardeEuro));
      }
    }
  }

  if (
    item.wozWaardeEuro != null &&
    Number.isFinite(item.wozWaardeEuro) &&
    item.wozWaardeEuro > 0
  ) {
    const iso = normalizeIsoDate(item.wozPeildatum);
    if (iso && !byDate.has(iso)) {
      byDate.set(iso, Math.round(item.wozWaardeEuro));
    }
  }

  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([peildatum, waardeEuro]) => ({ peildatum, waardeEuro }));
}

/**
 * Bepaalt de geldende WOZ-waarde van een perceel voor de gekozen tijdsfilter:
 * - Bij "Alle perioden": de laatst bekende WOZ-waarde.
 * - Bij een actieve tijdsfilter of Play-stap `[from, to]`: de meest recente
 *   bekende WOZ-waarde op of vóór `to` (waardoor de waarde vloeiend meebeweegt
 *   met elke jaarstap op de tijdlijn).
 */
export function resolveWozForPeriod(
  item: {
    wozWaardeEuro?: number | null;
    wozPeildatum?: string | null;
    wozHistory?: WozValuePoint[] | null;
  },
  filter: PeriodFilterValue,
  now: Date = new Date()
): ResolvedWozForPeriod {
  const history = normalizeWozHistory(item);
  if (history.length === 0) {
    // Fallback als er wel een waarde is maar geen peildatum
    if (
      !isPeriodFilterActive(filter) &&
      item.wozWaardeEuro != null &&
      item.wozWaardeEuro > 0
    ) {
      return {
        waardeEuro: Math.round(item.wozWaardeEuro),
        peildatum: normalizeIsoDate(item.wozPeildatum),
        baselineWaardeEuro: null,
        baselinePeildatum: null,
      };
    }
    return {
      waardeEuro: null,
      peildatum: null,
      baselineWaardeEuro: null,
      baselinePeildatum: null,
    };
  }

  const baseline = history[0];

  if (!isPeriodFilterActive(filter)) {
    const latest = history[history.length - 1];
    return {
      waardeEuro: latest.waardeEuro,
      peildatum: latest.peildatum,
      baselineWaardeEuro: history.length > 1 ? baseline.waardeEuro : null,
      baselinePeildatum: history.length > 1 ? baseline.peildatum : null,
    };
  }

  const { to } = resolvePeriodBounds(filter, now);
  const todayUtc = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  );
  const cutoff = to ?? toIsoDateOnly(todayUtc);

  let match: WozValuePoint | null = null;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].peildatum <= cutoff) {
      match = history[i];
      break;
    }
  }

  if (!match) {
    return {
      waardeEuro: null,
      peildatum: null,
      baselineWaardeEuro: null,
      baselinePeildatum: null,
    };
  }

  return {
    waardeEuro: match.waardeEuro,
    peildatum: match.peildatum,
    baselineWaardeEuro:
      baseline.peildatum < match.peildatum ? baseline.waardeEuro : null,
    baselinePeildatum:
      baseline.peildatum < match.peildatum ? baseline.peildatum : null,
  };
}

/**
 * Controleert of een `[lng, lat]` punt binnen de actuele kaart-viewport `[west, south, east, north]` valt.
 */
export function isPointInViewportBounds(
  lngLat: [number, number],
  bounds: [number, number, number, number] | null | undefined
): boolean {
  if (!bounds) return true;
  const [west, south, east, north] = bounds;
  const [lng, lat] = lngLat;
  return lng >= west && lng <= east && lat >= south && lat <= north;
}

export interface WozPlaybackFrameSummary {
  peiljaar: number;
  peildatum: string;
  parcelCount: number;
  medianWozEuro: number | null;
  deltaPctFromStart: number | null;
  startYear: number | null;
}

export interface WozPlaybackFrame {
  dateIso: string;
  progress: number;
  baseDwellMs: number;
  summary: WozPlaybackFrameSummary;
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Bouwt jaarlijkse afspeelstappen voor de WOZ-ontwikkeling van uitsluitend
 * de gevolgde/gekochte percelen die op dat moment in beeld zijn.
 */
export function buildWozPlaybackFrames(
  parcelsInViewport: Array<{
    wozWaardeEuro?: number | null;
    wozPeildatum?: string | null;
    wozHistory?: WozValuePoint[] | null;
  }>
): {
  startDate: string | null;
  endDate: string;
  frames: WozPlaybackFrame[];
} {
  const normalizedHistories = parcelsInViewport
    .map((p) => normalizeWozHistory(p))
    .filter((h) => h.length > 0);

  if (normalizedHistories.length === 0) {
    const today = toIsoDateOnly(new Date());
    return { startDate: null, endDate: today, frames: [] };
  }

  const peildatumSet = new Set<string>();
  for (const hist of normalizedHistories) {
    for (const pt of hist) {
      peildatumSet.add(pt.peildatum);
    }
  }

  const sortedDates = Array.from(peildatumSet).sort();
  if (sortedDates.length === 0) {
    const today = toIsoDateOnly(new Date());
    return { startDate: null, endDate: today, frames: [] };
  }

  const startDate = sortedDates[0];
  const endDate = sortedDates[sortedDates.length - 1];
  const startYear = Number.parseInt(startDate.slice(0, 4), 10) || null;
  let baselineMedian: number | null = null;

  const frames: WozPlaybackFrame[] = sortedDates.map((dateIso, idx) => {
    const activeValues: number[] = [];
    for (const hist of normalizedHistories) {
      let latestAtDate: number | null = null;
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i].peildatum <= dateIso) {
          latestAtDate = hist[i].waardeEuro;
          break;
        }
      }
      if (latestAtDate != null && latestAtDate > 0) {
        activeValues.push(latestAtDate);
      }
    }

    const medianWozEuro = computeMedian(activeValues);
    if (idx === 0 && medianWozEuro != null) {
      baselineMedian = medianWozEuro;
    }

    const deltaPctFromStart =
      idx > 0 &&
      baselineMedian != null &&
      baselineMedian > 0 &&
      medianWozEuro != null
        ? Math.round(((medianWozEuro - baselineMedian) / baselineMedian) * 100)
        : idx === 0
          ? 0
          : null;

    const progress =
      sortedDates.length === 1 ? 1 : idx / (sortedDates.length - 1);

    return {
      dateIso,
      progress,
      baseDwellMs: 1150,
      summary: {
        peiljaar: Number.parseInt(dateIso.slice(0, 4), 10),
        peildatum: dateIso,
        parcelCount: activeValues.length,
        medianWozEuro,
        deltaPctFromStart,
        startYear,
      },
    };
  });

  return {
    startDate,
    endDate,
    frames,
  };
}


