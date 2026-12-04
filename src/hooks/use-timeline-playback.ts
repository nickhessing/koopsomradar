"use client";

import * as React from "react";
import {
  buildPlaybackFrames,
  buildWozPlaybackFrames,
  DEFAULT_PERIOD_FILTER,
  type PeriodFilterValue,
  type TimelinePlaybackEvent,
  type WozPlaybackFrameSummary,
  type WozValuePoint,
} from "@/lib/period-filter";

export type PlaybackStatus = "idle" | "playing" | "paused" | "finished";
export type PlaybackSpeed = 1 | 2 | 4;
export type PlaybackMode = "transactions" | "woz";

export interface TimelinePlaybackState {
  mode: PlaybackMode;
  status: PlaybackStatus;
  speed: PlaybackSpeed;
  canPlay: boolean;
  startDate: string | null;
  endDate: string;
  currentDate: string | null;
  progress: number;
  visibleEventsCount: number;
  totalEventsCount: number;
  /** Percelen die in het huidige of meest recente pop-moment zijn verschenen (transactiemodus) */
  recentPoppedEvents: TimelinePlaybackEvent[];
  /** Live samenvatting van het huidige WOZ-peiljaar voor percelen in beeld (WOZ-modus) */
  activeWozSummary: WozPlaybackFrameSummary | null;
  /** Huidige stap-index (1-based) in WOZ-modus */
  currentStepNumber: number;
  /** Totaal aantal peiljaren in WOZ-modus */
  totalStepsCount: number;
  /** Genormaliseerde posities (0..1) van alle verkopen of WOZ-peiljaren op de scrubber */
  eventMarkers: Array<{
    date: string;
    progress: number;
    isMutation?: boolean;
    label?: string;
  }>;
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  replay: () => void;
  stop: () => void;
  cycleSpeed: () => void;
  seekProgress: (ratio: number) => void;
}

const SPEED_CYCLE: PlaybackSpeed[] = [1, 2, 4];

interface UnifiedFrame {
  dateIso: string;
  progress: number;
  baseDwellMs: number;
  poppedEvents: TimelinePlaybackEvent[];
  wozSummary: WozPlaybackFrameSummary | null;
}

/**
 * Bestuurt het chronologisch afspelen op de tijdlijn:
 * - Transactie-modus (`mode === "transactions"`): speelt verkopen af van oudste transactie t/m vandaag.
 * - WOZ-modus (`mode === "woz"`): speelt de WOZ-waarde ontwikkeling per peiljaar af voor
 *   uitsluitend de gevolgde/gekochte percelen die op dat moment in de kaart-viewport zichtbaar zijn.
 */
export function useTimelinePlayback(params: {
  mode?: PlaybackMode;
  events: TimelinePlaybackEvent[];
  wozParcelsInViewport?: Array<{
    wozWaardeEuro?: number | null;
    wozPeildatum?: string | null;
    wozHistory?: WozValuePoint[] | null;
  }>;
  onPeriodChange: (next: PeriodFilterValue) => void;
}): TimelinePlaybackState {
  const { mode = "transactions", events, wozParcelsInViewport = [], onPeriodChange } =
    params;

  const timeline = React.useMemo<{
    startDate: string | null;
    endDate: string;
    events: TimelinePlaybackEvent[];
    frames: UnifiedFrame[];
  }>(() => {
    if (mode === "woz") {
      const woz = buildWozPlaybackFrames(wozParcelsInViewport);
      return {
        startDate: woz.startDate,
        endDate: woz.endDate,
        events: [],
        frames: woz.frames.map((f) => ({
          dateIso: f.dateIso,
          progress: f.progress,
          baseDwellMs: f.baseDwellMs,
          poppedEvents: [],
          wozSummary: f.summary,
        })),
      };
    }
    const tx = buildPlaybackFrames(events);
    return {
      startDate: tx.startDate,
      endDate: tx.endDate,
      events: tx.events,
      frames: tx.frames.map((f) => ({
        dateIso: f.dateIso,
        progress: f.progress,
        baseDwellMs: f.baseDwellMs,
        poppedEvents: f.poppedEvents,
        wozSummary: null,
      })),
    };
  }, [mode, events, wozParcelsInViewport]);

  const [status, setStatus] = React.useState<PlaybackStatus>("idle");
  const [speed, setSpeed] = React.useState<PlaybackSpeed>(1);
  const [frameIndex, setFrameIndex] = React.useState(0);
  const [lastPoppedEvents, setLastPoppedEvents] = React.useState<
    TimelinePlaybackEvent[]
  >([]);

  const onPeriodChangeRef = React.useRef(onPeriodChange);
  React.useEffect(() => {
    onPeriodChangeRef.current = onPeriodChange;
  }, [onPeriodChange]);

  const timelineRef = React.useRef(timeline);
  React.useEffect(() => {
    timelineRef.current = timeline;
  }, [timeline]);

  // Stop lopende playback netjes wanneer de gebruiker wisselt tussen transacties en WOZ
  const prevModeRef = React.useRef<PlaybackMode>(mode);
  React.useEffect(() => {
    if (prevModeRef.current !== mode) {
      prevModeRef.current = mode;
      setStatus("idle");
      setFrameIndex(0);
      setLastPoppedEvents([]);
    }
  }, [mode]);

  const safeFrameIndex =
    timeline.frames.length > 0
      ? Math.min(frameIndex, timeline.frames.length - 1)
      : 0;
  const activeFrame =
    status !== "idle" && timeline.frames.length > 0
      ? timeline.frames[safeFrameIndex]
      : null;

  const applyFrame = React.useCallback((idx: number) => {
    const tl = timelineRef.current;
    if (tl.frames.length === 0 || !tl.startDate) return;
    const clamped = Math.max(0, Math.min(tl.frames.length - 1, idx));
    const frame = tl.frames[clamped];
    setFrameIndex(clamped);
    if (frame.poppedEvents.length > 0) {
      setLastPoppedEvents(frame.poppedEvents);
    }
    onPeriodChangeRef.current({
      preset: "custom",
      from: tl.startDate,
      to: frame.dateIso,
    });
  }, []);

  // Timer-loop tijdens `status === "playing"`
  React.useEffect(() => {
    if (status !== "playing") return;
    const tl = timelineRef.current;
    if (tl.frames.length === 0 || !tl.startDate) return;

    const clampedIdx = Math.min(frameIndex, tl.frames.length - 1);
    const currentFrame = tl.frames[clampedIdx];
    const isLastFrame = clampedIdx >= tl.frames.length - 1;
    const delayMs = Math.max(45, Math.round(currentFrame.baseDwellMs / speed));

    const timer = window.setTimeout(() => {
      if (isLastFrame) {
        setStatus("finished");
        return;
      }
      const nextIdx = clampedIdx + 1;
      const nextFrame = tl.frames[nextIdx];
      setFrameIndex(nextIdx);
      if (nextFrame.poppedEvents.length > 0) {
        setLastPoppedEvents(nextFrame.poppedEvents);
      }
      onPeriodChangeRef.current({
        preset: "custom",
        from: tl.startDate,
        to: nextFrame.dateIso,
      });
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [status, frameIndex, speed]);

  const play = React.useCallback(() => {
    const tl = timelineRef.current;
    if (tl.frames.length === 0 || !tl.startDate) return;

    if (status === "paused") {
      setStatus("playing");
      return;
    }

    setLastPoppedEvents([]);
    applyFrame(0);
    setStatus("playing");
  }, [status, applyFrame]);

  const replay = React.useCallback(() => {
    const tl = timelineRef.current;
    if (tl.frames.length === 0 || !tl.startDate) return;
    setLastPoppedEvents([]);
    applyFrame(0);
    setStatus("playing");
  }, [applyFrame]);

  const pause = React.useCallback(() => {
    setStatus((prev) => (prev === "playing" ? "paused" : prev));
  }, []);

  const togglePlay = React.useCallback(() => {
    if (status === "playing") {
      pause();
    } else if (status === "finished") {
      replay();
    } else {
      play();
    }
  }, [status, pause, replay, play]);

  const stop = React.useCallback(() => {
    setStatus("idle");
    setFrameIndex(0);
    setLastPoppedEvents([]);
    onPeriodChangeRef.current(DEFAULT_PERIOD_FILTER);
  }, []);

  const cycleSpeed = React.useCallback(() => {
    setSpeed((prev) => {
      const idx = SPEED_CYCLE.indexOf(prev);
      return SPEED_CYCLE[(idx + 1) % SPEED_CYCLE.length];
    });
  }, []);

  const seekProgress = React.useCallback(
    (ratio: number) => {
      const tl = timelineRef.current;
      if (tl.frames.length === 0 || !tl.startDate) return;
      const clampedRatio = Math.max(0, Math.min(1, ratio));

      let bestIdx = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < tl.frames.length; i++) {
        const diff = Math.abs(tl.frames[i].progress - clampedRatio);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }

      if (mode === "transactions") {
        let latestPop: TimelinePlaybackEvent[] = [];
        for (let i = bestIdx; i >= 0; i--) {
          if (tl.frames[i].poppedEvents.length > 0) {
            latestPop = tl.frames[i].poppedEvents;
            break;
          }
        }
        setLastPoppedEvents(latestPop);
      }
      applyFrame(bestIdx);
      setStatus((prev) => (prev === "idle" ? "paused" : prev));
    },
    [applyFrame, mode]
  );

  const visibleEventsCount = React.useMemo(() => {
    if (mode === "woz") {
      return activeFrame?.wozSummary?.parcelCount ?? 0;
    }
    if (!activeFrame) return timeline.events.length;
    let count = 0;
    for (const ev of timeline.events) {
      if (ev.date <= activeFrame.dateIso) count++;
    }
    return count;
  }, [mode, activeFrame, timeline.events]);

  const eventMarkers = React.useMemo(() => {
    if (mode === "woz") {
      return timeline.frames.map((f) => ({
        date: f.dateIso,
        progress: f.progress,
        label: f.dateIso.slice(0, 4),
      }));
    }
    const markers: Array<{
      date: string;
      progress: number;
      isMutation?: boolean;
      label?: string;
    }> = [];
    for (const f of timeline.frames) {
      if (f.poppedEvents.length > 0) {
        markers.push({
          date: f.dateIso,
          progress: f.progress,
          isMutation: f.poppedEvents.some((e) => e.isMutation),
        });
      }
    }
    return markers;
  }, [mode, timeline.frames]);

  return {
    mode,
    status,
    speed,
    canPlay:
      mode === "woz"
        ? timeline.frames.length > 0
        : timeline.events.length > 0,
    startDate: timeline.startDate,
    endDate: timeline.endDate,
    currentDate: activeFrame?.dateIso ?? null,
    progress: activeFrame?.progress ?? 0,
    visibleEventsCount,
    totalEventsCount:
      mode === "woz" ? timeline.frames.length : timeline.events.length,
    recentPoppedEvents:
      mode === "transactions" && status !== "idle" ? lastPoppedEvents : [],
    activeWozSummary: mode === "woz" ? (activeFrame?.wozSummary ?? null) : null,
    currentStepNumber: status === "idle" ? 0 : safeFrameIndex + 1,
    totalStepsCount: timeline.frames.length,
    eventMarkers,
    play,
    pause,
    togglePlay,
    replay,
    stop,
    cycleSpeed,
    seekProgress,
  };
}
