"use client";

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
          ...prevPortfolio.parcels.map((existing) => {
            const match = newParcels.find(
              (n) =>
                n.kadastraleAanduiding.trim().toUpperCase() ===
                existing.kadastraleAanduiding.trim().toUpperCase()
            );
            return match ? { ...existing, isFollowed: true } : existing;
          }),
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
      const epochAtSuccess = portfolioMutationEpoch;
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
          const merged: PortfolioParcelItem[] = [];
          const seen = new Set<string>();

          // Plaats zojuist gevolgde percelen vooraan met echte server-ID's
          for (const item of data.followed) {
            const code = item.kadastraleAanduiding.trim().toUpperCase();
            seen.add(code);
            const prev = old.parcels.find(
              (p) => p.kadastraleAanduiding.trim().toUpperCase() === code
            );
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
        return;
      }

      // Haal 3,5s later stilletjes verrijkingsdata (energielabel/omschrijving/transactiedatum) op
      // die op de server non-blocking via Next.js after() zijn opgeslagen.
      const needsEnrichmentSync = data.followed.some(
        (p) => !p.energielabel || !p.omschrijving || !p.latestTransactiedatum
      );
      if (needsEnrichmentSync && typeof window !== "undefined") {
        window.setTimeout(() => {
          if (portfolioMutationEpoch !== epochAtSuccess) return;
          void queryClient.refetchQueries({
            queryKey: PORTFOLIO_QUERY_KEYS.portfolio,
            type: "active",
          });
        }, 3500);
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
