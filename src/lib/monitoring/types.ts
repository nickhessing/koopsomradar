import type { DigestMutationItem } from "@/lib/email/resend";
import type { ParcelEventType } from "@/lib/pipeline/types";

export interface UncheckedParcelCandidate {
  parcelId: string;
  kadastraleAanduiding: string;
  bagAdres: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
  previousLatestTransactiedatum?: string | null;
  previousActualiteit: string | null;
  followerCount?: number;
  consecutiveFailures?: number;
}

export interface NotificationItem {
  id: string;
  userId: string;
  parcelId: string | null;
  kadastraleAanduiding: string | null;
  eventType?: ParcelEventType;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

export interface UserDigestBundle {
  userId: string;
  email: string;
  name: string | null;
  mutations: DigestMutationItem[];
}

export interface BatchWorkerResult {
  batchIndex: number;
  checkedCount: number;
  mutationsDetected: number;
  notificationsCreated: number;
  outboxDeliveriesEnqueued?: number;
  changedParcels: Array<{
    kadastraleAanduiding: string;
    previousActualiteit: string | null;
    newActualiteit: string;
  }>;
  durationMs: number;
  effectiveRatePerSec: number;
}

export interface DigestDispatchSummary {
  usersWithMutations: number;
  emailsSent: number;
  emailsSkippedUnconfigured: number;
  deliveriesProcessed?: number;
  sampleHtmlPreview: string | null;
}

export interface SchedulerRunSummary {
  runId: string;
  startedAt: string;
  queueMode: "qstash" | "inline";
  totalUniqueParcels: number;
  batchSize: number;
  batchesEnqueued: number;
  batchesProcessedInline: BatchWorkerResult[];
  digestSummary: DigestDispatchSummary | null;
  wozRefreshedCount?: number;
}
