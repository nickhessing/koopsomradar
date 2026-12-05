import * as React from "react";
import {
  DEFAULT_MAP_VIEW,
  type BasemapMode,
  type PriceColorMetric,
} from "@/lib/pdok/map-config";
import type { UnifiedSearchResult } from "@/lib/areas/types";
import type { SelectedParcel } from "@/lib/pdok/types";
import {
  DEFAULT_PERIOD_FILTER,
  normalizeIsoDate,
  type PeriodFilterValue,
  type PeriodPreset,
} from "@/lib/period-filter";

const MAP_VIEW_STORAGE_KEY = "koopsomradar:map-view:v1";
const MAP_PREFS_STORAGE_KEY = "koopsomradar:map-prefs:v1";
const RECENT_SEARCHES_STORAGE_KEY = "koopsomradar:recent-searches:v1";
const SELECTED_PARCELS_STORAGE_KEY = "koopsomradar:selected-parcels:v1";
const DASHBOARD_UI_STORAGE_KEY = "koopsomradar:dashboard-ui:v1";
const PERIOD_FILTER_STORAGE_KEY = "koopsomradar:period-filter:v1";

const MAX_RECENT_SEARCHES = 6;

export interface SavedMapView {
  center: [number, number];
  zoom: number;
}

export interface SavedMapPreferences {
  basemapMode: BasemapMode;
  colorMetric: PriceColorMetric;
}

export type DashboardFilterTab =
  | "all"
  | "areas"
  | "mutations"
  | "unlocked"
  | "locked";

export interface DashboardUiState {
  filterTab: DashboardFilterTab;
  activeAreaCode: string | null;
}

export interface RecentSearchItem extends UnifiedSearchResult {
  savedAt: number;
}

const DEFAULT_MAP_PREFERENCES: SavedMapPreferences = {
  basemapMode: "brt",
  colorMetric: "koopsom",
};

const DEFAULT_DASHBOARD_UI: DashboardUiState = {
  filterTab: "all",
  activeAreaCode: null,
};

const EMPTY_RECENT_SEARCHES: RecentSearchItem[] = [];

// Cached snapshots voor React 19 useSyncExternalStore (voorkomt oneindige re-renders)
let cachedPrefsSnapshot: SavedMapPreferences = DEFAULT_MAP_PREFERENCES;
let cachedPrefsRaw: string | null = null;
const prefsListeners = new Set<() => void>();

let cachedRecentSnapshot: RecentSearchItem[] = EMPTY_RECENT_SEARCHES;
let cachedRecentRaw: string | null = null;
const recentListeners = new Set<() => void>();

let cachedDashboardSnapshot: DashboardUiState = DEFAULT_DASHBOARD_UI;
let cachedDashboardRaw: string | null = null;
const dashboardListeners = new Set<() => void>();

function notifyListeners(set: Set<() => void>) {
  for (const listener of set) {
    listener();
  }
}

export function isValidNetherlandsLngLat(lng: number, lat: number): boolean {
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

// =============================================================================
// 1. Kaartpositie (center + zoom) & Deelbare URL-deeplink (?lng=&lat=&z=)
// =============================================================================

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

/**
 * Bouwt een schone deelbare URL voor de huidige kaartpositie (`?lng=&lat=&z=`).
 */
export function buildShareableMapUrl(view: SavedMapView): string {
  if (typeof window === "undefined") return "";
  const url = new URL(window.location.href);
  url.searchParams.set("lng", (Math.round(view.center[0] * 1e5) / 1e5).toFixed(5));
  url.searchParams.set("lat", (Math.round(view.center[1] * 1e5) / 1e5).toFixed(5));
  url.searchParams.set("z", clampZoom(view.zoom).toFixed(2));
  return url.toString();
}

/**
 * Synchroniseert de browser-URL subtiel met het huidige kaartbeeld zonder
 * browser-geschiedenis te vervuilen (`history.replaceState`).
 */
export function syncUrlWithMapView(view: SavedMapView): void {
  if (typeof window === "undefined") return;
  const [lng, lat] = view.center;
  if (!isValidNetherlandsLngLat(lng, lat)) return;

  try {
    const nextUrl = buildShareableMapUrl(view);
    if (nextUrl && nextUrl !== window.location.href) {
      window.history.replaceState(window.history.state, "", nextUrl);
    }
  } catch {
    // Negeer beveiligingsfouten in sandboxed iframes
  }
}

// =============================================================================
// 2. Kaartvoorkeuren (BRT/Luchtfoto + Koopsom / €/m² binnen / €/m² perceel)
// =============================================================================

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
        parsed.colorMetric === "per_m2_perceel" ||
        parsed.colorMetric === "woz" ||
        parsed.colorMetric === "energielabel"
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
    notifyListeners(prefsListeners);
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

// =============================================================================
// 3. Recente zoekopdrachten & bekeken gebieden/adressen
// =============================================================================

export function loadRecentSearches(): RecentSearchItem[] {
  if (typeof window === "undefined") return EMPTY_RECENT_SEARCHES;

  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_STORAGE_KEY);
    if (raw === cachedRecentRaw) return cachedRecentSnapshot;
    cachedRecentRaw = raw;
    if (!raw) {
      cachedRecentSnapshot = EMPTY_RECENT_SEARCHES;
      return cachedRecentSnapshot;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedRecentSnapshot = EMPTY_RECENT_SEARCHES;
      return cachedRecentSnapshot;
    }
    cachedRecentSnapshot = parsed
      .filter(
        (x): x is RecentSearchItem =>
          Boolean(x) &&
          typeof x.id === "string" &&
          typeof x.title === "string" &&
          typeof x.level === "string" &&
          typeof x.kind === "string"
      )
      .slice(0, MAX_RECENT_SEARCHES);
    return cachedRecentSnapshot;
  } catch {
    return EMPTY_RECENT_SEARCHES;
  }
}

function writeRecentSearches(items: RecentSearchItem[]): void {
  if (typeof window === "undefined") return;
  try {
    const trimmed = items.slice(0, MAX_RECENT_SEARCHES);
    const serialized = JSON.stringify(trimmed);
    cachedRecentRaw = serialized;
    cachedRecentSnapshot = trimmed;
    window.localStorage.setItem(RECENT_SEARCHES_STORAGE_KEY, serialized);
    notifyListeners(recentListeners);
  } catch {
    // Negeer quota- of privacy-fouten
  }
}

export function addRecentSearch(item: UnifiedSearchResult): void {
  const existing = loadRecentSearches().filter((r) => r.id !== item.id);
  writeRecentSearches([{ ...item, savedAt: Date.now() }, ...existing]);
}

export function removeRecentSearch(id: string): void {
  const remaining = loadRecentSearches().filter((r) => r.id !== id);
  writeRecentSearches(remaining);
}

export function clearRecentSearches(): void {
  writeRecentSearches([]);
}

function subscribeRecentSearches(listener: () => void): () => void {
  recentListeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      recentListeners.delete(listener);
    };
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === RECENT_SEARCHES_STORAGE_KEY) {
      cachedRecentRaw = null;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    recentListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getServerRecentSearchesSnapshot(): RecentSearchItem[] {
  return EMPTY_RECENT_SEARCHES;
}

export function useRecentSearches() {
  const items = React.useSyncExternalStore(
    subscribeRecentSearches,
    loadRecentSearches,
    getServerRecentSearchesSnapshot
  );

  return {
    recentSearches: items,
    addRecentSearch,
    removeRecentSearch,
    clearRecentSearches,
  };
}

// =============================================================================
// 4. Selectie bewaren bij pagina-wissel (sessionStorage + useSyncExternalStore)
// =============================================================================

const EMPTY_SELECTED_PARCELS: SelectedParcel[] = [];
let cachedSelectedSnapshot: SelectedParcel[] = EMPTY_SELECTED_PARCELS;
let cachedSelectedRaw: string | null = null;
const selectedListeners = new Set<() => void>();

export function loadSavedSelectedParcels(): SelectedParcel[] {
  if (typeof window === "undefined") return EMPTY_SELECTED_PARCELS;
  try {
    const raw = window.sessionStorage.getItem(SELECTED_PARCELS_STORAGE_KEY);
    if (raw === cachedSelectedRaw) return cachedSelectedSnapshot;
    cachedSelectedRaw = raw;
    if (!raw) {
      cachedSelectedSnapshot = EMPTY_SELECTED_PARCELS;
      return cachedSelectedSnapshot;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedSelectedSnapshot = EMPTY_SELECTED_PARCELS;
      return cachedSelectedSnapshot;
    }
    cachedSelectedSnapshot = parsed.filter(
      (p): p is SelectedParcel =>
        Boolean(p) &&
        typeof p.kadastraleAanduiding === "string" &&
        Array.isArray(p.centroidLngLat) &&
        p.centroidLngLat.length === 2
    );
    return cachedSelectedSnapshot;
  } catch {
    return EMPTY_SELECTED_PARCELS;
  }
}

export function saveSelectedParcels(parcels: SelectedParcel[]): void {
  if (typeof window === "undefined") return;
  try {
    if (parcels.length === 0) {
      cachedSelectedRaw = null;
      cachedSelectedSnapshot = EMPTY_SELECTED_PARCELS;
      window.sessionStorage.removeItem(SELECTED_PARCELS_STORAGE_KEY);
    } else {
      const trimmed = parcels.slice(0, 100);
      const serialized = JSON.stringify(trimmed);
      cachedSelectedRaw = serialized;
      cachedSelectedSnapshot = trimmed;
      window.sessionStorage.setItem(SELECTED_PARCELS_STORAGE_KEY, serialized);
    }
    notifyListeners(selectedListeners);
  } catch {
    // Negeer quota- of privacy-fouten
  }
}

function subscribeSelectedParcels(listener: () => void): () => void {
  selectedListeners.add(listener);
  return () => {
    selectedListeners.delete(listener);
  };
}

function getServerSelectedParcelsSnapshot(): SelectedParcel[] {
  return EMPTY_SELECTED_PARCELS;
}

export function useSelectedParcels() {
  const selectedParcels = React.useSyncExternalStore(
    subscribeSelectedParcels,
    loadSavedSelectedParcels,
    getServerSelectedParcelsSnapshot
  );

  const selectedMap = React.useMemo(() => {
    const map = new Map<string, SelectedParcel>();
    for (const p of selectedParcels) {
      map.set(p.kadastraleAanduiding, p);
    }
    return map;
  }, [selectedParcels]);

  const setSelectedMap = React.useCallback(
    (
      updater:
        | Map<string, SelectedParcel>
        | ((prev: Map<string, SelectedParcel>) => Map<string, SelectedParcel>)
    ) => {
      const currentList = loadSavedSelectedParcels();
      const currentMap = new Map<string, SelectedParcel>();
      for (const p of currentList) {
        currentMap.set(p.kadastraleAanduiding, p);
      }
      const nextMap =
        typeof updater === "function" ? updater(currentMap) : updater;
      if (nextMap === currentMap) return;
      saveSelectedParcels(Array.from(nextMap.values()));
    },
    []
  );

  return { selectedParcels, selectedMap, setSelectedMap };
}

// =============================================================================
// 5. Dashboard filter & geopend gebied bewaren (sessionStorage)
// =============================================================================

const VALID_DASHBOARD_TABS = new Set<DashboardFilterTab>([
  "all",
  "areas",
  "mutations",
  "unlocked",
  "locked",
]);

export function loadDashboardUiState(): DashboardUiState {
  if (typeof window === "undefined") return DEFAULT_DASHBOARD_UI;
  try {
    const raw = window.sessionStorage.getItem(DASHBOARD_UI_STORAGE_KEY);
    if (raw === cachedDashboardRaw) return cachedDashboardSnapshot;
    cachedDashboardRaw = raw;
    if (!raw) {
      cachedDashboardSnapshot = DEFAULT_DASHBOARD_UI;
      return cachedDashboardSnapshot;
    }
    const parsed = JSON.parse(raw) as Partial<DashboardUiState>;
    const tab =
      parsed.filterTab && VALID_DASHBOARD_TABS.has(parsed.filterTab)
        ? parsed.filterTab
        : "all";
    cachedDashboardSnapshot = {
      filterTab: tab,
      activeAreaCode:
        typeof parsed.activeAreaCode === "string" && parsed.activeAreaCode
          ? parsed.activeAreaCode
          : null,
    };
    return cachedDashboardSnapshot;
  } catch {
    return DEFAULT_DASHBOARD_UI;
  }
}

export function saveDashboardUiState(patch: Partial<DashboardUiState>): void {
  if (typeof window === "undefined") return;
  try {
    const current = loadDashboardUiState();
    const next: DashboardUiState = {
      filterTab: patch.filterTab ?? current.filterTab,
      activeAreaCode:
        patch.activeAreaCode !== undefined
          ? patch.activeAreaCode
          : current.activeAreaCode,
    };
    const serialized = JSON.stringify(next);
    cachedDashboardRaw = serialized;
    cachedDashboardSnapshot = next;
    window.sessionStorage.setItem(DASHBOARD_UI_STORAGE_KEY, serialized);
    notifyListeners(dashboardListeners);
  } catch {
    // Negeer quota- of privacy-fouten
  }
}

function subscribeDashboardUiState(listener: () => void): () => void {
  dashboardListeners.add(listener);
  return () => {
    dashboardListeners.delete(listener);
  };
}

function getServerDashboardUiSnapshot(): DashboardUiState {
  return DEFAULT_DASHBOARD_UI;
}

export function useDashboardUiState() {
  const state = React.useSyncExternalStore(
    subscribeDashboardUiState,
    loadDashboardUiState,
    getServerDashboardUiSnapshot
  );

  const setFilterTab = React.useCallback((filterTab: DashboardFilterTab) => {
    saveDashboardUiState({ filterTab });
  }, []);

  const setActiveAreaCode = React.useCallback((activeAreaCode: string | null) => {
    saveDashboardUiState({ activeAreaCode });
  }, []);

  return {
    filterTab: state.filterTab,
    activeAreaCode: state.activeAreaCode,
    setFilterTab,
    setActiveAreaCode,
  };
}

// =============================================================================
// 6. Transactieperiode-filter (blijft bewaard tussen Kaart en Dashboard)
// =============================================================================

let cachedPeriodSnapshot: PeriodFilterValue = DEFAULT_PERIOD_FILTER;
let cachedPeriodRaw: string | null = null;
const periodListeners = new Set<() => void>();

const VALID_PERIOD_PRESETS = new Set<PeriodPreset>([
  "all",
  "30d",
  "3m",
  "1y",
  "3y",
  "5y",
  "ytd",
  "custom",
]);

export function loadPeriodFilter(): PeriodFilterValue {
  if (typeof window === "undefined") return DEFAULT_PERIOD_FILTER;
  try {
    const raw = window.localStorage.getItem(PERIOD_FILTER_STORAGE_KEY);
    if (raw === cachedPeriodRaw) return cachedPeriodSnapshot;
    cachedPeriodRaw = raw;
    if (!raw) {
      cachedPeriodSnapshot = DEFAULT_PERIOD_FILTER;
      return cachedPeriodSnapshot;
    }
    const parsed = JSON.parse(raw) as Partial<PeriodFilterValue>;
    const preset: PeriodPreset =
      typeof parsed.preset === "string" &&
      VALID_PERIOD_PRESETS.has(parsed.preset as PeriodPreset)
        ? (parsed.preset as PeriodPreset)
        : "all";
    cachedPeriodSnapshot = {
      preset,
      from: preset === "custom" ? normalizeIsoDate(parsed.from) : null,
      to: preset === "custom" ? normalizeIsoDate(parsed.to) : null,
    };
    return cachedPeriodSnapshot;
  } catch {
    return DEFAULT_PERIOD_FILTER;
  }
}

export function savePeriodFilter(next: PeriodFilterValue): void {
  if (typeof window === "undefined") return;
  try {
    const normalized: PeriodFilterValue = {
      preset: next.preset,
      from: next.preset === "custom" ? normalizeIsoDate(next.from) : null,
      to: next.preset === "custom" ? normalizeIsoDate(next.to) : null,
    };
    const serialized = JSON.stringify(normalized);
    cachedPeriodRaw = serialized;
    cachedPeriodSnapshot = normalized;
    window.localStorage.setItem(PERIOD_FILTER_STORAGE_KEY, serialized);
    notifyListeners(periodListeners);
  } catch {
    // Negeer quota- of privacy-fouten
  }
}

function subscribePeriodFilter(listener: () => void): () => void {
  periodListeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      periodListeners.delete(listener);
    };
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === PERIOD_FILTER_STORAGE_KEY) {
      cachedPeriodRaw = null;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    periodListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getServerPeriodFilterSnapshot(): PeriodFilterValue {
  return DEFAULT_PERIOD_FILTER;
}

export function usePeriodFilter() {
  const periodFilter = React.useSyncExternalStore(
    subscribePeriodFilter,
    loadPeriodFilter,
    getServerPeriodFilterSnapshot
  );

  const setPeriodFilter = React.useCallback((next: PeriodFilterValue) => {
    savePeriodFilter(next);
  }, []);

  return {
    periodFilter,
    setPeriodFilter,
  };
}

