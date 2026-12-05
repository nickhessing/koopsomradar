import crypto from "crypto";
import pLimit from "p-limit";
import { AltumTransactionService } from "@/lib/altum/service";
import { getPortfolioRepository } from "@/lib/data/repository";
import { syncEpOnlineDailyMutations } from "@/lib/ep-online/bulk-sync";
import { enrichParcelsDatabaseFirst } from "@/lib/parcels/enrichment";
import { syncEnrichmentToDataPlatform } from "@/lib/pipeline/enrichment-sync";
import { detectParcelEvents } from "@/lib/pipeline/event-detector";
import { dispatchPendingOutboxDeliveries } from "@/lib/pipeline/notification-router";
import {
  computeNextRefreshAt,
  computeSourcePayloadHash,
} from "@/lib/pipeline/refresh-policy";
import { getPipelineRepository } from "@/lib/pipeline/repository";
import type {
  DetectedParcelEvent,
  SourceWatermarkUpsert,
} from "@/lib/pipeline/types";
import { enqueueDigestDispatch, enqueueMutationBatch } from "./qstash";
import {
  getMonitoringRepository,
  saveLastSchedulerRun,
  type BulkParcelCheckUpdate,
} from "./repository";
import type {
  BatchWorkerResult,
  DigestDispatchSummary,
  SchedulerRunSummary,
  UncheckedParcelCandidate,
} from "./types";

export const MUTATION_BATCH_SIZE = 100;
export const MAX_KADASTER_REQ_PER_SEC = 10;
const DUE_WOZ_MAINTENANCE_SLICE = 15;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Strikt rate-limited Worker Pool (max 10 requests/sec richting Altum AI `v2/transaction/ping` — 0 credits).
 *
 * Professionele datastroom:
 * 1. Voert rate-limited pings uit voor de hele batch.
 * 2. Schrijft `parcels` in 1 bulk `UNNEST`-query (geen 100 losse DB-transacties).
 * 3. Werkt `parcel_source_state` watermarks + SHA-256 content-hashes in bulk bij (adaptief 12u/24u + backoff).
 * 4. Emiteert strikt idempotente `parcel_events` (`ON CONFLICT (dedupe_key) DO NOTHING`) en
 *    routeert notificaties + outbox deliveries o.b.v. gebruikersvoorkeuren & stille uren.
 */
export async function processMutationBatch(params: {
  batchIndex: number;
  parcels: UncheckedParcelCandidate[];
  simulateMutation?: boolean;
  origin?: string;
}): Promise<BatchWorkerResult> {
  const monitoringRepo = await getMonitoringRepository();
  const pipelineRepo = await getPipelineRepository();
  const limit = pLimit(5);
  const minIntervalMs = Math.ceil(1000 / MAX_KADASTER_REQ_PER_SEC); // 100ms => max 10 req/s
  let nextSlotAt = Date.now();

  const waitForRateLimitSlot = async () => {
    const now = Date.now();
    const scheduled = Math.max(now, nextSlotAt);
    nextSlotAt = scheduled + minIntervalMs;
    const delay = scheduled - now;
    if (delay > 0) await sleep(delay);
  };

  const t0 = performance.now();
  const now = new Date();
  const nowIso = now.toISOString();

  const parcelUpdates: BulkParcelCheckUpdate[] = [];
  const watermarks: SourceWatermarkUpsert[] = [];
  const detectedEvents: DetectedParcelEvent[] = [];
  const changedParcels: BatchWorkerResult["changedParcels"] = [];
  let simulatedOne = false;

  await Promise.all(
    params.parcels.map((candidate) =>
      limit(async () => {
        await waitForRateLimitSlot();

        let pingFailed = false;
        let pingError: string | null = null;
        let pingTxDate: string | null = null;

        try {
          const pingRes = await AltumTransactionService.ping({
            kadastraleAanduiding: candidate.kadastraleAanduiding,
            bagAdres: candidate.bagAdres,
            postcode: candidate.postcode ?? null,
            huisnummer: candidate.huisnummer ?? null,
          });
          pingTxDate = pingRes.latestTransactiedatum;
        } catch (err) {
          pingFailed = true;
          pingError = (err as Error).message;
        }

        const prevTxDate =
          candidate.previousLatestTransactiedatum ??
          (candidate.previousActualiteit
            ? candidate.previousActualiteit.slice(0, 10)
            : null);

        let newTxDate = pingTxDate ?? prevTxDate ?? null;
        let forceSimulated = false;

        // Optionele simulatie-vlag voor het testen van de end-to-end CDC & outbox-flow in mock-modus
        if (
          params.simulateMutation &&
          !simulatedOne &&
          AltumTransactionService.getMode() === "mock"
        ) {
          const wouldDetectAlready = Boolean(
            prevTxDate && newTxDate && newTxDate > prevTxDate
          );
          if (!wouldDetectAlready) {
            simulatedOne = true;
            newTxDate = new Date().toISOString().slice(0, 10);
            forceSimulated = true;
          }
        }

        const effectiveActualiteit = newTxDate
          ? `${newTxDate}T00:00:00.000Z`
          : (candidate.previousActualiteit ?? nowIso);

        parcelUpdates.push({
          parcelId: candidate.parcelId,
          kadastraleAanduiding: candidate.kadastraleAanduiding,
          newActualiteit: effectiveActualiteit,
          newLatestTransactiedatum: newTxDate,
        });

        const events = detectParcelEvents(
          {
            parcelId: candidate.parcelId,
            kadastraleAanduiding: candidate.kadastraleAanduiding,
            bagAdres: candidate.bagAdres,
            latestTransactiedatum: prevTxDate,
          },
          {
            parcelId: candidate.parcelId,
            kadastraleAanduiding: candidate.kadastraleAanduiding,
            bagAdres: candidate.bagAdres,
            latestTransactiedatum: newTxDate,
          },
          { forceTransactionEvent: forceSimulated }
        );

        const hasTxEvent = events.some(
          (e) => e.eventType === "transaction_detected"
        );
        for (const ev of events) {
          detectedEvents.push(ev);
        }

        if (hasTxEvent) {
          changedParcels.push({
            kadastraleAanduiding: candidate.kadastraleAanduiding,
            previousActualiteit: prevTxDate,
            newActualiteit: newTxDate ?? effectiveActualiteit,
          });
        }

        const wmStatus = pingFailed ? "error" : "ok";
        watermarks.push({
          parcelId: candidate.parcelId,
          kadastraleAanduiding: candidate.kadastraleAanduiding,
          source: "altum_ping",
          lastFetchedAt: nowIso,
          changed: hasTxEvent,
          nextRefreshAt: computeNextRefreshAt({
            source: "altum_ping",
            status: wmStatus,
            now,
            consecutiveFailures: pingFailed
              ? (candidate.consecutiveFailures ?? 0) + 1
              : 0,
            followerCount: candidate.followerCount ?? 1,
            latestTransactiedatum: newTxDate,
          }).toISOString(),
          contentHash: computeSourcePayloadHash("altum_ping", {
            latestTransactiedatum: newTxDate,
          }),
          status: wmStatus,
          consecutiveFailures: pingFailed
            ? (candidate.consecutiveFailures ?? 0) + 1
            : 0,
          lastError: pingError,
        });
      })
    )
  );

  // Set-based bulk writes (3 queries voor 100 percelen i.p.v. 100+ losse transacties!)
  await monitoringRepo.bulkUpdateParcelCheckResults(parcelUpdates);
  await pipelineRepo.upsertSourceWatermarksBulk(watermarks);
  const routed =
    await pipelineRepo.emitEventsAndRouteNotifications(detectedEvents);

  // Directe alerts (voor gebruikers met emailCadence === 'instant' buiten stille uren)
  if (routed.instantDeliveriesEnqueued > 0) {
    await dispatchPendingOutboxDeliveries({
      channels: ["email_instant"],
      origin: params.origin,
    }).catch(() => {});
  }

  const durationMs = Math.max(1, Math.round(performance.now() - t0));
  const effectiveRatePerSec =
    Math.round((params.parcels.length / (durationMs / 1000)) * 10) / 10;

  return {
    batchIndex: params.batchIndex,
    checkedCount: params.parcels.length,
    mutationsDetected: changedParcels.length,
    notificationsCreated: routed.inAppNotificationsCreated,
    outboxDeliveriesEnqueued: routed.outboxDeliveriesEnqueued,
    changedParcels,
    durationMs,
    effectiveRatePerSec,
  };
}

/**
 * Stap 3: Exactly-Once Outbox Dispatcher voor verzamelmails & vertraagde directe alerts.
 * Verstuurt uitsluitend openstaande, opeisbare `notification_deliveries` uit de outbox
 * zodat een mutatie nooit twee dagen achter elkaar opnieuw wordt gemaild.
 */
export async function runDailyDigestDispatch(
  origin?: string,
  options?: { forceIncludeFuture?: boolean }
): Promise<DigestDispatchSummary> {
  const res = await dispatchPendingOutboxDeliveries({
    channels: ["email_digest", "email_instant"],
    origin,
    forceIncludeFuture: options?.forceIncludeFuture,
  });

  return {
    usersWithMutations: res.usersTargeted,
    emailsSent: res.emailsSent,
    emailsSkippedUnconfigured: res.emailsSkippedUnconfigured,
    deliveriesProcessed: res.deliveriesProcessed,
    sampleHtmlPreview: res.sampleHtmlPreview,
  };
}

/**
 * Kalendergestuurde WOZ-onderhoudsslice tijdens de dagelijkse scheduler:
 * Ververst maximaal 15 gevolgde percelen waarvan `altum_woz.next_refresh_at <= NOW()`
 * (bijv. tijdens het jaarlijkse gemeentelijke WOZ-publicatievenster in feb–mei),
 * slaat nieuwe jaargangen op in `parcel_woz_history` en emiteert `woz_updated`-events.
 */
async function runDueWozMaintenanceSlice(origin?: string): Promise<number> {
  try {
    const pipelineRepo = await getPipelineRepository();
    const dueWoz = await pipelineRepo.getDueParcelsForSource("altum_woz", {
      limit: DUE_WOZ_MAINTENANCE_SLICE,
      forceRecheck: false,
    });
    if (dueWoz.length === 0) return 0;

    const portfolioRepo = await getPortfolioRepository();
    const codes = dueWoz.map((d) => d.kadastraleAanduiding.trim().toUpperCase());
    const existingSharedMap = await portfolioRepo.getSharedParcelsByCodes(codes);

    const enrichedMap = await enrichParcelsDatabaseFirst(
      dueWoz.map((d) => ({
        kadastraleAanduiding: d.kadastraleAanduiding,
        bagAdres: d.bagAdres,
        postcode: d.postcode,
        huisnummer: d.huisnummer,
        bagVerblijfsobjectId: d.bagVerblijfsobjectId,
      })),
      existingSharedMap,
      { includeTransactionPing: false, includeWoz: true }
    );

    const toPersist = Array.from(enrichedMap.values()).filter(
      (r) => !r.fromDatabaseCache || r.wozHistory.length > 0
    );
    if (toPersist.length > 0) {
      await portfolioRepo.upsertSharedParcelEnrichment(toPersist);
      await syncEnrichmentToDataPlatform({
        enriched: toPersist,
        existingByCode: existingSharedMap,
        origin,
      });
    }
    return toPersist.length;
  } catch {
    return 0;
  }
}

/**
 * Stap 1 — Scheduler (dagelijks om 07:30 CET):
 * 1. Selecteert vervallen gevolgde percelen o.b.v. `parcel_source_state.next_refresh_at <= NOW()`
 *    gesorteerd op volger-prioriteit (`followerCount DESC`, oudste eerst).
 * 2. Groepeert in batches van 100 en plaatst op QStash Fan-Out (of verwerkt inline).
 * 3. Draait een kleine kalendergestuurde WOZ-onderhoudsslice voor vervallen WOZ-watermarks.
 * 4. Slaat elke run duurzaam op in `pipeline_runs` (overleeft serverless cold starts).
 */
export async function runSchedulerFanOut(params: {
  origin?: string;
  forceRecheck?: boolean;
  simulateMutation?: boolean;
  triggerSource?: string;
}): Promise<SchedulerRunSummary> {
  const pipelineRepo = await getPipelineRepository();
  const persistedRunId = await pipelineRepo
    .startPipelineRun({
      pipelineName: "mutations_fanout",
      triggerSource: params.triggerSource ?? "cron",
    })
    .catch(() => null);

  const runId = persistedRunId ?? `run_${crypto.randomBytes(5).toString("hex")}`;
  const startedAt = new Date().toISOString();

  try {
    const dueCandidates = await pipelineRepo.getDueParcelsForSource(
      "altum_ping",
      {
        limit: 1000,
        forceRecheck: Boolean(params.forceRecheck),
      }
    );

    const candidates: UncheckedParcelCandidate[] = dueCandidates.map((d) => ({
      parcelId: d.parcelId,
      kadastraleAanduiding: d.kadastraleAanduiding,
      bagAdres: d.bagAdres,
      postcode: d.postcode,
      huisnummer: d.huisnummer,
      previousLatestTransactiedatum: d.previousLatestTransactiedatum,
      previousActualiteit: d.previousActualiteit,
      followerCount: d.followerCount,
      consecutiveFailures: d.consecutiveFailures,
    }));

    const batches = chunkArray(candidates, MUTATION_BATCH_SIZE);

    let usedQStash = false;
    let batchesEnqueued = 0;
    const inlineResults: BatchWorkerResult[] = [];

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const qstashRes = await enqueueMutationBatch({
        batchIndex: i,
        parcels: batch,
        simulateMutation: i === 0 ? params.simulateMutation : false,
        origin: params.origin,
      });

      if (qstashRes.enqueued) {
        usedQStash = true;
        batchesEnqueued++;
      } else {
        const processed = await processMutationBatch({
          batchIndex: i,
          parcels: batch,
          simulateMutation: i === 0 ? params.simulateMutation : false,
          origin: params.origin,
        });
        inlineResults.push(processed);
      }
    }

    const [wozRefreshedCount, epDailySync] = await Promise.all([
      runDueWozMaintenanceSlice(params.origin),
      syncEpOnlineDailyMutations().catch(() => null),
    ]);

    let digestSummary: DigestDispatchSummary | null = null;
    if (usedQStash) {
      const delaySeconds = Math.min(300, Math.max(30, batches.length * 15));
      await enqueueDigestDispatch({ delaySeconds, origin: params.origin });
    } else {
      digestSummary = await runDailyDigestDispatch(params.origin, {
        forceIncludeFuture: Boolean(params.simulateMutation),
      });
    }

    const totalEvents =
      inlineResults.reduce((sum, r) => sum + r.mutationsDetected, 0) +
      (epDailySync?.eventsEmitted ?? 0);
    const totalDeliveriesSent = digestSummary?.deliveriesProcessed ?? 0;

    if (persistedRunId) {
      await pipelineRepo
        .finishPipelineRun({
          runId: persistedRunId,
          status: "completed",
          itemsScanned:
            candidates.length + (epDailySync?.mutationsParsed ?? 0),
          itemsUpdated:
            candidates.length +
            wozRefreshedCount +
            (epDailySync?.trackedParcelsUpdated ?? 0),
          eventsEmitted: totalEvents,
          deliveriesSent: totalDeliveriesSent,
          errorCount: 0,
          metrics: {
            queueMode: usedQStash ? "qstash" : "inline",
            batchesEnqueued,
            wozRefreshedCount,
            epDailyStatus: epDailySync?.status ?? "skipped",
            epTrackedUpdated: epDailySync?.trackedParcelsUpdated ?? 0,
            emailsSent: digestSummary?.emailsSent ?? 0,
          },
        })
        .catch(() => {});
    }

    const summary: SchedulerRunSummary = {
      runId,
      startedAt,
      queueMode: usedQStash ? "qstash" : "inline",
      totalUniqueParcels: candidates.length,
      batchSize: MUTATION_BATCH_SIZE,
      batchesEnqueued,
      batchesProcessedInline: inlineResults,
      digestSummary,
      wozRefreshedCount,
    };

    saveLastSchedulerRun(summary);
    return summary;
  } catch (err) {
    if (persistedRunId) {
      await pipelineRepo
        .finishPipelineRun({
          runId: persistedRunId,
          status: "failed",
          itemsScanned: 0,
          itemsUpdated: 0,
          eventsEmitted: 0,
          deliveriesSent: 0,
          errorCount: 1,
          metrics: { error: (err as Error).message },
        })
        .catch(() => {});
    }
    throw err;
  }
}
