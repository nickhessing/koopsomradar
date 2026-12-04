"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

async function readJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error ?? `Serverfout (${res.status})`);
  }
  return data;
}

export function useAccountQuery() {
  return useQuery<UserAccountSummary>({
    queryKey: PORTFOLIO_QUERY_KEYS.account,
    queryFn: async ({ signal }) => {
      const res = await fetch("/api/account", { signal });
      return readJsonOrThrow<UserAccountSummary>(res);
    },
    staleTime: 30_000,
  });
}

export function usePortfolioQuery() {
  return useQuery<{ parcels: PortfolioParcelItem[]; account: UserAccountSummary }>({
    queryKey: PORTFOLIO_QUERY_KEYS.portfolio,
    queryFn: async ({ signal }) => {
      const res = await fetch("/api/parcels/portfolio", { signal });
      return readJsonOrThrow<{
        parcels: PortfolioParcelItem[];
        account: UserAccountSummary;
      }>(res);
    },
    staleTime: 20_000,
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
 * Opslaan / volgen van percelen met directe Optimistic UI + automatische rollback bij fout.
 */
export function useFollowParcelsMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (parcels: FollowParcelInput[]) => {
      const res = await fetch("/api/parcels/follow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parcels }),
      });
      return readJsonOrThrow<{
        followed: PortfolioParcelItem[];
        account: UserAccountSummary;
      }>(res);
    },
    onMutate: async (newParcels) => {
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });

      const prevPortfolio = queryClient.getQueryData<{
        parcels: PortfolioParcelItem[];
        account: UserAccountSummary;
      }>(PORTFOLIO_QUERY_KEYS.portfolio);
      const prevAccount = queryClient.getQueryData<UserAccountSummary>(
        PORTFOLIO_QUERY_KEYS.account
      );

      if (prevPortfolio) {
        const existingCodes = new Set(
          prevPortfolio.parcels.map((p) => p.kadastraleAanduiding)
        );
        const optimisticAdded: PortfolioParcelItem[] = newParcels
          .filter((p) => !existingCodes.has(p.kadastraleAanduiding))
          .map((p) => ({
            parcelId: `optimistic-${p.kadastraleAanduiding}`,
            kadastraleAanduiding: p.kadastraleAanduiding,
            bagAdres: p.bagAdres ?? null,
            postcode: p.postcode ?? null,
            huisnummer: p.huisnummer ?? null,
            perceelOppervlakteM2: p.perceelOppervlakteM2 ?? null,
            woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
            centroidMercator: p.centroidMercator,
            centroidLngLat: p.centroidLngLat ?? [4.8937, 52.3733],
            unlockedKoopsomCents: null,
            unlockedTransactiedatum: null,
            unlockedRechtensituatieDatum: null,
            latestTransactiedatum: null,
            actualiteitRechtensituatie: null,
            isFollowed: true,
            hasUnreadMutation: false,
            followedAt: new Date().toISOString(),
          }));

        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, {
          ...prevPortfolio,
          parcels: [...optimisticAdded, ...prevPortfolio.parcels],
          account: {
            ...prevPortfolio.account,
            followedCount:
              prevPortfolio.account.followedCount + optimisticAdded.length,
          },
        });

        if (prevAccount) {
          queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, {
            ...prevAccount,
            followedCount: prevAccount.followedCount + optimisticAdded.length,
          });
        }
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
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });
      void queryClient.invalidateQueries({ queryKey: ["viewport-parcels"] });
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
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      const prevPortfolio = queryClient.getQueryData<{
        parcels: PortfolioParcelItem[];
        account: UserAccountSummary;
      }>(PORTFOLIO_QUERY_KEYS.portfolio);

      const codeSet = new Set(codes);
      if (prevPortfolio) {
        const remaining = prevPortfolio.parcels.filter(
          (p) => !codeSet.has(p.kadastraleAanduiding)
        );
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, {
          ...prevPortfolio,
          parcels: remaining,
          account: {
            ...prevPortfolio.account,
            followedCount: remaining.length,
          },
        });
      }
      return { prevPortfolio };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevPortfolio) {
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, ctx.prevPortfolio);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });
      void queryClient.invalidateQueries({ queryKey: ["viewport-parcels"] });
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
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      await queryClient.cancelQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });

      const prevPortfolio = queryClient.getQueryData<{
        parcels: PortfolioParcelItem[];
        account: UserAccountSummary;
      }>(PORTFOLIO_QUERY_KEYS.portfolio);
      const prevAccount = queryClient.getQueryData<UserAccountSummary>(
        PORTFOLIO_QUERY_KEYS.account
      );

      const targetCodes = new Set(items.map((i) => i.kadastraleAanduiding));

      // Optimistic UI: stop direct met knipperen bij mutatie-percelen
      if (prevPortfolio) {
        const updatedParcels = prevPortfolio.parcels.map((p) =>
          targetCodes.has(p.kadastraleAanduiding)
            ? {
                ...p,
                hasUnreadMutation: false,
                // Optimistische placeholder-groentint tot het echte bedrag binnen is (~35ms)
                unlockedKoopsomCents: p.unlockedKoopsomCents ?? 495_000_00,
              }
            : p
        );
        const unreadCount = updatedParcels.filter((p) => p.hasUnreadMutation).length;
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, {
          ...prevPortfolio,
          parcels: updatedParcels,
          account: {
            ...prevPortfolio.account,
            unreadMutationsCount: unreadCount,
          },
        });
      }

      // Update ook eventuele actieve viewport-caches optimistisch
      queryClient.setQueriesData<{
        parcels: PortfolioParcelItem[];
        count: number;
        queryMs: number;
      }>({ queryKey: ["viewport-parcels"] }, (old) => {
        if (!old) return old;
        return {
          ...old,
          parcels: old.parcels.map((p) =>
            targetCodes.has(p.kadastraleAanduiding)
              ? {
                  ...p,
                  hasUnreadMutation: false,
                  unlockedKoopsomCents: p.unlockedKoopsomCents ?? 495_000_00,
                }
              : p
          ),
        };
      });

      return { prevPortfolio, prevAccount };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevPortfolio) {
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.portfolio, ctx.prevPortfolio);
      }
      if (ctx?.prevAccount) {
        queryClient.setQueryData(PORTFOLIO_QUERY_KEYS.account, ctx.prevAccount);
      }
      void queryClient.invalidateQueries({ queryKey: ["viewport-parcels"] });
    },
    onSuccess: (data) => {
      const resultMap = new Map(
        data.results.map((r) => [r.kadastraleAanduiding, r])
      );

      queryClient.setQueryData<UserAccountSummary | undefined>(
        PORTFOLIO_QUERY_KEYS.account,
        (old) =>
          old ? { ...old, creditsBalance: data.newCreditsBalance } : old
      );

      queryClient.setQueryData<
        { parcels: PortfolioParcelItem[]; account: UserAccountSummary } | undefined
      >(PORTFOLIO_QUERY_KEYS.portfolio, (old) => {
        if (!old) return old;
        const parcels = old.parcels.map((p) => {
          const hit = resultMap.get(p.kadastraleAanduiding);
          if (!hit || hit.status === "failed") return p;
          return {
            ...p,
            hasUnreadMutation: false,
            unlockedKoopsomCents: hit.koopsomCents ?? p.unlockedKoopsomCents,
            unlockedTransactiedatum:
              hit.transactiedatum ?? p.unlockedTransactiedatum,
            unlockedRechtensituatieDatum:
              hit.rechtensituatieDatum ?? p.unlockedRechtensituatieDatum,
            perceelOppervlakteM2:
              hit.perceelOppervlakteM2 ?? p.perceelOppervlakteM2,
            woonOppervlakteM2: hit.woonOppervlakteM2 ?? p.woonOppervlakteM2,
          };
        });
        return {
          parcels,
          account: {
            ...old.account,
            creditsBalance: data.newCreditsBalance,
            unreadMutationsCount: parcels.filter((p) => p.hasUnreadMutation).length,
          },
        };
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });
      void queryClient.invalidateQueries({ queryKey: ["viewport-parcels"] });
    },
  });
}
