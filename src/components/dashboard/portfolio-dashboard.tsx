"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Building2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Crosshair,
  Download,
  Grid2x2,
  Hash,
  Landmark,
  Layers,
  List,
  Loader2,
  Lock,
  Map as MapIcon,
  Plus,
  Satellite,
  Trash2,
} from "lucide-react";
import {
  CadastralMap,
  type CadastralMapHandle,
} from "@/components/map/cadastral-map";
import { DashboardSubnav } from "@/components/dashboard/dashboard-subnav";
import { AreaParcelsList } from "@/components/areas/area-parcels-list";
import type { MapAreaOverlayItem } from "@/lib/pdok/map-config";
import type { SelectedParcel } from "@/lib/pdok/types";
import type { PortfolioParcelItem } from "@/lib/data/types";
import {
  AREA_LEVEL_META,
  type AreaLevel,
  type FollowedAreaItem,
} from "@/lib/areas/types";
import type { PrioritizedAreaParcel } from "@/lib/areas/parcel-sorting";
import {
  useFollowAreaMutation,
  useFollowedAreasQuery,
  useUnfollowAreaMutation,
} from "@/hooks/use-areas";
import {
  useAccountQuery,
  useBulkUnlockMutation,
  useFollowParcelsMutation,
  usePortfolioEnrichmentQueue,
  usePortfolioQuery,
  useUnfollowParcelsMutation,
} from "@/hooks/use-portfolio";
import { useTimelinePlayback } from "@/hooks/use-timeline-playback";
import {
  Badge,
  Button,
  EmptyState,
  EnergyLabelBadge,
  FeedbackBanner,
  FilterPills,
  IconButton,
  LegalFooter,
  ParcelDetailCard,
  PeriodTimeline,
  SearchInput,
  SegmentedControl,
  StatusDot,
  TimelinePlaybackHud,
} from "@/components/ui";
import {
  cn,
  computeEuroPerM2,
  formatAreaM2,
  formatDutchDate,
  formatEuro,
  formatEuroFromCents,
  formatEuroPerM2,
  lngLatToWebMercator,
} from "@/lib/utils";
import {
  useDashboardUiState,
  useMapPreferences,
  usePeriodFilter,
  type DashboardFilterTab,
} from "@/lib/map-preferences";
import {
  getEffectiveTransactionDate,
  isDateInPeriod,
  isPeriodFilterActive,
  isPointInViewportBounds,
  normalizeWozHistory,
  resolveWozForPeriod,
  type TimelinePlaybackEvent,
} from "@/lib/period-filter";

type FilterTab = DashboardFilterTab;
type MobileView = "list" | "map";

interface DashboardFeedbackState {
  type: "success" | "error";
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

function AreaLevelIcon({ level }: { level: AreaLevel }) {
  const cls = "h-3.5 w-3.5 shrink-0 text-blue-600";
  switch (level) {
    case "gemeente":
      return <Building2 className={cls} strokeWidth={1.75} />;
    case "wijk":
      return <MapIcon className={cls} strokeWidth={1.75} />;
    case "buurt":
      return <Layers className={cls} strokeWidth={1.75} />;
    case "postcode4":
      return <Grid2x2 className={cls} strokeWidth={1.75} />;
    case "postcode6":
      return <Hash className={cls} strokeWidth={1.75} />;
    case "straat":
      return <MapIcon className={cls} strokeWidth={1.75} />;
  }
}

export function PortfolioDashboard() {
  const mapRef = React.useRef<CadastralMapHandle>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const parcelRowRefs = React.useRef<Record<string, HTMLLIElement | null>>({});

  const [mobileView, setMobileView] = React.useState<MobileView>("list");
  const { basemapMode, colorMetric, setBasemapMode, setColorMetric } =
    useMapPreferences();
  const { periodFilter, setPeriodFilter } = usePeriodFilter();
  const { filterTab, activeAreaCode, setFilterTab, setActiveAreaCode } =
    useDashboardUiState();
  const [searchQuery, setSearchQuery] = React.useState("");
  const [focusedCode, setFocusedCode] = React.useState<string | null>(null);
  const [unlockingCode, setUnlockingCode] = React.useState<string | null>(null);
  const [viewportBounds, setViewportBounds] = React.useState<
    [number, number, number, number] | null
  >(null);
  const [feedback, setFeedback] = React.useState<DashboardFeedbackState | null>(
    null
  );

  const feedbackTimerRef = React.useRef<number | null>(null);
  const showFeedback = React.useCallback(
    (next: DashboardFeedbackState | null, autoDismissMs = 6000) => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
      setFeedback(next);
      if (next && next.type === "success" && autoDismissMs > 0) {
        feedbackTimerRef.current = window.setTimeout(() => {
          setFeedback(null);
        }, autoDismissMs);
      }
    },
    []
  );

  React.useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  // Desktop power-user sneltoetsen op /dashboard
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isCmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      const isSlash =
        e.key === "/" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isEditableTarget(e.target);

      if (isCmdK || isSlash) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      const key = e.key.toLowerCase();
      if (key === "l") {
        e.preventDefault();
        setBasemapMode((m) => (m === "luchtfoto" ? "brt" : "luchtfoto"));
      } else if (key === "1") {
        e.preventDefault();
        setColorMetric("koopsom");
      } else if (key === "2") {
        e.preventDefault();
        setColorMetric("per_m2_woon");
      } else if (key === "3") {
        e.preventDefault();
        setColorMetric("per_m2_perceel");
      } else if (key === "4") {
        e.preventDefault();
        setColorMetric("woz");
      } else if (e.key === "Escape" && activeAreaCode) {
        setActiveAreaCode(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setBasemapMode, setColorMetric, activeAreaCode, setActiveAreaCode]);

  const { data: account } = useAccountQuery();
  const { data: portfolioData, isLoading: isPortfolioLoading } =
    usePortfolioQuery();
  const { data: followedAreasData } = useFollowedAreasQuery();

  const followMutation = useFollowParcelsMutation();
  const unfollowMutation = useUnfollowParcelsMutation();
  const followAreaMutation = useFollowAreaMutation();
  const unfollowAreaMutation = useUnfollowAreaMutation();
  const bulkUnlockMutation = useBulkUnlockMutation();

  const allParcels = React.useMemo(
    () => portfolioData?.parcels ?? [],
    [portfolioData?.parcels]
  );

  const enrichmentProgress = usePortfolioEnrichmentQueue(allParcels);

  const followedAreas = React.useMemo(
    () => followedAreasData?.areas ?? [],
    [followedAreasData?.areas]
  );

  const activeArea = React.useMemo(
    () => followedAreas.find((a) => a.areaCode === activeAreaCode) ?? null,
    [followedAreas, activeAreaCode]
  );

  const areaOverlays = React.useMemo<MapAreaOverlayItem[]>(
    () =>
      followedAreas.map((a) => ({
        areaCode: a.areaCode,
        name: a.name,
        level: a.level,
        geometry: a.geometry,
        isFollowed: true,
        isActive: activeAreaCode === a.areaCode,
      })),
    [followedAreas, activeAreaCode]
  );

  const periodActive = isPeriodFilterActive(periodFilter);
  const isWozMetric = colorMetric === "woz";

  // Laat WOZ-waarden direct meebewegen met de actieve tijdsfilter (standaard: laatst bekende WOZ)
  const periodAdjustedParcels = React.useMemo(() => {
    if (!periodActive) return allParcels;
    return allParcels.map((p) => {
      const resolved = resolveWozForPeriod(p, periodFilter);
      return {
        ...p,
        wozWaardeEuro: resolved.waardeEuro,
        wozPeildatum: resolved.peildatum,
      };
    });
  }, [allParcels, periodActive, periodFilter]);

  const wozParcelsInViewport = React.useMemo(() => {
    if (!viewportBounds) return allParcels;
    return allParcels.filter((p) =>
      isPointInViewportBounds(p.centroidLngLat, viewportBounds)
    );
  }, [allParcels, viewportBounds]);

  const allTransactionDates = React.useMemo(() => {
    if (isWozMetric) {
      const dates: Array<string | null> = [];
      for (const p of wozParcelsInViewport) {
        for (const pt of normalizeWozHistory(p)) {
          dates.push(pt.peildatum);
        }
      }
      return dates;
    }
    return allParcels.map((p) => getEffectiveTransactionDate(p));
  }, [isWozMetric, wozParcelsInViewport, allParcels]);

  const playbackEvents = React.useMemo<TimelinePlaybackEvent[]>(() => {
    const out: TimelinePlaybackEvent[] = [];
    for (const p of allParcels) {
      const effDate = getEffectiveTransactionDate(p);
      if (!effDate) continue;
      out.push({
        code: p.kadastraleAanduiding,
        label: p.bagAdres ?? p.kadastraleAanduiding,
        date: effDate,
        centroidLngLat: p.centroidLngLat,
        koopsomCents: p.unlockedKoopsomCents,
        isMutation: p.hasUnreadMutation,
        isUnlocked: p.unlockedKoopsomCents != null,
      });
    }
    return out;
  }, [allParcels]);

  const playback = useTimelinePlayback({
    mode: isWozMetric ? "woz" : "transactions",
    events: playbackEvents,
    wozParcelsInViewport,
    onPeriodChange: setPeriodFilter,
  });

  const wozScaleReferenceValues = React.useMemo(() => {
    if (!isWozMetric || (!periodActive && playback.status === "idle")) {
      return undefined;
    }
    const vals: number[] = [];
    for (const p of wozParcelsInViewport) {
      for (const pt of normalizeWozHistory(p)) {
        if (pt.waardeEuro > 0) vals.push(pt.waardeEuro);
      }
    }
    return vals.length >= 2 ? vals : undefined;
  }, [isWozMetric, periodActive, playback.status, wozParcelsInViewport]);

  const handleFocusPlaybackEvent = React.useCallback(
    (ev: TimelinePlaybackEvent) => {
      setFocusedCode(ev.code);
      mapRef.current?.spotlightParcel({
        code: ev.code,
        centroidLngLat: ev.centroidLngLat,
        label: ev.label,
        koopsomCents: ev.koopsomCents ?? null,
        zoom: 17.8,
      });
    },
    []
  );

  const handleStartPlayback = React.useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileView("map");
    }
  }, []);

  const periodMatchedPortfolioCount = React.useMemo(() => {
    if (isWozMetric) {
      const inViewCodes = new Set(
        wozParcelsInViewport.map((p) => p.kadastraleAanduiding)
      );
      return periodAdjustedParcels.filter(
        (p) =>
          inViewCodes.has(p.kadastraleAanduiding) &&
          p.wozWaardeEuro != null &&
          p.wozWaardeEuro > 0
      ).length;
    }
    if (!periodActive) return allParcels.length;
    return allParcels.filter((p) =>
      isDateInPeriod(getEffectiveTransactionDate(p), periodFilter)
    ).length;
  }, [
    isWozMetric,
    wozParcelsInViewport,
    periodAdjustedParcels,
    allParcels,
    periodActive,
    periodFilter,
  ]);

  const mapParcels = React.useMemo(() => {
    if (!periodActive || isWozMetric) return periodAdjustedParcels;
    return periodAdjustedParcels.filter((p) =>
      isDateInPeriod(getEffectiveTransactionDate(p), periodFilter)
    );
  }, [periodAdjustedParcels, periodActive, isWozMetric, periodFilter]);

  const followedIds = React.useMemo(
    () => mapParcels.map((p) => p.kadastraleAanduiding),
    [mapParcels]
  );

  const unlockedPriceMap = React.useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of mapParcels) {
      if (p.unlockedKoopsomCents != null) {
        out[p.kadastraleAanduiding] = p.unlockedKoopsomCents / 100;
      }
    }
    return out;
  }, [mapParcels]);

  const mutationParcels = React.useMemo(() => {
    const out: Record<string, PortfolioParcelItem> = {};
    for (const p of mapParcels) {
      if (p.hasUnreadMutation) {
        out[p.kadastraleAanduiding] = p;
      }
    }
    return out;
  }, [mapParcels]);

  const portfolioLookup = React.useMemo(() => {
    const out: Record<string, PortfolioParcelItem> = {};
    for (const p of mapParcels) {
      out[p.kadastraleAanduiding] = p;
    }
    return out;
  }, [mapParcels]);

  const overviewPoints = React.useMemo(
    () =>
      mapParcels.map((p) => ({
        kadastraleAanduiding: p.kadastraleAanduiding,
        bagAdres: p.bagAdres,
        centroidLngLat: p.centroidLngLat,
        unlockedKoopsomCents: p.unlockedKoopsomCents,
        unlockedTransactiedatum: p.unlockedTransactiedatum,
        latestTransactiedatum: p.latestTransactiedatum,
        wozWaardeEuro: p.wozWaardeEuro,
        wozPeildatum: p.wozPeildatum,
        perceelOppervlakteM2: p.perceelOppervlakteM2,
        woonOppervlakteM2: p.woonOppervlakteM2,
        hasUnreadMutation: p.hasUnreadMutation,
        isFollowed: p.isFollowed,
        isSelected: focusedCode === p.kadastraleAanduiding,
      })),
    [mapParcels, focusedCode]
  );

  const filteredAreas = React.useMemo(() => {
    if (filterTab !== "all" && filterTab !== "areas") return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return followedAreas;
    return followedAreas.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.subtitle.toLowerCase().includes(q) ||
        a.areaCode.toLowerCase().includes(q)
    );
  }, [followedAreas, filterTab, searchQuery]);

  const filteredParcels = React.useMemo(() => {
    if (filterTab === "areas") return [];
    const q = searchQuery.trim().toLowerCase();
    return periodAdjustedParcels.filter((p) => {
      if (
        periodActive &&
        !isWozMetric &&
        !isDateInPeriod(getEffectiveTransactionDate(p), periodFilter)
      ) {
        return false;
      }
      if (filterTab === "mutations" && !p.hasUnreadMutation) return false;
      if (filterTab === "unlocked" && p.unlockedKoopsomCents == null) return false;
      if (filterTab === "locked" && p.unlockedKoopsomCents != null) return false;
      if (!q) return true;
      return (
        p.kadastraleAanduiding.toLowerCase().includes(q) ||
        (p.bagAdres ?? "").toLowerCase().includes(q) ||
        (p.postcode ?? "").toLowerCase().includes(q)
      );
    });
  }, [
    periodAdjustedParcels,
    filterTab,
    searchQuery,
    periodActive,
    isWozMetric,
    periodFilter,
  ]);

  const listFilterKey = `${filterTab}|${searchQuery.trim().toLowerCase()}|${periodFilter.preset}|${periodFilter.from ?? ""}|${periodFilter.to ?? ""}`;
  const [visibleState, setVisibleState] = React.useState<{
    key: string;
    limit: number;
  }>({ key: "", limit: 50 });

  const effectiveParcelLimit = React.useMemo(() => {
    const base = visibleState.key === listFilterKey ? visibleState.limit : 50;
    if (!focusedCode) return base;
    const idx = filteredParcels.findIndex(
      (p) => p.kadastraleAanduiding === focusedCode
    );
    return idx >= base ? idx + 10 : base;
  }, [visibleState, listFilterKey, focusedCode, filteredParcels]);

  const visibleParcels = React.useMemo(
    () =>
      filteredParcels.length <= effectiveParcelLimit
        ? filteredParcels
        : filteredParcels.slice(0, effectiveParcelLimit),
    [filteredParcels, effectiveParcelLimit]
  );

  const hiddenParcelsCount = Math.max(
    0,
    filteredParcels.length - visibleParcels.length
  );

  const stats = React.useMemo(() => {
    let unlocked = 0;
    let mutations = 0;
    for (const p of allParcels) {
      if (p.unlockedKoopsomCents != null) unlocked++;
      if (p.hasUnreadMutation) mutations++;
    }
    return {
      total: allParcels.length,
      areas: followedAreas.length,
      unlocked,
      mutations,
      locked: allParcels.length - unlocked,
    };
  }, [allParcels, followedAreas.length]);

  const unlockableFiltered = React.useMemo(
    () =>
      filteredParcels.filter(
        (p) => p.unlockedKoopsomCents == null || p.hasUnreadMutation
      ),
    [filteredParcels]
  );

  const handleUnlockItems = React.useCallback(
    (items: PortfolioParcelItem[]) => {
      if (items.length === 0) return;
      showFeedback(null);
      if (items.length === 1) {
        setUnlockingCode(items[0].kadastraleAanduiding);
      }
      bulkUnlockMutation.mutate(
        items.map((p) => ({
          kadastraleAanduiding: p.kadastraleAanduiding,
          bagAdres: p.bagAdres,
          postcode: p.postcode,
          huisnummer: p.huisnummer,
          perceelOppervlakteM2: p.perceelOppervlakteM2,
          woonOppervlakteM2: p.woonOppervlakteM2,
          centroidMercator: p.centroidMercator,
          centroidLngLat: p.centroidLngLat,
        })),
        {
          onSuccess: (res) => {
            showFeedback({
              type: "success",
              message: `${res.newlyUnlockedCount} koopsom(men) ontgrendeld (${res.creditsChargedTotal} cr · saldo ${res.newCreditsBalance} cr).`,
            });
          },
          onError: (err) => {
            showFeedback({ type: "error", message: err.message });
          },
          onSettled: () => {
            setUnlockingCode(null);
          },
        }
      );
    },
    [bulkUnlockMutation, showFeedback]
  );

  const handleUnlockPrioritizedParcel = React.useCallback(
    (parcel: PrioritizedAreaParcel) => {
      showFeedback(null);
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
            showFeedback({
              type: "success",
              message: `Koopsom voor ${parcel.bagAdres} ontgrendeld (${res.creditsChargedTotal} cr · saldo ${res.newCreditsBalance} cr).`,
            });
          },
          onError: (err) => {
            showFeedback({ type: "error", message: err.message });
          },
          onSettled: () => {
            setUnlockingCode(null);
          },
        }
      );
    },
    [bulkUnlockMutation, showFeedback]
  );

  const handleUnfollow = React.useCallback(
    (code: string) => {
      const removed = allParcels.find((p) => p.kadastraleAanduiding === code);
      showFeedback(null);
      unfollowMutation.mutate([code], {
        onSuccess: () => {
          if (removed) {
            showFeedback({
              type: "success",
              message: `${removed.bagAdres ?? code} niet meer gevolgd.`,
              actionLabel: "Ongedaan maken",
              onAction: () => {
                showFeedback(null);
                followMutation.mutate([
                  {
                    kadastraleAanduiding: removed.kadastraleAanduiding,
                    bagAdres: removed.bagAdres,
                    postcode: removed.postcode,
                    huisnummer: removed.huisnummer,
                    perceelOppervlakteM2: removed.perceelOppervlakteM2,
                    woonOppervlakteM2: removed.woonOppervlakteM2,
                    bouwjaar: removed.bouwjaar,
                    gebruiksdoel: removed.gebruiksdoel,
                    woningtype: removed.woningtype,
                    energielabel: removed.energielabel,
                    energielabelGeldigTot: removed.energielabelGeldigTot,
                    omschrijving: removed.omschrijving,
                    wozWaardeEuro: removed.wozWaardeEuro,
                    wozPeildatum: removed.wozPeildatum,
                    latestTransactiedatum: removed.latestTransactiedatum,
                    centroidMercator: removed.centroidMercator,
                    centroidLngLat: removed.centroidLngLat,
                  },
                ]);
              },
            });
          }
        },
        onError: (err) => showFeedback({ type: "error", message: err.message }),
      });
    },
    [allParcels, unfollowMutation, followMutation, showFeedback]
  );

  const handleUnfollowArea = React.useCallback(
    (areaCode: string) => {
      const removedArea = followedAreas.find((a) => a.areaCode === areaCode);
      showFeedback(null);
      if (activeAreaCode === areaCode) setActiveAreaCode(null);
      unfollowAreaMutation.mutate(areaCode, {
        onSuccess: () => {
          if (removedArea) {
            showFeedback({
              type: "success",
              message: `${removedArea.name} niet meer gevolgd.`,
              actionLabel: "Ongedaan maken",
              onAction: () => {
                showFeedback(null);
                followAreaMutation.mutate({
                  areaCode: removedArea.areaCode,
                  level: removedArea.level,
                  name: removedArea.name,
                  subtitle: removedArea.subtitle,
                  parentCode: removedArea.parentCode,
                  parentName: removedArea.parentName,
                  gemeenteCode: removedArea.gemeenteCode,
                  gemeenteName: removedArea.gemeenteName,
                  breadcrumbs: [],
                  centroidLngLat: removedArea.centroidLngLat,
                  bbox: removedArea.bbox,
                  geometry: removedArea.geometry,
                  stats: removedArea.stats,
                });
              },
            });
          }
        },
        onError: (err) => showFeedback({ type: "error", message: err.message }),
      });
    },
    [
      followedAreas,
      activeAreaCode,
      setActiveAreaCode,
      unfollowAreaMutation,
      followAreaMutation,
      showFeedback,
    ]
  );

  const handleExportCsv = React.useCallback(() => {
    showFeedback(null);
    if (account && !account.canExportCsv) {
      showFeedback({
        type: "error",
        message: "CSV-export is exclusief beschikbaar met een Pro-abonnement.",
      });
      return;
    }
    const anchor = document.createElement("a");
    anchor.href = "/api/parcels/export";
    anchor.download = `koopsomradar-portefeuille-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }, [account, showFeedback]);

  const handleFocusParcel = React.useCallback((parcel: PortfolioParcelItem) => {
    setFocusedCode(parcel.kadastraleAanduiding);
    // Scroll de uitgeklapte kaart (incl. Street View & volledige beschrijving) vloeiend volledig in beeld
    window.setTimeout(() => {
      parcelRowRefs.current[parcel.kadastraleAanduiding]?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }, 60);
    // Op desktop staan lijst en kaart naast elkaar: vlieg direct naar het perceel en speel de spotlight-animatie af.
    // Op mobiel blijft het uitgebreide detailpaneel (incl. Street View) direct zichtbaar in de lijst, met een knop "Toon op kaart".
    if (typeof window === "undefined" || window.innerWidth >= 1024) {
      window.setTimeout(() => {
        mapRef.current?.spotlightParcel({
          code: parcel.kadastraleAanduiding,
          centroidLngLat: parcel.centroidLngLat,
          label: parcel.bagAdres ?? parcel.kadastraleAanduiding,
          koopsomCents: parcel.unlockedKoopsomCents,
          zoom: 18.2,
        });
      }, 40);
    }
  }, []);

  const handleShowParcelOnMap = React.useCallback((parcel: PortfolioParcelItem) => {
    setFocusedCode(parcel.kadastraleAanduiding);
    setMobileView("map");
    window.setTimeout(() => {
      mapRef.current?.spotlightParcel({
        code: parcel.kadastraleAanduiding,
        centroidLngLat: parcel.centroidLngLat,
        label: parcel.bagAdres ?? parcel.kadastraleAanduiding,
        koopsomCents: parcel.unlockedKoopsomCents,
        zoom: 18.2,
      });
    }, 60);
  }, []);

  const handleFocusAreaParcel = React.useCallback(
    (parcel: PrioritizedAreaParcel) => {
      setFocusedCode(parcel.kadastraleAanduiding);
      mapRef.current?.spotlightParcel({
        code: parcel.kadastraleAanduiding,
        centroidLngLat: parcel.centroidLngLat,
        label: parcel.bagAdres ?? parcel.kadastraleAanduiding,
        koopsomCents: parcel.unlockedKoopsomCents,
        zoom: 18.2,
      });
    },
    []
  );

  const focusPortfolioParcelFromMap = React.useCallback(
    (code: string) => {
      const normalized = code.trim().toUpperCase();
      const hit = allParcels.find(
        (p) => p.kadastraleAanduiding.trim().toUpperCase() === normalized
      );
      if (!hit) return;

      setFocusedCode(hit.kadastraleAanduiding);
      setActiveAreaCode(null);
      if (filterTab === "areas") {
        setFilterTab("all");
      }

      mapRef.current?.spotlightParcel({
        code: hit.kadastraleAanduiding,
        centroidLngLat: hit.centroidLngLat,
        label: hit.bagAdres ?? hit.kadastraleAanduiding,
        koopsomCents: hit.unlockedKoopsomCents,
        fly: true,
        zoom: 18.2,
      });

      window.setTimeout(() => {
        parcelRowRefs.current[hit.kadastraleAanduiding]?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        });
      }, 90);
    },
    [allParcels, filterTab, setActiveAreaCode, setFilterTab]
  );

  const handleMapClickParcel = React.useCallback(
    (parcel: SelectedParcel) => {
      focusPortfolioParcelFromMap(parcel.kadastraleAanduiding);
    },
    [focusPortfolioParcelFromMap]
  );

  const handleOpenArea = React.useCallback((area: FollowedAreaItem) => {
    setFocusedCode(null);
    setActiveAreaCode(area.areaCode);
    mapRef.current?.fitBounds(area.bbox, {
      top: 64,
      bottom: 84,
      left: 32,
      right: 32,
    });
  }, [setActiveAreaCode]);

  const isEmpty = filteredAreas.length === 0 && filteredParcels.length === 0;

  return (
    <div className="flex h-[calc(100dvh-3.5rem-4rem-env(safe-area-inset-bottom))] w-full flex-col overflow-hidden bg-white md:h-[calc(100dvh-3.5rem)]">
      <DashboardSubnav />

      {/* Mobiele & Tablet Lijst | Kaart switcher (< lg) */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 bg-white px-4 py-2 lg:hidden">
        <SegmentedControl<MobileView>
          ariaLabel="Portefeuille weergave"
          value={mobileView}
          onChange={setMobileView}
          className="w-full max-w-[240px]"
          options={[
            {
              id: "list",
              label: "Lijst",
              count: stats.total + stats.areas,
              icon: <List className="h-3.5 w-3.5" strokeWidth={1.75} />,
            },
            {
              id: "map",
              label: "Kaart",
              icon: <MapIcon className="h-3.5 w-3.5" strokeWidth={1.75} />,
            },
          ]}
        />

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleExportCsv}
            aria-label="Exporteer naar CSV"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span className="hidden sm:inline">CSV</span>
          </button>
          <Link
            href="/"
            className="inline-flex h-9 items-center gap-1 rounded-xl bg-slate-900 px-3 text-xs font-medium text-white transition-colors hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
            Kaart
          </Link>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* LINKERKOLOM: Portefeuillelijst OF 4-traps Gebieds-percelenweergave */}
        <section
          aria-label="Gevolgde gebieden en percelen portefeuille"
          className={cn(
            "min-h-0 w-full flex-col bg-white lg:flex lg:h-full lg:w-[396px] lg:shrink-0 lg:border-r lg:border-slate-200/80",
            mobileView === "list" ? "flex flex-1" : "hidden"
          )}
        >
          {activeArea ? (
            <>
              {/* Gebied detail-header met terugknop */}
              <div className="shrink-0 border-b border-slate-100 px-4 pt-3.5 pb-3">
                <button
                  type="button"
                  onClick={() => setActiveAreaCode(null)}
                  className="mb-2 inline-flex items-center gap-1 text-xs font-medium text-slate-500 transition-colors hover:text-slate-950 cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
                  Terug naar portefeuille
                </button>

                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <AreaLevelIcon level={activeArea.level} />
                      <h2 className="truncate text-[15px] font-semibold tracking-tight text-slate-950">
                        {activeArea.name}
                      </h2>
                      <Badge>
                        {AREA_LEVEL_META[activeArea.level].shortLabel}
                      </Badge>
                    </div>
                    <p className="mt-0.5 pl-5.5 text-xs text-slate-400">
                      {activeArea.subtitle}
                    </p>
                  </div>

                  <IconButton
                    tone="danger"
                    onClick={() => handleUnfollowArea(activeArea.areaCode)}
                    title="Gebied niet meer volgen"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </IconButton>
                </div>

                <div className="mt-2.5">
                  <PeriodTimeline
                    value={periodFilter}
                    onChange={setPeriodFilter}
                    transactionDates={allTransactionDates}
                    playback={playback}
                    onStartPlayback={handleStartPlayback}
                    align="left"
                    compact
                  />
                </div>
              </div>

              {feedback && (
                <FeedbackBanner
                  type={feedback.type}
                  message={feedback.message}
                  actionLabel={feedback.actionLabel}
                  onAction={feedback.onAction}
                  variant="inline"
                  onDismiss={() => showFeedback(null)}
                />
              )}

              {/* Exacte 4-traps geprioriteerde perceellijst binnen dit gevolgde gebied */}
              <AreaParcelsList
                area={activeArea}
                portfolioParcels={periodAdjustedParcels}
                periodFilter={periodFilter}
                unlockingCode={unlockingCode}
                isBulkUnlockPending={bulkUnlockMutation.isPending}
                onFocusParcel={handleFocusAreaParcel}
                onUnlockSingle={handleUnlockPrioritizedParcel}
              />
            </>
          ) : (
            <>
              {/* Header + Zoekveld + Filter tabs */}
              <div className="border-b border-slate-100 px-4 pt-3.5 pb-3 lg:pt-4">
                <div className="hidden items-center justify-between gap-2 lg:flex">
                  <div className="flex items-baseline gap-2">
                    <h1 className="text-[15px] font-semibold tracking-tight text-slate-900">
                      Portefeuille
                    </h1>
                    <span className="font-mono text-xs text-slate-400 tabular-nums">
                      {stats.total}/{account?.maxFollowedLimit ?? 500}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      id="btn-export-csv"
                      onClick={handleExportCsv}
                      title="Exporteer naar CSV"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                      CSV
                    </button>
                    <Link
                      href="/"
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-900 px-2.5 text-xs font-medium text-white transition-colors hover:bg-slate-800"
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                      Kaart
                    </Link>
                  </div>
                </div>

                {/* Centrale SearchInput */}
                <SearchInput
                  value={searchQuery}
                  onChange={setSearchQuery}
                  inputRef={searchInputRef}
                  shortcutHint="/"
                  placeholder="Zoek stad, wijk, postcode of adres..."
                  className="lg:mt-3"
                />

                {/* Centrale FilterPills */}
                <FilterPills<FilterTab>
                  ariaLabel="Filter portefeuille"
                  value={filterTab}
                  onChange={setFilterTab}
                  className="mt-3"
                  options={[
                    { id: "all", label: "Alle", count: stats.total + stats.areas },
                    { id: "areas", label: "Gebieden", count: stats.areas },
                    {
                      id: "mutations",
                      label: "Mutaties",
                      count: stats.mutations,
                      accent: "amber",
                    },
                    {
                      id: "unlocked",
                      label: "Ontgrendeld",
                      count: stats.unlocked,
                    },
                    { id: "locked", label: "Gevolgd", count: stats.locked },
                  ]}
                />

                {/* Centrale Periode-tijdsbalk */}
                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <PeriodTimeline
                    value={periodFilter}
                    onChange={setPeriodFilter}
                    transactionDates={allTransactionDates}
                    matchedCount={periodMatchedPortfolioCount}
                    totalCount={allParcels.length}
                    playback={playback}
                    onStartPlayback={handleStartPlayback}
                    align="left"
                    compact
                  />
                </div>

                {unlockableFiltered.length > 0 && (
                  <div className="mt-2.5 flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                    <span className="text-[11px] text-slate-500">
                      {unlockableFiltered.length}{" "}
                      {unlockableFiltered.length === 1 ? "perceel" : "percelen"}{" "}
                      nog te ontgrendelen
                    </span>
                    <button
                      type="button"
                      disabled={bulkUnlockMutation.isPending}
                      onClick={() => handleUnlockItems(unlockableFiltered)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 transition-colors hover:text-emerald-800 disabled:opacity-50 cursor-pointer"
                    >
                      {bulkUnlockMutation.isPending ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Lock className="h-3 w-3" strokeWidth={1.75} />
                      )}
                      Alles ({unlockableFiltered.length} cr)
                    </button>
                  </div>
                )}
              </div>

              {/* Feedback banner */}
              {feedback && (
                <FeedbackBanner
                  type={feedback.type}
                  message={feedback.message}
                  actionLabel={feedback.actionLabel}
                  onAction={feedback.onAction}
                  variant="inline"
                  onDismiss={() => showFeedback(null)}
                />
              )}

              {/* Live WOZ & kenmerken batch-voortgangsbalk */}
              {enrichmentProgress.isEnriching &&
                enrichmentProgress.totalCount > 0 && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="border-b border-blue-100 bg-blue-50/55 px-4 py-2.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-blue-950">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                        <Landmark
                          className="h-3 w-3 text-blue-600"
                          strokeWidth={1.75}
                        />
                        {enrichmentProgress.rateLimited
                          ? "Even pauzeren (API-limiet)…"
                          : "WOZ & kenmerken bijwerken"}
                      </span>
                      <span className="font-mono text-[10.5px] font-semibold text-blue-700 tabular-nums">
                        {enrichmentProgress.completedCount}/
                        {enrichmentProgress.totalCount}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-blue-100">
                      <div
                        className="h-full rounded-full bg-blue-600 transition-all duration-500 ease-out"
                        style={{
                          width: `${Math.max(
                            6,
                            Math.min(
                              100,
                              Math.round(
                                (enrichmentProgress.completedCount /
                                  Math.max(1, enrichmentProgress.totalCount)) *
                                  100
                              )
                            )
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

              {/* Scrollbare Portefeuillelijst (Gebieden + Percelen) */}
              <div className="flex-1 overflow-y-auto">
                {isPortfolioLoading ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Laden...
                  </div>
                ) : isEmpty ? (
                  <EmptyState
                    title={
                      filterTab === "areas"
                        ? "Nog geen gevolgde gebieden"
                        : "Geen percelen gevonden"
                    }
                    description={
                      filterTab === "areas"
                        ? "Zoek op de kaart een stad, wijk, buurt, PC4 of PC6 en klik op Volg gebied."
                        : "Selecteer percelen of gebieden op de kaart om ze hier te volgen."
                    }
                    action={
                      <Link href="/">
                        <Button variant="primary" size="sm">
                          Open kaart
                        </Button>
                      </Link>
                    }
                  />
                ) : (
                  <div>
                    {/* Gevolgde Gebieden — klik opent direct de 4-traps percelenlijst */}
                    {filteredAreas.length > 0 && (
                      <div className="border-b border-slate-100">
                        {filterTab === "all" && (
                          <div className="bg-slate-50/60 px-4 py-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Gevolgde gebieden ({filteredAreas.length})
                          </div>
                        )}
                        <ul className="divide-y divide-slate-100">
                          {filteredAreas.map((area) => {
                            const levelMeta = AREA_LEVEL_META[area.level];
                            return (
                              <li
                                key={area.areaCode}
                                className="group flex items-center justify-between gap-2 px-4 py-3.5 transition-colors hover:bg-slate-50/70"
                              >
                                <button
                                  type="button"
                                  onClick={() => handleOpenArea(area)}
                                  className="min-w-0 flex-1 text-left cursor-pointer"
                                >
                                  <div className="flex items-center gap-2">
                                    <AreaLevelIcon level={area.level} />
                                    <span className="truncate text-[13px] font-medium text-slate-900">
                                      {area.name}
                                    </span>
                                    <Badge>{levelMeta.shortLabel}</Badge>
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 pl-5.5 text-[11px] text-slate-400">
                                    <span className="truncate">
                                      {area.subtitle}
                                    </span>
                                    {area.stats.woningvoorraad != null && (
                                      <span className="font-mono tabular-nums">
                                        ·{" "}
                                        {area.stats.woningvoorraad.toLocaleString(
                                          "nl-NL"
                                        )}{" "}
                                        {area.level === "postcode6"
                                          ? "adr."
                                          : "won."}
                                      </span>
                                    )}
                                  </div>
                                </button>

                                <div className="flex shrink-0 items-center gap-0.5">
                                  <IconButton
                                    tone="danger"
                                    onClick={() =>
                                      handleUnfollowArea(area.areaCode)
                                    }
                                    title="Gebied niet meer volgen"
                                    className="md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
                                  >
                                    <Trash2
                                      className="h-3.5 w-3.5"
                                      strokeWidth={1.75}
                                    />
                                  </IconButton>
                                  <ChevronRight className="h-4 w-4 text-slate-300" />
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    {/* Gevolgde Percelen */}
                    {filteredParcels.length > 0 && (
                      <div>
                        {filterTab === "all" && filteredAreas.length > 0 && (
                          <div className="bg-slate-50/60 px-4 py-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Percelen ({filteredParcels.length})
                          </div>
                        )}
                        <ul className="divide-y divide-slate-100">
                          {visibleParcels.map((parcel) => {
                            const isFocused =
                              focusedCode === parcel.kadastraleAanduiding;
                            const needsUnlock =
                              parcel.unlockedKoopsomCents == null ||
                              parcel.hasUnreadMutation;
                            const dotTone = parcel.hasUnreadMutation
                              ? "mutation"
                              : parcel.unlockedKoopsomCents != null
                                ? "unlocked"
                                : "followed";
                            const latestTxDate =
                              getEffectiveTransactionDate(parcel);

                            return (
                              <li
                                key={parcel.kadastraleAanduiding}
                                ref={(el) => {
                                  parcelRowRefs.current[parcel.kadastraleAanduiding] = el;
                                }}
                                className={cn(
                                  "group relative px-4 py-3.5 transition-colors",
                                  isFocused
                                    ? "bg-violet-50/75 shadow-[inset_3px_0_0_#7c3aed]"
                                    : parcel.hasUnreadMutation
                                      ? "bg-amber-50/35 hover:bg-amber-50/60"
                                      : "hover:bg-slate-50/70"
                                )}
                              >
                                <div className="flex items-start justify-between gap-2.5">
                                  <button
                                    type="button"
                                    onClick={() => handleFocusParcel(parcel)}
                                    className="min-w-0 flex-1 text-left cursor-pointer"
                                  >
                                    <div className="flex items-center gap-2">
                                      <StatusDot
                                        tone={dotTone}
                                        pulse={parcel.hasUnreadMutation}
                                      />
                                      <span className="truncate text-[13px] font-medium text-slate-900">
                                        {parcel.bagAdres ??
                                          parcel.kadastraleAanduiding}
                                      </span>
                                      <EnergyLabelBadge
                                        label={parcel.energielabel}
                                        validUntil={parcel.energielabelGeldigTot}
                                      />
                                    </div>

                                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4 text-[11px] text-slate-400">
                                      <span className="font-mono text-slate-500">
                                        {parcel.kadastraleAanduiding}
                                      </span>
                                      {parcel.woningtype ? (
                                        <span>· {parcel.woningtype}</span>
                                      ) : null}
                                      {parcel.bouwjaar ? (
                                        <span className="font-mono tabular-nums">
                                          · {parcel.bouwjaar}
                                        </span>
                                      ) : null}
                                      {!isFocused && parcel.wozWaardeEuro ? (
                                        <span className="font-mono font-medium text-blue-700/90 tabular-nums">
                                          · WOZ {formatEuro(parcel.wozWaardeEuro)}
                                        </span>
                                      ) : null}
                                      {!isFocused && parcel.perceelOppervlakteM2 ? (
                                        <span className="font-mono tabular-nums">
                                          · Perceel{" "}
                                          {formatAreaM2(parcel.perceelOppervlakteM2)}
                                        </span>
                                      ) : null}
                                      {!isFocused && parcel.woonOppervlakteM2 ? (
                                        <span className="font-mono tabular-nums">
                                          · Binnen{" "}
                                          {formatAreaM2(parcel.woonOppervlakteM2)}
                                        </span>
                                      ) : null}
                                      {parcel.hasUnreadMutation &&
                                        parcel.unlockedKoopsomCents != null && (
                                          <span className="font-mono text-emerald-700 tabular-nums">
                                            · Eerder{" "}
                                            {formatEuroFromCents(
                                              parcel.unlockedKoopsomCents
                                            )}
                                          </span>
                                        )}
                                      {parcel.hasUnreadMutation ? (
                                        <span className="font-medium text-amber-700 tabular-nums">
                                          · Nieuwe transactie{" "}
                                          {formatDutchDate(
                                            latestTxDate ??
                                              parcel.actualiteitRechtensituatie
                                          )}
                                        </span>
                                      ) : !isFocused &&
                                        parcel.unlockedKoopsomCents == null &&
                                        latestTxDate ? (
                                        <span className="font-medium text-slate-600 tabular-nums">
                                          · Transactie{" "}
                                          {formatDutchDate(latestTxDate)}
                                        </span>
                                      ) : null}
                                    </div>

                                    {!isFocused && parcel.omschrijving && (
                                      <p className="mt-1 pl-4 text-[11px] leading-relaxed text-slate-500 line-clamp-2">
                                        {parcel.omschrijving}
                                      </p>
                                    )}
                                  </button>

                                  <div className="flex shrink-0 items-center gap-1">
                                    {parcel.unlockedKoopsomCents != null &&
                                    !parcel.hasUnreadMutation ? (
                                      <div className="text-right">
                                        <div className="font-mono text-[13px] font-semibold text-emerald-700 tabular-nums">
                                          {formatEuroFromCents(
                                            parcel.unlockedKoopsomCents
                                          )}
                                        </div>
                                        {(() => {
                                          if (
                                            colorMetric === "woz" &&
                                            parcel.wozWaardeEuro != null &&
                                            parcel.wozWaardeEuro > 0
                                          ) {
                                            return (
                                              <div className="font-mono text-[10px] font-medium text-blue-700/90 tabular-nums">
                                                WOZ {formatEuro(parcel.wozWaardeEuro)}
                                              </div>
                                            );
                                          }
                                          const activeArea =
                                            colorMetric === "per_m2_perceel"
                                              ? parcel.perceelOppervlakteM2
                                              : parcel.woonOppervlakteM2 ??
                                                parcel.perceelOppervlakteM2;
                                          const perM2 = computeEuroPerM2(
                                            parcel.unlockedKoopsomCents,
                                            activeArea
                                          );
                                          if (perM2 == null) return null;
                                          const isPerc =
                                            colorMetric === "per_m2_perceel" ||
                                            (!parcel.woonOppervlakteM2 &&
                                              parcel.perceelOppervlakteM2);
                                          return (
                                            <div className="font-mono text-[10px] font-medium text-slate-500 tabular-nums">
                                              {formatEuroPerM2(perM2)}{" "}
                                              {isPerc ? "perc." : "bin."}
                                            </div>
                                          );
                                        })()}
                                        {parcel.unlockedTransactiedatum && (
                                          <div className="text-[10px] text-slate-400 tabular-nums">
                                            {formatDutchDate(
                                              parcel.unlockedTransactiedatum
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    ) : needsUnlock ? (
                                      <button
                                        type="button"
                                        disabled={bulkUnlockMutation.isPending}
                                        onClick={() => handleUnlockItems([parcel])}
                                        className={cn(
                                          "inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer md:h-7",
                                          parcel.hasUnreadMutation
                                            ? "bg-amber-600 text-white hover:bg-amber-700"
                                            : "border border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800"
                                        )}
                                      >
                                        <Lock
                                          className="h-3 w-3"
                                          strokeWidth={1.75}
                                        />
                                        1 cr
                                      </button>
                                    ) : null}

                                    <IconButton
                                      onClick={() =>
                                        isFocused
                                          ? setFocusedCode(null)
                                          : handleFocusParcel(parcel)
                                      }
                                      title={
                                        isFocused
                                          ? "Details inklappen"
                                          : "Details & vooraanzicht tonen"
                                      }
                                      aria-label={
                                        isFocused
                                          ? "Details inklappen"
                                          : "Details uitklappen"
                                      }
                                    >
                                      {isFocused ? (
                                        <ChevronUp
                                          className="h-3.5 w-3.5 text-violet-600"
                                          strokeWidth={2}
                                        />
                                      ) : (
                                        <ChevronDown
                                          className="h-3.5 w-3.5"
                                          strokeWidth={1.75}
                                        />
                                      )}
                                    </IconButton>

                                    <IconButton
                                      tone="danger"
                                      onClick={() =>
                                        handleUnfollow(parcel.kadastraleAanduiding)
                                      }
                                      title="Stoppen met volgen"
                                      className="md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
                                    >
                                      <Trash2
                                        className="h-3.5 w-3.5"
                                        strokeWidth={1.75}
                                      />
                                    </IconButton>
                                  </div>
                                </div>

                                {/* Uitgeklapte volledige perceeldetails + Google Maps Vooraanzicht iframe */}
                                {isFocused && (
                                  <div className="mt-3 space-y-2">
                                    <ParcelDetailCard
                                      kadastraleAanduiding={
                                        parcel.kadastraleAanduiding
                                      }
                                      bagAdres={parcel.bagAdres}
                                      centroidLngLat={parcel.centroidLngLat}
                                      perceelOppervlakteM2={
                                        parcel.perceelOppervlakteM2
                                      }
                                      woonOppervlakteM2={
                                        parcel.woonOppervlakteM2
                                      }
                                      bouwjaar={parcel.bouwjaar}
                                      gebruiksdoel={parcel.gebruiksdoel}
                                      woningtype={parcel.woningtype}
                                      energielabel={parcel.energielabel}
                                      energielabelGeldigTot={
                                        parcel.energielabelGeldigTot
                                      }
                                      omschrijving={parcel.omschrijving}
                                      wozWaardeEuro={parcel.wozWaardeEuro}
                                      wozPeildatum={parcel.wozPeildatum}
                                      wozHistory={parcel.wozHistory}
                                      wozFetchedAt={parcel.wozFetchedAt}
                                      unlockedKoopsomCents={
                                        parcel.unlockedKoopsomCents
                                      }
                                      unlockedTransactiedatum={
                                        parcel.unlockedTransactiedatum
                                      }
                                      latestTransactiedatum={latestTxDate}
                                      isFollowedOrUnlocked
                                      hasUnreadMutation={
                                        parcel.hasUnreadMutation
                                      }
                                      streetViewHeightClass="h-[176px]"
                                    />

                                    <div className="flex items-center justify-between gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleShowParcelOnMap(parcel)
                                        }
                                        className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-violet-700 transition-colors hover:bg-violet-50 cursor-pointer"
                                      >
                                        <Crosshair
                                          className="h-3.5 w-3.5"
                                          strokeWidth={1.85}
                                        />
                                        <span className="lg:hidden">
                                          Toon op kaart
                                        </span>
                                        <span className="hidden lg:inline">
                                          Licht op op kaart
                                        </span>
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => setFocusedCode(null)}
                                        className="text-[11px] font-medium text-slate-400 transition-colors hover:text-slate-700 cursor-pointer"
                                      >
                                        Inklappen
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ul>

                        {hiddenParcelsCount > 0 && (
                          <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-2.5 text-[11px]">
                            <span className="text-slate-500 tabular-nums">
                              {visibleParcels.length} van{" "}
                              {filteredParcels.length} zichtbaar
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setVisibleState({
                                    key: listFilterKey,
                                    limit: effectiveParcelLimit + 50,
                                  })
                                }
                                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 transition-colors hover:bg-slate-100 cursor-pointer"
                              >
                                Toon {Math.min(50, hiddenParcelsCount)} meer
                              </button>
                              {hiddenParcelsCount > 50 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVisibleState({
                                      key: listFilterKey,
                                      limit: filteredParcels.length,
                                    })
                                  }
                                  className="font-medium text-slate-500 transition-colors hover:text-slate-900 cursor-pointer"
                                >
                                  Alles
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        {/* RECHTERKOLOM: GPU Portefeuillekaart */}
        <section
          aria-label="Portefeuillekaart"
          className={cn(
            "relative min-h-0 flex-1 overflow-hidden",
            mobileView === "map" ? "block" : "hidden lg:block"
          )}
        >
          <CadastralMap
            ref={mapRef}
            basemapMode={basemapMode}
            interactionMode="click"
            selectedIds={focusedCode ? [focusedCode] : []}
            followedIds={followedIds}
            unlockedPriceMap={unlockedPriceMap}
            mutationParcels={mutationParcels}
            portfolioLookup={portfolioLookup}
            overviewPoints={overviewPoints}
            areaOverlays={areaOverlays}
            playbackPopPoints={playback.recentPoppedEvents}
            colorMetric={colorMetric}
            onColorMetricChange={setColorMetric}
            wozScaleReferenceValues={wozScaleReferenceValues}
            onViewportBoundsChange={setViewportBounds}
            showLegend={true}
            onToggleParcel={handleMapClickParcel}
            onClickOverviewParcel={focusPortfolioParcelFromMap}
            onOneClickUnlockMutation={(parcel) => handleUnlockItems([parcel])}
          />

          {/* Zwevende tijdlijn-afspeelbalk: desktop linksboven (vrij van legenda & Luchtfoto), mobiel boven legenda */}
          {playback.status !== "idle" && (
            <div className="pointer-events-none absolute right-14 bottom-[7.75rem] left-3 z-30 flex justify-center sm:inset-x-3 sm:bottom-[5.5rem] lg:inset-x-auto lg:top-3 lg:bottom-auto lg:left-3 lg:w-[420px] lg:justify-start">
              <TimelinePlaybackHud
                playback={playback}
                onFocusEvent={handleFocusPlaybackEvent}
              />
            </div>
          )}

          {/* Bovenbalk op de kaart */}
          <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setMobileView("list")}
              className="pointer-events-auto inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-700 shadow-[0_4px_20px_rgba(15,23,42,0.08)] backdrop-blur-md transition-colors hover:text-slate-950 lg:hidden cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
              Lijst
            </button>

            <div className="hidden lg:block" />

            <button
              type="button"
              id="dashboard-basemap-luchtfoto"
              onClick={() =>
                setBasemapMode((m) => (m === "luchtfoto" ? "brt" : "luchtfoto"))
              }
              aria-pressed={basemapMode === "luchtfoto"}
              title="Wissel tussen kaart en luchtfoto (sneltoets: L)"
              className={cn(
                "pointer-events-auto flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium shadow-[0_4px_20px_rgba(15,23,42,0.08)] backdrop-blur-md transition-all cursor-pointer",
                basemapMode === "luchtfoto"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200/80 bg-white/95 text-slate-700 hover:bg-white hover:text-slate-950"
              )}
            >
              <Satellite className="h-3.5 w-3.5" strokeWidth={1.75} />
              Luchtfoto
            </button>
          </div>
        </section>
      </div>

      {/* Centrale juridische onafhankelijkheids-disclaimer */}
      <LegalFooter variant="bar" />
    </div>
  );
}
