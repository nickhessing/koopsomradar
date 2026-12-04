import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { checkDatabaseHealth, getDemoStore } from "@/lib/data/repository";
import { pushDemoNotification } from "@/lib/monitoring/repository";
import { formatDutchDate, formatEuro } from "@/lib/utils";
import {
  computeScheduledDeliveryTime,
  shouldNotifyUserForEvent,
} from "./refresh-policy";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type DataPlatformHealthSnapshot,
  type DataSourceName,
  type DeliveryChannel,
  type DetectedParcelEvent,
  type EmailCadence,
  type NotificationPreferences,
  type NotificationPreferencesPatch,
  type ParcelEventType,
  type PendingOutboxItem,
  type PipelineRunRecord,
  type SourceFreshnessBucket,
  type SourceWatermarkUpsert,
  type StoredParcelEvent,
} from "./types";

const NEUTRAL_TRANSACTION_TITLE =
  "Nieuwe kadastrale mutatie / transactie geregistreerd";

export interface EmitEventsSummary {
  eventsInserted: number;
  inAppNotificationsCreated: number;
  outboxDeliveriesEnqueued: number;
  instantDeliveriesEnqueued: number;
}

export interface DueSourceParcelCandidate {
  parcelId: string;
  kadastraleAanduiding: string;
  bagAdres: string | null;
  postcode: string | null;
  huisnummer: string | null;
  bagVerblijfsobjectId: string | null;
  previousLatestTransactiedatum: string | null;
  previousActualiteit: string | null;
  previousWozWaardeEuro: number | null;
  previousWozPeildatum: string | null;
  previousEnergielabel: string | null;
  previousEnergielabelGeldigTot: string | null;
  followerCount: number;
  consecutiveFailures: number;
}

export interface DeliveryOutcomeUpdate {
  deliveryId: string;
  status: "sent" | "failed" | "skipped";
  providerMessageId?: string | null;
  lastError?: string | null;
  retryScheduledFor?: string | null;
}

export interface PipelineRepository {
  upsertSourceWatermarksBulk(entries: SourceWatermarkUpsert[]): Promise<void>;
  getDueParcelsForSource(
    source: DataSourceName,
    options?: { limit?: number; forceRecheck?: boolean }
  ): Promise<DueSourceParcelCandidate[]>;
  emitEventsAndRouteNotifications(
    events: DetectedParcelEvent[]
  ): Promise<EmitEventsSummary>;
  listDueOutboxDeliveries(
    channels: DeliveryChannel[],
    options?: { forceIncludeFuture?: boolean; userId?: string }
  ): Promise<PendingOutboxItem[]>;
  markDeliveriesOutcome(updates: DeliveryOutcomeUpdate[]): Promise<void>;
  getNotificationPreferences(userId: string): Promise<NotificationPreferences>;
  updateNotificationPreferences(
    userId: string,
    patch: NotificationPreferencesPatch
  ): Promise<NotificationPreferences>;
  startPipelineRun(params: {
    pipelineName: string;
    triggerSource: string;
  }): Promise<string>;
  finishPipelineRun(params: {
    runId: string;
    status: "completed" | "partial" | "failed";
    itemsScanned: number;
    itemsUpdated: number;
    eventsEmitted: number;
    deliveriesSent: number;
    errorCount: number;
    metrics?: Record<string, unknown>;
  }): Promise<void>;
  getDataPlatformHealthSnapshot(): Promise<DataPlatformHealthSnapshot>;
  getParcelEventHistory(
    kadastraleAanduiding: string,
    limit?: number
  ): Promise<StoredParcelEvent[]>;
}

/**
 * Formuleert AVG- & Kadaster-veilige Nederlandse meldingstekst per event-type
 * (bevat nooit persoonsgegevens of eigenaarsnamen).
 */
export function buildNotificationCopyForEvent(event: DetectedParcelEvent): {
  title: string;
  message: string;
} {
  const locationLabel = event.bagAdres
    ? `${event.kadastraleAanduiding} (${event.bagAdres})`
    : event.kadastraleAanduiding;

  switch (event.eventType) {
    case "transaction_detected": {
      const dateLabel = formatDutchDate(event.eventDate);
      return {
        title: NEUTRAL_TRANSACTION_TITLE,
        message: `Voor perceel ${locationLabel} is een nieuwe kadastrale mutatie / transactie geregistreerd op ${dateLabel}. Open Mijn Omgeving om de koopsom op te halen (1 credit).`,
      };
    }

    case "woz_updated": {
      const nextVal =
        typeof event.newValue.wozWaardeEuro === "number"
          ? event.newValue.wozWaardeEuro
          : null;
      const deltaEuro =
        typeof event.newValue.deltaEuro === "number"
          ? event.newValue.deltaEuro
          : null;
      const deltaPct =
        typeof event.newValue.deltaPct === "number"
          ? event.newValue.deltaPct
          : null;
      const year = event.eventDate.slice(0, 4);
      const deltaStr =
        deltaEuro != null && deltaPct != null
          ? ` (${deltaEuro >= 0 ? "+" : ""}${formatEuro(deltaEuro)}, ${
              deltaPct >= 0 ? "+" : ""
            }${deltaPct.toFixed(1).replace(".", ",")}%)`
          : "";
      return {
        title: `Nieuwe WOZ-waarde vastgesteld (${year})`,
        message: `De WOZ-waarde voor ${locationLabel} (peildatum ${formatDutchDate(
          event.eventDate
        )}) is bijgewerkt naar ${
          nextVal != null ? formatEuro(nextVal) : "een nieuwe waarde"
        }${deltaStr}.`,
      };
    }

    case "energielabel_changed": {
      const prev = String(event.previousValue?.energielabel ?? "onbekend");
      const next = String(event.newValue.energielabel ?? "onbekend");
      return {
        title: `Energielabel gewijzigd (${prev} → ${next})`,
        message: `Voor ${locationLabel} is een nieuw officieel RVO-energielabel geregistreerd: ${prev} → ${next}.`,
      };
    }

    case "surface_area_changed":
      return {
        title: "BAG-kenmerken bijgewerkt",
        message: `De geregistreerde oppervlaktegegevens voor ${locationLabel} zijn bijgewerkt in de BAG.`,
      };
  }
}

function normalizeEmailCadence(raw: string | null | undefined): EmailCadence {
  if (
    raw === "instant" ||
    raw === "daily_digest" ||
    raw === "weekly_digest" ||
    raw === "off"
  ) {
    return raw;
  }
  return "daily_digest";
}

function normalizeEventType(raw: string | null | undefined): ParcelEventType {
  if (
    raw === "transaction_detected" ||
    raw === "woz_updated" ||
    raw === "energielabel_changed" ||
    raw === "surface_area_changed"
  ) {
    return raw;
  }
  return "transaction_detected";
}

// =============================================================================
// 1. Productie-implementatie: PostgreSQL 16 (Bulk UNNEST + Transactional Outbox)
// =============================================================================

class PrismaPipelineRepository implements PipelineRepository {
  async upsertSourceWatermarksBulk(
    entries: SourceWatermarkUpsert[]
  ): Promise<void> {
    if (entries.length === 0) return;

    // Dedupliceer per (code, source) zodat UNNEST geen conflict binnen één statement triggert
    const deduped = new Map<string, SourceWatermarkUpsert>();
    for (const entry of entries) {
      const code = entry.kadastraleAanduiding.trim().toUpperCase();
      if (!code) continue;
      deduped.set(`${code}::${entry.source}`, {
        ...entry,
        kadastraleAanduiding: code,
      });
    }
    const items = Array.from(deduped.values());
    if (items.length === 0) return;

    const codes = items.map((i) => i.kadastraleAanduiding);
    const sources = items.map((i) => i.source);
    const fetchedAts = items.map((i) => i.lastFetchedAt);
    const changedFlags = items.map((i) => i.changed);
    const nextRefreshAts = items.map((i) => i.nextRefreshAt);
    const hashes = items.map((i) => i.contentHash ?? null);
    const statuses = items.map((i) => i.status);
    const failures = items.map((i) =>
      i.status === "ok" ? 0 : Math.max(0, i.consecutiveFailures ?? 1)
    );
    const errors = items.map((i) => i.lastError ?? null);

    await prisma.$executeRaw`
      INSERT INTO parcel_source_state (
        parcel_id,
        source,
        last_fetched_at,
        last_changed_at,
        next_refresh_at,
        content_hash,
        status,
        consecutive_failures,
        last_error,
        updated_at
      )
      SELECT
        p.id,
        u.source,
        u.last_fetched_at::timestamptz,
        CASE WHEN u.changed THEN u.last_fetched_at::timestamptz ELSE NULL END,
        u.next_refresh_at::timestamptz,
        u.content_hash,
        u.status,
        u.consecutive_failures,
        u.last_error,
        NOW()
      FROM UNNEST(
        ${codes}::text[],
        ${sources}::text[],
        ${fetchedAts}::text[],
        ${changedFlags}::boolean[],
        ${nextRefreshAts}::text[],
        ${hashes}::text[],
        ${statuses}::text[],
        ${failures}::int[],
        ${errors}::text[]
      ) AS u(
        code,
        source,
        last_fetched_at,
        changed,
        next_refresh_at,
        content_hash,
        status,
        consecutive_failures,
        last_error
      )
      JOIN parcels p ON UPPER(p.kadastrale_aanduiding) = u.code
      ON CONFLICT (parcel_id, source) DO UPDATE SET
        last_fetched_at = EXCLUDED.last_fetched_at,
        last_changed_at = CASE
          WHEN EXCLUDED.last_changed_at IS NOT NULL THEN EXCLUDED.last_changed_at
          WHEN parcel_source_state.content_hash IS DISTINCT FROM EXCLUDED.content_hash
            AND EXCLUDED.content_hash IS NOT NULL
            THEN EXCLUDED.last_fetched_at
          ELSE parcel_source_state.last_changed_at
        END,
        next_refresh_at = EXCLUDED.next_refresh_at,
        content_hash = COALESCE(EXCLUDED.content_hash, parcel_source_state.content_hash),
        status = EXCLUDED.status,
        consecutive_failures = CASE
          WHEN EXCLUDED.status = 'ok' THEN 0
          ELSE parcel_source_state.consecutive_failures + 1
        END,
        last_error = CASE
          WHEN EXCLUDED.status = 'ok' THEN NULL
          ELSE EXCLUDED.last_error
        END,
        updated_at = NOW()
    `;
  }

  async getDueParcelsForSource(
    source: DataSourceName,
    options?: { limit?: number; forceRecheck?: boolean }
  ): Promise<DueSourceParcelCandidate[]> {
    const limit = Math.max(1, Math.min(2000, options?.limit ?? 500));
    const forceRecheck = Boolean(options?.forceRecheck);

    const rows = await prisma.$queryRaw<
      {
        parcel_id: string;
        kadastrale_aanduiding: string;
        bag_adres: string | null;
        postcode: string | null;
        huisnummer: string | null;
        bag_verblijfsobject_id: string | null;
        latest_transactiedatum: Date | null;
        actualiteit_rechtensituatie: Date | null;
        woz_waarde_euro: number | null;
        woz_peildatum: Date | null;
        energielabel: string | null;
        energielabel_geldig_tot: Date | null;
        follower_count: bigint;
        consecutive_failures: number | null;
      }[]
    >`
      SELECT
        p.id::text AS parcel_id,
        p.kadastrale_aanduiding,
        p.bag_adres,
        p.postcode,
        p.huisnummer,
        p.bag_verblijfsobject_id,
        p.latest_transactiedatum,
        p.actualiteit_rechtensituatie,
        p.woz_waarde_euro,
        p.woz_peildatum,
        p.energielabel,
        p.energielabel_geldig_tot,
        COUNT(DISTINCT fp.user_id)::bigint AS follower_count,
        COALESCE(pss.consecutive_failures, 0) AS consecutive_failures
      FROM followed_parcels fp
      JOIN parcels p ON p.id = fp.parcel_id
      LEFT JOIN parcel_source_state pss
        ON pss.parcel_id = p.id AND pss.source = ${source}
      WHERE (
          ${forceRecheck} = true
          OR pss.parcel_id IS NULL
          OR (pss.status <> 'disabled' AND pss.next_refresh_at <= NOW())
        )
      GROUP BY p.id, pss.parcel_id, pss.next_refresh_at, pss.consecutive_failures
      ORDER BY
        COUNT(DISTINCT fp.user_id) DESC,
        COALESCE(pss.next_refresh_at, to_timestamp(0)) ASC,
        p.kadastrale_aanduiding ASC
      LIMIT ${limit}
    `;

    return rows.map((r) => ({
      parcelId: r.parcel_id,
      kadastraleAanduiding: r.kadastrale_aanduiding,
      bagAdres: r.bag_adres,
      postcode: r.postcode,
      huisnummer: r.huisnummer,
      bagVerblijfsobjectId: r.bag_verblijfsobject_id,
      previousLatestTransactiedatum:
        r.latest_transactiedatum?.toISOString().slice(0, 10) ?? null,
      previousActualiteit: r.actualiteit_rechtensituatie?.toISOString() ?? null,
      previousWozWaardeEuro: r.woz_waarde_euro,
      previousWozPeildatum:
        r.woz_peildatum?.toISOString().slice(0, 10) ?? null,
      previousEnergielabel: r.energielabel,
      previousEnergielabelGeldigTot:
        r.energielabel_geldig_tot?.toISOString().slice(0, 10) ?? null,
      followerCount: Number(r.follower_count ?? 1),
      consecutiveFailures: Number(r.consecutive_failures ?? 0),
    }));
  }

  async emitEventsAndRouteNotifications(
    events: DetectedParcelEvent[]
  ): Promise<EmitEventsSummary> {
    if (events.length === 0) {
      return {
        eventsInserted: 0,
        inAppNotificationsCreated: 0,
        outboxDeliveriesEnqueued: 0,
        instantDeliveriesEnqueued: 0,
      };
    }

    // Dedupliceer op dedupeKey vóór de transactie
    const uniqueByKey = new Map<string, DetectedParcelEvent>();
    for (const ev of events) {
      if (!uniqueByKey.has(ev.dedupeKey)) {
        uniqueByKey.set(ev.dedupeKey, {
          ...ev,
          kadastraleAanduiding: ev.kadastraleAanduiding.trim().toUpperCase(),
        });
      }
    }
    const dedupedEvents = Array.from(uniqueByKey.values());
    const now = new Date();

    return prisma.$transaction(async (tx) => {
      // 1. Bulk insert in parcel_events (ON CONFLICT DO NOTHING -> strikt idempotent!)
      const codes = dedupedEvents.map((e) => e.kadastraleAanduiding);
      const types = dedupedEvents.map((e) => e.eventType);
      const dates = dedupedEvents.map((e) => e.eventDate);
      const keys = dedupedEvents.map((e) => e.dedupeKey);
      const prevJsons = dedupedEvents.map((e) =>
        e.previousValue ? JSON.stringify(e.previousValue) : null
      );
      const newJsons = dedupedEvents.map((e) => JSON.stringify(e.newValue));
      const sources = dedupedEvents.map((e) => e.source);

      const insertedRows = await tx.$queryRaw<
        {
          id: string;
          parcel_id: string;
          kadastrale_aanduiding: string;
          bag_adres: string | null;
          dedupe_key: string;
        }[]
      >`
        WITH inserted AS (
          INSERT INTO parcel_events (
            parcel_id,
            event_type,
            event_date,
            dedupe_key,
            previous_value,
            new_value,
            source,
            detected_at
          )
          SELECT
            p.id,
            u.event_type,
            u.event_date::date,
            u.dedupe_key,
            u.prev_json::jsonb,
            u.new_json::jsonb,
            u.source,
            NOW()
          FROM UNNEST(
            ${codes}::text[],
            ${types}::text[],
            ${dates}::text[],
            ${keys}::text[],
            ${prevJsons}::text[],
            ${newJsons}::text[],
            ${sources}::text[]
          ) AS u(code, event_type, event_date, dedupe_key, prev_json, new_json, source)
          JOIN parcels p ON UPPER(p.kadastrale_aanduiding) = u.code
          ON CONFLICT (dedupe_key) DO NOTHING
          RETURNING id, parcel_id, dedupe_key
        )
        SELECT
          ins.id::text AS id,
          ins.parcel_id::text AS parcel_id,
          p.kadastrale_aanduiding,
          p.bag_adres,
          ins.dedupe_key
        FROM inserted ins
        JOIN parcels p ON p.id = ins.parcel_id
      `;

      if (insertedRows.length === 0) {
        return {
          eventsInserted: 0,
          inAppNotificationsCreated: 0,
          outboxDeliveriesEnqueued: 0,
          instantDeliveriesEnqueued: 0,
        };
      }

      const insertedByKey = new Map(insertedRows.map((r) => [r.dedupe_key, r]));
      const parcelIds = Array.from(
        new Set(insertedRows.map((r) => r.parcel_id))
      );

      // 2. Markeer directe volgers met `has_unread_mutation = true` voor transactie-events
      const txParcelIds = Array.from(
        new Set(
          dedupedEvents
            .filter(
              (e) =>
                e.eventType === "transaction_detected" &&
                insertedByKey.has(e.dedupeKey)
            )
            .map((e) => insertedByKey.get(e.dedupeKey)!.parcel_id)
        )
      );

      if (txParcelIds.length > 0) {
        await tx.$executeRaw`
          UPDATE followed_parcels
          SET has_unread_mutation = true
          WHERE parcel_id = ANY(${txParcelIds}::uuid[])
        `;
      }

      // 3. Haal alle volgers + hun meldingsvoorkeuren op in 1 enkele JOIN-query
      const followerRows = await tx.$queryRaw<
        {
          parcel_id: string;
          user_id: string;
          in_app_enabled: boolean | null;
          email_cadence: string | null;
          notify_transactions: boolean | null;
          notify_woz_updates: boolean | null;
          notify_energielabel_changes: boolean | null;
          notify_followed_areas: boolean | null;
          min_woz_change_pct: number | null;
          quiet_hours_start: number | null;
          quiet_hours_end: number | null;
          digest_hour_cet: number | null;
        }[]
      >`
        SELECT
          fp.parcel_id::text AS parcel_id,
          fp.user_id::text AS user_id,
          np.in_app_enabled,
          np.email_cadence,
          np.notify_transactions,
          np.notify_woz_updates,
          np.notify_energielabel_changes,
          np.notify_followed_areas,
          np.min_woz_change_pct,
          np.quiet_hours_start,
          np.quiet_hours_end,
          np.digest_hour_cet
        FROM followed_parcels fp
        LEFT JOIN notification_preferences np ON np.user_id = fp.user_id
        WHERE fp.parcel_id = ANY(${parcelIds}::uuid[])
      `;

      const followersByParcel = new Map<string, typeof followerRows>();
      for (const row of followerRows) {
        const list = followersByParcel.get(row.parcel_id);
        if (list) list.push(row);
        else followersByParcel.set(row.parcel_id, [row]);
      }

      // 4. Bouw bulk arrays voor in-app meldingen + transactional outbox deliveries
      const notifUserIds: string[] = [];
      const notifParcelIds: string[] = [];
      const notifEventIds: string[] = [];
      const notifEventTypes: string[] = [];
      const notifDedupeKeys: string[] = [];
      const notifTitles: string[] = [];
      const notifMessages: string[] = [];

      const delUserIds: string[] = [];
      const delEventIds: string[] = [];
      const delParcelIds: string[] = [];
      const delChannels: string[] = [];
      const delDedupeKeys: string[] = [];
      const delScheduledFors: string[] = [];
      let instantCount = 0;

      for (const ev of dedupedEvents) {
        const inserted = insertedByKey.get(ev.dedupeKey);
        if (!inserted) continue;

        const recipients = followersByParcel.get(inserted.parcel_id) ?? [];
        if (recipients.length === 0) continue;

        const enrichedEvent: DetectedParcelEvent = {
          ...ev,
          parcelId: inserted.parcel_id,
          bagAdres: ev.bagAdres ?? inserted.bag_adres,
        };
        const copy = buildNotificationCopyForEvent(enrichedEvent);

        for (const rec of recipients) {
          const prefs: NotificationPreferences = {
            userId: rec.user_id,
            inAppEnabled:
              rec.in_app_enabled ?? DEFAULT_NOTIFICATION_PREFERENCES.inAppEnabled,
            emailCadence: normalizeEmailCadence(
              rec.email_cadence ?? DEFAULT_NOTIFICATION_PREFERENCES.emailCadence
            ),
            notifyTransactions:
              rec.notify_transactions ??
              DEFAULT_NOTIFICATION_PREFERENCES.notifyTransactions,
            notifyWozUpdates:
              rec.notify_woz_updates ??
              DEFAULT_NOTIFICATION_PREFERENCES.notifyWozUpdates,
            notifyEnergielabelChanges:
              rec.notify_energielabel_changes ??
              DEFAULT_NOTIFICATION_PREFERENCES.notifyEnergielabelChanges,
            notifyFollowedAreas:
              rec.notify_followed_areas ??
              DEFAULT_NOTIFICATION_PREFERENCES.notifyFollowedAreas,
            minWozChangePct:
              rec.min_woz_change_pct ??
              DEFAULT_NOTIFICATION_PREFERENCES.minWozChangePct,
            quietHoursStart:
              rec.quiet_hours_start !== undefined
                ? rec.quiet_hours_start
                : DEFAULT_NOTIFICATION_PREFERENCES.quietHoursStart,
            quietHoursEnd:
              rec.quiet_hours_end !== undefined
                ? rec.quiet_hours_end
                : DEFAULT_NOTIFICATION_PREFERENCES.quietHoursEnd,
            digestHourCet:
              rec.digest_hour_cet ??
              DEFAULT_NOTIFICATION_PREFERENCES.digestHourCet,
            updatedAt: now.toISOString(),
          };

          if (!shouldNotifyUserForEvent(enrichedEvent, prefs)) {
            continue;
          }

          if (prefs.inAppEnabled) {
            notifUserIds.push(rec.user_id);
            notifParcelIds.push(inserted.parcel_id);
            notifEventIds.push(inserted.id);
            notifEventTypes.push(enrichedEvent.eventType);
            notifDedupeKeys.push(`in_app:${rec.user_id}:${ev.dedupeKey}`);
            notifTitles.push(copy.title);
            notifMessages.push(copy.message);
          }

          if (prefs.emailCadence !== "off") {
            const channel: DeliveryChannel =
              prefs.emailCadence === "instant"
                ? "email_instant"
                : "email_digest";
            const scheduledFor = computeScheduledDeliveryTime(
              now,
              prefs.emailCadence,
              prefs
            );
            delUserIds.push(rec.user_id);
            delEventIds.push(inserted.id);
            delParcelIds.push(inserted.parcel_id);
            delChannels.push(channel);
            delDedupeKeys.push(`email:${rec.user_id}:${ev.dedupeKey}`);
            delScheduledFors.push(scheduledFor.toISOString());
            if (channel === "email_instant") instantCount++;
          }
        }
      }

      let inAppCreated = 0;
      if (notifUserIds.length > 0) {
        const res = await tx.$executeRaw`
          INSERT INTO notifications (
            user_id,
            parcel_id,
            event_id,
            event_type,
            dedupe_key,
            title,
            message,
            is_read
          )
          SELECT
            u.user_id::uuid,
            u.parcel_id::uuid,
            u.event_id::uuid,
            u.event_type,
            u.dedupe_key,
            u.title,
            u.message,
            false
          FROM UNNEST(
            ${notifUserIds}::text[],
            ${notifParcelIds}::text[],
            ${notifEventIds}::text[],
            ${notifEventTypes}::text[],
            ${notifDedupeKeys}::text[],
            ${notifTitles}::text[],
            ${notifMessages}::text[]
          ) AS u(user_id, parcel_id, event_id, event_type, dedupe_key, title, message)
          ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
        `;
        inAppCreated = Number(res);
      }

      let outboxEnqueued = 0;
      if (delUserIds.length > 0) {
        const res = await tx.$executeRaw`
          INSERT INTO notification_deliveries (
            user_id,
            event_id,
            parcel_id,
            channel,
            dedupe_key,
            status,
            scheduled_for
          )
          SELECT
            u.user_id::uuid,
            u.event_id::uuid,
            u.parcel_id::uuid,
            u.channel,
            u.dedupe_key,
            'pending',
            u.scheduled_for::timestamptz
          FROM UNNEST(
            ${delUserIds}::text[],
            ${delEventIds}::text[],
            ${delParcelIds}::text[],
            ${delChannels}::text[],
            ${delDedupeKeys}::text[],
            ${delScheduledFors}::text[]
          ) AS u(user_id, event_id, parcel_id, channel, dedupe_key, scheduled_for)
          ON CONFLICT (dedupe_key) DO NOTHING
        `;
        outboxEnqueued = Number(res);
      }

      return {
        eventsInserted: insertedRows.length,
        inAppNotificationsCreated: inAppCreated,
        outboxDeliveriesEnqueued: outboxEnqueued,
        instantDeliveriesEnqueued: instantCount,
      };
    });
  }

  async listDueOutboxDeliveries(
    channels: DeliveryChannel[],
    options?: { forceIncludeFuture?: boolean; userId?: string }
  ): Promise<PendingOutboxItem[]> {
    if (channels.length === 0) return [];
    const forceFuture = Boolean(options?.forceIncludeFuture);
    const userIdFilter = options?.userId ?? null;

    const rows = await prisma.$queryRaw<
      {
        delivery_id: string;
        user_id: string;
        email: string;
        recipient_name: string | null;
        channel: string;
        event_id: string | null;
        parcel_id: string | null;
        kadastrale_aanduiding: string;
        bag_adres: string | null;
        event_type: string;
        event_date: Date;
        previous_value: unknown;
        new_value: unknown;
        attempts: number;
      }[]
    >`
      SELECT
        nd.id::text AS delivery_id,
        nd.user_id::text AS user_id,
        COALESCE(bp.billing_email, u.email) AS email,
        u.name AS recipient_name,
        nd.channel,
        nd.event_id::text AS event_id,
        nd.parcel_id::text AS parcel_id,
        p.kadastrale_aanduiding,
        p.bag_adres,
        pe.event_type,
        pe.event_date,
        pe.previous_value,
        pe.new_value,
        nd.attempts
      FROM notification_deliveries nd
      JOIN users u ON u.id = nd.user_id
      LEFT JOIN billing_profiles bp ON bp.user_id = u.id
      JOIN parcel_events pe ON pe.id = nd.event_id
      JOIN parcels p ON p.id = pe.parcel_id
      WHERE nd.status = 'pending'
        AND nd.channel = ANY(${channels}::text[])
        AND (${forceFuture} = true OR nd.scheduled_for <= NOW())
        AND (${userIdFilter}::text IS NULL OR nd.user_id::text = ${userIdFilter})
      ORDER BY nd.user_id, pe.detected_at DESC
      LIMIT 500
    `;

    return rows.map((r) => ({
      deliveryId: r.delivery_id,
      userId: r.user_id,
      email: r.email,
      recipientName: r.recipient_name,
      channel: r.channel as DeliveryChannel,
      eventId: r.event_id,
      parcelId: r.parcel_id,
      kadastraleAanduiding: r.kadastrale_aanduiding,
      bagAdres: r.bag_adres,
      eventType: normalizeEventType(r.event_type),
      eventDate: r.event_date.toISOString().slice(0, 10),
      previousValue:
        r.previous_value && typeof r.previous_value === "object"
          ? (r.previous_value as Record<string, unknown>)
          : null,
      newValue:
        r.new_value && typeof r.new_value === "object"
          ? (r.new_value as Record<string, unknown>)
          : {},
      attempts: r.attempts,
    }));
  }

  async markDeliveriesOutcome(updates: DeliveryOutcomeUpdate[]): Promise<void> {
    if (updates.length === 0) return;

    const ids = updates.map((u) => u.deliveryId);
    const statuses = updates.map((u) => u.status);
    const providerIds = updates.map((u) => u.providerMessageId ?? null);
    const errors = updates.map((u) => u.lastError ?? null);
    const retrySchedules = updates.map((u) => u.retryScheduledFor ?? null);

    await prisma.$executeRaw`
      UPDATE notification_deliveries nd
      SET
        attempts = nd.attempts + 1,
        status = CASE
          WHEN u.status = 'failed' AND nd.attempts + 1 < 3 THEN 'pending'
          ELSE u.status
        END,
        sent_at = CASE WHEN u.status = 'sent' THEN NOW() ELSE nd.sent_at END,
        provider_message_id = COALESCE(u.provider_message_id, nd.provider_message_id),
        last_error = u.last_error,
        scheduled_for = COALESCE(u.retry_scheduled_for::timestamptz, nd.scheduled_for)
      FROM UNNEST(
        ${ids}::text[],
        ${statuses}::text[],
        ${providerIds}::text[],
        ${errors}::text[],
        ${retrySchedules}::text[]
      ) AS u(id, status, provider_message_id, last_error, retry_scheduled_for)
      WHERE nd.id = u.id::uuid
    `;
  }

  async getNotificationPreferences(
    userId: string
  ): Promise<NotificationPreferences> {
    const row = await prisma.notificationPreference.findUnique({
      where: { userId },
    });
    if (!row) {
      return {
        userId,
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        updatedAt: new Date().toISOString(),
      };
    }
    return {
      userId: row.userId,
      inAppEnabled: row.inAppEnabled,
      emailCadence: normalizeEmailCadence(row.emailCadence),
      notifyTransactions: row.notifyTransactions,
      notifyWozUpdates: row.notifyWozUpdates,
      notifyEnergielabelChanges: row.notifyEnergielabelChanges,
      notifyFollowedAreas: row.notifyFollowedAreas,
      minWozChangePct: row.minWozChangePct,
      quietHoursStart: row.quietHoursStart,
      quietHoursEnd: row.quietHoursEnd,
      digestHourCet: row.digestHourCet,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async updateNotificationPreferences(
    userId: string,
    patch: NotificationPreferencesPatch
  ): Promise<NotificationPreferences> {
    const current = await this.getNotificationPreferences(userId);
    const next = {
      inAppEnabled: patch.inAppEnabled ?? current.inAppEnabled,
      emailCadence: patch.emailCadence ?? current.emailCadence,
      notifyTransactions:
        patch.notifyTransactions ?? current.notifyTransactions,
      notifyWozUpdates: patch.notifyWozUpdates ?? current.notifyWozUpdates,
      notifyEnergielabelChanges:
        patch.notifyEnergielabelChanges ?? current.notifyEnergielabelChanges,
      notifyFollowedAreas:
        patch.notifyFollowedAreas ?? current.notifyFollowedAreas,
      minWozChangePct: Math.max(
        0,
        Math.min(100, patch.minWozChangePct ?? current.minWozChangePct)
      ),
      quietHoursStart:
        patch.quietHoursStart !== undefined
          ? patch.quietHoursStart
          : current.quietHoursStart,
      quietHoursEnd:
        patch.quietHoursEnd !== undefined
          ? patch.quietHoursEnd
          : current.quietHoursEnd,
      digestHourCet: Math.max(
        0,
        Math.min(23, patch.digestHourCet ?? current.digestHourCet)
      ),
    };

    const saved = await prisma.notificationPreference.upsert({
      where: { userId },
      create: {
        userId,
        ...next,
        updatedAt: new Date(),
      },
      update: {
        ...next,
        updatedAt: new Date(),
      },
    });

    return {
      userId: saved.userId,
      inAppEnabled: saved.inAppEnabled,
      emailCadence: normalizeEmailCadence(saved.emailCadence),
      notifyTransactions: saved.notifyTransactions,
      notifyWozUpdates: saved.notifyWozUpdates,
      notifyEnergielabelChanges: saved.notifyEnergielabelChanges,
      notifyFollowedAreas: saved.notifyFollowedAreas,
      minWozChangePct: saved.minWozChangePct,
      quietHoursStart: saved.quietHoursStart,
      quietHoursEnd: saved.quietHoursEnd,
      digestHourCet: saved.digestHourCet,
      updatedAt: saved.updatedAt.toISOString(),
    };
  }

  async startPipelineRun(params: {
    pipelineName: string;
    triggerSource: string;
  }): Promise<string> {
    const row = await prisma.pipelineRun.create({
      data: {
        pipelineName: params.pipelineName,
        triggerSource: params.triggerSource,
        status: "running",
      },
      select: { id: true },
    });
    return row.id;
  }

  async finishPipelineRun(params: {
    runId: string;
    status: "completed" | "partial" | "failed";
    itemsScanned: number;
    itemsUpdated: number;
    eventsEmitted: number;
    deliveriesSent: number;
    errorCount: number;
    metrics?: Record<string, unknown>;
  }): Promise<void> {
    await prisma.pipelineRun.update({
      where: { id: params.runId },
      data: {
        status: params.status,
        itemsScanned: params.itemsScanned,
        itemsUpdated: params.itemsUpdated,
        eventsEmitted: params.eventsEmitted,
        deliveriesSent: params.deliveriesSent,
        errorCount: params.errorCount,
        metricsJson: (params.metrics ?? {}) as object,
        finishedAt: new Date(),
      },
    });
  }

  async getDataPlatformHealthSnapshot(): Promise<DataPlatformHealthSnapshot> {
    const [sourceRows, pendingRows, eventCountRows, recentRunRows] =
      await Promise.all([
        prisma.$queryRaw<
          {
            source: string;
            tracked_count: bigint;
            fresh_count: bigint;
            due_count: bigint;
            error_count: bigint;
          }[]
        >`
          SELECT
            source,
            COUNT(*)::bigint AS tracked_count,
            COUNT(*) FILTER (WHERE status = 'ok' AND next_refresh_at > NOW())::bigint AS fresh_count,
            COUNT(*) FILTER (WHERE status <> 'disabled' AND next_refresh_at <= NOW())::bigint AS due_count,
            COUNT(*) FILTER (WHERE status IN ('error', 'rate_limited'))::bigint AS error_count
          FROM parcel_source_state
          GROUP BY source
          ORDER BY source ASC
        `,
        prisma.$queryRaw<{ cnt: bigint }[]>`
          SELECT COUNT(*)::bigint AS cnt
          FROM notification_deliveries
          WHERE status = 'pending'
        `,
        prisma.$queryRaw<{ cnt: bigint }[]>`
          SELECT COUNT(*)::bigint AS cnt
          FROM parcel_events
          WHERE detected_at >= NOW() - INTERVAL '30 days'
        `,
        prisma.pipelineRun.findMany({
          orderBy: { startedAt: "desc" },
          take: 8,
        }),
      ]);

    const bySource = new Map(
      sourceRows.map((r) => [
        r.source,
        {
          source: r.source as DataSourceName,
          trackedCount: Number(r.tracked_count),
          freshCount: Number(r.fresh_count),
          dueCount: Number(r.due_count),
          errorCount: Number(r.error_count),
        },
      ])
    );

    const allSources: DataSourceName[] = [
      "altum_ping",
      "altum_woz",
      "pdok_bag",
      "ep_online",
    ];
    const sources: SourceFreshnessBucket[] = allSources.map(
      (s) =>
        bySource.get(s) ?? {
          source: s,
          trackedCount: 0,
          freshCount: 0,
          dueCount: 0,
          errorCount: 0,
        }
    );

    return {
      sources,
      pendingOutboxDeliveries: Number(pendingRows[0]?.cnt ?? 0),
      totalEventsLast30d: Number(eventCountRows[0]?.cnt ?? 0),
      recentRuns: recentRunRows.map((r) => ({
        id: r.id,
        pipelineName: r.pipelineName,
        triggerSource: r.triggerSource,
        status: r.status as PipelineRunRecord["status"],
        itemsScanned: r.itemsScanned,
        itemsUpdated: r.itemsUpdated,
        eventsEmitted: r.eventsEmitted,
        deliveriesSent: r.deliveriesSent,
        errorCount: r.errorCount,
        metrics:
          r.metricsJson && typeof r.metricsJson === "object"
            ? (r.metricsJson as Record<string, unknown>)
            : {},
        startedAt: r.startedAt.toISOString(),
        finishedAt: r.finishedAt?.toISOString() ?? null,
      })),
    };
  }

  async getParcelEventHistory(
    kadastraleAanduiding: string,
    limit = 25
  ): Promise<StoredParcelEvent[]> {
    const code = kadastraleAanduiding.trim().toUpperCase();
    const rows = await prisma.$queryRaw<
      {
        id: string;
        parcel_id: string;
        kadastrale_aanduiding: string;
        bag_adres: string | null;
        event_type: string;
        event_date: Date;
        dedupe_key: string;
        previous_value: unknown;
        new_value: unknown;
        source: string;
        detected_at: Date;
      }[]
    >`
      SELECT
        pe.id::text AS id,
        pe.parcel_id::text AS parcel_id,
        p.kadastrale_aanduiding,
        p.bag_adres,
        pe.event_type,
        pe.event_date,
        pe.dedupe_key,
        pe.previous_value,
        pe.new_value,
        pe.source,
        pe.detected_at
      FROM parcel_events pe
      JOIN parcels p ON p.id = pe.parcel_id
      WHERE UPPER(p.kadastrale_aanduiding) = ${code}
      ORDER BY pe.event_date DESC, pe.detected_at DESC
      LIMIT ${Math.max(1, Math.min(100, limit))}
    `;

    return rows.map((r) => ({
      id: r.id,
      parcelId: r.parcel_id,
      kadastraleAanduiding: r.kadastrale_aanduiding,
      bagAdres: r.bag_adres,
      eventType: normalizeEventType(r.event_type),
      eventDate: r.event_date.toISOString().slice(0, 10),
      dedupeKey: r.dedupe_key,
      previousValue:
        r.previous_value && typeof r.previous_value === "object"
          ? (r.previous_value as Record<string, unknown>)
          : null,
      newValue:
        r.new_value && typeof r.new_value === "object"
          ? (r.new_value as Record<string, unknown>)
          : {},
      source: r.source as StoredParcelEvent["source"],
      detectedAt: r.detected_at.toISOString(),
    }));
  }
}

// =============================================================================
// 2. Demo-Fallback (volledig synchroon met InMemoryDemoStore)
// =============================================================================

interface DemoPipelineState {
  watermarks: Map<string, SourceWatermarkUpsert>;
  eventsByDedupeKey: Map<string, StoredParcelEvent>;
  prefsByUser: Map<string, NotificationPreferences>;
  deliveriesByDedupeKey: Map<
    string,
    PendingOutboxItem & {
      status: "pending" | "sent" | "skipped" | "failed";
      scheduledFor: string;
      sentAt: string | null;
      providerMessageId: string | null;
      lastError: string | null;
    }
  >;
  runs: PipelineRunRecord[];
  emittedNotificationKeys: Set<string>;
}

const globalForDemoPipeline = globalThis as unknown as {
  koopsomDemoPipeline?: DemoPipelineState;
};

function getDemoPipelineState(): DemoPipelineState {
  if (!globalForDemoPipeline.koopsomDemoPipeline) {
    globalForDemoPipeline.koopsomDemoPipeline = {
      watermarks: new Map(),
      eventsByDedupeKey: new Map(),
      prefsByUser: new Map(),
      deliveriesByDedupeKey: new Map(),
      runs: [],
      emittedNotificationKeys: new Set(),
    };
  }
  return globalForDemoPipeline.koopsomDemoPipeline;
}

class InMemoryDemoPipelineRepository implements PipelineRepository {
  async upsertSourceWatermarksBulk(
    entries: SourceWatermarkUpsert[]
  ): Promise<void> {
    const state = getDemoPipelineState();
    for (const entry of entries) {
      const code = entry.kadastraleAanduiding.trim().toUpperCase();
      state.watermarks.set(`${code}::${entry.source}`, {
        ...entry,
        kadastraleAanduiding: code,
      });
    }
  }

  async getDueParcelsForSource(
    source: DataSourceName,
    options?: { limit?: number; forceRecheck?: boolean }
  ): Promise<DueSourceParcelCandidate[]> {
    const store = getDemoStore();
    const state = getDemoPipelineState();
    const nowMs = Date.now();
    const followerCounts = new Map<string, number>();

    for (const user of store.usersById.values()) {
      for (const code of user.followed.keys()) {
        followerCounts.set(code, (followerCounts.get(code) ?? 0) + 1);
      }
    }

    const candidates: DueSourceParcelCandidate[] = [];
    for (const [code, followerCount] of followerCounts.entries()) {
      const parcel = store.parcelsByCode.get(code);
      if (!parcel) continue;
      const wm = state.watermarks.get(`${code.toUpperCase()}::${source}`);
      if (
        !options?.forceRecheck &&
        wm &&
        wm.status !== "disabled" &&
        Date.parse(wm.nextRefreshAt) > nowMs
      ) {
        continue;
      }
      candidates.push({
        parcelId: parcel.id,
        kadastraleAanduiding: parcel.kadastraleAanduiding,
        bagAdres: parcel.bagAdres,
        postcode: parcel.postcode,
        huisnummer: parcel.huisnummer,
        bagVerblijfsobjectId: parcel.bagVerblijfsobjectId,
        previousLatestTransactiedatum: parcel.latestTransactiedatum,
        previousActualiteit: parcel.actualiteitRechtensituatie,
        previousWozWaardeEuro: parcel.wozWaardeEuro,
        previousWozPeildatum: parcel.wozPeildatum,
        previousEnergielabel: parcel.energielabel,
        previousEnergielabelGeldigTot: parcel.energielabelGeldigTot,
        followerCount,
        consecutiveFailures: wm?.consecutiveFailures ?? 0,
      });
    }

    candidates.sort(
      (a, b) =>
        b.followerCount - a.followerCount ||
        a.kadastraleAanduiding.localeCompare(b.kadastraleAanduiding)
    );
    return candidates.slice(0, options?.limit ?? 500);
  }

  async emitEventsAndRouteNotifications(
    events: DetectedParcelEvent[]
  ): Promise<EmitEventsSummary> {
    const store = getDemoStore();
    const state = getDemoPipelineState();
    const now = new Date();
    const nowIso = now.toISOString();

    let eventsInserted = 0;
    let inAppCreated = 0;
    let outboxEnqueued = 0;
    let instantEnqueued = 0;

    for (const ev of events) {
      if (state.eventsByDedupeKey.has(ev.dedupeKey)) continue;
      const code = ev.kadastraleAanduiding.trim().toUpperCase();
      const parcel = store.parcelsByCode.get(code);
      if (!parcel) continue;

      const stored: StoredParcelEvent = {
        ...ev,
        id: crypto.randomUUID(),
        parcelId: parcel.id,
        kadastraleAanduiding: code,
        bagAdres: ev.bagAdres ?? parcel.bagAdres,
        detectedAt: nowIso,
      };
      state.eventsByDedupeKey.set(ev.dedupeKey, stored);
      eventsInserted++;

      for (const user of store.usersById.values()) {
        const follow = user.followed.get(code);
        if (!follow) continue;

        if (ev.eventType === "transaction_detected") {
          follow.hasUnreadMutation = true;
        }

        const prefs = await this.getNotificationPreferences(user.id);
        if (!shouldNotifyUserForEvent(stored, prefs)) continue;

        if (prefs.inAppEnabled) {
          const notifKey = `in_app:${user.id}:${ev.dedupeKey}`;
          if (!state.emittedNotificationKeys.has(notifKey)) {
            state.emittedNotificationKeys.add(notifKey);
            const copy = buildNotificationCopyForEvent(stored);
            pushDemoNotification(user.id, {
              id: crypto.randomUUID(),
              userId: user.id,
              parcelId: parcel.id,
              kadastraleAanduiding: code,
              eventType: stored.eventType,
              title: copy.title,
              message: copy.message,
              isRead: false,
              createdAt: nowIso,
            });
            inAppCreated++;
          }
        }

        if (prefs.emailCadence !== "off") {
          const delKey = `email:${user.id}:${ev.dedupeKey}`;
          if (!state.deliveriesByDedupeKey.has(delKey)) {
            const channel: DeliveryChannel =
              prefs.emailCadence === "instant"
                ? "email_instant"
                : "email_digest";
            const scheduledFor = computeScheduledDeliveryTime(
              now,
              prefs.emailCadence,
              prefs
            );
            state.deliveriesByDedupeKey.set(delKey, {
              deliveryId: crypto.randomUUID(),
              userId: user.id,
              email: user.email,
              recipientName: user.name,
              channel,
              eventId: stored.id,
              parcelId: parcel.id,
              kadastraleAanduiding: code,
              bagAdres: stored.bagAdres,
              eventType: stored.eventType,
              eventDate: stored.eventDate,
              previousValue: stored.previousValue,
              newValue: stored.newValue,
              attempts: 0,
              status: "pending",
              scheduledFor: scheduledFor.toISOString(),
              sentAt: null,
              providerMessageId: null,
              lastError: null,
            });
            outboxEnqueued++;
            if (channel === "email_instant") instantEnqueued++;
          }
        }
      }
    }

    return {
      eventsInserted,
      inAppNotificationsCreated: inAppCreated,
      outboxDeliveriesEnqueued: outboxEnqueued,
      instantDeliveriesEnqueued: instantEnqueued,
    };
  }

  async listDueOutboxDeliveries(
    channels: DeliveryChannel[],
    options?: { forceIncludeFuture?: boolean; userId?: string }
  ): Promise<PendingOutboxItem[]> {
    const state = getDemoPipelineState();
    const channelSet = new Set(channels);
    const nowMs = Date.now();
    const out: PendingOutboxItem[] = [];

    for (const d of state.deliveriesByDedupeKey.values()) {
      if (d.status !== "pending") continue;
      if (!channelSet.has(d.channel)) continue;
      if (options?.userId && d.userId !== options.userId) continue;
      if (!options?.forceIncludeFuture && Date.parse(d.scheduledFor) > nowMs) {
        continue;
      }
      out.push(d);
    }
    return out;
  }

  async markDeliveriesOutcome(updates: DeliveryOutcomeUpdate[]): Promise<void> {
    const state = getDemoPipelineState();
    const byId = new Map(updates.map((u) => [u.deliveryId, u]));
    for (const d of state.deliveriesByDedupeKey.values()) {
      const upd = byId.get(d.deliveryId);
      if (!upd) continue;
      d.attempts += 1;
      d.status =
        upd.status === "failed" && d.attempts < 3 ? "pending" : upd.status;
      if (upd.status === "sent") d.sentAt = new Date().toISOString();
      if (upd.providerMessageId) d.providerMessageId = upd.providerMessageId;
      d.lastError = upd.lastError ?? null;
      if (upd.retryScheduledFor) d.scheduledFor = upd.retryScheduledFor;
    }
  }

  async getNotificationPreferences(
    userId: string
  ): Promise<NotificationPreferences> {
    const state = getDemoPipelineState();
    return (
      state.prefsByUser.get(userId) ?? {
        userId,
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        updatedAt: new Date().toISOString(),
      }
    );
  }

  async updateNotificationPreferences(
    userId: string,
    patch: NotificationPreferencesPatch
  ): Promise<NotificationPreferences> {
    const current = await this.getNotificationPreferences(userId);
    const updated: NotificationPreferences = {
      ...current,
      ...patch,
      userId,
      updatedAt: new Date().toISOString(),
    };
    getDemoPipelineState().prefsByUser.set(userId, updated);
    return updated;
  }

  async startPipelineRun(params: {
    pipelineName: string;
    triggerSource: string;
  }): Promise<string> {
    const id = crypto.randomUUID();
    getDemoPipelineState().runs.unshift({
      id,
      pipelineName: params.pipelineName,
      triggerSource: params.triggerSource,
      status: "running",
      itemsScanned: 0,
      itemsUpdated: 0,
      eventsEmitted: 0,
      deliveriesSent: 0,
      errorCount: 0,
      metrics: {},
      startedAt: new Date().toISOString(),
      finishedAt: null,
    });
    return id;
  }

  async finishPipelineRun(params: {
    runId: string;
    status: "completed" | "partial" | "failed";
    itemsScanned: number;
    itemsUpdated: number;
    eventsEmitted: number;
    deliveriesSent: number;
    errorCount: number;
    metrics?: Record<string, unknown>;
  }): Promise<void> {
    const run = getDemoPipelineState().runs.find((r) => r.id === params.runId);
    if (!run) return;
    run.status = params.status;
    run.itemsScanned = params.itemsScanned;
    run.itemsUpdated = params.itemsUpdated;
    run.eventsEmitted = params.eventsEmitted;
    run.deliveriesSent = params.deliveriesSent;
    run.errorCount = params.errorCount;
    run.metrics = params.metrics ?? {};
    run.finishedAt = new Date().toISOString();
  }

  async getDataPlatformHealthSnapshot(): Promise<DataPlatformHealthSnapshot> {
    const state = getDemoPipelineState();
    const nowMs = Date.now();
    const allSources: DataSourceName[] = [
      "altum_ping",
      "altum_woz",
      "pdok_bag",
      "ep_online",
    ];

    const sources: SourceFreshnessBucket[] = allSources.map((source) => {
      let trackedCount = 0;
      let freshCount = 0;
      let dueCount = 0;
      let errorCount = 0;
      for (const wm of state.watermarks.values()) {
        if (wm.source !== source) continue;
        trackedCount++;
        if (wm.status === "error" || wm.status === "rate_limited") {
          errorCount++;
        }
        if (wm.status === "ok" && Date.parse(wm.nextRefreshAt) > nowMs) {
          freshCount++;
        } else if (wm.status !== "disabled") {
          dueCount++;
        }
      }
      return { source, trackedCount, freshCount, dueCount, errorCount };
    });

    let pendingOutboxDeliveries = 0;
    for (const d of state.deliveriesByDedupeKey.values()) {
      if (d.status === "pending") pendingOutboxDeliveries++;
    }

    return {
      sources,
      pendingOutboxDeliveries,
      totalEventsLast30d: state.eventsByDedupeKey.size,
      recentRuns: state.runs.slice(0, 8),
    };
  }

  async getParcelEventHistory(
    kadastraleAanduiding: string,
    limit = 25
  ): Promise<StoredParcelEvent[]> {
    const code = kadastraleAanduiding.trim().toUpperCase();
    return Array.from(getDemoPipelineState().eventsByDedupeKey.values())
      .filter((e) => e.kadastraleAanduiding === code)
      .sort((a, b) => b.eventDate.localeCompare(a.eventDate))
      .slice(0, limit);
  }
}

const prismaPipelineRepo = new PrismaPipelineRepository();
const demoPipelineRepo = new InMemoryDemoPipelineRepository();

export async function getPipelineRepository(): Promise<PipelineRepository> {
  const health = await checkDatabaseHealth(false);
  return health.status === "postgis_ready"
    ? prismaPipelineRepo
    : demoPipelineRepo;
}
