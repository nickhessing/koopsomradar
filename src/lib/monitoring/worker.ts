import crypto from "crypto";
import pLimit from "p-limit";
import { AltumTransactionService } from "@/lib/altum/service";
import { sendMutationDigestEmail } from "@/lib/email/resend";
import { enqueueDigestDispatch, enqueueMutationBatch } from "./qstash";
import {
  getMonitoringRepository,
  saveLastSchedulerRun,
} from "./repository";
import type {
  BatchWorkerResult,
  DigestDispatchSummary,
  SchedulerRunSummary,
  UncheckedParcelCandidate,
} from "./types";

export const MUTATION_BATCH_SIZE = 100;
export const MAX_KADASTER_REQ_PER_SEC = 10;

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
 * Vergelijkt de nieuwste transactiedatum (`date`) met de eerder bekende `latest_transactiedatum`,
 * zet `has_unread_mutation = true` zodra er daadwerkelijk een nieuwe verkoop is geregistreerd,
 * en maakt in-app meldingen aan zonder de koopsom onnodig in te kopen.
 */
export async function processMutationBatch(params: {
  batchIndex: number;
  parcels: UncheckedParcelCandidate[];
  simulateMutation?: boolean;
}): Promise<BatchWorkerResult> {
  const repo = await getMonitoringRepository();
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
  let mutationsDetected = 0;
  let notificationsCreated = 0;
  const changedParcels: BatchWorkerResult["changedParcels"] = [];
  let simulatedOne = false;

  await Promise.all(
    params.parcels.map((candidate) =>
      limit(async () => {
        await waitForRateLimitSlot();

        const pingRes = await AltumTransactionService.ping({
          kadastraleAanduiding: candidate.kadastraleAanduiding,
          bagAdres: candidate.bagAdres,
          postcode: candidate.postcode ?? null,
          huisnummer: candidate.huisnummer ?? null,
        });

        let newTxDate =
          pingRes.latestTransactiedatum ??
          candidate.previousLatestTransactiedatum ??
          null;
        const prevTxDate =
          candidate.previousLatestTransactiedatum ??
          (candidate.previousActualiteit
            ? candidate.previousActualiteit.slice(0, 10)
            : null);

        let mutationDetected = false;
        if (prevTxDate && newTxDate && newTxDate > prevTxDate) {
          mutationDetected = true;
        }

        // Optionele simulatie-vlag voor het testen van de end-to-end mutatie- & digest-flow in mock-modus
        if (
          params.simulateMutation &&
          !mutationDetected &&
          !simulatedOne &&
          AltumTransactionService.getMode() === "mock"
        ) {
          simulatedOne = true;
          newTxDate = new Date().toISOString().slice(0, 10);
          mutationDetected = true;
        }

        const effectiveActualiteit = newTxDate
          ? `${newTxDate}T00:00:00.000Z`
          : (candidate.previousActualiteit ?? new Date().toISOString());

        const recorded = await repo.recordParcelCheckResult({
          parcelId: candidate.parcelId,
          kadastraleAanduiding: candidate.kadastraleAanduiding,
          bagAdres: candidate.bagAdres,
          newActualiteit: effectiveActualiteit,
          newLatestTransactiedatum: newTxDate,
          mutationDetected,
        });

        if (mutationDetected) {
          mutationsDetected++;
          notificationsCreated += recorded.notificationsCreated;
          changedParcels.push({
            kadastraleAanduiding: candidate.kadastraleAanduiding,
            previousActualiteit: prevTxDate,
            newActualiteit: newTxDate ?? effectiveActualiteit,
          });
        }
      })
    )
  );

  const durationMs = Math.max(1, Math.round(performance.now() - t0));
  const effectiveRatePerSec =
    Math.round((params.parcels.length / (durationMs / 1000)) * 10) / 10;

  return {
    batchIndex: params.batchIndex,
    checkedCount: params.parcels.length,
    mutationsDetected,
    notificationsCreated,
    changedParcels,
    durationMs,
    effectiveRatePerSec,
  };
}

/**
 * Stap 3: Bundelt alle ongelezen mutaties per gebruiker in één overzichtelijke
 * dagelijkse verzamelmail (Digest Alert) via Resend.
 */
export async function runDailyDigestDispatch(
  origin?: string
): Promise<DigestDispatchSummary> {
  const repo = await getMonitoringRepository();
  const userBundles = await repo.getUsersWithPendingDigestMutations();

  let emailsSent = 0;
  let emailsSkippedUnconfigured = 0;
  let sampleHtmlPreview: string | null = null;

  for (const bundle of userBundles) {
    const res = await sendMutationDigestEmail({
      to: bundle.email,
      recipientName: bundle.name,
      mutations: bundle.mutations,
      appUrl: origin,
    });

    if (!sampleHtmlPreview) {
      sampleHtmlPreview = res.htmlPreview;
    }

    if (res.sent) {
      emailsSent++;
    } else if (res.reason === "resend_unconfigured") {
      emailsSkippedUnconfigured++;
    }
  }

  return {
    usersWithMutations: userBundles.length,
    emailsSent,
    emailsSkippedUnconfigured,
    sampleHtmlPreview,
  };
}

/**
 * Stap 1 — Scheduler (dagelijks om 07:30):
 * 1. Selecteert unieke `parcel_id`'s uit `followed_parcels` waarvoor `last_checked_at < vandaag`.
 * 2. Groepeert in batches van 100.
 * 3. Plaatst batches op de Upstash QStash Fan-Out Queue (of verwerkt direct inline in demo/dev-modus).
 */
export async function runSchedulerFanOut(params: {
  origin?: string;
  forceRecheck?: boolean;
  simulateMutation?: boolean;
}): Promise<SchedulerRunSummary> {
  const repo = await getMonitoringRepository();
  const candidates = await repo.getUncheckedFollowedParcels(
    Boolean(params.forceRecheck)
  );
  const batches = chunkArray(candidates, MUTATION_BATCH_SIZE);

  const runId = `run_${crypto.randomBytes(5).toString("hex")}`;
  const startedAt = new Date().toISOString();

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
      });
      inlineResults.push(processed);
    }
  }

  let digestSummary: DigestDispatchSummary | null = null;
  if (usedQStash) {
    // Plan dagelijkse digest-worker ná verwerking van alle batches
    const delaySeconds = Math.min(300, Math.max(30, batches.length * 15));
    await enqueueDigestDispatch({ delaySeconds, origin: params.origin });
  } else {
    digestSummary = await runDailyDigestDispatch(params.origin);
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
  };

  saveLastSchedulerRun(summary);
  return summary;
}
