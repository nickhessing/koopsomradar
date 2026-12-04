/**
 * KoopsomRadar — Gedeelde types voor de professionele data- & notificatiepipeline.
 *
 * Architectuur:
 * 1. Per-bron watermarks (`parcel_source_state`) voor kosten- en API-efficiënt verversen.
 * 2. Onveranderlijke CDC-events (`parcel_events`) als centrale bron van waarheid voor historie.
 * 3. Gebruikersvoorkeuren (`notification_preferences`) voor slimme routering & ruisfiltering.
 * 4. Transactional Outbox (`notification_deliveries`) voor gegarandeerde exactly-once aflevering.
 * 5. Persistente `pipeline_runs` voor monitoring & auditability over serverless cold starts heen.
 */

export type DataSourceName =
  | "altum_ping"
  | "altum_woz"
  | "pdok_bag"
  | "ep_online";

export type SourceFetchStatus =
  | "ok"
  | "not_found"
  | "rate_limited"
  | "error"
  | "disabled";

export type ParcelEventType =
  | "transaction_detected"
  | "woz_updated"
  | "energielabel_changed"
  | "surface_area_changed";

export type EmailCadence =
  | "instant"
  | "daily_digest"
  | "weekly_digest"
  | "off";

export type DeliveryChannel = "in_app" | "email_instant" | "email_digest";

export type DeliveryStatus = "pending" | "sent" | "skipped" | "failed";

export interface NotificationPreferences {
  userId: string;
  inAppEnabled: boolean;
  emailCadence: EmailCadence;
  notifyTransactions: boolean;
  notifyWozUpdates: boolean;
  notifyEnergielabelChanges: boolean;
  notifyFollowedAreas: boolean;
  /** Minimale WOZ-wijziging (%) voordat een WOZ-melding wordt verstuurd (ruisfilter) */
  minWozChangePct: number;
  /** Optioneel beginuur stille uren in Europe/Amsterdam (0–23), bijv. 22 */
  quietHoursStart: number | null;
  /** Optioneel einduur stille uren in Europe/Amsterdam (0–23), bijv. 7 */
  quietHoursEnd: number | null;
  /** Voorkeursuur voor verzamelmail in CET/CEST (standaard 7 -> 07:30) */
  digestHourCet: number;
  updatedAt: string;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: Omit<
  NotificationPreferences,
  "userId" | "updatedAt"
> = {
  inAppEnabled: true,
  emailCadence: "daily_digest",
  notifyTransactions: true,
  notifyWozUpdates: true,
  notifyEnergielabelChanges: false,
  notifyFollowedAreas: true,
  minWozChangePct: 0,
  quietHoursStart: 22,
  quietHoursEnd: 7,
  digestHourCet: 7,
};

export interface NotificationPreferencesPatch {
  inAppEnabled?: boolean;
  emailCadence?: EmailCadence;
  notifyTransactions?: boolean;
  notifyWozUpdates?: boolean;
  notifyEnergielabelChanges?: boolean;
  notifyFollowedAreas?: boolean;
  minWozChangePct?: number;
  quietHoursStart?: number | null;
  quietHoursEnd?: number | null;
  digestHourCet?: number;
}

export interface DetectedParcelEvent {
  parcelId?: string;
  kadastraleAanduiding: string;
  bagAdres: string | null;
  eventType: ParcelEventType;
  /** Domeindatum (YYYY-MM-DD), bijv. transactiedatum of WOZ-peildatum */
  eventDate: string;
  /** Deterministische idempotency-sleutel om dubbele events bij retries uit te sluiten */
  dedupeKey: string;
  previousValue: Record<string, unknown> | null;
  newValue: Record<string, unknown>;
  source: DataSourceName | "kadaster";
}

export interface StoredParcelEvent extends DetectedParcelEvent {
  id: string;
  parcelId: string;
  detectedAt: string;
}

export interface SourceWatermarkUpsert {
  parcelId?: string;
  kadastraleAanduiding: string;
  source: DataSourceName;
  lastFetchedAt: string;
  changed: boolean;
  nextRefreshAt: string;
  contentHash: string | null;
  status: SourceFetchStatus;
  consecutiveFailures?: number;
  lastError?: string | null;
}

export interface PendingOutboxItem {
  deliveryId: string;
  userId: string;
  email: string;
  recipientName: string | null;
  channel: DeliveryChannel;
  eventId: string | null;
  parcelId: string | null;
  kadastraleAanduiding: string;
  bagAdres: string | null;
  eventType: ParcelEventType;
  eventDate: string;
  previousValue: Record<string, unknown> | null;
  newValue: Record<string, unknown>;
  attempts: number;
}

export interface PipelineRunRecord {
  id: string;
  pipelineName: string;
  triggerSource: string;
  status: "running" | "completed" | "partial" | "failed";
  itemsScanned: number;
  itemsUpdated: number;
  eventsEmitted: number;
  deliveriesSent: number;
  errorCount: number;
  metrics: Record<string, unknown>;
  startedAt: string;
  finishedAt: string | null;
}

export interface SourceFreshnessBucket {
  source: DataSourceName;
  trackedCount: number;
  freshCount: number;
  dueCount: number;
  errorCount: number;
}

export interface DataPlatformHealthSnapshot {
  sources: SourceFreshnessBucket[];
  pendingOutboxDeliveries: number;
  totalEventsLast30d: number;
  recentRuns: PipelineRunRecord[];
}
