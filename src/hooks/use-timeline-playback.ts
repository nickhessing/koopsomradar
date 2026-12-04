"use client";

import * as React from "react";
import {
  buildPlaybackFrames,
  DEFAULT_PERIOD_FILTER,
  type PeriodFilterValue,
  type TimelinePlaybackEvent,
} from "@/lib/period-filter";

export type PlaybackStatus = "idle" | "playing" | "paused" | "finished";
export type PlaybackSpeed = 1 | 2 | 4;

export interface TimelinePlaybackState {
  status: PlaybackStatus;
  speed: PlaybackSpeed;
  canPlay: boolean;
  startDate: string | null;
  endDate: string;
  currentDate: string | null;
  progress: number;
  visibleEventsCount: number;
  totalEventsCount: number;
  /** Percelen die in het huidige of meest recente pop-moment zijn verschenen */
  recentPoppedEvents: TimelinePlaybackEvent[];
  /** Genormaliseerde posities (0..1) van alle verkopen op de scrubber */
  eventMarkers: Array<{ date: string; progress: number; isMutation?: boolean }>;
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  replay: () => void;
  stop: () => void;
  cycleSpeed: () => void;
  seekProgress: (ratio: number) => void;
}

const SPEED_CYCLE: PlaybackSpeed[] = [1, 2, 4];

/**
 * Bestuurt het chronologisch afspelen van perceelverkopen van de oudste
 * transactiedatum tot vandaag, met adaptief tempo en pop-in events.
 */
export function useTimelinePlayback(params: {
  events: TimelinePlaybackEvent[];
  onPeriodChange: (next: PeriodFilterValue) => void;
}): TimelinePlaybackState {
  const { events, onPeriodChange } = params;

  const timeline = React.useMemo(() => buildPlaybackFrames(events), [events]);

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

  const safeFrameIndex =
    timeline.frames.length > 0
      ? Math.min(frameIndex, timeline.frames.length - 1)
      : 0;
  const activeFrame =
    status !== "idle" && timeline.frames.length > 0
      ? timeline.frames[safeFrameIndex]
      : null;

  const applyFrame = React.useCallback(
    (idx: number) => {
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
    },
    []
  );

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

    // Start vanaf het begin (oudste transactie)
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

      // Zoek dichtstbijzijnde frame op basis van progress
      let bestIdx = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < tl.frames.length; i++) {
        const diff = Math.abs(tl.frames[i].progress - clampedRatio);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }

      // Toon het meest recente pop-event t/m het gekozen punt
      let latestPop: TimelinePlaybackEvent[] = [];
      for (let i = bestIdx; i >= 0; i--) {
        if (tl.frames[i].poppedEvents.length > 0) {
          latestPop = tl.frames[i].poppedEvents;
          break;
        }
      }
      setLastPoppedEvents(latestPop);
      applyFrame(bestIdx);
      setStatus((prev) => (prev === "idle" ? "paused" : prev));
    },
    [applyFrame]
  );

  const visibleEventsCount = React.useMemo(() => {
    if (!activeFrame) return timeline.events.length;
    let count = 0;
    for (const ev of timeline.events) {
      if (ev.date <= activeFrame.dateIso) count++;
    }
    return count;
  }, [activeFrame, timeline.events]);

  const eventMarkers = React.useMemo(() => {
    const markers: Array<{ date: string; progress: number; isMutation?: boolean }> =
      [];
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
  }, [timeline.frames]);

  return {
    status,
    speed,
    canPlay: timeline.events.length > 0,
    startDate: timeline.startDate,
    endDate: timeline.endDate,
    currentDate: activeFrame?.dateIso ?? null,
    progress: activeFrame?.progress ?? 0,
    visibleEventsCount,
    totalEventsCount: timeline.events.length,
    recentPoppedEvents: status === "idle" ? [] : lastPoppedEvents,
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
