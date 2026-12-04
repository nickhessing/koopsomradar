"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import {
  CalendarRange,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  buildTransactionHistogram,
  canStepPeriodForward,
  DEFAULT_PERIOD_FILTER,
  formatPeriodShortLabel,
  getFullYearSelection,
  isPeriodFilterActive,
  PERIOD_PRESETS,
  resolvePeriodBounds,
  selectFullYear,
  stepPeriodFilter,
  type PeriodFilterValue,
  type PeriodPreset,
} from "@/lib/period-filter";

export interface PeriodTimelineProps {
  value: PeriodFilterValue;
  onChange: (next: PeriodFilterValue) => void;
  /** Alle bekende transactiedatums voor het live mini-histogram */
  transactionDates: Array<string | null | undefined>;
  /** Aantal items dat binnen de huidige periode valt */
  matchedCount?: number;
  /** Totaal aantal items vóór periodefilter */
  totalCount?: number;
  /** Uitlijning van de desktop-popover */
  align?: "left" | "right";
  /** Compacte variant (bijv. zwevend op de kaart) */
  compact?: boolean;
  className?: string;
}

const VALID_PRESETS_LABEL = "Periodefilter transactiedatum";

function isoToMonthIndex(iso: string, minYear: number): number {
  const y = Number.parseInt(iso.slice(0, 4), 10);
  const m = Number.parseInt(iso.slice(5, 7), 10);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return 0;
  return (y - minYear) * 12 + (m - 1);
}

function monthIndexToIso(index: number, minYear: number, endOfMonth: boolean): string {
  const clamped = Math.max(0, Math.round(index));
  const year = minYear + Math.floor(clamped / 12);
  const monthIdx = clamped % 12; // 0..11
  const month = String(monthIdx + 1).padStart(2, "0");
  if (!endOfMonth) {
    return `${year}-${month}-01`;
  }
  const lastDay = new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();
  return `${year}-${month}-${String(lastDay).padStart(2, "0")}`;
}

/**
 * Centrale, responsieve periodekiezer met 1-klik presets, visueel transactie-histogram,
 * dubbele tijdsbalk-slider en agenda-datumkiezers (desktop popover + mobiele bottom-sheet).
 */
export function PeriodTimeline({
  value,
  onChange,
  transactionDates,
  matchedCount,
  totalCount,
  align = "left",
  compact = false,
  className,
}: PeriodTimelineProps) {
  const [open, setOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);

  const active = isPeriodFilterActive(value);
  const shortLabel = formatPeriodShortLabel(value);
  const canStepForward = canStepPeriodForward(value);
  const fullYearSelected = getFullYearSelection(value);

  const histogram = React.useMemo(
    () => buildTransactionHistogram(transactionDates),
    [transactionDates]
  );

  const bounds = React.useMemo(() => resolvePeriodBounds(value), [value]);

  const totalMonths = Math.max(
    12,
    (histogram.maxYear - histogram.minYear + 1) * 12 - 1
  );

  const startMonthIdx = React.useMemo(() => {
    if (!bounds.from) return 0;
    return Math.max(
      0,
      Math.min(totalMonths, isoToMonthIndex(bounds.from, histogram.minYear))
    );
  }, [bounds.from, histogram.minYear, totalMonths]);

  const endMonthIdx = React.useMemo(() => {
    if (!bounds.to) return totalMonths;
    return Math.max(
      0,
      Math.min(totalMonths, isoToMonthIndex(bounds.to, histogram.minYear))
    );
  }, [bounds.to, histogram.minYear, totalMonths]);

  // Sluit desktop-popover bij buiten klikken of Escape
  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-period-mobile-sheet='true']")) {
        return;
      }
      if (containerRef.current && !containerRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const handlePresetClick = (preset: Exclude<PeriodPreset, "custom">) => {
    onChange({ preset, from: null, to: null });
  };

  const handleStartSliderChange = (nextStart: number) => {
    const safeStart = Math.min(nextStart, endMonthIdx);
    const nextFrom = monthIndexToIso(safeStart, histogram.minYear, false);
    const nextTo =
      endMonthIdx >= totalMonths
        ? `${histogram.maxYear}-12-31`
        : monthIndexToIso(endMonthIdx, histogram.minYear, true);
    if (safeStart <= 0 && endMonthIdx >= totalMonths) {
      onChange(DEFAULT_PERIOD_FILTER);
      return;
    }
    onChange({ preset: "custom", from: nextFrom, to: nextTo });
  };

  const handleEndSliderChange = (nextEnd: number) => {
    const safeEnd = Math.max(nextEnd, startMonthIdx);
    const nextFrom =
      startMonthIdx <= 0
        ? `${histogram.minYear}-01-01`
        : monthIndexToIso(startMonthIdx, histogram.minYear, false);
    const nextTo = monthIndexToIso(safeEnd, histogram.minYear, true);
    if (startMonthIdx <= 0 && safeEnd >= totalMonths) {
      onChange(DEFAULT_PERIOD_FILTER);
      return;
    }
    onChange({ preset: "custom", from: nextFrom, to: nextTo });
  };

  const handleCustomDateChange = (side: "from" | "to", iso: string) => {
    const nextFrom = side === "from" ? iso || null : bounds.from;
    const nextTo = side === "to" ? iso || null : bounds.to;
    if (!nextFrom && !nextTo) {
      onChange(DEFAULT_PERIOD_FILTER);
      return;
    }
    onChange({ preset: "custom", from: nextFrom, to: nextTo });
  };

  const isYearSelected = (year: number): boolean => {
    if (!active) return true;
    const yStart = `${year}-01-01`;
    const yEnd = `${year}-12-31`;
    if (bounds.from && yEnd < bounds.from) return false;
    if (bounds.to && yStart > bounds.to) return false;
    return true;
  };

  const leftPct = (startMonthIdx / totalMonths) * 100;
  const rightPct = (endMonthIdx / totalMonths) * 100;

  const panelBody = (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarRange className="h-4 w-4 text-slate-500" strokeWidth={1.75} />
          <div>
            <p className="text-[13px] font-semibold text-slate-900">
              Transactieperiode
            </p>
            <p className="text-[11px] text-slate-400">
              Filter op laatste transactiedatum
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {active && (
            <button
              type="button"
              onClick={() => onChange(DEFAULT_PERIOD_FILTER)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
              Reset
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Sluit periodekiezer"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* 1. Snelkeuze-chips */}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Snelkeuze perioden">
        {PERIOD_PRESETS.map((preset) => {
          const selected = value.preset === preset.value;
          return (
            <button
              key={preset.value}
              type="button"
              onClick={() => handlePresetClick(preset.value)}
              className={cn(
                "h-8 rounded-lg px-2.5 text-xs font-medium transition-all cursor-pointer",
                selected
                  ? "bg-slate-900 text-white shadow-xs"
                  : "border border-slate-200/90 bg-slate-50/70 text-slate-600 hover:border-slate-300 hover:bg-white hover:text-slate-900"
              )}
            >
              {preset.shortLabel}
            </button>
          );
        })}
      </div>

      {/* 2. Visuele Tijdsbalk met Mini-Histogram + Dubbele Bereik-Slider */}
      <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3">
        <div className="mb-2 flex items-center justify-between text-[11px]">
          <span className="font-medium text-slate-700">Tijdsbalk per jaar</span>
          <span className="font-mono text-slate-400 tabular-nums">
            {bounds.from ? bounds.from.slice(0, 7) : histogram.minYear} —{" "}
            {bounds.to ? bounds.to.slice(0, 7) : histogram.maxYear}
          </span>
        </div>

        {/* Klikbare jaarkolommen (histogram) */}
        <div
          className="grid items-end gap-1 pt-1"
          style={{
            gridTemplateColumns: `repeat(${histogram.buckets.length}, minmax(0, 1fr))`,
          }}
        >
          {histogram.buckets.map((bucket) => {
            const inRange = isYearSelected(bucket.year);
            const isExactYear = fullYearSelected === bucket.year;
            const barHeightPct =
              bucket.count > 0 ? Math.max(24, Math.round(bucket.ratio * 100)) : 10;

            return (
              <button
                key={bucket.year}
                type="button"
                onClick={() =>
                  onChange(
                    isExactYear
                      ? DEFAULT_PERIOD_FILTER
                      : selectFullYear(bucket.year)
                  )
                }
                title={`${bucket.year}: ${bucket.count} ${bucket.count === 1 ? "transactie" : "transacties"} — klik om jaar ${bucket.year} te selecteren`}
                className="group flex flex-col items-center gap-1 focus:outline-none cursor-pointer"
              >
                <div className="flex h-12 w-full items-end justify-center px-0.5">
                  <div
                    className={cn(
                      "w-full rounded-t-sm transition-all duration-150",
                      isExactYear
                        ? "bg-emerald-600 shadow-xs"
                        : inRange
                          ? bucket.count > 0
                            ? "bg-slate-800 group-hover:bg-emerald-600"
                            : "bg-slate-200 group-hover:bg-slate-300"
                          : "bg-slate-200/70 group-hover:bg-slate-300"
                    )}
                    style={{ height: `${barHeightPct}%` }}
                  />
                </div>
                <span
                  className={cn(
                    "font-mono text-[9px] tabular-nums transition-colors",
                    isExactYear
                      ? "font-bold text-emerald-700"
                      : inRange
                        ? "font-medium text-slate-600"
                        : "text-slate-300"
                  )}
                >
                  &apos;{String(bucket.year).slice(-2)}
                </span>
              </button>
            );
          })}
        </div>

        {/* Dubbele bereik-slider (Van — Tot) */}
        <div className="relative mt-2.5 flex h-6 items-center">
          {/* Achtergrondspoor */}
          <div className="h-1.5 w-full rounded-full bg-slate-200" />
          {/* Actief spoor */}
          <div
            className="pointer-events-none absolute h-1.5 rounded-full bg-slate-900"
            style={{
              left: `${leftPct}%`,
              width: `${Math.max(2, rightPct - leftPct)}%`,
            }}
          />
          <input
            type="range"
            aria-label="Begindatum op tijdsbalk"
            min={0}
            max={totalMonths}
            value={startMonthIdx}
            onChange={(e) => handleStartSliderChange(Number(e.target.value))}
            className="pointer-events-none absolute inset-0 h-full w-full appearance-none bg-transparent [&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:cursor-pointer [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-slate-900 [&::-moz-range-thumb]:bg-white [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-slate-900 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm"
          />
          <input
            type="range"
            aria-label="Einddatum op tijdsbalk"
            min={0}
            max={totalMonths}
            value={endMonthIdx}
            onChange={(e) => handleEndSliderChange(Number(e.target.value))}
            className="pointer-events-none absolute inset-0 h-full w-full appearance-none bg-transparent [&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:cursor-pointer [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-emerald-600 [&::-moz-range-thumb]:bg-white [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-emerald-600 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm"
          />
        </div>
      </div>

      {/* 3. Compacte Agenda (Exacte begin- en einddatum) */}
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-slate-500">
            Vanaf
          </span>
          <input
            type="date"
            value={bounds.from ?? ""}
            onChange={(e) => handleCustomDateChange("from", e.target.value)}
            className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs text-slate-900 transition-colors focus:border-slate-400 focus:outline-none"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-slate-500">
            Tot en met
          </span>
          <input
            type="date"
            value={bounds.to ?? ""}
            onChange={(e) => handleCustomDateChange("to", e.target.value)}
            className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs text-slate-900 transition-colors focus:border-slate-400 focus:outline-none"
          />
        </label>
      </div>

      {/* Footer met live samenvatting + mobiele Klaar-knop */}
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
        <span className="text-[11px] text-slate-500 tabular-nums">
          {matchedCount != null && totalCount != null
            ? `${matchedCount} van ${totalCount} percelen in periode`
            : `${histogram.totalDated} percelen met transactiedatum`}
        </span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 md:hidden cursor-pointer"
        >
          Klaar
        </button>
      </div>
    </div>
  );

  return (
    <div ref={containerRef} className={cn("relative inline-flex", className)}>
      {/* Rustige compacte tijdsbalk-pil met ‹ › stapknoppen */}
      <div
        role="group"
        aria-label={VALID_PRESETS_LABEL}
        className={cn(
          "inline-flex items-center rounded-xl border transition-all",
          active
            ? "border-slate-900/20 bg-slate-900 text-white shadow-sm"
            : "border-slate-200/90 bg-white/95 text-slate-700 shadow-sm backdrop-blur-md",
          compact ? "h-9" : "h-10"
        )}
      >
        <button
          type="button"
          onClick={() => onChange(stepPeriodFilter(value, -1))}
          aria-label="Vorige periode"
          title="Vorige periode"
          className={cn(
            "flex h-full items-center justify-center rounded-l-xl px-1.5 transition-colors cursor-pointer",
            active
              ? "text-white/75 hover:bg-white/10 hover:text-white"
              : "text-slate-400 hover:bg-slate-100 hover:text-slate-900"
          )}
        >
          <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          id="period-timeline-trigger"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn(
            "flex h-full items-center gap-1.5 px-2 text-xs font-medium transition-colors cursor-pointer",
            active
              ? "text-white hover:bg-white/10"
              : "text-slate-700 hover:bg-slate-50 hover:text-slate-950"
          )}
        >
          <CalendarRange
            className={cn(
              "h-3.5 w-3.5 shrink-0",
              active ? "text-emerald-300" : "text-slate-400"
            )}
            strokeWidth={1.75}
          />
          <span className="max-w-[138px] truncate sm:max-w-[180px]">
            {shortLabel}
          </span>
          {active && matchedCount != null && totalCount != null && (
            <span className="rounded-md bg-white/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-white">
              {matchedCount}/{totalCount}
            </span>
          )}
          <ChevronDown
            className={cn(
              "h-3 w-3 shrink-0 transition-transform",
              open && "rotate-180",
              active ? "text-white/70" : "text-slate-400"
            )}
            strokeWidth={1.75}
          />
        </button>

        <button
          type="button"
          disabled={!canStepForward}
          onClick={() => onChange(stepPeriodFilter(value, 1))}
          aria-label="Volgende periode"
          title="Volgende periode"
          className={cn(
            "flex h-full items-center justify-center px-1.5 transition-colors disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer",
            !active && "rounded-r-xl",
            active
              ? "text-white/75 hover:bg-white/10 hover:text-white"
              : "text-slate-400 hover:bg-slate-100 hover:text-slate-900"
          )}
        >
          <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>

        {active && (
          <button
            type="button"
            onClick={() => onChange(DEFAULT_PERIOD_FILTER)}
            aria-label="Reset periode naar alle perioden"
            title="Alle perioden tonen"
            className="flex h-full items-center justify-center rounded-r-xl border-l border-white/15 px-2 text-white/75 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-3 w-3" strokeWidth={2} />
          </button>
        )}
      </div>

      {/* Desktop: Zwevende popover */}
      {open && (
        <div
          className={cn(
            "hidden md:block absolute top-[calc(100%+8px)] z-40 w-[364px] rounded-2xl border border-slate-200/90 bg-white/98 p-4 shadow-xl backdrop-blur-xl",
            align === "right" ? "right-0" : "left-0"
          )}
          role="dialog"
          aria-label="Kies transactieperiode"
        >
          {panelBody}
        </div>
      )}

      {/* Mobiel: Duimvriendelijke Bottom Sheet geportaleerd naar document.body boven de bottom-nav */}
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            data-period-mobile-sheet="true"
            className="fixed inset-0 z-[70] flex items-end bg-slate-950/40 backdrop-blur-[2px] md:hidden"
            onClick={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
            role="dialog"
            aria-modal="true"
            aria-label="Kies transactieperiode"
          >
            <div className="w-full rounded-t-3xl border-t border-slate-200 bg-white px-4 pt-2.5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-2xl">
              <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-slate-200" />
              {panelBody}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
