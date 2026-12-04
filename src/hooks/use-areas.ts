"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AreaChildItem,
  AreaDetails,
  AreaLevel,
  AreaLinkedParcel,
  FollowedAreaItem,
  SearchLevelFilter,
  UnifiedSearchResult,
} from "@/lib/areas/types";
import type {
  BulkUnlockResponse,
  PortfolioParcelItem,
  UserAccountSummary,
} from "@/lib/data/types";
import {
  PORTFOLIO_QUERY_KEYS,
  syncPortfolioCacheAfterBundleUnlock,
} from "@/hooks/use-portfolio";

export const AREA_QUERY_KEYS = {
  followed: ["followed-areas"] as const,
  search: (q: string, level: SearchLevelFilter) =>
    ["area-search", q, level] as const,
  children: (level: AreaLevel | null, code: string | null) =>
    ["area-children", level, code] as const,
  parcels: (
    level: AreaLevel | null,
    code: string | null,
    q: string,
    limit: number
  ) => ["area-parcels", level, code, q, limit] as const,
  bundle: (level: AreaLevel | null, code: string | null) =>
    ["area-bundle-quote", level, code] as const,
};

export interface AreaBundleQuoteResponse {
  level: "postcode6" | "straat";
  code: string;
  totalParcelsInArea: number;
  withTransactionCount: number;
  noTransactionCount: number;
  alreadyUnlockedCount: number;
  eligibleCount: number;
  bundleCredits: number;
  regularCredits: number;
  savingsCredits: number;
  tierLabel: string;
  isCapped: boolean;
}

export interface AreaBundleUnlockResponse extends BulkUnlockResponse {
  savingsCredits: number;
  portfolioParcels?: PortfolioParcelItem[];
  account?: UserAccountSummary;
}

export async function fetchAreaSearch(
  query: string,
  level: SearchLevelFilter = "all",
  signal?: AbortSignal
): Promise<UnifiedSearchResult[]> {
  const params = new URLSearchParams({ q: query.trim(), level });
  const res = await fetch(`/api/areas/search?${params.toString()}`, {
    method: "GET",
    signal,
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Zoeken mislukt (${res.status})`);
  }
  const data = (await res.json()) as { results?: UnifiedSearchResult[] };
  return data.results ?? [];
}

export async function fetchAreaLookup(
  level: AreaLevel,
  code: string,
  signal?: AbortSignal
): Promise<AreaDetails | null> {
  const params = new URLSearchParams({ level, code });
  const res = await fetch(`/api/areas/lookup?${params.toString()}`, {
    method: "GET",
    signal,
    headers: { Accept: "application/json" },
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { area?: AreaDetails };
  return data.area ?? null;
}

const AREAS_SNAPSHOT_KEY = "koopsomradar:areas_snapshot:v1";

function readAreasSnapshot(): { areas: FollowedAreaItem[] } | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(AREAS_SNAPSHOT_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { areas?: FollowedAreaItem[] };
    return Array.isArray(parsed.areas) ? { areas: parsed.areas } : undefined;
  } catch {
    return undefined;
  }
}

function writeAreasSnapshot(data: { areas: FollowedAreaItem[] }): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AREAS_SNAPSHOT_KEY, JSON.stringify(data));
  } catch {
    // Negeer opslagfouten
  }
}

async function fetchFollowedAreas(
  signal?: AbortSignal
): Promise<{ areas: FollowedAreaItem[] }> {
  const res = await fetch("/api/areas/follow", { signal, cache: "no-store" });
  if (!res.ok) throw new Error("Kon gevolgde gebieden niet laden");
  const data = (await res.json()) as { areas: FollowedAreaItem[] };
  writeAreasSnapshot(data);
  return data;
}

export function hydrateAreasCacheFromSnapshot(
  queryClient: ReturnType<typeof useQueryClient>
): void {
  const snapshot = readAreasSnapshot();
  if (!snapshot) return;
  if (!queryClient.getQueryData(AREA_QUERY_KEYS.followed)) {
    queryClient.setQueryData(AREA_QUERY_KEYS.followed, snapshot, {
      updatedAt: 0,
    });
  }
}

export function prefetchFollowedAreas(
  queryClient: ReturnType<typeof useQueryClient>
): void {
  void queryClient.prefetchQuery({
    queryKey: AREA_QUERY_KEYS.followed,
    queryFn: ({ signal }) => fetchFollowedAreas(signal),
    staleTime: 30_000,
  });
}

export function useFollowedAreasQuery() {
  return useQuery<{ areas: FollowedAreaItem[] }>({
    queryKey: AREA_QUERY_KEYS.followed,
    queryFn: ({ signal }) => fetchFollowedAreas(signal),
    staleTime: 30_000,
  });
}

export function useAreaChildrenQuery(
  level: AreaLevel | null,
  code: string | null
) {
  return useQuery<{ children: AreaChildItem[] }>({
    queryKey: AREA_QUERY_KEYS.children(level, code),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        level: level!,
        code: code!,
      });
      const res = await fetch(`/api/areas/children?${params.toString()}`, {
        signal,
      });
      if (!res.ok) throw new Error("Kon onderliggende gebieden niet laden");
      return res.json();
    },
    enabled: Boolean(level && code && level !== "buurt"),
    staleTime: 10 * 60 * 1000,
  });
}

export function useAreaParcelsQuery(
  level: AreaLevel | null,
  code: string | null,
  query = "",
  limit = 40
) {
  const trimmedQ = query.trim();
  return useQuery<{
    parcels: AreaLinkedParcel[];
    totalFound: number;
    hasMore: boolean;
  }>({
    queryKey: AREA_QUERY_KEYS.parcels(level, code, trimmedQ, limit),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        level: level!,
        code: code!,
        limit: String(limit),
      });
      if (trimmedQ.length >= 2) {
        params.set("q", trimmedQ);
      }
      const res = await fetch(`/api/areas/parcels?${params.toString()}`, {
        signal,
      });
      if (!res.ok) throw new Error("Kon percelen in gebied niet laden");
      return res.json();
    },
    enabled: Boolean(level && code),
    staleTime: 5 * 60 * 1000,
    placeholderData: (prev) => prev,
  });
}

export function useFollowAreaMutation() {
  const queryClient = useQueryClient();

  return useMutation<
    { area: FollowedAreaItem; areas: FollowedAreaItem[] },
    Error,
    AreaDetails,
    { prev?: { areas: FollowedAreaItem[] } }
  >({
    mutationFn: async (area) => {
      const res = await fetch("/api/areas/follow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          areaCode: area.areaCode,
          level: area.level,
          name: area.name,
          subtitle: area.subtitle,
          parentCode: area.parentCode,
          parentName: area.parentName,
          gemeenteCode: area.gemeenteCode,
          gemeenteName: area.gemeenteName,
          centroidLngLat: area.centroidLngLat,
          bbox: area.bbox,
          geometry: area.geometry,
          stats: area.stats,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        area?: FollowedAreaItem;
        areas?: FollowedAreaItem[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Gebied volgen mislukt");
      }
      return { area: data.area!, areas: data.areas ?? [] };
    },
    onMutate: async (area) => {
      await queryClient.cancelQueries({ queryKey: AREA_QUERY_KEYS.followed });
      const prev = queryClient.getQueryData<{ areas: FollowedAreaItem[] }>(
        AREA_QUERY_KEYS.followed
      );
      const optimisticItem: FollowedAreaItem = {
        id: `optimistic-${area.areaCode}`,
        areaCode: area.areaCode,
        level: area.level,
        name: area.name,
        subtitle: area.subtitle,
        parentCode: area.parentCode,
        parentName: area.parentName,
        gemeenteCode: area.gemeenteCode,
        gemeenteName: area.gemeenteName,
        centroidLngLat: area.centroidLngLat,
        bbox: area.bbox,
        geometry: area.geometry,
        stats: area.stats,
        followedAt: new Date().toISOString(),
      };

      queryClient.setQueryData<{ areas: FollowedAreaItem[] }>(
        AREA_QUERY_KEYS.followed,
        (old) => {
          const list = old?.areas ?? [];
          const exists = list.some((a) => a.areaCode === area.areaCode);
          return {
            areas: exists ? list : [optimisticItem, ...list],
          };
        }
      );

      return { prev };
    },
    onError: (_err, _area, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(AREA_QUERY_KEYS.followed, ctx.prev);
      }
    },
    onSuccess: (data) => {
      const next = { areas: data.areas };
      queryClient.setQueryData(AREA_QUERY_KEYS.followed, next);
      writeAreasSnapshot(next);
    },
  });
}

export function useUnfollowAreaMutation() {
  const queryClient = useQueryClient();

  return useMutation<
    { removed: boolean; areas: FollowedAreaItem[] },
    Error,
    string,
    { prev?: { areas: FollowedAreaItem[] } }
  >({
    mutationFn: async (areaCode) => {
      const res = await fetch("/api/areas/follow", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ areaCode }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        removed?: boolean;
        areas?: FollowedAreaItem[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Gebied verwijderen mislukt");
      }
      return { removed: Boolean(data.removed), areas: data.areas ?? [] };
    },
    onMutate: async (areaCode) => {
      await queryClient.cancelQueries({ queryKey: AREA_QUERY_KEYS.followed });
      const prev = queryClient.getQueryData<{ areas: FollowedAreaItem[] }>(
        AREA_QUERY_KEYS.followed
      );
      queryClient.setQueryData<{ areas: FollowedAreaItem[] }>(
        AREA_QUERY_KEYS.followed,
        (old) => ({
          areas: (old?.areas ?? []).filter((a) => a.areaCode !== areaCode),
        })
      );
      return { prev };
    },
    onError: (_err, _code, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(AREA_QUERY_KEYS.followed, ctx.prev);
      }
    },
    onSuccess: (data) => {
      const next = { areas: data.areas };
      queryClient.setQueryData(AREA_QUERY_KEYS.followed, next);
      writeAreasSnapshot(next);
    },
  });
}

/**
 * 0-credit offerte voor een complete Postcode 6 of Straat koopsom-bundel (Optie A).
 */
export function useAreaBundleQuoteQuery(
  level: AreaLevel | null,
  code: string | null
) {
  const isBundleLevel = level === "postcode6" || level === "straat";
  return useQuery<AreaBundleQuoteResponse>({
    queryKey: AREA_QUERY_KEYS.bundle(level, code),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        level: level!,
        code: code!,
      });
      const res = await fetch(`/api/areas/bundle?${params.toString()}`, {
        signal,
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as AreaBundleQuoteResponse & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Kon bundelofferte niet ophalen");
      }
      return data;
    },
    enabled: Boolean(isBundleLevel && code),
    staleTime: 60_000,
  });
}

/**
 * 1-klik ontgrendeling van alle verkochte panden in een Postcode 6 of Straat
 * tegen het Optie A bundeltarief (15 cr voor 15–25 panden), inclusief direct
 * bijwerken van de portefeuille-cache zodat de hele straat direct groen inkleurt.
 */
export function useUnlockAreaBundleMutation() {
  const queryClient = useQueryClient();

  return useMutation<
    AreaBundleUnlockResponse,
    Error,
    { level: "postcode6" | "straat"; code: string; name?: string; autoFollow?: boolean }
  >({
    mutationFn: async (input) => {
      const res = await fetch("/api/areas/bundle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await res.json().catch(() => ({}))) as AreaBundleUnlockResponse & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Bundel ontgrendelen mislukt");
      }
      return data;
    },
    onSuccess: (data, vars) => {
      if (data.portfolioParcels && data.account) {
        syncPortfolioCacheAfterBundleUnlock(queryClient, {
          parcels: data.portfolioParcels,
          account: data.account,
        });
      } else {
        void queryClient.invalidateQueries({
          queryKey: PORTFOLIO_QUERY_KEYS.portfolio,
        });
        void queryClient.invalidateQueries({
          queryKey: PORTFOLIO_QUERY_KEYS.account,
        });
      }
      void queryClient.invalidateQueries({
        queryKey: AREA_QUERY_KEYS.bundle(vars.level, vars.code),
      });
    },
  });
}
