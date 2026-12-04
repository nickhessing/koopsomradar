"use client";

import * as React from "react";
import { BoxSelect, Landmark, Loader2, Satellite } from "lucide-react";
import { AddressSearch } from "./address-search";
import { AreaPanel } from "./area-panel";
import { CadastralMap, type CadastralMapHandle } from "./cadastral-map";
import { SelectionPanel } from "./selection-panel";
import {
  FeedbackBanner,
  LegalFooter,
  PeriodTimeline,
  TimelinePlaybackHud,
} from "@/components/ui";
import type {
  InteractionMode,
  MapAreaOverlayItem,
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
  usePortfolioEnrichmentQueue,
  usePortfolioQuery,
  useUnfollowParcelsMutation,
} from "@/hooks/use-portfolio";
import { useTimelinePlayback } from "@/hooks/use-timeline-playback";
import { cn, lngLatToWebMercator } from "@/lib/utils";
import {
  useMapPreferences,
  usePeriodFilter,
  useSelectedParcels,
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

interface ActionFeedbackState {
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

export function KaartExplorer() {
  const mapRef = React.useRef<CadastralMapHandle>(null);

  const { basemapMode, colorMetric, setBasemapMode, setColorMetric } =
    useMapPreferences();
  const { periodFilter, setPeriodFilter } = usePeriodFilter();
  const [interactionMode, setInteractionMode] =
    React.useState<InteractionMode>("click");
  const { selectedParcels, selectedMap, setSelectedMap } = useSelectedParcels();
  const [activeLookup, setActiveLookup] = React.useState<PdokLookupDoc | null>(
    null
  );
  const [activeArea, setActiveArea] = React.useState<AreaDetails | null>(null);
  const [isNavigatingArea, setIsNavigatingArea] = React.useState(false);
  const [unlockingCode, setUnlockingCode] = React.useState<string | null>(null);
  const [viewportBounds, setViewportBounds] = React.useState<
    [number, number, number, number] | null
  >(null);
  const [actionFeedback, setActionFeedback] =
    React.useState<ActionFeedbackState | null>(null);

  const feedbackTimerRef = React.useRef<number | null>(null);
  const showFeedback = React.useCallback(
    (next: ActionFeedbackState | null, autoDismissMs = 6000) => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
      setActionFeedback(next);
      if (next && next.type === "success" && autoDismissMs > 0) {
        feedbackTimerRef.current = window.setTimeout(() => {
          setActionFeedback(null);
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

  // Desktop power-user sneltoetsen: L = Luchtfoto, B = Blokselectie, 1/2/3 = Kleurschaal, Esc = Sluiten
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      const key = e.key.toLowerCase();
      if (key === "l") {
        e.preventDefault();
        setBasemapMode((m) => (m === "luchtfoto" ? "brt" : "luchtfoto"));
      } else if (key === "b") {
        e.preventDefault();
        setInteractionMode((m) => (m === "box" ? "click" : "box"));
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
      } else if (e.key === "Escape") {
        if (interactionMode === "box") {
          setInteractionMode("click");
        } else if (activeArea) {
          setActiveArea(null);
        } else if (activeLookup) {
          setActiveLookup(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setBasemapMode, setColorMetric, interactionMode, activeArea, activeLookup]);

  const { data: account } = useAccountQuery();
  const { data: portfolioData } = usePortfolioQuery();
  const { data: followedAreasData } = useFollowedAreasQuery();
  const followMutation = useFollowParcelsMutation();
  const unfollowMutation = useUnfollowParcelsMutation();
  const bulkUnlockMutation = useBulkUnlockMutation();
  const followAreaMutation = useFollowAreaMutation();
  const unfollowAreaMutation = useUnfollowAreaMutation();
  const enrichmentProgress = usePortfolioEnrichmentQueue(portfolioData?.parcels);

  // Lokale aanvulling voor direct op de kaart ontgrendelde (niet-gevolgde) percelen
  const [ephemeralUnlocks, setEphemeralUnlocks] = React.useState<
    Record<
      string,
      {
        koopsomCents: number;
        transactiedatum: string | null;
        perceelOppervlakteM2?: number | null;
        woonOppervlakteM2?: number | null;
        bouwjaar?: number | null;
        gebruiksdoel?: string | null;
        woningtype?: string | null;
        energielabel?: string | null;
        energielabelGeldigTot?: string | null;
        omschrijving?: string | null;
        wozWaardeEuro?: number | null;
        wozPeildatum?: string | null;
      }
    >
  >({});

  // Verrijk geselecteerde percelen rustig en sequentieel database-first via `/api/pdok/surface-areas`
  // (inclusief perceel-m², binnenruimte-m², bouwjaar, energielabel, omschrijving & 0-credit transactieping).
  // - Max. 1 lopend verzoek tegelijk in nette batches van 12 (geen zelf-annulering bij state-merge).
  // - Bij grote voorselecties (> 24) verrijken we eerst de eerste 24 zichtbare percelen als preview;
  //   zodra de gebruiker op "Volg alle" klikt haalt `usePortfolioEnrichmentQueue` alle WOZ-waarden rustig op.
  const requestedSurfaceCodesRef = React.useRef<Set<string>>(new Set());
  const surfaceQueueRef = React.useRef<SelectedParcel[]>([]);
  const surfaceWorkerRunningRef = React.useRef(false);
  const surfaceUnmountAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    surfaceUnmountAbortRef.current = controller;
    return () => {
      controller.abort();
      surfaceWorkerRunningRef.current = false;
      surfaceQueueRef.current = [];
    };
  }, []);

  React.useEffect(() => {
    const missing: SelectedParcel[] = [];
    for (const p of selectedMap.values()) {
      if (
        (p.oppervlakte == null ||
          p.woonOppervlakteM2 == null ||
          p.energielabel === undefined ||
          p.omschrijving === undefined) &&
        !requestedSurfaceCodesRef.current.has(p.kadastraleAanduiding)
      ) {
        missing.push(p);
      }
    }
    if (missing.length === 0) return;

    // Beperk voorselectie-preview tot max. 24 percelen per grote blokselectie om externe API's te sparen
    const toEnqueue = missing.slice(0, 24);
    for (const p of toEnqueue) {
      requestedSurfaceCodesRef.current.add(p.kadastraleAanduiding);
      surfaceQueueRef.current.push(p);
    }

    if (surfaceWorkerRunningRef.current) return;
    surfaceWorkerRunningRef.current = true;

    const drainQueue = async () => {
      const signal = surfaceUnmountAbortRef.current?.signal;
      while (surfaceQueueRef.current.length > 0 && !signal?.aborted) {
        const batch = surfaceQueueRef.current.splice(0, 12);
        try {
          const res = await fetch("/api/pdok/surface-areas", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal,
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
          });
          if (!res.ok) continue;
          const payload = (await res.json()) as {
            results?: Array<{
              kadastraleAanduiding: string;
              perceelOppervlakteM2: number | null;
              woonOppervlakteM2: number | null;
              bagAdres?: string | null;
              postcode?: string | null;
              huisnummer?: string | null;
              bagVerblijfsobjectId?: string | null;
              bouwjaar?: number | null;
              gebruiksdoel?: string | null;
              woningtype?: string | null;
              energielabel?: string | null;
              energielabelGeldigTot?: string | null;
              omschrijving?: string | null;
              wozWaardeEuro?: number | null;
              wozPeildatum?: string | null;
              latestTransactiedatum?: string | null;
            }>;
          } | null;

          if (!payload?.results?.length || signal?.aborted) continue;
          setSelectedMap((prev) => {
            let changed = false;
            const next = new Map(prev);
            for (const r of payload.results!) {
              const cur = next.get(r.kadastraleAanduiding);
              if (!cur) continue;
              const nextOpp =
                cur.oppervlakte ?? r.perceelOppervlakteM2 ?? undefined;
              const nextWoon =
                cur.woonOppervlakteM2 ?? r.woonOppervlakteM2 ?? null;
              const nextAdres = cur.bagAdres ?? r.bagAdres ?? undefined;
              const nextPc = cur.postcode ?? r.postcode ?? undefined;
              const nextNr = cur.huisnummer ?? r.huisnummer ?? undefined;
              const nextVbo =
                cur.adresseerbaarobjectId ?? r.bagVerblijfsobjectId ?? undefined;
              const nextBouwjaar = cur.bouwjaar ?? r.bouwjaar ?? null;
              const nextDoel = cur.gebruiksdoel ?? r.gebruiksdoel ?? null;
              const nextType = cur.woningtype ?? r.woningtype ?? null;
              const nextLabel = cur.energielabel ?? r.energielabel ?? null;
              const nextValid =
                cur.energielabelGeldigTot ?? r.energielabelGeldigTot ?? null;
              const nextDesc = cur.omschrijving ?? r.omschrijving ?? null;
              const nextWoz = cur.wozWaardeEuro ?? r.wozWaardeEuro ?? null;
              const nextWozPeil = cur.wozPeildatum ?? r.wozPeildatum ?? null;
              const nextTx =
                cur.latestTransactiedatum ?? r.latestTransactiedatum ?? null;
              if (
                nextOpp !== cur.oppervlakte ||
                nextWoon !== cur.woonOppervlakteM2 ||
                nextAdres !== cur.bagAdres ||
                nextLabel !== cur.energielabel ||
                nextDesc !== cur.omschrijving ||
                nextWoz !== cur.wozWaardeEuro ||
                nextBouwjaar !== cur.bouwjaar ||
                nextTx !== cur.latestTransactiedatum
              ) {
                changed = true;
                next.set(r.kadastraleAanduiding, {
                  ...cur,
                  oppervlakte: nextOpp,
                  woonOppervlakteM2: nextWoon,
                  bagAdres: nextAdres,
                  postcode: nextPc,
                  huisnummer: nextNr,
                  adresseerbaarobjectId: nextVbo,
                  bouwjaar: nextBouwjaar,
                  gebruiksdoel: nextDoel,
                  woningtype: nextType,
                  energielabel: nextLabel,
                  energielabelGeldigTot: nextValid,
                  omschrijving: nextDesc,
                  wozWaardeEuro: nextWoz,
                  wozPeildatum: nextWozPeil,
                  latestTransactiedatum: nextTx,
                });
              }
            }
            return changed ? next : prev;
          });
        } catch {
          // Negeer netwerk/abort-fouten geruisloos
        }

        if (surfaceQueueRef.current.length > 0 && !signal?.aborted) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
        }
      }
      surfaceWorkerRunningRef.current = false;
    };

    void drainQueue();
  }, [selectedMap, setSelectedMap]);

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
          bouwjaar: unlocked.bouwjaar ?? sel?.bouwjaar ?? null,
          gebruiksdoel: unlocked.gebruiksdoel ?? sel?.gebruiksdoel ?? null,
          woningtype: unlocked.woningtype ?? sel?.woningtype ?? null,
          energielabel: unlocked.energielabel ?? sel?.energielabel ?? null,
          energielabelGeldigTot:
            unlocked.energielabelGeldigTot ??
            sel?.energielabelGeldigTot ??
            null,
          omschrijving: unlocked.omschrijving ?? sel?.omschrijving ?? null,
          wozWaardeEuro: unlocked.wozWaardeEuro ?? sel?.wozWaardeEuro ?? null,
          wozPeildatum: unlocked.wozPeildatum ?? sel?.wozPeildatum ?? null,
          centroidLngLat: sel?.centroidLngLat ?? [4.8937, 52.3733],
          centroidMercator:
            sel?.centroidMercator ?? lngLatToWebMercator(4.8937, 52.3733),
          unlockedKoopsomCents: unlocked.koopsomCents,
          unlockedTransactiedatum: unlocked.transactiedatum,
          unlockedRechtensituatieDatum: unlocked.transactiedatum,
          latestTransactiedatum:
            unlocked.transactiedatum ?? sel?.latestTransactiedatum ?? null,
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
          bouwjaar:
            map[code].bouwjaar ?? unlocked.bouwjaar ?? sel?.bouwjaar ?? null,
          gebruiksdoel:
            map[code].gebruiksdoel ??
            unlocked.gebruiksdoel ??
            sel?.gebruiksdoel ??
            null,
          woningtype:
            map[code].woningtype ??
            unlocked.woningtype ??
            sel?.woningtype ??
            null,
          energielabel:
            map[code].energielabel ??
            unlocked.energielabel ??
            sel?.energielabel ??
            null,
          energielabelGeldigTot:
            map[code].energielabelGeldigTot ??
            unlocked.energielabelGeldigTot ??
            sel?.energielabelGeldigTot ??
            null,
          omschrijving:
            unlocked.omschrijving ??
            map[code].omschrijving ??
            sel?.omschrijving ??
            null,
          wozWaardeEuro:
            unlocked.wozWaardeEuro ??
            map[code].wozWaardeEuro ??
            sel?.wozWaardeEuro ??
            null,
          wozPeildatum:
            unlocked.wozPeildatum ??
            map[code].wozPeildatum ??
            sel?.wozPeildatum ??
            null,
          unlockedKoopsomCents:
            map[code].unlockedKoopsomCents ?? unlocked.koopsomCents,
          unlockedTransactiedatum:
            map[code].unlockedTransactiedatum ?? unlocked.transactiedatum,
          latestTransactiedatum:
            unlocked.transactiedatum ??
            map[code].latestTransactiedatum ??
            sel?.latestTransactiedatum ??
            null,
          hasUnreadMutation: false,
        };
      }
    }
    return map;
  }, [portfolioData?.parcels, ephemeralUnlocks, selectedMap]);

  const followedIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const p of portfolioData?.parcels ?? []) {
      if (p.isFollowed) {
        set.add(p.kadastraleAanduiding.trim().toUpperCase());
      }
    }
    return set;
  }, [portfolioData?.parcels]);

  const periodActive = isPeriodFilterActive(periodFilter);
  const isWozMetric = colorMetric === "woz";

  // Laat WOZ-waarden op kaart, hover-pill en detailkaarten direct meebewegen met de tijdsfilter
  // (standaard: laatst bekende WOZ-waarde wanneer tijdsfilter op "Alle perioden" staat)
  const periodAdjustedPortfolioByCode = React.useMemo(() => {
    if (!periodActive) return portfolioByCode;
    const out: Record<string, PortfolioParcelItem> = {};
    for (const [code, item] of Object.entries(portfolioByCode)) {
      const resolved = resolveWozForPeriod(item, periodFilter);
      out[code] = {
        ...item,
        wozWaardeEuro: resolved.waardeEuro,
        wozPeildatum: resolved.peildatum,
      };
    }
    return out;
  }, [portfolioByCode, periodActive, periodFilter]);

  // Percelen die op dit moment in beeld zijn (uitsluitend gevolgd of gekocht) voor WOZ-afspeelmodus
  const wozParcelsInViewport = React.useMemo(() => {
    const items = Object.values(portfolioByCode).filter(
      (p) => p.isFollowed || p.unlockedKoopsomCents != null
    );
    if (!viewportBounds) return items;
    return items.filter((p) =>
      isPointInViewportBounds(p.centroidLngLat, viewportBounds)
    );
  }, [portfolioByCode, viewportBounds]);

  const allTransactionDates = React.useMemo(() => {
    if (isWozMetric) {
      const dates: Array<string | null> = [];
      for (const item of wozParcelsInViewport) {
        for (const pt of normalizeWozHistory(item)) {
          dates.push(pt.peildatum);
        }
      }
      return dates;
    }
    const seen = new Set<string>();
    const dates: Array<string | null> = [];
    for (const item of Object.values(portfolioByCode)) {
      seen.add(item.kadastraleAanduiding);
      dates.push(getEffectiveTransactionDate(item));
    }
    for (const sel of selectedParcels) {
      if (seen.has(sel.kadastraleAanduiding)) continue;
      dates.push(sel.latestTransactiedatum ?? null);
    }
    return dates;
  }, [isWozMetric, wozParcelsInViewport, portfolioByCode, selectedParcels]);

  const playbackEvents = React.useMemo<TimelinePlaybackEvent[]>(() => {
    const seen = new Set<string>();
    const out: TimelinePlaybackEvent[] = [];
    for (const item of Object.values(portfolioByCode)) {
      seen.add(item.kadastraleAanduiding);
      const effDate = getEffectiveTransactionDate(item);
      if (!effDate) continue;
      out.push({
        code: item.kadastraleAanduiding,
        label: item.bagAdres ?? item.kadastraleAanduiding,
        date: effDate,
        centroidLngLat: item.centroidLngLat,
        koopsomCents: item.unlockedKoopsomCents,
        isMutation: item.hasUnreadMutation,
        isUnlocked: item.unlockedKoopsomCents != null,
      });
    }
    for (const sel of selectedParcels) {
      if (seen.has(sel.kadastraleAanduiding)) continue;
      if (!sel.latestTransactiedatum) continue;
      out.push({
        code: sel.kadastraleAanduiding,
        label: sel.bagAdres ?? sel.kadastraleAanduiding,
        date: sel.latestTransactiedatum,
        centroidLngLat: sel.centroidLngLat,
        koopsomCents: null,
        isMutation: false,
        isUnlocked: false,
      });
    }
    return out;
  }, [portfolioByCode, selectedParcels]);

  const playback = useTimelinePlayback({
    mode: isWozMetric ? "woz" : "transactions",
    events: playbackEvents,
    wozParcelsInViewport,
    onPeriodChange: setPeriodFilter,
  });

  // Veranker de WOZ-kleurschaal over alle peiljaren van de percelen in beeld tijdens tijdsfilter/afspelen,
  // zodat de waardestijging over tijd visueel zichtbaar wordt op de kaart.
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

  const mapVisiblePortfolioByCode = React.useMemo(() => {
    if (!periodActive) return periodAdjustedPortfolioByCode;
    // In WOZ-modus blijven gevolgde/gekochte percelen altijd zichtbaar en tonen zij
    // hun bij de periode horende historische WOZ-waarde (zonder weggefilterd te worden op transactiedatum).
    if (isWozMetric) return periodAdjustedPortfolioByCode;
    const filtered: Record<string, PortfolioParcelItem> = {};
    for (const [code, item] of Object.entries(periodAdjustedPortfolioByCode)) {
      const effDate = getEffectiveTransactionDate(item);
      if (isDateInPeriod(effDate, periodFilter)) {
        filtered[code] = item;
      }
    }
    return filtered;
  }, [periodAdjustedPortfolioByCode, periodActive, periodFilter, isWozMetric]);

  const followedIdArray = React.useMemo(() => {
    if (!periodActive || isWozMetric) return Array.from(followedIds);
    return Array.from(followedIds).filter((code) =>
      Boolean(mapVisiblePortfolioByCode[code])
    );
  }, [followedIds, periodActive, isWozMetric, mapVisiblePortfolioByCode]);

  const unlockedPriceMap = React.useMemo(() => {
    const out: Record<string, number> = {};
    for (const [code, item] of Object.entries(mapVisiblePortfolioByCode)) {
      if (item.unlockedKoopsomCents != null) {
        out[code] = item.unlockedKoopsomCents / 100;
      }
    }
    return out;
  }, [mapVisiblePortfolioByCode]);

  const mutationParcels = React.useMemo(() => {
    const out: Record<string, PortfolioParcelItem> = {};
    for (const p of Object.values(mapVisiblePortfolioByCode)) {
      if (p.hasUnreadMutation) {
        out[p.kadastraleAanduiding] = p;
      }
    }
    return out;
  }, [mapVisiblePortfolioByCode]);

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
        latestTransactiedatum?: string | null;
        wozWaardeEuro?: number | null;
        wozPeildatum?: string | null;
        perceelOppervlakteM2?: number | null;
        woonOppervlakteM2?: number | null;
        hasUnreadMutation?: boolean;
        isFollowed?: boolean;
        isSelected?: boolean;
      }
    >();

    for (const item of Object.values(mapVisiblePortfolioByCode)) {
      byCode.set(item.kadastraleAanduiding, {
        kadastraleAanduiding: item.kadastraleAanduiding,
        bagAdres: item.bagAdres,
        centroidLngLat: item.centroidLngLat,
        unlockedKoopsomCents: item.unlockedKoopsomCents,
        unlockedTransactiedatum: item.unlockedTransactiedatum,
        latestTransactiedatum: item.latestTransactiedatum,
        wozWaardeEuro: item.wozWaardeEuro,
        wozPeildatum: item.wozPeildatum,
        perceelOppervlakteM2: item.perceelOppervlakteM2,
        woonOppervlakteM2: item.woonOppervlakteM2,
        hasUnreadMutation: item.hasUnreadMutation,
        isFollowed: item.isFollowed,
        isSelected: selectedMap.has(item.kadastraleAanduiding),
      });
    }

    for (const sel of selectedParcels) {
      if (!byCode.has(sel.kadastraleAanduiding)) {
        if (
          periodActive &&
          !isWozMetric &&
          !isDateInPeriod(sel.latestTransactiedatum ?? null, periodFilter)
        ) {
          continue;
        }
        byCode.set(sel.kadastraleAanduiding, {
          kadastraleAanduiding: sel.kadastraleAanduiding,
          bagAdres: sel.bagAdres ?? null,
          centroidLngLat: sel.centroidLngLat,
          unlockedKoopsomCents: null,
          unlockedTransactiedatum: null,
          latestTransactiedatum: sel.latestTransactiedatum ?? null,
          wozWaardeEuro: null,
          wozPeildatum: null,
          perceelOppervlakteM2: sel.oppervlakte ?? null,
          woonOppervlakteM2: sel.woonOppervlakteM2 ?? null,
          hasUnreadMutation: false,
          isFollowed: followedIds.has(sel.kadastraleAanduiding),
          isSelected: true,
        });
      }
    }

    return Array.from(byCode.values());
  }, [
    mapVisiblePortfolioByCode,
    selectedParcels,
    selectedMap,
    followedIds,
    periodActive,
    isWozMetric,
    periodFilter,
  ]);

  const periodMatchCounts = React.useMemo(() => {
    if (isWozMetric) {
      const total = wozParcelsInViewport.length;
      const matched = wozParcelsInViewport.filter((p) => {
        const adj = periodAdjustedPortfolioByCode[p.kadastraleAanduiding];
        return adj?.wozWaardeEuro != null && adj.wozWaardeEuro > 0;
      }).length;
      return { matched, total };
    }
    const total = Object.keys(portfolioByCode).length;
    const matched = Object.keys(mapVisiblePortfolioByCode).length;
    return { matched, total };
  }, [
    isWozMetric,
    wozParcelsInViewport,
    periodAdjustedPortfolioByCode,
    portfolioByCode,
    mapVisiblePortfolioByCode,
  ]);

  const handleSelectArea = React.useCallback((area: AreaDetails) => {
    setActiveArea(area);
    setActiveLookup(null);
    showFeedback(null);
    mapRef.current?.fitBounds(area.bbox);
  }, [showFeedback]);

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
      showFeedback(null);
      if (followedAreaCodes.has(area.areaCode)) {
        unfollowAreaMutation.mutate(area.areaCode, {
          onSuccess: () => {
            showFeedback({
              type: "success",
              message: `${area.name} niet meer gevolgd.`,
              actionLabel: "Ongedaan maken",
              onAction: () => {
                showFeedback(null);
                followAreaMutation.mutate(area);
              },
            });
          },
          onError: (err) =>
            showFeedback({ type: "error", message: err.message }),
        });
      } else {
        followAreaMutation.mutate(area, {
          onSuccess: () => {
            showFeedback({
              type: "success",
              message: `${area.name} opgeslagen in Mijn Omgeving.`,
            });
          },
          onError: (err) =>
            showFeedback({ type: "error", message: err.message }),
        });
      }
    },
    [followedAreaCodes, followAreaMutation, unfollowAreaMutation, showFeedback]
  );

  const handleFocusAreaParcel = React.useCallback(
    (parcel: PrioritizedAreaParcel) => {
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

  const handleUnlockAreaParcel = React.useCallback(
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
                    bouwjaar: item.bouwjaar ?? parcel.bouwjaar,
                    gebruiksdoel: item.gebruiksdoel ?? parcel.gebruiksdoel,
                    woningtype: item.woningtype ?? parcel.woningtype,
                    energielabel: item.energielabel ?? parcel.energielabel,
                    energielabelGeldigTot:
                      item.energielabelGeldigTot ?? parcel.energielabelGeldigTot,
                    omschrijving: item.omschrijving ?? parcel.omschrijving,
                    wozWaardeEuro: item.wozWaardeEuro ?? parcel.wozWaardeEuro,
                    wozPeildatum: item.wozPeildatum ?? parcel.wozPeildatum,
                  };
                }
              }
              return next;
            });
            showFeedback({
              type: "success",
              message: `Koopsom voor ${parcel.bagAdres} opgehaald (${res.creditsChargedTotal} cr · saldo ${res.newCreditsBalance} cr).`,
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
    [activeArea?.gemeenteName, setSelectedMap]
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
    [setSelectedMap]
  );

  const handleToggleParcel = React.useCallback(
    (parcel: SelectedParcel) => {
      setActiveArea(null);
      const portfolioHit = portfolioByCode[parcel.kadastraleAanduiding];
      setSelectedMap((prev) => {
        const next = new Map(prev);
        if (next.has(parcel.kadastraleAanduiding)) {
          next.delete(parcel.kadastraleAanduiding);
        } else {
          next.set(
            parcel.kadastraleAanduiding,
            portfolioHit
              ? {
                  ...parcel,
                  bagAdres: parcel.bagAdres ?? portfolioHit.bagAdres ?? undefined,
                  postcode: parcel.postcode ?? portfolioHit.postcode ?? undefined,
                  huisnummer:
                    parcel.huisnummer ?? portfolioHit.huisnummer ?? undefined,
                  adresseerbaarobjectId:
                    parcel.adresseerbaarobjectId ??
                    portfolioHit.bagVerblijfsobjectId ??
                    undefined,
                  oppervlakte:
                    parcel.oppervlakte ??
                    portfolioHit.perceelOppervlakteM2 ??
                    undefined,
                  woonOppervlakteM2:
                    parcel.woonOppervlakteM2 ??
                    portfolioHit.woonOppervlakteM2 ??
                    null,
                  bouwjaar: parcel.bouwjaar ?? portfolioHit.bouwjaar ?? null,
                  gebruiksdoel:
                    parcel.gebruiksdoel ?? portfolioHit.gebruiksdoel ?? null,
                  woningtype:
                    parcel.woningtype ?? portfolioHit.woningtype ?? null,
                  energielabel:
                    parcel.energielabel ?? portfolioHit.energielabel ?? null,
                  energielabelGeldigTot:
                    parcel.energielabelGeldigTot ??
                    portfolioHit.energielabelGeldigTot ??
                    null,
                  omschrijving:
                    parcel.omschrijving ?? portfolioHit.omschrijving ?? null,
                  wozWaardeEuro:
                    parcel.wozWaardeEuro ?? portfolioHit.wozWaardeEuro ?? null,
                  wozPeildatum:
                    parcel.wozPeildatum ?? portfolioHit.wozPeildatum ?? null,
                  latestTransactiedatum:
                    parcel.latestTransactiedatum ??
                    portfolioHit.latestTransactiedatum ??
                    portfolioHit.unlockedTransactiedatum ??
                    null,
                }
              : parcel
          );
        }
        return next;
      });
    },
    [portfolioByCode, setSelectedMap]
  );

  const handleClickOverviewParcel = React.useCallback(
    (code: string) => {
      const normalized = code.trim().toUpperCase();
      const entry = portfolioByCode[normalized];
      const existingSelected = selectedMap.get(normalized);

      if (entry) {
        setActiveArea(null);
        const parts = entry.kadastraleAanduiding.split("-");
        setSelectedMap((prev) => {
          const next = new Map(prev);
          next.set(entry.kadastraleAanduiding, {
            kadastraleAanduiding: entry.kadastraleAanduiding,
            akrGemeenteCode: parts[0],
            sectie: parts[1],
            perceelnummer: parts[2]
              ? Number.parseInt(parts[2], 10)
              : undefined,
            oppervlakte: entry.perceelOppervlakteM2 ?? undefined,
            woonOppervlakteM2: entry.woonOppervlakteM2 ?? null,
            bouwjaar: entry.bouwjaar ?? null,
            gebruiksdoel: entry.gebruiksdoel ?? null,
            woningtype: entry.woningtype ?? null,
            energielabel: entry.energielabel ?? null,
            energielabelGeldigTot: entry.energielabelGeldigTot ?? null,
            omschrijving: entry.omschrijving ?? null,
            wozWaardeEuro: entry.wozWaardeEuro ?? null,
            wozPeildatum: entry.wozPeildatum ?? null,
            latestTransactiedatum:
              entry.latestTransactiedatum ??
              entry.unlockedTransactiedatum ??
              null,
            adresseerbaarobjectId: entry.bagVerblijfsobjectId ?? undefined,
            bagAdres: entry.bagAdres ?? undefined,
            postcode: entry.postcode ?? undefined,
            huisnummer: entry.huisnummer ?? undefined,
            centroidLngLat: entry.centroidLngLat,
            centroidMercator: entry.centroidMercator,
            selectedAt: Date.now(),
          });
          return next;
        });
        mapRef.current?.spotlightParcel({
          code: entry.kadastraleAanduiding,
          centroidLngLat: entry.centroidLngLat,
          label: entry.bagAdres ?? entry.kadastraleAanduiding,
          koopsomCents: entry.unlockedKoopsomCents,
          zoom: 18.2,
        });
      } else if (existingSelected) {
        mapRef.current?.spotlightParcel({
          code: existingSelected.kadastraleAanduiding,
          centroidLngLat: existingSelected.centroidLngLat,
          label:
            existingSelected.bagAdres ?? existingSelected.kadastraleAanduiding,
          koopsomCents: null,
          zoom: 18.2,
        });
      }
    },
    [portfolioByCode, selectedMap, setSelectedMap]
  );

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
    [setSelectedMap]
  );

  const handleRemoveParcel = React.useCallback(
    (code: string) => {
      const removed = selectedMap.get(code);
      setSelectedMap((prev) => {
        const next = new Map(prev);
        next.delete(code);
        return next;
      });
      if (removed) {
        showFeedback({
          type: "success",
          message: `${removed.bagAdres ?? code} verwijderd uit selectie.`,
          actionLabel: "Ongedaan maken",
          onAction: () => {
            showFeedback(null);
            setSelectedMap((prev) => {
              const next = new Map(prev);
              next.set(removed.kadastraleAanduiding, removed);
              return next;
            });
          },
        });
      }
    },
    [selectedMap, setSelectedMap, showFeedback]
  );

  const handleClearAll = React.useCallback(() => {
    const snapshot = Array.from(selectedMap.values());
    setSelectedMap(new Map());
    if (snapshot.length > 0) {
      showFeedback({
        type: "success",
        message: `Selectie (${snapshot.length} ${
          snapshot.length === 1 ? "perceel" : "percelen"
        }) gewist.`,
        actionLabel: "Ongedaan maken",
        onAction: () => {
          showFeedback(null);
          const restored = new Map<string, SelectedParcel>();
          for (const p of snapshot) {
            restored.set(p.kadastraleAanduiding, p);
          }
          setSelectedMap(restored);
        },
      });
    } else {
      showFeedback(null);
    }
  }, [selectedMap, setSelectedMap, showFeedback]);

  const handleFlyToParcel = React.useCallback(
    (parcel: SelectedParcel) => {
      const portfolioEntry = portfolioByCode[parcel.kadastraleAanduiding];
      mapRef.current?.spotlightParcel({
        code: parcel.kadastraleAanduiding,
        centroidLngLat: parcel.centroidLngLat,
        label:
          parcel.bagAdres ??
          portfolioEntry?.bagAdres ??
          parcel.kadastraleAanduiding,
        koopsomCents: portfolioEntry?.unlockedKoopsomCents ?? null,
        zoom: 18.2,
      });
    },
    [portfolioByCode]
  );

  const toFollowInput = React.useCallback((p: SelectedParcel) => ({
    kadastraleAanduiding: p.kadastraleAanduiding.trim().toUpperCase(),
    bagAdres: p.bagAdres ?? null,
    postcode: p.postcode ?? null,
    huisnummer: p.huisnummer ?? null,
    bagVerblijfsobjectId: p.adresseerbaarobjectId ?? null,
    perceelOppervlakteM2: p.oppervlakte ?? null,
    woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
    bouwjaar: p.bouwjaar ?? null,
    gebruiksdoel: p.gebruiksdoel ?? null,
    woningtype: p.woningtype ?? null,
    energielabel: p.energielabel ?? null,
    energielabelGeldigTot: p.energielabelGeldigTot ?? null,
    omschrijving: p.omschrijving ?? null,
    wozWaardeEuro: p.wozWaardeEuro ?? null,
    wozPeildatum: p.wozPeildatum ?? null,
    latestTransactiedatum: p.latestTransactiedatum ?? null,
    centroidMercator: p.centroidMercator,
    centroidLngLat: p.centroidLngLat,
  }), []);

  const handleToggleFollowAll = React.useCallback(() => {
    if (selectedParcels.length === 0) return;
    showFeedback(null);
    const allFollowed = selectedParcels.every((p) =>
      followedIds.has(p.kadastraleAanduiding.trim().toUpperCase())
    );

    if (allFollowed) {
      const snapshot = [...selectedParcels];
      unfollowMutation.mutate(
        snapshot.map((p) => p.kadastraleAanduiding.trim().toUpperCase()),
        {
          onSuccess: (res) => {
            showFeedback({
              type: "success",
              message: `${res.removedCount} perceel/percelen niet meer gevolgd.`,
              actionLabel: "Ongedaan maken",
              onAction: () => {
                showFeedback(null);
                followMutation.mutate(snapshot.map(toFollowInput));
              },
            });
          },
          onError: (err) => {
            showFeedback({ type: "error", message: err.message });
          },
        }
      );
    } else {
      const count = selectedParcels.length;
      followMutation.mutate(selectedParcels.map(toFollowInput), {
        onSuccess: () => {
          showFeedback({
            type: "success",
            message:
              count > 12
                ? `${count} percelen direct opgeslagen · WOZ-waarden worden rustig in batches opgehaald.`
                : `${count} ${count === 1 ? "perceel" : "percelen"} opgeslagen in Mijn Omgeving.`,
          });
        },
        onError: (err) => {
          showFeedback({ type: "error", message: err.message });
        },
      });
    }
  }, [
    selectedParcels,
    followedIds,
    followMutation,
    unfollowMutation,
    showFeedback,
    toFollowInput,
  ]);

  const handleToggleFollowSingle = React.useCallback(
    (parcel: SelectedParcel) => {
      showFeedback(null);
      const normalizedCode = parcel.kadastraleAanduiding.trim().toUpperCase();
      if (followedIds.has(normalizedCode)) {
        unfollowMutation.mutate([normalizedCode], {
          onSuccess: () => {
            showFeedback({
              type: "success",
              message: `${parcel.bagAdres ?? parcel.kadastraleAanduiding} niet meer gevolgd.`,
              actionLabel: "Ongedaan maken",
              onAction: () => {
                showFeedback(null);
                followMutation.mutate([toFollowInput(parcel)]);
              },
            });
          },
          onError: (err) =>
            showFeedback({ type: "error", message: err.message }),
        });
      } else {
        followMutation.mutate([toFollowInput(parcel)], {
          onError: (err) =>
            showFeedback({ type: "error", message: err.message }),
        });
      }
    },
    [followedIds, followMutation, unfollowMutation, showFeedback, toFollowInput]
  );

  const handleBulkUnlockSelected = React.useCallback(() => {
    if (selectedParcels.length === 0) return;
    showFeedback(null);

    bulkUnlockMutation.mutate(
      selectedParcels.map((p) => ({
        kadastraleAanduiding: p.kadastraleAanduiding,
        bagAdres: p.bagAdres ?? null,
        postcode: p.postcode ?? null,
        huisnummer: p.huisnummer ?? null,
        bagVerblijfsobjectId: p.adresseerbaarobjectId ?? null,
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
                  bouwjaar: item.bouwjaar,
                  gebruiksdoel: item.gebruiksdoel,
                  woningtype: item.woningtype,
                  energielabel: item.energielabel,
                  energielabelGeldigTot: item.energielabelGeldigTot,
                  omschrijving: item.omschrijving,
                  wozWaardeEuro: item.wozWaardeEuro,
                  wozPeildatum: item.wozPeildatum,
                };
              }
            }
            return next;
          });
          showFeedback({
            type: "success",
            message: `${res.newlyUnlockedCount} koopsom(men) ontgrendeld (${res.creditsChargedTotal} cr · saldo ${res.newCreditsBalance} cr).`,
          });
        },
        onError: (err) => {
          showFeedback({ type: "error", message: err.message });
        },
      }
    );
  }, [selectedParcels, bulkUnlockMutation, showFeedback]);

  const handleOneClickUnlockMutation = React.useCallback(
    (parcel: PortfolioParcelItem) => {
      showFeedback(null);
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
            showFeedback({
              type: "success",
              message: `Koopsom voor ${parcel.kadastraleAanduiding} opgehaald (1 cr · saldo ${res.newCreditsBalance} cr).`,
            });
          },
          onError: (err) => {
            showFeedback({ type: "error", message: err.message });
          },
        }
      );
    },
    [bulkUnlockMutation, showFeedback]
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
          portfolioLookup={periodAdjustedPortfolioByCode}
          overviewPoints={overviewPoints}
          areaOverlays={areaOverlays}
          playbackPopPoints={playback.recentPoppedEvents}
          colorMetric={colorMetric}
          onColorMetricChange={setColorMetric}
          wozScaleReferenceValues={wozScaleReferenceValues}
          onViewportBoundsChange={setViewportBounds}
          showLegend={
            Object.keys(unlockedPriceMap).length > 0 || overviewPoints.length > 0
          }
          onToggleParcel={handleToggleParcel}
          onClickOverviewParcel={handleClickOverviewParcel}
          onSelectParcelsBatch={handleSelectParcelsBatch}
          onOneClickUnlockMutation={handleOneClickUnlockMutation}
        />

        {/* Zwevende tijdlijn-afspeelbalk + live opgepopt perceelkaartje */}
        {playback.status !== "idle" && (
          <div className="pointer-events-none absolute right-14 bottom-[7.75rem] left-3 z-30 flex justify-center sm:inset-x-3 sm:bottom-[5.5rem] xl:bottom-4">
            <TimelinePlaybackHud
              playback={playback}
              onFocusEvent={handleFocusPlaybackEvent}
            />
          </div>
        )}

        {/* Zwevende feedback-toast wanneer SelectionPanel niet open is */}
        {!hasParcelPanel && actionFeedback && (
          <div className="pointer-events-none absolute top-16 left-1/2 z-30 w-[min(92%,460px)] -translate-x-1/2 md:top-4 md:w-auto">
            <FeedbackBanner
              type={actionFeedback.type}
              message={actionFeedback.message}
              actionLabel={actionFeedback.actionLabel}
              onAction={actionFeedback.onAction}
              variant="toast"
              onDismiss={() => showFeedback(null)}
              className="pointer-events-auto"
            />
          </div>
        )}

        {/* Bovenste bedieningslaag: mobiel gestapeld (full-width zoekbalk + compacte periode & controls), desktop links/rechts */}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col gap-2 md:flex-row md:items-start md:justify-between md:gap-3">
          {/* Links / Boven: Hiërarchische zoekbalk + Periode-tijdsbalk + live WOZ-batch voortgang */}
          <div className="pointer-events-none relative z-30 flex w-full flex-col items-start gap-2 md:w-auto">
            <div className="pointer-events-auto flex w-full flex-col items-start gap-2 md:w-auto md:flex-row md:items-center">
              <div className="w-full md:w-[360px] lg:w-[400px]">
                <AddressSearch
                  onSelectLocation={handleSelectLocation}
                  onSelectArea={handleSelectArea}
                />
              </div>

              <PeriodTimeline
                value={periodFilter}
                onChange={setPeriodFilter}
                transactionDates={allTransactionDates}
                matchedCount={periodMatchCounts.matched}
                totalCount={periodMatchCounts.total}
                playback={playback}
                align="left"
                compact
              />
            </div>

            {enrichmentProgress.isEnriching && enrichmentProgress.totalCount > 0 && (
              <div
                role="status"
                aria-live="polite"
                className="pointer-events-auto flex items-center gap-2.5 rounded-xl border border-blue-200/80 bg-white/95 px-3 py-2 text-[11px] text-slate-700 shadow-[0_4px_20px_rgba(15,23,42,0.08)] backdrop-blur-md"
              >
                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                </div>
                <div className="min-w-[168px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                      <Landmark className="h-3 w-3 text-blue-600" strokeWidth={1.75} />
                      {enrichmentProgress.rateLimited
                        ? "Even pauzeren (API-limiet)…"
                        : "WOZ & kenmerken ophalen"}
                    </span>
                    <span className="font-mono text-[10.5px] font-semibold text-blue-700 tabular-nums">
                      {enrichmentProgress.completedCount}/
                      {enrichmentProgress.totalCount}
                    </span>
                  </div>
                  <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-100">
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
              </div>
            )}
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
                title="Sleep een kader om meerdere percelen tegelijk te selecteren (sneltoets: B)"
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
                title="Wissel tussen kaart en luchtfoto (sneltoets: L)"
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
                portfolioParcels={Object.values(periodAdjustedPortfolioByCode)}
                ephemeralUnlocks={ephemeralUnlocks}
                periodFilter={periodFilter}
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
                portfolioByCode={periodAdjustedPortfolioByCode}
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
                onDismissFeedback={() => showFeedback(null)}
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
