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
};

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

export function useFollowedAreasQuery() {
  return useQuery<{ areas: FollowedAreaItem[] }>({
    queryKey: AREA_QUERY_KEYS.followed,
    queryFn: async () => {
      const res = await fetch("/api/areas/follow");
      if (!res.ok) throw new Error("Kon gevolgde gebieden niet laden");
      return res.json();
    },
    staleTime: 20_000,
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
      queryClient.setQueryData(AREA_QUERY_KEYS.followed, {
        areas: data.areas,
      });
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
      queryClient.setQueryData(AREA_QUERY_KEYS.followed, {
        areas: data.areas,
      });
    },
  });
}
