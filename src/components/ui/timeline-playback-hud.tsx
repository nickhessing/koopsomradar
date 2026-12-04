"use client";

import * as React from "react";
import { Landmark, Pause, Play, RotateCcw, Sparkles, X } from "lucide-react";
import type { TimelinePlaybackState } from "@/hooks/use-timeline-playback";
import type { TimelinePlaybackEvent } from "@/lib/period-filter";
import {
  cn,
  formatDutchDate,
  formatEuro,
  formatEuroFromCents,
} from "@/lib/utils";

export interface TimelinePlaybackHudProps {
  playback: TimelinePlaybackState;
  onFocusEvent?: (event: TimelinePlaybackEvent) => void;
  className?: string;
}

/**
 * Zwevende compacte afspeelbalk + live pop-up kaartje tijdens het afspelen
 * van perceelverkopen óf de WOZ-waarde ontwikkeling over tijd (voor percelen in beeld).
 * Ontworpen om nooit met de legenda of zoomknoppen te botsen (desktop & mobiel).
 */
export function TimelinePlaybackHud({
  playback,
  onFocusEvent,
  className,
}: TimelinePlaybackHudProps) {
  if (playback.status === "idle") return null;

  const isWozMode = playback.mode === "woz";
  const isPlaying = playback.status === "playing";
  const isFinished = playback.status === "finished";
  const latestEvent =
    playback.recentPoppedEvents[playback.recentPoppedEvents.length - 1] ?? null;
  const wozSummary = playback.activeWozSummary;

  return (
    <div
      id="timeline-playback-hud"
      role="region"
      aria-label={isWozMode ? "WOZ-ontwikkeling afspelen" : "Tijdlijn afspelen"}
      className={cn(
        "pointer-events-none flex w-full max-w-[440px] flex-col items-center gap-2",
        className
      )}
    >
      {/* WOZ-modus: live mediaan + groei over tijd voor de percelen die nu in beeld zijn */}
      {isWozMode && wozSummary && (
        <div className="pointer-events-auto inline-flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-full border border-blue-200/90 bg-white/96 px-3.5 py-1.5 text-xs shadow-[0_8px_28px_rgba(15,23,42,0.14)] backdrop-blur-md">
          <Landmark className="h-3.5 w-3.5 shrink-0 text-blue-600" strokeWidth={1.85} />
          <span className="font-semibold text-slate-900 tabular-nums">
            WOZ {wozSummary.peiljaar}
          </span>
          {wozSummary.medianWozEuro != null && (
            <span className="font-mono font-semibold text-blue-700 tabular-nums">
              Mediaan {formatEuro(wozSummary.medianWozEuro)}
            </span>
          )}
          {wozSummary.deltaPctFromStart != null &&
            wozSummary.startYear != null &&
            wozSummary.peiljaar > wozSummary.startYear && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums",
                  wozSummary.deltaPctFromStart >= 0
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-rose-50 text-rose-700"
                )}
              >
                {wozSummary.deltaPctFromStart >= 0
                  ? `+${wozSummary.deltaPctFromStart}%`
                  : `${wozSummary.deltaPctFromStart}%`}{" "}
                sinds {wozSummary.startYear}
              </span>
            )}
          <span className="hidden text-[11px] text-slate-400 tabular-nums sm:inline">
            · {wozSummary.parcelCount} in beeld
          </span>
        </div>
      )}

      {/* Transactie-modus: live pop-up chip voor het perceel dat zojuist is verkocht */}
      {!isWozMode && latestEvent && (
        <button
          type="button"
          onClick={() => onFocusEvent?.(latestEvent)}
          className={cn(
            "pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full border bg-white/96 px-3.5 py-1.5 text-xs shadow-[0_8px_28px_rgba(15,23,42,0.14)] backdrop-blur-md transition-all hover:bg-white cursor-pointer",
            latestEvent.isMutation
              ? "border-amber-300/90"
              : latestEvent.isUnlocked
                ? "border-emerald-300/90"
                : "border-blue-200/90"
          )}
        >
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span
              className={cn(
                "absolute inline-flex h-full w-full animate-ping rounded-full opacity-75",
                latestEvent.isMutation
                  ? "bg-amber-400"
                  : latestEvent.isUnlocked
                    ? "bg-emerald-400"
                    : "bg-blue-400"
              )}
            />
            <span
              className={cn(
                "relative inline-flex h-2.5 w-2.5 rounded-full",
                latestEvent.isMutation
                  ? "bg-amber-500"
                  : latestEvent.isUnlocked
                    ? "bg-emerald-600"
                    : "bg-blue-600"
              )}
            />
          </span>

          <Sparkles
            className={cn(
              "h-3 w-3 shrink-0",
              latestEvent.isMutation
                ? "text-amber-500"
                : latestEvent.isUnlocked
                  ? "text-emerald-600"
                  : "text-blue-600"
            )}
            strokeWidth={1.75}
          />

          <span className="truncate font-semibold text-slate-900">
            {latestEvent.label.split(",")[0]}
          </span>

          {latestEvent.koopsomCents != null && latestEvent.koopsomCents > 0 ? (
            <span className="shrink-0 font-mono font-semibold text-emerald-700 tabular-nums">
              {formatEuroFromCents(latestEvent.koopsomCents)}
            </span>
          ) : (
            <span className="shrink-0 text-[11px] font-medium text-slate-500">
              {latestEvent.isMutation ? "Nieuwe transactie" : "Gevolgd"}
            </span>
          )}

          <span className="hidden shrink-0 font-mono text-[11px] text-slate-400 tabular-nums sm:inline">
            · {formatDutchDate(latestEvent.date)}
          </span>
        </button>
      )}

      {/* Compacte afspeelbalk met play/pause, live datum/peiljaar, scrubber & snelheid */}
      <div className="pointer-events-auto flex w-full items-center gap-2.5 rounded-2xl border border-slate-200/90 bg-white/96 px-3 py-2 shadow-[0_10px_32px_rgba(15,23,42,0.14)] backdrop-blur-xl">
        <button
          type="button"
          id="timeline-hud-toggle"
          onClick={playback.togglePlay}
          aria-label={
            isPlaying
              ? "Pauzeer tijdlijn"
              : isFinished
                ? "Speel tijdlijn opnieuw af"
                : "Hervat tijdlijn"
          }
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-white transition-colors cursor-pointer",
            isWozMode
              ? "bg-blue-600 hover:bg-blue-700"
              : "bg-slate-900 hover:bg-slate-800"
          )}
        >
          {isPlaying ? (
            <Pause className="h-3.5 w-3.5" strokeWidth={2} />
          ) : isFinished ? (
            <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
          ) : (
            <Play className="ml-0.5 h-3.5 w-3.5" strokeWidth={2} />
          )}
        </button>

        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
            <span
              id="timeline-hud-date"
              className="font-mono font-semibold text-slate-900 tabular-nums"
            >
              {isWozMode && wozSummary
                ? `Peiljaar ${wozSummary.peiljaar}`
                : playback.currentDate
                  ? formatDutchDate(playback.currentDate)
                  : "—"}
            </span>
            <span className="font-mono text-[10.5px] text-slate-500 tabular-nums">
              {isWozMode
                ? `${playback.currentStepNumber}/${playback.totalStepsCount} peiljaren · ${playback.visibleEventsCount} in beeld`
                : `${playback.visibleEventsCount}/${playback.totalEventsCount} verkopen`}
            </span>
          </div>

          {/* Scrubber met peiljaar- of verkoop-markers */}
          <div className="relative flex h-4 items-center">
            <div className="h-1.5 w-full rounded-full bg-slate-200/90" />
            <div
              className={cn(
                "pointer-events-none absolute left-0 h-1.5 rounded-full transition-[width] duration-150",
                isWozMode ? "bg-blue-600" : "bg-emerald-600"
              )}
              style={{ width: `${Math.round(playback.progress * 100)}%` }}
            />
            {playback.eventMarkers.map((m, i) => (
              <span
                key={`${m.date}-${i}`}
                aria-hidden="true"
                className={cn(
                  "pointer-events-none absolute h-2 w-2 -translate-x-1/2 rounded-full border border-white",
                  m.progress <= playback.progress + 0.001
                    ? isWozMode
                      ? "bg-blue-600"
                      : m.isMutation
                        ? "bg-amber-500"
                        : "bg-emerald-600"
                    : "bg-slate-400/70"
                )}
                style={{ left: `${Math.round(m.progress * 1000) / 10}%` }}
              />
            ))}
            <input
              type="range"
              aria-label={
                isWozMode
                  ? "Spoel door WOZ-peiljaren"
                  : "Spoel door tijdlijn"
              }
              min={0}
              max={1000}
              value={Math.round(playback.progress * 1000)}
              onChange={(e) =>
                playback.seekProgress(Number(e.target.value) / 1000)
              }
              className="absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-slate-900 [&::-moz-range-thumb]:bg-white [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-slate-900 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm"
            />
          </div>
        </div>

        <button
          type="button"
          onClick={playback.cycleSpeed}
          title="Afspeelsnelheid aanpassen"
          className="h-7 shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2 font-mono text-[11px] font-semibold text-slate-700 tabular-nums transition-colors hover:border-slate-300 hover:bg-white cursor-pointer"
        >
          {playback.speed}×
        </button>

        <button
          type="button"
          id="timeline-hud-stop"
          onClick={playback.stop}
          aria-label="Stop tijdlijn en toon alle perioden"
          title="Stoppen en alle perioden tonen"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
}
