import * as React from "react";
import {
  DEFAULT_MAP_VIEW,
  type BasemapMode,
  type PriceColorMetric,
} from "@/lib/pdok/map-config";

const MAP_VIEW_STORAGE_KEY = "koopsomradar:map-view:v1";
const MAP_PREFS_STORAGE_KEY = "koopsomradar:map-prefs:v1";

export interface SavedMapView {
  center: [number, number];
  zoom: number;
}

export interface SavedMapPreferences {
  basemapMode: BasemapMode;
  colorMetric: PriceColorMetric;
}

const DEFAULT_MAP_PREFERENCES: SavedMapPreferences = {
  basemapMode: "brt",
  colorMetric: "koopsom",
};

let cachedPrefsSnapshot: SavedMapPreferences = DEFAULT_MAP_PREFERENCES;
let cachedPrefsRaw: string | null = null;
const prefsListeners = new Set<() => void>();

function notifyPrefsListeners() {
  for (const listener of prefsListeners) {
    listener();
  }
}

function isValidNetherlandsLngLat(lng: number, lat: number): boolean {
  return (
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= 2.5 &&
    lng <= 8.0 &&
    lat >= 50.3 &&
    lat <= 54.0
  );
}

function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_MAP_VIEW.zoom;
  return Math.max(
    DEFAULT_MAP_VIEW.minZoom,
    Math.min(DEFAULT_MAP_VIEW.maxZoom, Math.round(zoom * 100) / 100)
  );
}

/**
 * Leest de laatst bekeken kaartpositie uit URL-parameters (?lng=&lat=&z=)
 * of uit `localStorage`, met veilige fallback naar de standaardpositie.
 */
export function loadSavedMapView(): SavedMapView {
  if (typeof window === "undefined") {
    return { center: DEFAULT_MAP_VIEW.center, zoom: DEFAULT_MAP_VIEW.zoom };
  }

  // 1. Eventuele deeplink-coördinaten in de URL hebben altijd voorrang
  try {
    const params = new URLSearchParams(window.location.search);
    const lngParam = params.get("lng");
    const latParam = params.get("lat");
    const zParam = params.get("z");
    if (lngParam != null && latParam != null) {
      const lng = Number.parseFloat(lngParam);
      const lat = Number.parseFloat(latParam);
      const zoom = zParam != null ? Number.parseFloat(zParam) : DEFAULT_MAP_VIEW.zoom;
      if (isValidNetherlandsLngLat(lng, lat)) {
        return { center: [lng, lat], zoom: clampZoom(zoom) };
      }
    }
  } catch {
    // Negeer ongeldige URL-parameters
  }

  // 2. Laatste positie uit localStorage
  try {
    const raw = window.localStorage.getItem(MAP_VIEW_STORAGE_KEY);
    if (!raw) {
      return { center: DEFAULT_MAP_VIEW.center, zoom: DEFAULT_MAP_VIEW.zoom };
    }
    const parsed = JSON.parse(raw) as {
      center?: unknown;
      zoom?: unknown;
    };
    if (
      Array.isArray(parsed.center) &&
      parsed.center.length === 2 &&
      typeof parsed.center[0] === "number" &&
      typeof parsed.center[1] === "number" &&
      isValidNetherlandsLngLat(parsed.center[0], parsed.center[1])
    ) {
      const zoom =
        typeof parsed.zoom === "number"
          ? clampZoom(parsed.zoom)
          : DEFAULT_MAP_VIEW.zoom;
      return {
        center: [parsed.center[0], parsed.center[1]],
        zoom,
      };
    }
  } catch {
    // Privacy-modus of ongeldige JSON -> veilige standaard
  }

  return { center: DEFAULT_MAP_VIEW.center, zoom: DEFAULT_MAP_VIEW.zoom };
}

/**
 * Slaat de actuele kaartpositie en zoom op in `localStorage`.
 */
export function saveMapView(view: SavedMapView): void {
  if (typeof window === "undefined") return;
  const [lng, lat] = view.center;
  if (!isValidNetherlandsLngLat(lng, lat)) return;

  try {
    const payload = {
      center: [
        Math.round(lng * 1e6) / 1e6,
        Math.round(lat * 1e6) / 1e6,
      ],
      zoom: clampZoom(view.zoom),
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(MAP_VIEW_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Negeer quota- of privacy-fouten
  }
}

export function loadSavedMapPreferences(): SavedMapPreferences {
  if (typeof window === "undefined") return DEFAULT_MAP_PREFERENCES;

  try {
    const raw = window.localStorage.getItem(MAP_PREFS_STORAGE_KEY);
    if (raw === cachedPrefsRaw) return cachedPrefsSnapshot;
    cachedPrefsRaw = raw;
    if (!raw) {
      cachedPrefsSnapshot = DEFAULT_MAP_PREFERENCES;
      return cachedPrefsSnapshot;
    }
    const parsed = JSON.parse(raw) as Partial<SavedMapPreferences>;
    cachedPrefsSnapshot = {
      basemapMode: parsed.basemapMode === "luchtfoto" ? "luchtfoto" : "brt",
      colorMetric:
        parsed.colorMetric === "per_m2_woon" ||
        parsed.colorMetric === "per_m2_perceel"
          ? parsed.colorMetric
          : "koopsom",
    };
    return cachedPrefsSnapshot;
  } catch {
    return DEFAULT_MAP_PREFERENCES;
  }
}

export function saveMapPreferences(patch: Partial<SavedMapPreferences>): void {
  if (typeof window === "undefined") return;
  try {
    const current = loadSavedMapPreferences();
    const next: SavedMapPreferences = {
      basemapMode: patch.basemapMode ?? current.basemapMode,
      colorMetric: patch.colorMetric ?? current.colorMetric,
    };
    const serialized = JSON.stringify(next);
    cachedPrefsRaw = serialized;
    cachedPrefsSnapshot = next;
    window.localStorage.setItem(MAP_PREFS_STORAGE_KEY, serialized);
    notifyPrefsListeners();
  } catch {
    // Negeer quota- of privacy-fouten
  }
}

function subscribeMapPreferences(listener: () => void): () => void {
  prefsListeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      prefsListeners.delete(listener);
    };
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === MAP_PREFS_STORAGE_KEY) {
      cachedPrefsRaw = null;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    prefsListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getServerMapPreferencesSnapshot(): SavedMapPreferences {
  return DEFAULT_MAP_PREFERENCES;
}

/**
 * Hydration-veilige React 19 hook voor kaartvoorkeuren (kaartlaag & kleurschaal-modus).
 */
export function useMapPreferences() {
  const prefs = React.useSyncExternalStore(
    subscribeMapPreferences,
    loadSavedMapPreferences,
    getServerMapPreferencesSnapshot
  );

  const setBasemapMode = React.useCallback(
    (updater: BasemapMode | ((prev: BasemapMode) => BasemapMode)) => {
      const current = loadSavedMapPreferences().basemapMode;
      const next = typeof updater === "function" ? updater(current) : updater;
      saveMapPreferences({ basemapMode: next });
    },
    []
  );

  const setColorMetric = React.useCallback((next: PriceColorMetric) => {
    saveMapPreferences({ colorMetric: next });
  }, []);

  return {
    basemapMode: prefs.basemapMode,
    colorMetric: prefs.colorMetric,
    setBasemapMode,
    setColorMetric,
  };
}
