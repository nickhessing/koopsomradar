import type {
  CachedParcelEnrichmentRecord,
  EnrichedParcelData,
} from "@/lib/parcels/enrichment";
import { detectParcelEvents } from "./event-detector";
import { dispatchPendingOutboxDeliveries } from "./notification-router";
import {
  computeNextRefreshAt,
  computeSourcePayloadHash,
} from "./refresh-policy";
import { getPipelineRepository, type EmitEventsSummary } from "./repository";
import type { DetectedParcelEvent, SourceWatermarkUpsert } from "./types";

/**
 * Synchroniseert verrijkingsresultaten (PDOK BAG, EP-Online, Altum ping & WOZ) naar:
 * 1. `parcel_source_state` (per-bron watermarks, SHA-256 content-hash en slimme `next_refresh_at`).
 * 2. `parcel_events` + `notifications` + `notification_deliveries` (CDC-diff & slimme routering).
 * 3. Directe aflevering voor gebruikers met `emailCadence === "instant"` (buiten stille uren).
 *
 * Faalt nooit de hoofdactie (best-effort naast de centrale opslag in `parcels`).
 */
export async function syncEnrichmentToDataPlatform(params: {
  enriched: EnrichedParcelData[];
  existingByCode: Map<string, CachedParcelEnrichmentRecord>;
  origin?: string;
}): Promise<{
  watermarksUpdated: number;
  events: EmitEventsSummary;
}> {
  if (params.enriched.length === 0) {
    return {
      watermarksUpdated: 0,
      events: {
        eventsInserted: 0,
        inAppNotificationsCreated: 0,
        outboxDeliveriesEnqueued: 0,
        instantDeliveriesEnqueued: 0,
      },
    };
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const watermarks: SourceWatermarkUpsert[] = [];
  const allEvents: DetectedParcelEvent[] = [];

  for (const item of params.enriched) {
    const code = item.kadastraleAanduiding.trim().toUpperCase();
    const before = params.existingByCode.get(code);

    const detected = detectParcelEvents(
      before
        ? {
            kadastraleAanduiding: code,
            bagAdres: before.bagAdres,
            latestTransactiedatum: before.latestTransactiedatum,
            wozWaardeEuro: before.wozWaardeEuro,
            wozPeildatum: before.wozPeildatum,
            energielabel: before.energielabel,
            energielabelGeldigTot: before.energielabelGeldigTot,
            woonOppervlakteM2: before.woonOppervlakteM2,
            perceelOppervlakteM2: before.perceelOppervlakteM2,
          }
        : null,
      {
        kadastraleAanduiding: code,
        bagAdres: item.bagAdres,
        latestTransactiedatum: item.latestTransactiedatum,
        wozWaardeEuro: item.wozWaardeEuro,
        wozPeildatum: item.wozPeildatum,
        energielabel: item.energielabel,
        energielabelGeldigTot: item.energielabelGeldigTot,
        woonOppervlakteM2: item.woonOppervlakteM2,
        perceelOppervlakteM2: item.perceelOppervlakteM2,
      }
    );
    for (const ev of detected) allEvents.push(ev);

    // 1. Altum Transaction Ping watermark
    if (item.lastCheckedAt) {
      const txChanged = detected.some(
        (e) => e.eventType === "transaction_detected"
      );
      watermarks.push({
        kadastraleAanduiding: code,
        source: "altum_ping",
        lastFetchedAt: item.lastCheckedAt || nowIso,
        changed: txChanged,
        nextRefreshAt: computeNextRefreshAt({
          source: "altum_ping",
          status: "ok",
          now,
          latestTransactiedatum: item.latestTransactiedatum,
        }).toISOString(),
        contentHash: computeSourcePayloadHash("altum_ping", {
          latestTransactiedatum: item.latestTransactiedatum,
        }),
        status: "ok",
      });
    }

    // 2. Altum WOZ watermark (kalendergestuurd: springt naar volgend voorjaar als actueel!)
    if (item.wozFetchedAt || item.wozRateLimited) {
      const wozStatus = item.wozRateLimited
        ? "rate_limited"
        : item.wozWaardeEuro != null
          ? "ok"
          : "not_found";
      const wozChanged = detected.some((e) => e.eventType === "woz_updated");
      watermarks.push({
        kadastraleAanduiding: code,
        source: "altum_woz",
        lastFetchedAt: item.wozFetchedAt || nowIso,
        changed: wozChanged,
        nextRefreshAt: computeNextRefreshAt({
          source: "altum_woz",
          status: wozStatus,
          now,
          latestWozPeildatum: item.wozPeildatum,
        }).toISOString(),
        contentHash:
          wozStatus === "ok"
            ? computeSourcePayloadHash("altum_woz", {
                wozWaardeEuro: item.wozWaardeEuro,
                wozPeildatum: item.wozPeildatum,
                historyCount: item.wozHistory.length,
              })
            : null,
        status: wozStatus,
        lastError: item.wozRateLimited ? "rate_limited_429" : null,
      });
    }

    // 3. PDOK BAG + EP-Online watermarks
    if (item.enrichedAt) {
      const areaChanged = detected.some(
        (e) => e.eventType === "surface_area_changed"
      );
      watermarks.push({
        kadastraleAanduiding: code,
        source: "pdok_bag",
        lastFetchedAt: item.enrichedAt || nowIso,
        changed: areaChanged,
        nextRefreshAt: computeNextRefreshAt({
          source: "pdok_bag",
          status: item.bagVerblijfsobjectId ? "ok" : "not_found",
          now,
          hasBagVerblijfsobjectId: Boolean(item.bagVerblijfsobjectId),
        }).toISOString(),
        contentHash: computeSourcePayloadHash("pdok_bag", {
          bagVerblijfsobjectId: item.bagVerblijfsobjectId,
          woonOppervlakteM2: item.woonOppervlakteM2,
          perceelOppervlakteM2: item.perceelOppervlakteM2,
          bouwjaar: item.bouwjaar,
          gebruiksdoel: item.gebruiksdoel,
        }),
        status: item.bagVerblijfsobjectId ? "ok" : "not_found",
      });

      const epChanged = detected.some(
        (e) => e.eventType === "energielabel_changed"
      );
      watermarks.push({
        kadastraleAanduiding: code,
        source: "ep_online",
        lastFetchedAt: item.enrichedAt || nowIso,
        changed: epChanged,
        nextRefreshAt: computeNextRefreshAt({
          source: "ep_online",
          status: item.energielabel ? "ok" : "not_found",
          now,
          latestTransactiedatum: item.latestTransactiedatum,
          energielabelGeldigTot: item.energielabelGeldigTot,
        }).toISOString(),
        contentHash: computeSourcePayloadHash("ep_online", {
          energielabel: item.energielabel,
          energielabelGeldigTot: item.energielabelGeldigTot,
          woningtype: item.woningtype,
        }),
        status: item.energielabel ? "ok" : "not_found",
      });
    }
  }

  try {
    const pipelineRepo = await getPipelineRepository();
    await pipelineRepo.upsertSourceWatermarksBulk(watermarks);
    const eventsSummary =
      await pipelineRepo.emitEventsAndRouteNotifications(allEvents);

    if (eventsSummary.instantDeliveriesEnqueued > 0) {
      await dispatchPendingOutboxDeliveries({
        channels: ["email_instant"],
        origin: params.origin,
      }).catch(() => {});
    }

    return {
      watermarksUpdated: watermarks.length,
      events: eventsSummary,
    };
  } catch {
    return {
      watermarksUpdated: 0,
      events: {
        eventsInserted: 0,
        inAppNotificationsCreated: 0,
        outboxDeliveriesEnqueued: 0,
        instantDeliveriesEnqueued: 0,
      },
    };
  }
}
