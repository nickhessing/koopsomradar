"use client";

import * as React from "react";
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  BulkUnlockParcelInput,
  BulkUnlockResponse,
  FollowParcelInput,
  PortfolioParcelItem,
  UserAccountSummary,
  ViewportBBox3857,
} from "@/lib/data/types";

export const PORTFOLIO_QUERY_KEYS = {
  account: ["account"] as const,
  portfolio: ["portfolio"] as const,
  viewport: (bbox: ViewportBBox3857 | null) =>
    [
      "viewport-parcels",
      bbox
        ? `${Math.round(bbox.minX)}_${Math.round(bbox.minY)}_${Math.round(bbox.maxX)}_${Math.round(bbox.maxY)}`
        : "none",
    ] as const,
};

export interface PortfolioPayload {
  parcels: PortfolioParcelItem[];
  account: UserAccountSummary;
}

const PORTFOLIO_SNAPSHOT_KEY = "koopsomradar:portfolio_snapshot:v1";
const DEMO_FOLLOW_DELTA_KEY = "koopsomradar:demo_follow_delta:v1";

interface DemoFollowDelta {
  added: Record<string, PortfolioParcelItem>;
  removed: string[];
}

/**
 * Monotone teller die bij elke follow/unfollow/unlock-mutatie ophoogt.
 * Voorkomt dat een oudere, nog lopende GET /api/parcels/portfolio een nieuwere
 * optimistische of net opgeslagen wijziging overschrijft bij snel schakelen
 * tussen Kaart en Mijn Omgeving.
 */
let portfolioMutationEpoch = 0;

function readPortfolioSnapshot(): PortfolioPayload | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(PORTFOLIO_SNAPSHOT_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<PortfolioPayload>;
    if (!Array.isArray(parsed.parcels) || !parsed.account) return undefined;
    return { parcels: parsed.parcels, account: parsed.account };
  } catch {
    return undefined;
  }
}

function writePortfolioSnapshot(payload: PortfolioPayload | undefined): void {
  if (typeof window === "undefined" || !payload) return;
  try {
    window.localStorage.setItem(PORTFOLIO_SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // Quota of private browsing negeren
  }
}

function readDemoDelta(): DemoFollowDelta {
  if (typeof window === "undefined") return { added: {}, removed: [] };
  try {
    const raw = window.localStorage.getItem(DEMO_FOLLOW_DELTA_KEY);
    if (!raw) return { added: {}, removed: [] };
    const parsed = JSON.parse(raw) as Partial<DemoFollowDelta>;
    return {
      added:
        parsed.added && typeof parsed.added === "object" ? parsed.added : {},
      removed: Array.isArray(parsed.removed) ? parsed.removed : [],
    };
  } catch {
    return { added: {}, removed: [] };
  }
}

function writeDemoDelta(delta: DemoFollowDelta): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DEMO_FOLLOW_DELTA_KEY, JSON.stringify(delta));
  } catch {
    // Negeer opslagfouten
  }
}

function clearDemoDelta(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(DEMO_FOLLOW_DELTA_KEY);
  } catch {
    // Negeer
  }
}

function recordDemoFollow(items: PortfolioParcelItem[]): void {
  const delta = readDemoDelta();
  const removedSet = new Set(delta.removed);
  for (const item of items) {
    const code = item.kadastraleAanduiding.trim().toUpperCase();
    delta.added[code] = { ...item, kadastraleAanduiding: code, isFollowed: true };
    removedSet.delete(code);
  }
  delta.removed = Array.from(removedSet);
  writeDemoDelta(delta);
}

function recordDemoUnfollow(codes: string[]): void {
  const delta = readDemoDelta();
  const removedSet = new Set(delta.removed);
  for (const raw of codes) {
    const code = raw.trim().toUpperCase();
    delete delta.added[code];
    removedSet.add(code);
  }
  delta.removed = Array.from(removedSet);
  writeDemoDelta(delta);
}

/**
 * In serverless Demo-modus (zonder PostgreSQL) kan een koude lambda-instance
 * het RAM-geheugen kwijt zijn bij het wisselen naar Mijn Omgeving.
 * Deze helper voegt lokaal gevolgde percelen weer samen en her-synchroniseert
 * stilletjes met de server-instance.
 */
function reconcileDemoPortfolio(payload: PortfolioPayload): PortfolioPayload {
  if (payload.account.storageMode !== "demo") {
    clearDemoDelta();
    return payload;
  }

  const delta = readDemoDelta();
  const removedSet = new Set(delta.removed.map((c) => c.toUpperCase()));
  const byCode = new Map<string, PortfolioParcelItem>();

  for (const p of payload.parcels) {
    const code = p.kadastraleAanduiding.trim().toUpperCase();
    if (removedSet.has(code)) continue;
    byCode.set(code, p);
  }

  const missingOnServer: PortfolioParcelItem[] = [];
  for (const [code, item] of Object.entries(delta.added)) {
    const existing = byCode.get(code);
    if (!existing) {
      byCode.set(code, item);
      missingOnServer.push(item);
    } else {
      // Houd rijkste velden uit server + lokale cache
      byCode.set(code, {
        ...item,
        ...existing,
        energielabel: existing.energielabel ?? item.energielabel,
        energielabelGeldigTot:
          existing.energielabelGeldigTot ?? item.energielabelGeldigTot,
        bouwjaar: existing.bouwjaar ?? item.bouwjaar,
        woningtype: existing.woningtype ?? item.woningtype,
        gebruiksdoel: existing.gebruiksdoel ?? item.gebruiksdoel,
        omschrijving: existing.omschrijving ?? item.omschrijving,
        wozWaardeEuro: existing.wozWaardeEuro ?? item.wozWaardeEuro,
        wozPeildatum: existing.wozPeildatum ?? item.wozPeildatum,
        wozHistory:
          existing.wozHistory && existing.wozHistory.length > 0
            ? existing.wozHistory
            : item.wozHistory,
        wozFetchedAt: existing.wozFetchedAt ?? item.wozFetchedAt,
        enrichedAt: existing.enrichedAt ?? item.enrichedAt,
        latestTransactiedatum:
          existing.latestTransactiedatum ?? item.latestTransactiedatum,
      });
    }
  }

  // Herstel stilletjes op de achtergrond als een koude serverless instance percelen miste
  if (missingOnServer.length > 0 && typeof window !== "undefined") {
    void fetch("/api/parcels/follow", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        parcels: missingOnServer.map((p) => ({
          kadastraleAanduiding: p.kadastraleAanduiding,
          bagAdres: p.bagAdres,
          postcode: p.postcode,
          huisnummer: p.huisnummer,
          bagVerblijfsobjectId: p.bagVerblijfsobjectId ?? null,
          perceelOppervlakteM2: p.perceelOppervlakteM2,
          woonOppervlakteM2: p.woonOppervlakteM2,
          bouwjaar: p.bouwjaar ?? null,
          gebruiksdoel: p.gebruiksdoel ?? null,
          woningtype: p.woningtype ?? null,
          energielabel: p.energielabel ?? null,
          energielabelGeldigTot: p.energielabelGeldigTot ?? null,
          omschrijving: p.omschrijving ?? null,
          latestTransactiedatum: p.latestTransactiedatum ?? null,
          centroidMercator: p.centroidMercator,
          centroidLngLat: p.centroidLngLat,
        })),
      }),
    }).catch(() => {
      // Negeer achtergrond-sync fouten
    });
  }

  const parcels = Array.from(byCode.values()).sort((a, b) => {
    if (a.hasUnreadMutation !== b.hasUnreadMutation) {
      return Number(b.hasUnreadMutation) - Number(a.hasUnreadMutation);
    }
    return (b.followedAt ?? "").localeCompare(a.followedAt ?? "");
  });

  const followedCount = parcels.filter((p) => p.isFollowed).length;
  const unreadMutationsCount = parcels.filter((p) => p.hasUnreadMutation).length;

  return {
    parcels,
    account: {
      ...payload.account,
      followedCount,
      unreadMutationsCount,
    },
  };
}

async function readJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error ?? `Serverfout (${res.status})`);
  }
  return data;
}

async function fetchPortfolioPayload(
  queryClient: QueryClient,
  signal?: AbortSignal
): Promise<PortfolioPayload> {
  const startedEpoch = portfolioMutationEpoch;
  const res = await fetch("/api/parcels/portfolio", {
    signal,
    cache: "no-store",
  });
  const serverData = await readJsonOrThrow<PortfolioPayload>(res);

  // Als er ondertussen een follow/unfollow/unlock is gestart, overschrijf de nieuwere cache niet!
  if (portfolioMutationEpoch !== startedEpoch) {
    const fresher = queryClient.getQueryData<PortfolioPayload>(
      PORTFOLIO_QUERY_KEYS.portfolio
    );
    if (fresher) return fresher;
  }

  const reconciled = reconcileDemoPortfolio(serverData);
  writePortfolioSnapshot(reconciled);
  queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, reconciled.account);
  return reconciled;
}

export function hydratePortfolioCacheFromSnapshot(
  queryClient: QueryClient
): void {
  const snapshot = readPortfolioSnapshot();
  if (!snapshot) return;
  const reconciled = reconcileDemoPortfolio(snapshot);
  if (!queryClient.getQueryData(PORTFOLIO_QUERY_KEYS.portfolio)) {
    queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, reconciled, {
      updatedAt: 0,
    });
  }
  if (!queryClient.getQueryData(PORTFOLIO_QUERY_KEYS.account)) {
    queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, reconciled.account, {
      updatedAt: 0,
    });
  }
}

export function syncPortfolioCacheAfterBundleUnlock(
  queryClient: QueryClient,
  payload: PortfolioPayload
): void {
  portfolioMutationEpoch++;
  if (payload.account.storageMode === "demo") {
    recordDemoFollow(payload.parcels.filter((p) => p.isFollowed));
  }
  const reconciled = reconcileDemoPortfolio(payload);
  queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, reconciled);
  queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, reconciled.account);
  writePortfolioSnapshot(reconciled);
}

export function prefetchPortfolioData(queryClient: QueryClient): void {
  void queryClient.prefetchQuery({
    queryKey: PORTFOLIO_QUERY_KEYS.portfolio,
    queryFn: ({ signal }) => fetchPortfolioPayload(queryClient, signal),
    staleTime: 30_000,
  });
}

export function useAccountQuery() {
  const queryClient = useQueryClient();
  return useQuery<UserAccountSummary>({
    queryKey: PORTFOLIO_QUERY_KEYS.account,
    queryFn: async ({ signal }) => {
      const res = await fetch("/api/account", { signal, cache: "no-store" });
      const data = await readJsonOrThrow<UserAccountSummary>(res);
      const cachedPortfolio = queryClient.getQueryData<PortfolioPayload>(
        PORTFOLIO_QUERY_KEYS.portfolio
      );
      if (data.storageMode === "demo" && cachedPortfolio) {
        return {
          ...data,
          followedCount: cachedPortfolio.account.followedCount,
          unreadMutationsCount: cachedPortfolio.account.unreadMutationsCount,
        };
      }
      return data;
    },
    staleTime: 30_000,
  });
}

export function usePortfolioQuery() {
  const queryClient = useQueryClient();
  return useQuery<PortfolioPayload>({
    queryKey: PORTFOLIO_QUERY_KEYS.portfolio,
    queryFn: ({ signal }) => fetchPortfolioPayload(queryClient, signal),
    staleTime: 30_000,
  });
}

export function useViewportParcelsQuery(bbox: ViewportBBox3857 | null) {
  return useQuery<{
    parcels: PortfolioParcelItem[];
    count: number;
    queryMs: number;
  }>({
    queryKey: PORTFOLIO_QUERY_KEYS.viewport(bbox),
    enabled: Boolean(bbox),
    queryFn: async ({ signal }) => {
      if (!bbox) return { parcels: [], count: 0, queryMs: 0 };
      const params = new URLSearchParams({
        minX: String(Math.round(bbox.minX)),
        minY: String(Math.round(bbox.minY)),
        maxX: String(Math.round(bbox.maxX)),
        maxY: String(Math.round(bbox.maxY)),
      });
      const res = await fetch(`/api/parcels/viewport?${params.toString()}`, {
        signal,
        cache: "no-store",
      });
      return readJsonOrThrow<{
        parcels: PortfolioParcelItem[];
        count: number;
        queryMs: number;
      }>(res);
    },
    staleTime: 15_000,
    placeholderData: (prev) => prev,
  });
}

/**
 * Opslaan / volgen van percelen met directe 0ms Optimistic UI, server-merge
 * in `onSuccess` (zonder race-prone her-opvraging) en rollback bij fout.
 */
export function useFollowParcelsMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (parcels: FollowParcelInput[]) => {
      // Splits zeer grote selecties automatisch op in nette chunks van max. 200 percelen
      const CHUNK_SIZE = 200;
      const allFollowed: PortfolioParcelItem[] = [];
      let latestAccount: UserAccountSummary | null = null;

      for (let i = 0; i < parcels.length; i += CHUNK_SIZE) {
        const chunk = parcels.slice(i, i + CHUNK_SIZE);
        const res = await fetch("/api/parcels/follow", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ parcels: chunk }),
        });
        const data = await readJsonOrThrow<{
          followed: PortfolioParcelItem[];
          account: UserAccountSummary;
        }>(res);
        allFollowed.push(...data.followed);
        latestAccount = data.account;
      }

      if (!latestAccount) {
        throw new Error("Geen percelen opgegeven om te volgen");
      }
      return { followed: allFollowed, account: latestAccount };
    },
    onMutate: async (newParcels) => {
      portfolioMutationEpoch++;
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });

      const prevPortfolio = queryClient.getQueryData<PortfolioPayload>(
        PORTFOLIO_QUERY_KEYS.portfolio
      );
      const prevAccount = queryClient.getQueryData<UserAccountSummary>(
        PORTFOLIO_QUERY_KEYS.account
      );

      if (prevPortfolio) {
        const existingCodes = new Set(
          prevPortfolio.parcels.map((p) =>
            p.kadastraleAanduiding.trim().toUpperCase()
          )
        );
        const newCodeSet = new Set(
          newParcels.map((n) => n.kadastraleAanduiding.trim().toUpperCase())
        );
        const nowIso = new Date().toISOString();
        const optimisticAdded: PortfolioParcelItem[] = newParcels
          .filter(
            (p) => !existingCodes.has(p.kadastraleAanduiding.trim().toUpperCase())
          )
          .map((p) => {
            const code = p.kadastraleAanduiding.trim().toUpperCase();
            return {
              parcelId: `optimistic-${code}`,
              kadastraleAanduiding: code,
              bagAdres: p.bagAdres ?? null,
              postcode: p.postcode ?? null,
              huisnummer: p.huisnummer ?? null,
              bagVerblijfsobjectId: p.bagVerblijfsobjectId ?? null,
              perceelOppervlakteM2: p.perceelOppervlakteM2 ?? null,
              woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
              bouwjaar: p.bouwjaar ?? null,
              gebruiksdoel: p.gebruiksdoel ?? null,
              woningtype: p.woningtype ?? null,
              energielabel: p.energielabel ?? null,
              energielabelGeldigTot: p.energielabelGeldigTot ?? null,
              omschrijving: p.omschrijving ?? null,
              wozWaardeEuro: p.wozWaardeEuro ?? null,
              wozPeildatum: p.wozPeildatum ?? null,
              wozHistory: p.wozHistory ?? [],
              wozFetchedAt:
                p.wozHistory && p.wozHistory.length > 0 ? nowIso : null,
              centroidMercator: p.centroidMercator,
              centroidLngLat: p.centroidLngLat ?? [4.8937, 52.3733],
              unlockedKoopsomCents: null,
              unlockedTransactiedatum: null,
              unlockedRechtensituatieDatum: null,
              latestTransactiedatum: p.latestTransactiedatum ?? null,
              actualiteitRechtensituatie: null,
              isFollowed: true,
              hasUnreadMutation: false,
              followedAt: nowIso,
            };
          });

        const nextParcels = [
          ...optimisticAdded,
          ...prevPortfolio.parcels.map((existing) =>
            newCodeSet.has(existing.kadastraleAanduiding.trim().toUpperCase())
              ? { ...existing, isFollowed: true }
              : existing
          ),
        ];

        const nextAccount: UserAccountSummary = {
          ...prevPortfolio.account,
          followedCount: nextParcels.filter((p) => p.isFollowed).length,
        };

        const nextPayload: PortfolioPayload = {
          parcels: nextParcels,
          account: nextAccount,
        };

        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, nextPayload);
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, nextAccount);
        writePortfolioSnapshot(nextPayload);
      }

      return { prevPortfolio, prevAccount };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevPortfolio) {
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, ctx.prevPortfolio);
        writePortfolioSnapshot(ctx.prevPortfolio);
      }
      if (ctx?.prevAccount) {
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, ctx.prevAccount);
      }
    },
    onSuccess: (data) => {
      if (data.account.storageMode === "demo") {
        recordDemoFollow(data.followed);
      }

      let hadExistingCache = false;
      const returnedByCode = new Map(
        data.followed.map((p) => [p.kadastraleAanduiding.trim().toUpperCase(), p])
      );

      queryClient.setQueryData<PortfolioPayload | undefined>(
        PORTFOLIO_QUERY_KEYS.portfolio,
        (old) => {
          if (!old) {
            const fresh: PortfolioPayload = {
              parcels: data.followed,
              account: data.account,
            };
            writePortfolioSnapshot(fresh);
            queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, data.account);
            return fresh;
          }

          hadExistingCache = true;
          const prevByCode = new Map(
            old.parcels.map((p) => [p.kadastraleAanduiding.trim().toUpperCase(), p])
          );
          const merged: PortfolioParcelItem[] = [];
          const seen = new Set<string>();

          // Plaats zojuist gevolgde percelen vooraan met echte server-ID's (O(N))
          for (const item of data.followed) {
            const code = item.kadastraleAanduiding.trim().toUpperCase();
            if (seen.has(code)) continue;
            seen.add(code);
            const prev = prevByCode.get(code);
            merged.push({
              ...prev,
              ...item,
              energielabel: item.energielabel ?? prev?.energielabel ?? null,
              energielabelGeldigTot:
                item.energielabelGeldigTot ?? prev?.energielabelGeldigTot ?? null,
              bouwjaar: item.bouwjaar ?? prev?.bouwjaar ?? null,
              woningtype: item.woningtype ?? prev?.woningtype ?? null,
              gebruiksdoel: item.gebruiksdoel ?? prev?.gebruiksdoel ?? null,
              omschrijving: item.omschrijving ?? prev?.omschrijving ?? null,
              wozWaardeEuro: item.wozWaardeEuro ?? prev?.wozWaardeEuro ?? null,
              wozPeildatum: item.wozPeildatum ?? prev?.wozPeildatum ?? null,
              wozHistory:
                item.wozHistory && item.wozHistory.length > 0
                  ? item.wozHistory
                  : (prev?.wozHistory ?? []),
              wozFetchedAt: item.wozFetchedAt ?? prev?.wozFetchedAt ?? null,
              latestTransactiedatum:
                item.latestTransactiedatum ?? prev?.latestTransactiedatum ?? null,
              isFollowed: true,
            });
          }

          for (const existing of old.parcels) {
            const code = existing.kadastraleAanduiding.trim().toUpperCase();
            if (seen.has(code)) continue;
            seen.add(code);
            merged.push(returnedByCode.get(code) ?? existing);
          }

          const nextAccount: UserAccountSummary = {
            ...data.account,
            followedCount: merged.filter((p) => p.isFollowed).length,
          };

          const nextPayload: PortfolioPayload = {
            parcels: merged,
            account: nextAccount,
          };
          writePortfolioSnapshot(nextPayload);
          queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, nextAccount);
          return nextPayload;
        }
      );

      // Als de cache nog leeg was (volgen binnen eerste 50ms), haal direct volledige lijst op
      if (!hadExistingCache) {
        void queryClient.invalidateQueries({
          queryKey: PORTFOLIO_QUERY_KEYS.portfolio,
        });
      }
    },
  });
}

export function useUnfollowParcelsMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (kadastraleAanduidingen: string[]) => {
      const res = await fetch("/api/parcels/follow", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kadastraleAanduidingen }),
      });
      return readJsonOrThrow<{
        removedCount: number;
        account: UserAccountSummary;
      }>(res);
    },
    onMutate: async (codes) => {
      portfolioMutationEpoch++;
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });

      const prevPortfolio = queryClient.getQueryData<PortfolioPayload>(
        PORTFOLIO_QUERY_KEYS.portfolio
      );
      const prevAccount = queryClient.getQueryData<UserAccountSummary>(
        PORTFOLIO_QUERY_KEYS.account
      );

      const codeSet = new Set(codes.map((c) => c.trim().toUpperCase()));
      if (prevPortfolio) {
        const remaining = prevPortfolio.parcels.filter(
          (p) => !codeSet.has(p.kadastraleAanduiding.trim().toUpperCase())
        );
        const nextAccount: UserAccountSummary = {
          ...prevPortfolio.account,
          followedCount: remaining.filter((p) => p.isFollowed).length,
          unreadMutationsCount: remaining.filter((p) => p.hasUnreadMutation).length,
        };
        const nextPayload: PortfolioPayload = {
          parcels: remaining,
          account: nextAccount,
        };
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, nextPayload);
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, nextAccount);
        writePortfolioSnapshot(nextPayload);
      }
      return { prevPortfolio, prevAccount };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevPortfolio) {
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, ctx.prevPortfolio);
        writePortfolioSnapshot(ctx.prevPortfolio);
      }
      if (ctx?.prevAccount) {
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, ctx.prevAccount);
      }
    },
    onSuccess: (data, codes) => {
      if (data.account.storageMode === "demo") {
        recordDemoUnfollow(codes);
      }
      queryClient.setQueryData<PortfolioPayload | undefined>(
        PORTFOLIO_QUERY_KEYS.portfolio,
        (old) => {
          if (!old) return old;
          const nextAccount: UserAccountSummary = {
            ...data.account,
            followedCount: old.parcels.filter((p) => p.isFollowed).length,
            unreadMutationsCount: old.parcels.filter((p) => p.hasUnreadMutation)
              .length,
          };
          const nextPayload: PortfolioPayload = {
            parcels: old.parcels,
            account: nextAccount,
          };
          writePortfolioSnapshot(nextPayload);
          queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, nextAccount);
          return nextPayload;
        }
      );
    },
  });
}

/**
 * Bulk koopsom-ontgrendeling via `POST /api/parcels/unlock-bulk` met Optimistic UI:
 * stopt knipperende mutatie-alerts onmiddellijk en kleurt percelen direct groen zodra
 * de koopsom terugkomt.
 */
export function useBulkUnlockMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (parcels: BulkUnlockParcelInput[]) => {
      const res = await fetch("/api/parcels/unlock-bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parcels }),
      });
      return readJsonOrThrow<BulkUnlockResponse>(res);
    },
    onMutate: async (items) => {
      portfolioMutationEpoch++;
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });

      const prevPortfolio = queryClient.getQueryData<PortfolioPayload>(
        PORTFOLIO_QUERY_KEYS.portfolio
      );
      const prevAccount = queryClient.getQueryData<UserAccountSummary>(
        PORTFOLIO_QUERY_KEYS.account
      );

      const targetCodes = new Set(
        items.map((i) => i.kadastraleAanduiding.trim().toUpperCase())
      );

      if (prevPortfolio) {
        const updatedParcels = prevPortfolio.parcels.map((p) =>
          targetCodes.has(p.kadastraleAanduiding.trim().toUpperCase())
            ? {
                ...p,
                hasUnreadMutation: false,
                unlockedKoopsomCents: p.unlockedKoopsomCents ?? 495_000_00,
              }
            : p
        );
        const unreadCount = updatedParcels.filter((p) => p.hasUnreadMutation).length;
        const nextPayload: PortfolioPayload = {
          parcels: updatedParcels,
          account: {
            ...prevPortfolio.account,
            unreadMutationsCount: unreadCount,
          },
        };
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, nextPayload);
      }

      return { prevPortfolio, prevAccount };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevPortfolio) {
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, ctx.prevPortfolio);
      }
      if (ctx?.prevAccount) {
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, ctx.prevAccount);
      }
    },
    onSuccess: (data, submittedItems) => {
      const resultMap = new Map(
        data.results.map((r) => [r.kadastraleAanduiding.trim().toUpperCase(), r])
      );
      const inputMap = new Map(
        submittedItems.map((i) => [i.kadastraleAanduiding.trim().toUpperCase(), i])
      );

      queryClient.setQueryData<UserAccountSummary | undefined>(
        PORTFOLIO_QUERY_KEYS.account,
        (old) =>
          old ? { ...old, creditsBalance: data.newCreditsBalance } : old
      );

      queryClient.setQueryData<PortfolioPayload | undefined>(
        PORTFOLIO_QUERY_KEYS.portfolio,
        (old) => {
          if (!old) return old;
          const seen = new Set<string>();
          const parcels = old.parcels.map((p) => {
            const code = p.kadastraleAanduiding.trim().toUpperCase();
            seen.add(code);
            const hit = resultMap.get(code);
            if (!hit || hit.status === "failed") return p;
            return {
              ...p,
              hasUnreadMutation: false,
              unlockedKoopsomCents: hit.koopsomCents ?? p.unlockedKoopsomCents,
              unlockedTransactiedatum:
                hit.transactiedatum ?? p.unlockedTransactiedatum,
              unlockedRechtensituatieDatum:
                hit.rechtensituatieDatum ?? p.unlockedRechtensituatieDatum,
              latestTransactiedatum:
                hit.transactiedatum ?? p.latestTransactiedatum,
              perceelOppervlakteM2:
                hit.perceelOppervlakteM2 ?? p.perceelOppervlakteM2,
              woonOppervlakteM2: hit.woonOppervlakteM2 ?? p.woonOppervlakteM2,
              bouwjaar: hit.bouwjaar ?? p.bouwjaar,
              gebruiksdoel: hit.gebruiksdoel ?? p.gebruiksdoel,
              woningtype: hit.woningtype ?? p.woningtype,
              energielabel: hit.energielabel ?? p.energielabel,
              energielabelGeldigTot:
                hit.energielabelGeldigTot ?? p.energielabelGeldigTot,
              omschrijving: hit.omschrijving ?? p.omschrijving,
              wozWaardeEuro: hit.wozWaardeEuro ?? p.wozWaardeEuro,
              wozPeildatum: hit.wozPeildatum ?? p.wozPeildatum,
              wozHistory:
                hit.wozHistory && hit.wozHistory.length > 0
                  ? hit.wozHistory
                  : p.wozHistory,
              wozFetchedAt:
                hit.wozFetchedAt ??
                (hit.wozWaardeEuro != null
                  ? (p.wozFetchedAt ?? new Date().toISOString())
                  : p.wozFetchedAt),
            };
          });

          // Voeg nieuw ontgrendelde (nog niet gevolgde) percelen ook toe aan de portefeuillecache
          for (const [code, hit] of resultMap.entries()) {
            if (seen.has(code) || hit.status === "failed" || hit.koopsomCents == null) {
              continue;
            }
            const src = inputMap.get(code);
            parcels.unshift({
              parcelId: `unlocked-${code}`,
              kadastraleAanduiding: code,
              bagAdres: src?.bagAdres ?? null,
              postcode: src?.postcode ?? null,
              huisnummer: src?.huisnummer ?? null,
              bagVerblijfsobjectId: src?.bagVerblijfsobjectId ?? null,
              perceelOppervlakteM2:
                hit.perceelOppervlakteM2 ?? src?.perceelOppervlakteM2 ?? null,
              woonOppervlakteM2:
                hit.woonOppervlakteM2 ?? src?.woonOppervlakteM2 ?? null,
              bouwjaar: hit.bouwjaar ?? null,
              gebruiksdoel: hit.gebruiksdoel ?? null,
              woningtype: hit.woningtype ?? null,
              energielabel: hit.energielabel ?? null,
              energielabelGeldigTot: hit.energielabelGeldigTot ?? null,
              omschrijving: hit.omschrijving ?? null,
              wozWaardeEuro: hit.wozWaardeEuro ?? null,
              wozPeildatum: hit.wozPeildatum ?? null,
              wozHistory: hit.wozHistory ?? [],
              wozFetchedAt:
                hit.wozFetchedAt ??
                (hit.wozWaardeEuro != null ? new Date().toISOString() : null),
              centroidMercator: src?.centroidMercator ?? { x: 544764, y: 6867879 },
              centroidLngLat: src?.centroidLngLat ?? [4.8937, 52.3733],
              unlockedKoopsomCents: hit.koopsomCents,
              unlockedTransactiedatum: hit.transactiedatum,
              unlockedRechtensituatieDatum: hit.rechtensituatieDatum,
              latestTransactiedatum: hit.transactiedatum,
              actualiteitRechtensituatie: hit.rechtensituatieDatum,
              isFollowed: false,
              hasUnreadMutation: false,
              followedAt: new Date().toISOString(),
            });
          }

          const nextAccount: UserAccountSummary = {
            ...old.account,
            creditsBalance: data.newCreditsBalance,
            unreadMutationsCount: parcels.filter((p) => p.hasUnreadMutation).length,
          };
          const nextPayload: PortfolioPayload = {
            parcels,
            account: nextAccount,
          };
          writePortfolioSnapshot(nextPayload);
          queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, nextAccount);
          return nextPayload;
        }
      );
    },
  });
}

export interface PortfolioEnrichmentProgress {
  isEnriching: boolean;
  pendingCount: number;
  completedCount: number;
  totalCount: number;
  rateLimited: boolean;
}

interface EnrichBatchResponse {
  processedCount: number;
  wozFoundCount: number;
  totalPendingBefore: number;
  remainingCount: number;
  rateLimited: boolean;
  retryAfterMs: number;
  updatedParcels: PortfolioParcelItem[];
}

function needsParcelEnrichment(p: PortfolioParcelItem): boolean {
  return (
    p.wozFetchedAt == null ||
    p.enrichedAt == null ||
    (p.wozWaardeEuro != null && (!p.wozHistory || p.wozHistory.length === 0))
  );
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function waitUntilTabVisible(signal: AbortSignal): Promise<void> {
  if (
    typeof document === "undefined" ||
    document.visibilityState === "visible" ||
    signal.aborted
  ) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onChange = () => {
      if (document.visibilityState === "visible") {
        cleanup();
        resolve();
      }
    };
    const onAbort = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      document.removeEventListener("visibilitychange", onChange);
      signal.removeEventListener("abort", onAbort);
    };
    document.addEventListener("visibilitychange", onChange);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Rustige, API-vriendelijke client-side batch-coördinator voor grote portefeuilles (bijv. 100+ percelen).
 *
 * - Detecteert automatisch gevolgde/gekochte percelen zonder `wozFetchedAt` (of `enrichedAt`).
 * - Verwerkt in kalme, sequentiële batches van 12 via `POST /api/parcels/enrich-batch` (0 parallelle storm).
 * - Houdt een stabiele, niet-verschuivende sessieteller aan (`sessionTotal` wordt eenmalig verankerd,
 *   `completedCount` loopt uitsluitend monotoon op o.b.v. `remainingCount`).
 * - Respecteert HTTP 429 backoff (`retryAfterMs`), pauzeert automatisch bij verborgen tabblad en
 *   werkt de kaart + portefeuilleregel live na elke batch bij zodat WOZ-waarden direct opkomen.
 */
export function usePortfolioEnrichmentQueue(
  parcels: PortfolioParcelItem[] | undefined,
  priorityCodes?: string[]
): PortfolioEnrichmentProgress {
  const queryClient = useQueryClient();
  const priorityCodesRef = React.useRef<string[]>(priorityCodes ?? []);
  React.useEffect(() => {
    priorityCodesRef.current = priorityCodes ?? [];
  }, [priorityCodes]);

  const initialPendingCount = React.useMemo(() => {
    if (!parcels || parcels.length === 0) return 0;
    let count = 0;
    for (const p of parcels) {
      if (needsParcelEnrichment(p)) {
        count++;
      }
    }
    return count;
  }, [parcels]);

  const [progress, setProgress] = React.useState<PortfolioEnrichmentProgress>({
    isEnriching: false,
    pendingCount: 0,
    completedCount: 0,
    totalCount: 0,
    rateLimited: false,
  });

  const isRunningRef = React.useRef(false);
  const abortControllerRef = React.useRef<AbortController | null>(null);
  const lastErrorStoppedAtRef = React.useRef<number>(0);

  React.useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      isRunningRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    if (initialPendingCount === 0) return;
    if (isRunningRef.current) return;
    // Voorkom onmiddellijke herstart alleen als de queue net stopte door fouten of onbeschikbare API
    if (Date.now() - lastErrorStoppedAtRef.current < 15_000) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    isRunningRef.current = true;

    const runQueue = async () => {
      let sessionTotal = initialPendingCount;
      let totalLocked = false;
      let completedCount = 0;
      let consecutiveErrors = 0;
      let stalledBatches = 0;
      let previousRemaining = Number.POSITIVE_INFINITY;
      let stoppedWithFailure = false;
      const skippedCodes = new Set<string>();
      const MAX_BATCHES = 75; // Dekking tot 600 percelen (> Pro-limiet 500) met veilige batchgrootte 8

      // Korte rustpauze (700ms) zodat de eerste server-side `after()` warmup
      // kleine selecties geruisloos afrondt zonder onnodige UI-flikkering
      await sleepAbortable(700, controller.signal);

      for (let batchIdx = 0; batchIdx < MAX_BATCHES; batchIdx++) {
        if (controller.signal.aborted) break;
        await waitUntilTabVisible(controller.signal);
        if (controller.signal.aborted) break;

        if (batchIdx === 0) {
          setProgress({
            isEnriching: true,
            pendingCount: sessionTotal,
            completedCount: 0,
            totalCount: sessionTotal,
            rateLimited: false,
          });
        }

        try {
          const visiblePriority = priorityCodesRef.current.slice(0, 200);
          const res = await fetch("/api/parcels/enrich-batch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              limit: 8,
              priorityCodes:
                visiblePriority.length > 0 ? visiblePriority : undefined,
              excludeCodes:
                skippedCodes.size > 0 ? Array.from(skippedCodes) : undefined,
            }),
            signal: controller.signal,
          });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const data = (await res.json()) as EnrichBatchResponse;
          consecutiveErrors = 0;

          if (data.updatedParcels && data.updatedParcels.length > 0) {
            const updatedByCode = new Map(
              data.updatedParcels.map((p) => [
                p.kadastraleAanduiding.trim().toUpperCase(),
                p,
              ])
            );

            // Percelen die ondanks een niet-gelimiteerde batch nog steeds pending blijven
            // overslaan in deze sessie zodat de teller nooit blijft haken of verschuiven.
            if (!data.rateLimited) {
              for (const p of data.updatedParcels) {
                if (needsParcelEnrichment(p)) {
                  skippedCodes.add(p.kadastraleAanduiding.trim().toUpperCase());
                }
              }
            }

            queryClient.setQueryData<PortfolioPayload | undefined>(
              PORTFOLIO_QUERY_KEYS.portfolio,
              (old) => {
                if (!old) return old;
                let changed = false;
                const nextParcels = old.parcels.map((existing) => {
                  const code = existing.kadastraleAanduiding.trim().toUpperCase();
                  const fresh = updatedByCode.get(code);
                  if (!fresh) return existing;
                  changed = true;
                  return {
                    ...existing,
                    ...fresh,
                    isFollowed: existing.isFollowed || fresh.isFollowed,
                  };
                });
                if (!changed) return old;
                const nextPayload: PortfolioPayload = {
                  ...old,
                  parcels: nextParcels,
                };
                writePortfolioSnapshot(nextPayload);
                return nextPayload;
              }
            );
          }

          // Anker het totaal eenmalig aan de eerste server-respons zodat het nooit verspringt
          if (!totalLocked) {
            if (data.totalPendingBefore > 0) {
              sessionTotal = Math.max(sessionTotal, data.totalPendingBefore);
            }
            totalLocked = true;
          }

          const effectiveRemaining = Math.max(0, data.remainingCount);
          completedCount = Math.max(
            completedCount,
            Math.min(sessionTotal, Math.max(0, sessionTotal - effectiveRemaining))
          );

          setProgress({
            isEnriching: effectiveRemaining > 0,
            pendingCount: effectiveRemaining,
            completedCount,
            totalCount: sessionTotal,
            rateLimited: data.rateLimited,
          });

          if (effectiveRemaining <= 0) break;

          if (!data.rateLimited) {
            if (effectiveRemaining >= previousRemaining) {
              stalledBatches++;
              if (stalledBatches >= 2) {
                stoppedWithFailure = true;
                break;
              }
            } else {
              stalledBatches = 0;
              previousRemaining = effectiveRemaining;
            }
            if (data.processedCount === 0 && skippedCodes.size === 0) {
              stoppedWithFailure = true;
              break;
            }
          }

          // Rustige pacing tussen batches (650ms standaard, of Server Retry-After bij 429)
          const delayMs = data.rateLimited
            ? Math.max(2500, data.retryAfterMs || 3500)
            : 650;
          await sleepAbortable(delayMs, controller.signal);
        } catch (err) {
          if ((err as Error).name === "AbortError") break;
          consecutiveErrors++;
          if (consecutiveErrors >= 3) {
            stoppedWithFailure = true;
            break;
          }
          await sleepAbortable(2000 * consecutiveErrors, controller.signal);
        }
      }

      isRunningRef.current = false;
      lastErrorStoppedAtRef.current = stoppedWithFailure ? Date.now() : 0;
      if (!controller.signal.aborted) {
        setProgress((prev) => ({
          ...prev,
          isEnriching: false,
          rateLimited: false,
        }));
      }
    };

    void runQueue();
  }, [initialPendingCount, queryClient]);

  return progress;
}
