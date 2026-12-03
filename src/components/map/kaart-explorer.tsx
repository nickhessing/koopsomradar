"use client";

import * as React from "react";
import { BoxSelect, Satellite } from "lucide-react";
import { AddressSearch } from "./address-search";
import { AreaPanel } from "./area-panel";
import { CadastralMap, type CadastralMapHandle } from "./cadastral-map";
import { SelectionPanel } from "./selection-panel";
import { FeedbackBanner, LegalFooter } from "@/components/ui";
import type {
  BasemapMode,
  InteractionMode,
  MapAreaOverlayItem,
  PriceColorMetric,
} from "@/lib/pdok/map-config";
import type { PdokLookupDoc, SelectedParcel } from "@/lib/pdok/types";
import type { PortfolioParcelItem } from "@/lib/data/types";
import type {
  AreaDetails,
  AreaLevel,
} from "@/lib/areas/types";
import type { PrioritizedAreaParcel } from "@/lib/areas/parcel-sorting";
import {
  fetchAreaLookup,
  useFollowAreaMutation,
  useFollowedAreasQuery,
  useUnfollowAreaMutation,
} from "@/hooks/use-areas";
import {
  useAccountQuery,
  useBulkUnlockMutation,
  useFollowParcelsMutation,
  usePortfolioQuery,
  useUnfollowParcelsMutation,
} from "@/hooks/use-portfolio";
import { cn, lngLatToWebMercator } from "@/lib/utils";

export function KaartExplorer() {
  const mapRef = React.useRef<CadastralMapHandle>(null);

  const [basemapMode, setBasemapMode] = React.useState<BasemapMode>("brt");
  const [colorMetric, setColorMetric] =
    React.useState<PriceColorMetric>("koopsom");
  const [interactionMode, setInteractionMode] =
    React.useState<InteractionMode>("click");
  const [selectedMap, setSelectedMap] = React.useState<Map<string, SelectedParcel>>(
    () => new Map()
  );
  const [activeLookup, setActiveLookup] = React.useState<PdokLookupDoc | null>(
    null
  );
  const [activeArea, setActiveArea] = React.useState<AreaDetails | null>(null);
  const [isNavigatingArea, setIsNavigatingArea] = React.useState(false);
  const [unlockingCode, setUnlockingCode] = React.useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const { data: account } = useAccountQuery();
  const { data: portfolioData } = usePortfolioQuery();
  const { data: followedAreasData } = useFollowedAreasQuery();
  const followMutation = useFollowParcelsMutation();
  const unfollowMutation = useUnfollowParcelsMutation();
  const bulkUnlockMutation = useBulkUnlockMutation();
  const followAreaMutation = useFollowAreaMutation();
  const unfollowAreaMutation = useUnfollowAreaMutation();

  // Lokale aanvulling voor direct op de kaart ontgrendelde (niet-gevolgde) percelen
  const [ephemeralUnlocks, setEphemeralUnlocks] = React.useState<
    Record<
      string,
      {
        koopsomCents: number;
        transactiedatum: string | null;
        perceelOppervlakteM2?: number | null;
        woonOppervlakteM2?: number | null;
      }
    >
  >({});

  // Verrijk geselecteerde percelen automatisch met perceel-m² (BRK) en binnenruimte-m² (BAG)
  const requestedSurfaceCodesRef = React.useRef<Set<string>>(new Set());
  React.useEffect(() => {
    const missing: SelectedParcel[] = [];
    for (const p of selectedMap.values()) {
      if (
        (p.oppervlakte == null || p.woonOppervlakteM2 == null) &&
        !requestedSurfaceCodesRef.current.has(p.kadastraleAanduiding)
      ) {
        missing.push(p);
      }
    }
    if (missing.length === 0) return;

    const batch = missing.slice(0, 50);
    for (const p of batch) {
      requestedSurfaceCodesRef.current.add(p.kadastraleAanduiding);
    }

    const controller = new AbortController();
    fetch("/api/pdok/surface-areas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        parcels: batch.map((p) => ({
          kadastraleAanduiding: p.kadastraleAanduiding,
          bagAdres: p.bagAdres ?? null,
          postcode: p.postcode ?? null,
          huisnummer: p.huisnummer ?? null,
          adresseerbaarobjectId: p.adresseerbaarobjectId ?? null,
          centroidLngLat: p.centroidLngLat,
          perceelOppervlakteM2: p.oppervlakte ?? null,
          woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
        })),
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          payload: {
            results?: Array<{
              kadastraleAanduiding: string;
              perceelOppervlakteM2: number | null;
              woonOppervlakteM2: number | null;
              bagAdres?: string | null;
              postcode?: string | null;
              huisnummer?: string | null;
            }>;
          } | null
        ) => {
          if (!payload?.results?.length) return;
          setSelectedMap((prev) => {
            let changed = false;
            const next = new Map(prev);
            for (const r of payload.results!) {
              const cur = next.get(r.kadastraleAanduiding);
              if (!cur) continue;
              const nextOpp = cur.oppervlakte ?? r.perceelOppervlakteM2 ?? undefined;
              const nextWoon = cur.woonOppervlakteM2 ?? r.woonOppervlakteM2 ?? null;
              const nextAdres = cur.bagAdres ?? r.bagAdres ?? undefined;
              const nextPc = cur.postcode ?? r.postcode ?? undefined;
              const nextNr = cur.huisnummer ?? r.huisnummer ?? undefined;
              if (
                nextOpp !== cur.oppervlakte ||
                nextWoon !== cur.woonOppervlakteM2 ||
                nextAdres !== cur.bagAdres
              ) {
                changed = true;
                next.set(r.kadastraleAanduiding, {
                  ...cur,
                  oppervlakte: nextOpp,
                  woonOppervlakteM2: nextWoon,
                  bagAdres: nextAdres,
                  postcode: nextPc,
                  huisnummer: nextNr,
                });
              }
            }
            return changed ? next : prev;
          });
        }
      )
      .catch(() => {
        // Negeer netwerk/abort-fouten geruisloos
      });

    return () => controller.abort();
  }, [selectedMap]);

  const followedAreas = React.useMemo(
    () => followedAreasData?.areas ?? [],
    [followedAreasData?.areas]
  );

  const followedAreaCodes = React.useMemo(
    () => new Set(followedAreas.map((a) => a.areaCode)),
    [followedAreas]
  );

  // Combineer gevolgde gebieden + het actief bekeken gebied voor GPU boundary rendering
  const areaOverlays = React.useMemo<MapAreaOverlayItem[]>(() => {
    const byCode = new Map<string, MapAreaOverlayItem>();
    for (const a of followedAreas) {
      byCode.set(a.areaCode, {
        areaCode: a.areaCode,
        name: a.name,
        level: a.level,
        geometry: a.geometry,
        isFollowed: true,
        isActive: activeArea?.areaCode === a.areaCode,
      });
    }
    if (activeArea && activeArea.geometry) {
      byCode.set(activeArea.areaCode, {
        areaCode: activeArea.areaCode,
        name: activeArea.name,
        level: activeArea.level,
        geometry: activeArea.geometry,
        isFollowed: followedAreaCodes.has(activeArea.areaCode),
        isActive: true,
      });
    }
    return Array.from(byCode.values());
  }, [followedAreas, activeArea, followedAreaCodes]);

  const portfolioByCode = React.useMemo(() => {
    const map: Record<string, PortfolioParcelItem> = {};
    for (const p of portfolioData?.parcels ?? []) {
      map[p.kadastraleAanduiding] = p;
    }
    for (const [code, unlocked] of Object.entries(ephemeralUnlocks)) {
      const sel = selectedMap.get(code);
      if (!map[code]) {
        map[code] = {
          parcelId: `local-${code}`,
          kadastraleAanduiding: code,
          bagAdres: sel?.bagAdres ?? null,
          postcode: sel?.postcode ?? null,
          huisnummer: sel?.huisnummer ?? null,
          perceelOppervlakteM2:
            unlocked.perceelOppervlakteM2 ?? sel?.oppervlakte ?? null,
          woonOppervlakteM2:
            unlocked.woonOppervlakteM2 ?? sel?.woonOppervlakteM2 ?? null,
          centroidLngLat: sel?.centroidLngLat ?? [4.8937, 52.3733],
          centroidMercator:
            sel?.centroidMercator ?? lngLatToWebMercator(4.8937, 52.3733),
          unlockedKoopsomCents: unlocked.koopsomCents,
          unlockedTransactiedatum: unlocked.transactiedatum,
          unlockedRechtensituatieDatum: unlocked.transactiedatum,
          actualiteitRechtensituatie: unlocked.transactiedatum,
          isFollowed: false,
          hasUnreadMutation: false,
          followedAt: null,
        };
      } else {
        map[code] = {
          ...map[code],
          perceelOppervlakteM2:
            map[code].perceelOppervlakteM2 ??
            unlocked.perceelOppervlakteM2 ??
            sel?.oppervlakte ??
            null,
          woonOppervlakteM2:
            map[code].woonOppervlakteM2 ??
            unlocked.woonOppervlakteM2 ??
            sel?.woonOppervlakteM2 ??
            null,
          unlockedKoopsomCents:
            map[code].unlockedKoopsomCents ?? unlocked.koopsomCents,
          unlockedTransactiedatum:
            map[code].unlockedTransactiedatum ?? unlocked.transactiedatum,
          hasUnreadMutation: false,
        };
      }
    }
    return map;
  }, [portfolioData?.parcels, ephemeralUnlocks, selectedMap]);

  const followedIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const p of portfolioData?.parcels ?? []) {
      if (p.isFollowed) set.add(p.kadastraleAanduiding);
    }
    return set;
  }, [portfolioData?.parcels]);

  const followedIdArray = React.useMemo(
    () => Array.from(followedIds),
    [followedIds]
  );

  const unlockedPriceMap = React.useMemo(() => {
    const out: Record<string, number> = {};
    for (const [code, item] of Object.entries(portfolioByCode)) {
      if (item.unlockedKoopsomCents != null) {
        out[code] = item.unlockedKoopsomCents / 100;
      }
    }
    return out;
  }, [portfolioByCode]);

  const mutationParcels = React.useMemo(() => {
    const out: Record<string, PortfolioParcelItem> = {};
    for (const p of portfolioData?.parcels ?? []) {
      if (p.hasUnreadMutation) {
        out[p.kadastraleAanduiding] = p;
      }
    }
    return out;
  }, [portfolioData?.parcels]);

  const selectedParcels = React.useMemo(
    () => Array.from(selectedMap.values()),
    [selectedMap]
  );

  const selectedIds = React.useMemo(
    () => Array.from(selectedMap.keys()),
    [selectedMap]
  );

  const overviewPoints = React.useMemo(() => {
    const byCode = new Map<
      string,
      {
        kadastraleAanduiding: string;
        bagAdres?: string | null;
        centroidLngLat: [number, number];
        unlockedKoopsomCents?: number | null;
        unlockedTransactiedatum?: string | null;
        perceelOppervlakteM2?: number | null;
        woonOppervlakteM2?: number | null;
        hasUnreadMutation?: boolean;
        isFollowed?: boolean;
        isSelected?: boolean;
      }
    >();

    for (const item of Object.values(portfolioByCode)) {
      byCode.set(item.kadastraleAanduiding, {
        kadastraleAanduiding: item.kadastraleAanduiding,
        bagAdres: item.bagAdres,
        centroidLngLat: item.centroidLngLat,
        unlockedKoopsomCents: item.unlockedKoopsomCents,
        unlockedTransactiedatum: item.unlockedTransactiedatum,
        perceelOppervlakteM2: item.perceelOppervlakteM2,
        woonOppervlakteM2: item.woonOppervlakteM2,
        hasUnreadMutation: item.hasUnreadMutation,
        isFollowed: item.isFollowed,
        isSelected: selectedMap.has(item.kadastraleAanduiding),
      });
    }

    for (const sel of selectedParcels) {
      if (!byCode.has(sel.kadastraleAanduiding)) {
        byCode.set(sel.kadastraleAanduiding, {
          kadastraleAanduiding: sel.kadastraleAanduiding,
          bagAdres: sel.bagAdres ?? null,
          centroidLngLat: sel.centroidLngLat,
          unlockedKoopsomCents: null,
          unlockedTransactiedatum: null,
          perceelOppervlakteM2: sel.oppervlakte ?? null,
          woonOppervlakteM2: sel.woonOppervlakteM2 ?? null,
          hasUnreadMutation: false,
          isFollowed: followedIds.has(sel.kadastraleAanduiding),
          isSelected: true,
        });
      }
    }

    return Array.from(byCode.values());
  }, [portfolioByCode, selectedParcels, selectedMap, followedIds]);

  const handleSelectArea = React.useCallback((area: AreaDetails) => {
    setActiveArea(area);
    setActiveLookup(null);
    setActionFeedback(null);
    mapRef.current?.fitBounds(area.bbox);
  }, []);

  const handleNavigateToArea = React.useCallback(
    async (level: AreaLevel, code: string) => {
      setIsNavigatingArea(true);
      try {
        const nextArea = await fetchAreaLookup(level, code);
        if (nextArea) {
          setActiveArea(nextArea);
          mapRef.current?.fitBounds(nextArea.bbox);
        }
      } finally {
        setIsNavigatingArea(false);
      }
    },
    []
  );

  const handleToggleFollowArea = React.useCallback(
    (area: AreaDetails) => {
      setActionFeedback(null);
      if (followedAreaCodes.has(area.areaCode)) {
        unfollowAreaMutation.mutate(area.areaCode, {
          onSuccess: () => {
            setActionFeedback({
              type: "success",
              message: `${area.name} niet meer gevolgd.`,
            });
          },
          onError: (err) =>
            setActionFeedback({ type: "error", message: err.message }),
        });
      } else {
        followAreaMutation.mutate(area, {
          onSuccess: () => {
            setActionFeedback({
              type: "success",
              message: `${area.name} opgeslagen in Mijn Omgeving.`,
            });
          },
          onError: (err) =>
            setActionFeedback({ type: "error", message: err.message }),
        });
      }
    },
    [followedAreaCodes, followAreaMutation, unfollowAreaMutation]
  );

  const handleFocusAreaParcel = React.useCallback(
    (parcel: PrioritizedAreaParcel) => {
      mapRef.current?.flyTo(parcel.centroidLngLat, 18.2);
    },
    []
  );

  const handleUnlockAreaParcel = React.useCallback(
    (parcel: PrioritizedAreaParcel) => {
      setActionFeedback(null);
      setUnlockingCode(parcel.kadastraleAanduiding);
      const mercator = lngLatToWebMercator(
        parcel.centroidLngLat[0],
        parcel.centroidLngLat[1]
      );
      bulkUnlockMutation.mutate(
        [
          {
            kadastraleAanduiding: parcel.kadastraleAanduiding,
            bagAdres: parcel.bagAdres,
            postcode: parcel.postcode,
            huisnummer: parcel.huisnummer,
            perceelOppervlakteM2: parcel.perceelOppervlakteM2,
            woonOppervlakteM2: parcel.woonOppervlakteM2,
            centroidMercator: mercator,
            centroidLngLat: parcel.centroidLngLat,
          },
        ],
        {
          onSuccess: (res) => {
            setEphemeralUnlocks((prev) => {
              const next = { ...prev };
              for (const item of res.results) {
                if (item.koopsomCents != null) {
                  next[item.kadastraleAanduiding] = {
                    koopsomCents: item.koopsomCents,
                    transactiedatum: item.transactiedatum,
                    perceelOppervlakteM2:
                      item.perceelOppervlakteM2 ?? parcel.perceelOppervlakteM2,
                    woonOppervlakteM2:
                      item.woonOppervlakteM2 ?? parcel.woonOppervlakteM2,
                  };
                }
              }
              return next;
            });
            setActionFeedback({
              type: "success",
              message: `Koopsom voor ${parcel.bagAdres} opgehaald (${res.creditsChargedTotal} cr · saldo ${res.newCreditsBalance} cr).`,
            });
          },
          onError: (err) => {
            setActionFeedback({ type: "error", message: err.message });
          },
          onSettled: () => {
            setUnlockingCode(null);
          },
        }
      );
    },
    [bulkUnlockMutation]
  );

  const handleSelectAreaParcelsGroup = React.useCallback(
    (parcels: PrioritizedAreaParcel[]) => {
      if (parcels.length === 0) return;
      setSelectedMap((prev) => {
        const next = new Map(prev);
        for (const p of parcels) {
          const parts = p.kadastraleAanduiding.split("-");
          const mercator = lngLatToWebMercator(
            p.centroidLngLat[0],
            p.centroidLngLat[1]
          );
          next.set(p.kadastraleAanduiding, {
            kadastraleAanduiding: p.kadastraleAanduiding,
            akrGemeenteCode: parts[0],
            sectie: parts[1],
            perceelnummer: parts[2] ? Number.parseInt(parts[2], 10) : undefined,
            kadastraleGemeente: activeArea?.gemeenteName ?? undefined,
            oppervlakte: p.perceelOppervlakteM2 ?? undefined,
            woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
            bagAdres: p.bagAdres,
            postcode: p.postcode ?? undefined,
            huisnummer: p.huisnummer ?? undefined,
            centroidLngLat: p.centroidLngLat,
            centroidMercator: mercator,
            selectedAt: Date.now(),
          });
        }
        return next;
      });
      setActiveArea(null);
    },
    [activeArea?.gemeenteName]
  );

  const handleSelectLocation = React.useCallback(
    ({ lngLat, lookup }: { lngLat: [number, number]; lookup: PdokLookupDoc }) => {
      setActiveArea(null);
      setActiveLookup(lookup);
      mapRef.current?.flyTo(lngLat, 17.8);

      const linkedCodes =
        lookup.gekoppeld_perceel && lookup.gekoppeld_perceel.length > 0
          ? lookup.gekoppeld_perceel
          : lookup.kadastrale_aanduiding
            ? [lookup.kadastrale_aanduiding]
            : [];

      if (linkedCodes.length > 0) {
        const mercator = lngLatToWebMercator(lngLat[0], lngLat[1]);
        setSelectedMap((prev) => {
          const next = new Map(prev);
          for (const rawCode of linkedCodes) {
            const code = rawCode.trim();
            if (!code) continue;
            const existing = next.get(code);
            const parts = code.split("-");
            next.set(code, {
              ...(existing ?? {
                kadastraleAanduiding: code,
                akrGemeenteCode: parts[0],
                sectie: parts[1],
                perceelnummer: parts[2]
                  ? Number.parseInt(parts[2], 10)
                  : undefined,
                kadastraleGemeente: lookup.gemeentenaam,
                centroidLngLat: lngLat,
                centroidMercator: mercator,
                selectedAt: Date.now(),
              }),
              oppervlakte:
                existing?.oppervlakte ??
                lookup.perceelOppervlakteM2 ??
                undefined,
              woonOppervlakteM2:
                existing?.woonOppervlakteM2 ??
                lookup.woonOppervlakteM2 ??
                null,
              adresseerbaarobjectId:
                existing?.adresseerbaarobjectId ??
                lookup.adresseerbaarobject_id,
              bagAdres: lookup.weergavenaam,
              postcode: lookup.postcode,
              huisnummer:
                lookup.huis_nlt ??
                (lookup.huisnummer ? String(lookup.huisnummer) : undefined),
            });
          }
          return next;
        });
      }
    },
    []
  );

  const handleToggleParcel = React.useCallback((parcel: SelectedParcel) => {
    setActiveArea(null);
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(parcel.kadastraleAanduiding)) {
        next.delete(parcel.kadastraleAanduiding);
      } else {
        next.set(parcel.kadastraleAanduiding, parcel);
      }
      return next;
    });
  }, []);

  const handleSelectParcelsBatch = React.useCallback(
    (parcels: SelectedParcel[]) => {
      setActiveArea(null);
      setSelectedMap((prev) => {
        const next = new Map(prev);
        for (const parcel of parcels) {
          const existing = next.get(parcel.kadastraleAanduiding);
          next.set(parcel.kadastraleAanduiding, {
            ...parcel,
            bagAdres: existing?.bagAdres ?? parcel.bagAdres,
            woonOppervlakteM2:
              existing?.woonOppervlakteM2 ?? parcel.woonOppervlakteM2,
          });
        }
        return next;
      });
    },
    []
  );

  const handleRemoveParcel = React.useCallback((code: string) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      next.delete(code);
      return next;
    });
  }, []);

  const handleClearAll = React.useCallback(() => {
    setSelectedMap(new Map());
    setActionFeedback(null);
  }, []);

  const handleFlyToParcel = React.useCallback((parcel: SelectedParcel) => {
    mapRef.current?.flyTo(parcel.centroidLngLat, 18.2);
  }, []);

  const handleToggleFollowAll = React.useCallback(() => {
    if (selectedParcels.length === 0) return;
    setActionFeedback(null);
    const allFollowed = selectedParcels.every((p) =>
      followedIds.has(p.kadastraleAanduiding)
    );

    if (allFollowed) {
      unfollowMutation.mutate(
        selectedParcels.map((p) => p.kadastraleAanduiding),
        {
          onSuccess: (res) => {
            setActionFeedback({
              type: "success",
              message: `${res.removedCount} perceel/percelen niet meer gevolgd.`,
            });
          },
          onError: (err) => {
            setActionFeedback({ type: "error", message: err.message });
          },
        }
      );
    } else {
      followMutation.mutate(
        selectedParcels.map((p) => ({
          kadastraleAanduiding: p.kadastraleAanduiding,
          bagAdres: p.bagAdres ?? null,
          postcode: p.postcode ?? null,
          huisnummer: p.huisnummer ?? null,
          perceelOppervlakteM2: p.oppervlakte ?? null,
          woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
          centroidMercator: p.centroidMercator,
          centroidLngLat: p.centroidLngLat,
        })),
        {
          onSuccess: () => {
            setActionFeedback({
              type: "success",
              message: `${selectedParcels.length} perceel/percelen opgeslagen in Mijn Omgeving.`,
            });
          },
          onError: (err) => {
            setActionFeedback({ type: "error", message: err.message });
          },
        }
      );
    }
  }, [selectedParcels, followedIds, followMutation, unfollowMutation]);

  const handleToggleFollowSingle = React.useCallback(
    (parcel: SelectedParcel) => {
      setActionFeedback(null);
      if (followedIds.has(parcel.kadastraleAanduiding)) {
        unfollowMutation.mutate([parcel.kadastraleAanduiding], {
          onError: (err) =>
            setActionFeedback({ type: "error", message: err.message }),
        });
      } else {
        followMutation.mutate(
          [
            {
              kadastraleAanduiding: parcel.kadastraleAanduiding,
              bagAdres: parcel.bagAdres ?? null,
              postcode: parcel.postcode ?? null,
              huisnummer: parcel.huisnummer ?? null,
              perceelOppervlakteM2: parcel.oppervlakte ?? null,
              woonOppervlakteM2: parcel.woonOppervlakteM2 ?? null,
              centroidMercator: parcel.centroidMercator,
              centroidLngLat: parcel.centroidLngLat,
            },
          ],
          {
            onError: (err) =>
              setActionFeedback({ type: "error", message: err.message }),
          }
        );
      }
    },
    [followedIds, followMutation, unfollowMutation]
  );

  const handleBulkUnlockSelected = React.useCallback(() => {
    if (selectedParcels.length === 0) return;
    setActionFeedback(null);

    bulkUnlockMutation.mutate(
      selectedParcels.map((p) => ({
        kadastraleAanduiding: p.kadastraleAanduiding,
        bagAdres: p.bagAdres ?? null,
        postcode: p.postcode ?? null,
        huisnummer: p.huisnummer ?? null,
        perceelOppervlakteM2: p.oppervlakte ?? null,
        woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
        centroidMercator: p.centroidMercator,
        centroidLngLat: p.centroidLngLat,
      })),
      {
        onSuccess: (res) => {
          setEphemeralUnlocks((prev) => {
            const next = { ...prev };
            for (const item of res.results) {
              if (item.koopsomCents != null) {
                next[item.kadastraleAanduiding] = {
                  koopsomCents: item.koopsomCents,
                  transactiedatum: item.transactiedatum,
                  perceelOppervlakteM2: item.perceelOppervlakteM2,
                  woonOppervlakteM2: item.woonOppervlakteM2,
                };
              }
            }
            return next;
          });
          setActionFeedback({
            type: "success",
            message: `${res.newlyUnlockedCount} koopsom(men) ontgrendeld (${res.creditsChargedTotal} cr · saldo ${res.newCreditsBalance} cr).`,
          });
        },
        onError: (err) => {
          setActionFeedback({ type: "error", message: err.message });
        },
      }
    );
  }, [selectedParcels, bulkUnlockMutation]);

  const handleOneClickUnlockMutation = React.useCallback(
    (parcel: PortfolioParcelItem) => {
      setActionFeedback(null);
      bulkUnlockMutation.mutate(
        [
          {
            kadastraleAanduiding: parcel.kadastraleAanduiding,
            bagAdres: parcel.bagAdres,
            postcode: parcel.postcode,
            huisnummer: parcel.huisnummer,
            perceelOppervlakteM2: parcel.perceelOppervlakteM2,
            woonOppervlakteM2: parcel.woonOppervlakteM2,
            centroidMercator: parcel.centroidMercator,
            centroidLngLat: parcel.centroidLngLat,
          },
        ],
        {
          onSuccess: (res) => {
            setActionFeedback({
              type: "success",
              message: `Koopsom voor ${parcel.kadastraleAanduiding} opgehaald (1 cr · saldo ${res.newCreditsBalance} cr).`,
            });
          },
          onError: (err) => {
            setActionFeedback({ type: "error", message: err.message });
          },
        }
      );
    },
    [bulkUnlockMutation]
  );

  const hasParcelPanel =
    !activeArea && (selectedParcels.length > 0 || Boolean(activeLookup));

  return (
    <div className="flex h-[calc(100dvh-3.5rem-4rem-env(safe-area-inset-bottom))] w-full flex-col overflow-hidden md:h-[calc(100dvh-3.5rem)]">
      {/* Volledig ademende interactieve kaartcontainer */}
      <div className="relative flex-1 overflow-hidden">
        <CadastralMap
          ref={mapRef}
          basemapMode={basemapMode}
          interactionMode={interactionMode}
          selectedIds={selectedIds}
          followedIds={followedIdArray}
          unlockedPriceMap={unlockedPriceMap}
          mutationParcels={mutationParcels}
          portfolioLookup={portfolioByCode}
          overviewPoints={overviewPoints}
          areaOverlays={areaOverlays}
          colorMetric={colorMetric}
          onColorMetricChange={setColorMetric}
          showLegend={
            Object.keys(unlockedPriceMap).length > 0 || overviewPoints.length > 0
          }
          onToggleParcel={handleToggleParcel}
          onSelectParcelsBatch={handleSelectParcelsBatch}
          onOneClickUnlockMutation={handleOneClickUnlockMutation}
        />

        {/* Zwevende feedback-toast wanneer SelectionPanel niet open is */}
        {!hasParcelPanel && actionFeedback && (
          <div className="pointer-events-none absolute top-16 left-1/2 z-30 w-[min(92%,420px)] -translate-x-1/2 md:top-4 md:w-auto">
            <FeedbackBanner
              type={actionFeedback.type}
              message={actionFeedback.message}
              variant="toast"
              onDismiss={() => setActionFeedback(null)}
              className="pointer-events-auto"
            />
          </div>
        )}

        {/* Bovenste bedieningslaag: mobiel gestapeld (full-width zoekbalk + compacte pill), desktop links/rechts */}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col gap-2 md:flex-row md:items-start md:justify-between md:gap-3">
          {/* Links / Boven: Hiërarchische zoekbalk */}
          <div className="pointer-events-auto relative z-30 w-full md:max-w-[400px]">
            <AddressSearch
              onSelectLocation={handleSelectLocation}
              onSelectArea={handleSelectArea}
            />
          </div>

          {/* Rechts: Geünificeerde 2-actie control pill + ResponsiveSheet (Bottom Sheet op mobiel, kaart op desktop) */}
          <div className="flex flex-col items-end gap-2.5">
            <div
              role="group"
              aria-label="Kaartbediening"
              className="pointer-events-auto flex items-center rounded-xl border border-slate-200/80 bg-white/95 p-1 shadow-[0_4px_20px_rgba(15,23,42,0.08)] backdrop-blur-md"
            >
              <button
                type="button"
                id="tool-mode-box"
                onClick={() =>
                  setInteractionMode((m) => (m === "box" ? "click" : "box"))
                }
                aria-pressed={interactionMode === "box"}
                title="Sleep een kader om meerdere percelen tegelijk te selecteren"
                className={cn(
                  "flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-all cursor-pointer sm:px-3 md:min-h-[30px]",
                  interactionMode === "box"
                    ? "bg-slate-900 text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-950"
                )}
              >
                <BoxSelect className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Blokselectie</span>
              </button>

              <div className="mx-1 h-4 w-px bg-slate-200/80" />

              <button
                type="button"
                id="basemap-luchtfoto"
                onClick={() =>
                  setBasemapMode((m) => (m === "luchtfoto" ? "brt" : "luchtfoto"))
                }
                aria-pressed={basemapMode === "luchtfoto"}
                title="Wissel tussen kaart en luchtfoto"
                className={cn(
                  "flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-all cursor-pointer sm:px-3 md:min-h-[30px]",
                  basemapMode === "luchtfoto"
                    ? "bg-slate-900 text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-950"
                )}
              >
                <Satellite className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Luchtfoto</span>
              </button>
            </div>

            {activeArea ? (
              <AreaPanel
                area={activeArea}
                isFollowed={followedAreaCodes.has(activeArea.areaCode)}
                isFollowPending={
                  followAreaMutation.isPending || unfollowAreaMutation.isPending
                }
                isNavigating={isNavigatingArea}
                portfolioParcels={portfolioData?.parcels ?? []}
                ephemeralUnlocks={ephemeralUnlocks}
                unlockingCode={unlockingCode}
                isBulkUnlockPending={bulkUnlockMutation.isPending}
                onToggleFollow={handleToggleFollowArea}
                onNavigateToArea={handleNavigateToArea}
                onFocusParcel={handleFocusAreaParcel}
                onUnlockParcel={handleUnlockAreaParcel}
                onSelectParcelsGroup={handleSelectAreaParcelsGroup}
                onClose={() => setActiveArea(null)}
              />
            ) : (
              <SelectionPanel
                selectedParcels={selectedParcels}
                followedIds={followedIds}
                portfolioByCode={portfolioByCode}
                activeLookup={activeLookup}
                creditsBalance={account?.creditsBalance}
                isFollowPending={
                  followMutation.isPending || unfollowMutation.isPending
                }
                isUnlockPending={bulkUnlockMutation.isPending}
                actionFeedback={actionFeedback}
                onRemoveParcel={handleRemoveParcel}
                onClearAll={handleClearAll}
                onFlyToParcel={handleFlyToParcel}
                onToggleFollowAll={handleToggleFollowAll}
                onToggleFollowSingle={handleToggleFollowSingle}
                onBulkUnlockSelected={handleBulkUnlockSelected}
                onDismissLookup={() => setActiveLookup(null)}
                onDismissFeedback={() => setActionFeedback(null)}
              />
            )}
          </div>
        </div>
      </div>

      {/* Centrale juridische onafhankelijkheids-disclaimer */}
      <LegalFooter variant="bar" />
    </div>
  );
}
