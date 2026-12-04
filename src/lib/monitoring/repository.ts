import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { checkDatabaseHealth, getDemoStore } from "@/lib/data/repository";
import { DEMO_USER_ID } from "@/lib/auth/session";
import { formatDutchDate } from "@/lib/utils";
import type {
  NotificationItem,
  SchedulerRunSummary,
  UncheckedParcelCandidate,
  UserDigestBundle,
} from "./types";

const NEUTRAL_MUTATION_TITLE =
  "Nieuwe kadastrale mutatie / transactie geregistreerd";

export interface BulkParcelCheckUpdate {
  parcelId: string;
  kadastraleAanduiding: string;
  newActualiteit: string;
  newLatestTransactiedatum: string | null;
}

export interface MonitoringRepository {
  getUncheckedFollowedParcels(
    forceRecheck?: boolean
  ): Promise<UncheckedParcelCandidate[]>;
  bulkUpdateParcelCheckResults(items: BulkParcelCheckUpdate[]): Promise<void>;
  recordParcelCheckResult(params: {
    parcelId: string;
    kadastraleAanduiding: string;
    bagAdres: string | null;
    newActualiteit: string;
    newLatestTransactiedatum?: string | null;
    mutationDetected: boolean;
  }): Promise<{ notificationsCreated: number }>;
  getUsersWithPendingDigestMutations(): Promise<UserDigestBundle[]>;
  listNotifications(userId: string): Promise<{
    notifications: NotificationItem[];
    unreadCount: number;
  }>;
  markNotificationsRead(
    userId: string,
    notificationId?: string
  ): Promise<{ unreadCount: number }>;
}

// =============================================================================
// 1. Productie-implementatie: PostgreSQL + Partial Index (`idx_unread_mutations`)
// =============================================================================

class PrismaMonitoringRepository implements MonitoringRepository {
  async getUncheckedFollowedParcels(
    forceRecheck = false
  ): Promise<UncheckedParcelCandidate[]> {
    const rows = forceRecheck
      ? await prisma.$queryRaw<
          {
            parcel_id: string;
            kadastrale_aanduiding: string;
            bag_adres: string | null;
            postcode: string | null;
            huisnummer: string | null;
            latest_transactiedatum: Date | null;
            actualiteit_rechtensituatie: Date | null;
          }[]
        >`
          SELECT DISTINCT
            p.id::text AS parcel_id,
            p.kadastrale_aanduiding,
            p.bag_adres,
            p.postcode,
            p.huisnummer,
            p.latest_transactiedatum,
            p.actualiteit_rechtensituatie
          FROM followed_parcels fp
          JOIN parcels p ON p.id = fp.parcel_id
          ORDER BY p.kadastrale_aanduiding ASC
        `
      : await prisma.$queryRaw<
          {
            parcel_id: string;
            kadastrale_aanduiding: string;
            bag_adres: string | null;
            postcode: string | null;
            huisnummer: string | null;
            latest_transactiedatum: Date | null;
            actualiteit_rechtensituatie: Date | null;
          }[]
        >`
          SELECT DISTINCT
            p.id::text AS parcel_id,
            p.kadastrale_aanduiding,
            p.bag_adres,
            p.postcode,
            p.huisnummer,
            p.latest_transactiedatum,
            p.actualiteit_rechtensituatie
          FROM followed_parcels fp
          JOIN parcels p ON p.id = fp.parcel_id
          WHERE p.last_checked_at IS NULL
             OR p.last_checked_at < date_trunc('day', NOW())
          ORDER BY p.kadastrale_aanduiding ASC
        `;

    return rows.map((r) => ({
      parcelId: r.parcel_id,
      kadastraleAanduiding: r.kadastrale_aanduiding,
      bagAdres: r.bag_adres,
      postcode: r.postcode,
      huisnummer: r.huisnummer,
      previousLatestTransactiedatum:
        r.latest_transactiedatum?.toISOString().slice(0, 10) ?? null,
      previousActualiteit: r.actualiteit_rechtensituatie?.toISOString() ?? null,
    }));
  }

  async bulkUpdateParcelCheckResults(
    items: BulkParcelCheckUpdate[]
  ): Promise<void> {
    if (items.length === 0) return;

    const ids = items.map((i) => i.parcelId);
    const actualiteiten = items.map((i) => i.newActualiteit);
    const txDates = items.map((i) => i.newLatestTransactiedatum ?? null);

    await prisma.$executeRaw`
      UPDATE parcels p
      SET
        actualiteit_rechtensituatie = u.actualiteit::timestamptz,
        latest_transactiedatum = COALESCE(u.tx_date::date, p.latest_transactiedatum),
        last_checked_at = NOW()
      FROM UNNEST(
        ${ids}::text[],
        ${actualiteiten}::text[],
        ${txDates}::text[]
      ) AS u(id, actualiteit, tx_date)
      WHERE p.id = u.id::uuid
    `;
  }

  async recordParcelCheckResult(params: {
    parcelId: string;
    kadastraleAanduiding: string;
    bagAdres: string | null;
    newActualiteit: string;
    newLatestTransactiedatum?: string | null;
    mutationDetected: boolean;
  }): Promise<{ notificationsCreated: number }> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE parcels
        SET
          actualiteit_rechtensituatie = ${params.newActualiteit}::timestamptz,
          latest_transactiedatum = COALESCE(${params.newLatestTransactiedatum ?? null}::date, latest_transactiedatum),
          last_checked_at = NOW()
        WHERE id = ${params.parcelId}::uuid
      `;

      if (!params.mutationDetected) {
        return { notificationsCreated: 0 };
      }

      // Markeer alle volgers van dit perceel met `has_unread_mutation = true`
      const updatedFollowers = await tx.$queryRaw<{ user_id: string }[]>`
        UPDATE followed_parcels
        SET has_unread_mutation = true
        WHERE parcel_id = ${params.parcelId}::uuid
        RETURNING user_id::text AS user_id
      `;

      const dateLabel = formatDutchDate(params.newActualiteit);
      const locationLabel = params.bagAdres
        ? `${params.kadastraleAanduiding} (${params.bagAdres})`
        : params.kadastraleAanduiding;

      const message = `Voor perceel ${locationLabel} is een nieuwe kadastrale mutatie / transactie geregistreerd op ${dateLabel}. Open Mijn Omgeving om de koopsom op te halen (1 credit).`;

      for (const follower of updatedFollowers) {
        await tx.notification.create({
          data: {
            userId: follower.user_id,
            parcelId: params.parcelId,
            eventType: "transaction_detected",
            title: NEUTRAL_MUTATION_TITLE,
            message,
            isRead: false,
          },
        });
      }

      return { notificationsCreated: updatedFollowers.length };
    });
  }

  /**
   * Gebruikt de partial index `idx_unread_mutations` (`WHERE has_unread_mutation = true`)
   * om alle wijzigingen per gebruiker te bundelen in één dagelijkse verzamelmail.
   */
  async getUsersWithPendingDigestMutations(): Promise<UserDigestBundle[]> {
    const rows = await prisma.$queryRaw<
      {
        user_id: string;
        email: string;
        name: string | null;
        kadastrale_aanduiding: string;
        bag_adres: string | null;
        actualiteit_rechtensituatie: Date | null;
      }[]
    >`
      SELECT
        u.id::text AS user_id,
        COALESCE(bp.billing_email, u.email) AS email,
        u.name,
        p.kadastrale_aanduiding,
        p.bag_adres,
        p.actualiteit_rechtensituatie
      FROM followed_parcels fp
      JOIN users u ON u.id = fp.user_id
      LEFT JOIN billing_profiles bp ON bp.user_id = u.id
      JOIN parcels p ON p.id = fp.parcel_id
      WHERE fp.has_unread_mutation = true
      ORDER BY u.id, p.actualiteit_rechtensituatie DESC NULLS LAST
    `;

    const grouped = new Map<string, UserDigestBundle>();
    for (const row of rows) {
      let bundle = grouped.get(row.user_id);
      if (!bundle) {
        bundle = {
          userId: row.user_id,
          email: row.email,
          name: row.name,
          mutations: [],
        };
        grouped.set(row.user_id, bundle);
      }
      bundle.mutations.push({
        kadastraleAanduiding: row.kadastrale_aanduiding,
        bagAdres: row.bag_adres,
        actualiteitRechtensituatie:
          row.actualiteit_rechtensituatie?.toISOString() ?? null,
      });
    }

    return Array.from(grouped.values());
  }

  async listNotifications(userId: string) {
    const rows = await prisma.notification.findMany({
      where: { userId },
      include: {
        parcel: { select: { kadastraleAanduiding: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    const notifications: NotificationItem[] = rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      parcelId: r.parcelId,
      kadastraleAanduiding: r.parcel?.kadastraleAanduiding ?? null,
      eventType: (r.eventType as NotificationItem["eventType"]) ?? "transaction_detected",
      title: r.title,
      message: r.message,
      isRead: r.isRead,
      createdAt: r.createdAt.toISOString(),
    }));

    return {
      notifications,
      unreadCount: notifications.filter((n) => !n.isRead).length,
    };
  }

  async markNotificationsRead(userId: string, notificationId?: string) {
    if (notificationId) {
      await prisma.notification.updateMany({
        where: { id: notificationId, userId },
        data: { isRead: true },
      });
    } else {
      await prisma.notification.updateMany({
        where: { userId, isRead: false },
        data: { isRead: true },
      });
    }

    const unreadCount = await prisma.notification.count({
      where: { userId, isRead: false },
    });
    return { unreadCount };
  }
}

// =============================================================================
// 2. Demo-Fallback (volledig gesynchroniseerd met Fase 2 `getDemoStore()`)
// =============================================================================

interface DemoMonitoringState {
  lastCheckedAtByCode: Map<string, string>;
  notificationsByUser: Map<string, NotificationItem[]>;
  lastRunSummary: SchedulerRunSummary | null;
}

const globalForDemoMonitoring = globalThis as unknown as {
  koopsomDemoMonitoring?: DemoMonitoringState;
};

function getDemoMonitoringState(): DemoMonitoringState {
  if (!globalForDemoMonitoring.koopsomDemoMonitoring) {
    const store = getDemoStore();
    const seedParcel = store.parcelsByCode.get("ASD05-G-7855");

    const initialNotifs: NotificationItem[] = [
      {
        id: "22222222-2222-4222-8222-222222222201",
        userId: DEMO_USER_ID,
        parcelId: seedParcel?.id ?? null,
        kadastraleAanduiding: "ASD05-G-7855",
        title: NEUTRAL_MUTATION_TITLE,
        message:
          "Voor perceel ASD05-G-7855 (Damrak 92, 1012LP Amsterdam) is een nieuwe kadastrale mutatie / transactie geregistreerd op 28 nov 2026. Open Mijn Omgeving om de koopsom op te halen (1 credit).",
        isRead: false,
        createdAt: new Date(Date.now() - 18 * 3_600_000).toISOString(),
      },
    ];

    globalForDemoMonitoring.koopsomDemoMonitoring = {
      lastCheckedAtByCode: new Map(),
      notificationsByUser: new Map([[DEMO_USER_ID, initialNotifs]]),
      lastRunSummary: null,
    };
  }
  return globalForDemoMonitoring.koopsomDemoMonitoring;
}

export function saveLastSchedulerRun(summary: SchedulerRunSummary) {
  const state = getDemoMonitoringState();
  state.lastRunSummary = summary;
}

export function getLastSchedulerRun(): SchedulerRunSummary | null {
  return getDemoMonitoringState().lastRunSummary;
}

export function pushDemoNotification(
  userId: string,
  item: NotificationItem
): void {
  const mon = getDemoMonitoringState();
  const list = mon.notificationsByUser.get(userId) ?? [];
  list.unshift(item);
  mon.notificationsByUser.set(userId, list);
}

class InMemoryDemoMonitoringRepository implements MonitoringRepository {
  async bulkUpdateParcelCheckResults(
    items: BulkParcelCheckUpdate[]
  ): Promise<void> {
    const store = getDemoStore();
    const mon = getDemoMonitoringState();
    const nowIso = new Date().toISOString();
    for (const item of items) {
      const parcel = store.parcelsByCode.get(item.kadastraleAanduiding);
      if (parcel) {
        parcel.actualiteitRechtensituatie = item.newActualiteit;
        if (item.newLatestTransactiedatum) {
          parcel.latestTransactiedatum = item.newLatestTransactiedatum;
        }
      }
      mon.lastCheckedAtByCode.set(item.kadastraleAanduiding, nowIso);
    }
  }

  async getUncheckedFollowedParcels(
    forceRecheck = false
  ): Promise<UncheckedParcelCandidate[]> {
    const store = getDemoStore();
    const mon = getDemoMonitoringState();
    const todayPrefix = new Date().toISOString().slice(0, 10);

    const uniqueCodes = new Set<string>();
    for (const user of store.usersById.values()) {
      for (const code of user.followed.keys()) {
        uniqueCodes.add(code);
      }
    }

    const candidates: UncheckedParcelCandidate[] = [];
    for (const code of uniqueCodes) {
      const parcel = store.parcelsByCode.get(code);
      if (!parcel) continue;
      const lastChecked = mon.lastCheckedAtByCode.get(code);
      if (!forceRecheck && lastChecked && lastChecked.startsWith(todayPrefix)) {
        continue;
      }
      candidates.push({
        parcelId: parcel.id,
        kadastraleAanduiding: parcel.kadastraleAanduiding,
        bagAdres: parcel.bagAdres,
        postcode: parcel.postcode,
        huisnummer: parcel.huisnummer,
        previousLatestTransactiedatum: parcel.latestTransactiedatum,
        previousActualiteit: parcel.actualiteitRechtensituatie,
      });
    }

    return candidates.sort((a, b) =>
      a.kadastraleAanduiding.localeCompare(b.kadastraleAanduiding)
    );
  }

  async recordParcelCheckResult(params: {
    parcelId: string;
    kadastraleAanduiding: string;
    bagAdres: string | null;
    newActualiteit: string;
    newLatestTransactiedatum?: string | null;
    mutationDetected: boolean;
  }): Promise<{ notificationsCreated: number }> {
    const store = getDemoStore();
    const mon = getDemoMonitoringState();
    const nowIso = new Date().toISOString();

    const parcel = store.parcelsByCode.get(params.kadastraleAanduiding);
    if (parcel) {
      parcel.actualiteitRechtensituatie = params.newActualiteit;
      if (params.newLatestTransactiedatum) {
        parcel.latestTransactiedatum = params.newLatestTransactiedatum;
      }
    }
    mon.lastCheckedAtByCode.set(params.kadastraleAanduiding, nowIso);

    if (!params.mutationDetected) {
      return { notificationsCreated: 0 };
    }

    const dateLabel = formatDutchDate(params.newActualiteit);
    const locationLabel = params.bagAdres
      ? `${params.kadastraleAanduiding} (${params.bagAdres})`
      : params.kadastraleAanduiding;

    const message = `Voor perceel ${locationLabel} is een nieuwe kadastrale mutatie / transactie geregistreerd op ${dateLabel}. Open Mijn Omgeving om de koopsom op te halen (1 credit).`;

    let created = 0;
    for (const user of store.usersById.values()) {
      const followEntry = user.followed.get(params.kadastraleAanduiding);
      if (!followEntry) continue;
      followEntry.hasUnreadMutation = true;

      const list = mon.notificationsByUser.get(user.id) ?? [];
      list.unshift({
        id: crypto.randomUUID(),
        userId: user.id,
        parcelId: params.parcelId,
        kadastraleAanduiding: params.kadastraleAanduiding,
        title: NEUTRAL_MUTATION_TITLE,
        message,
        isRead: false,
        createdAt: nowIso,
      });
      mon.notificationsByUser.set(user.id, list);
      created++;
    }

    return { notificationsCreated: created };
  }

  async getUsersWithPendingDigestMutations(): Promise<UserDigestBundle[]> {
    const store = getDemoStore();
    const bundles: UserDigestBundle[] = [];

    for (const user of store.usersById.values()) {
      const mutations: UserDigestBundle["mutations"] = [];
      for (const [code, followEntry] of user.followed.entries()) {
        if (!followEntry.hasUnreadMutation) continue;
        const parcel = store.parcelsByCode.get(code);
        mutations.push({
          kadastraleAanduiding: code,
          bagAdres: parcel?.bagAdres ?? null,
          actualiteitRechtensituatie:
            parcel?.actualiteitRechtensituatie ?? new Date().toISOString(),
        });
      }

      if (mutations.length > 0) {
        bundles.push({
          userId: user.id,
          email: user.email,
          name: user.name,
          mutations,
        });
      }
    }

    return bundles;
  }

  async listNotifications(userId: string) {
    const mon = getDemoMonitoringState();
    const list = [...(mon.notificationsByUser.get(userId) ?? [])].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    return {
      notifications: list,
      unreadCount: list.filter((n) => !n.isRead).length,
    };
  }

  async markNotificationsRead(userId: string, notificationId?: string) {
    const mon = getDemoMonitoringState();
    const list = mon.notificationsByUser.get(userId) ?? [];
    for (const item of list) {
      if (!notificationId || item.id === notificationId) {
        item.isRead = true;
      }
    }
    return { unreadCount: list.filter((n) => !n.isRead).length };
  }
}

const prismaMonRepo = new PrismaMonitoringRepository();
const demoMonRepo = new InMemoryDemoMonitoringRepository();

export async function getMonitoringRepository(): Promise<MonitoringRepository> {
  const health = await checkDatabaseHealth(false);
  return health.status === "postgis_ready" ? prismaMonRepo : demoMonRepo;
}
