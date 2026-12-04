import crypto from "crypto";
import pLimit from "p-limit";
import { prisma } from "@/lib/prisma";
import { getRuntimeDatabaseUrl } from "@/lib/env";
import { KadasterService } from "@/lib/kadaster/service";
import { AltumTransactionService } from "@/lib/altum/service";
import { enrichParcelsSurfaceAreasBatch } from "@/lib/pdok/surface-area";
import { DEMO_USER_ID } from "@/lib/auth/session";
import { lngLatToWebMercator, webMercatorToLngLat } from "@/lib/utils";
import {
  TIER_LIMITS,
  type BulkUnlockItemResult,
  type BulkUnlockParcelInput,
  type BulkUnlockResponse,
  type FollowParcelInput,
  type PortfolioParcelItem,
  type SubscriptionTier,
  type UserAccountSummary,
  type ViewportBBox3857,
} from "./types";

export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string
  ) {
    super(message);
    this.name = "AppError";
  }
}

export interface PortfolioRepository {
  getAccountSummary(userId: string): Promise<UserAccountSummary>;
  followParcels(
    userId: string,
    parcels: FollowParcelInput[]
  ): Promise<{ followed: PortfolioParcelItem[]; account: UserAccountSummary }>;
  unfollowParcels(
    userId: string,
    kadastraleAanduidingen: string[]
  ): Promise<{ removedCount: number; account: UserAccountSummary }>;
  getViewportParcels(
    userId: string,
    bbox: ViewportBBox3857
  ): Promise<PortfolioParcelItem[]>;
  getAllFollowedParcels(userId: string): Promise<PortfolioParcelItem[]>;
  getUnlockedParcelsByCodes(
    userId: string,
    codes: string[]
  ): Promise<PortfolioParcelItem[]>;
  unlockParcelsBulk(
    userId: string,
    items: BulkUnlockParcelInput[]
  ): Promise<BulkUnlockResponse>;
}

// =============================================================================
// 1. Productie-implementatie: PostgreSQL + PostGIS (GiST) + Prisma ACID
// =============================================================================

interface RawPortfolioRow {
  parcel_id: string;
  kadastrale_aanduiding: string;
  bag_adres: string | null;
  postcode: string | null;
  huisnummer: string | null;
  perceel_oppervlakte_m2: number | null;
  woon_oppervlakte_m2: number | null;
  cx_3857: number;
  cy_3857: number;
  unlocked_koopsom: bigint | number | null;
  unlocked_transactiedatum: Date | string | null;
  unlocked_rechtensituatie_datum: Date | string | null;
  latest_transactiedatum: Date | string | null;
  actualiteit_rechtensituatie: Date | string | null;
  is_followed: boolean;
  has_unread_mutation: boolean;
  followed_at: Date | string | null;
}

function toIsoDate(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

function toIsoDateTime(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function mapRawRowToItem(row: RawPortfolioRow): PortfolioParcelItem {
  const x = Number(row.cx_3857);
  const y = Number(row.cy_3857);
  const unlockedTx = toIsoDate(row.unlocked_transactiedatum);
  const latestTx = toIsoDate(row.latest_transactiedatum) ?? unlockedTx;
  return {
    parcelId: row.parcel_id,
    kadastraleAanduiding: row.kadastrale_aanduiding,
    bagAdres: row.bag_adres,
    postcode: row.postcode,
    huisnummer: row.huisnummer,
    perceelOppervlakteM2:
      row.perceel_oppervlakte_m2 != null
        ? Number(row.perceel_oppervlakte_m2)
        : null,
    woonOppervlakteM2:
      row.woon_oppervlakte_m2 != null ? Number(row.woon_oppervlakte_m2) : null,
    centroidMercator: { x, y },
    centroidLngLat: webMercatorToLngLat(x, y),
    unlockedKoopsomCents:
      row.unlocked_koopsom != null ? Number(row.unlocked_koopsom) : null,
    unlockedTransactiedatum: unlockedTx,
    unlockedRechtensituatieDatum: toIsoDate(row.unlocked_rechtensituatie_datum),
    latestTransactiedatum: latestTx,
    actualiteitRechtensituatie: toIsoDateTime(row.actualiteit_rechtensituatie),
    isFollowed: Boolean(row.is_followed),
    hasUnreadMutation: Boolean(row.has_unread_mutation),
    followedAt: toIsoDateTime(row.followed_at),
  };
}

let surfaceAreaColumnsEnsured = false;

class PrismaPostGisRepository implements PortfolioRepository {
  private async ensureSurfaceAreaColumns() {
    if (surfaceAreaColumnsEnsured) return;
    try {
      await prisma.$executeRaw`
        ALTER TABLE parcels
        ADD COLUMN IF NOT EXISTS perceel_oppervlakte_m2 INTEGER,
        ADD COLUMN IF NOT EXISTS woon_oppervlakte_m2 INTEGER
      `;
    } catch {
      // Kolommen bestaan mogelijk al of DB-rol heeft beperkte DDL-rechten
    } finally {
      surfaceAreaColumnsEnsured = true;
    }
  }

  private async ensureUserExists(userId: string) {
    await this.ensureSurfaceAreaColumns();
    await prisma.$executeRaw`
      INSERT INTO users (id, email, name, credits_balance, subscription_tier)
      VALUES (${userId}::uuid, ${`demo-${userId.slice(0, 8)}@koopsomradar.nl`}, 'Demo Gebruiker', 15, 'pro'::subscription_tier)
      ON CONFLICT (id) DO NOTHING
    `;
  }

  async getAccountSummary(userId: string): Promise<UserAccountSummary> {
    await this.ensureUserExists(userId);
    const [user, followedCount, unreadMutationsCount] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      prisma.followedParcel.count({ where: { userId } }),
      prisma.followedParcel.count({
        where: { userId, hasUnreadMutation: true },
      }),
    ]);

    const tier = user.subscriptionTier as SubscriptionTier;
    const limits = TIER_LIMITS[tier];

    return {
      id: user.id,
      email: user.email,
      name: user.name ?? "Gebruiker",
      creditsBalance: user.creditsBalance,
      subscriptionTier: tier,
      followedCount,
      maxFollowedLimit: limits.maxFollowedParcels,
      unreadMutationsCount,
      canExportCsv: limits.canExportCsv,
      storageMode: "postgis",
      kadasterMode: KadasterService.getMode(),
    };
  }

  async followParcels(
    userId: string,
    parcels: FollowParcelInput[]
  ): Promise<{ followed: PortfolioParcelItem[]; account: UserAccountSummary }> {
    await this.ensureUserExists(userId);

    const uniqueMap = new Map<string, FollowParcelInput>();
    for (const p of parcels) {
      const code = p.kadastraleAanduiding.trim();
      if (code && !uniqueMap.has(code)) uniqueMap.set(code, { ...p, kadastraleAanduiding: code });
    }
    const deduped = Array.from(uniqueMap.values());
    if (deduped.length === 0) {
      const account = await this.getAccountSummary(userId);
      return { followed: [], account };
    }

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const tier = user.subscriptionTier as SubscriptionTier;
    const maxAllowed = TIER_LIMITS[tier].maxFollowedParcels;

    const existingCount = await prisma.followedParcel.count({ where: { userId } });
    const codes = deduped.map((p) => p.kadastraleAanduiding);

    const alreadyFollowedRows = await prisma.$queryRaw<{ kadastrale_aanduiding: string }[]>`
      SELECT p.kadastrale_aanduiding
      FROM followed_parcels fp
      JOIN parcels p ON p.id = fp.parcel_id
      WHERE fp.user_id = ${userId}::uuid
        AND p.kadastrale_aanduiding = ANY(${codes}::text[])
    `;
    const alreadySet = new Set(alreadyFollowedRows.map((r) => r.kadastrale_aanduiding));
    const netNewCount = codes.filter((c) => !alreadySet.has(c)).length;

    if (existingCount + netNewCount > maxAllowed) {
      throw new AppError(
        `Limiet bereikt: je ${TIER_LIMITS[tier].label}-account ondersteunt maximaal ${maxAllowed} gevolgde percelen (huidig: ${existingCount}).`,
        403,
        "FOLLOW_LIMIT_EXCEEDED"
      );
    }

    // Verrijk ontbrekende perceel- en binnenruimte-m² automatisch via PDOK BRK + BAG
    const enrichedSurfaceMap = await enrichParcelsSurfaceAreasBatch(
      deduped.map((item) => ({
        kadastraleAanduiding: item.kadastraleAanduiding,
        bagAdres: item.bagAdres,
        postcode: item.postcode,
        huisnummer: item.huisnummer,
        centroidLngLat:
          item.centroidLngLat ??
          webMercatorToLngLat(item.centroidMercator.x, item.centroidMercator.y),
        perceelOppervlakteM2: item.perceelOppervlakteM2,
        woonOppervlakteM2: item.woonOppervlakteM2,
      }))
    );

    // 0-credits transactiedatum-check via Altum AI (`POST /v2/transaction/ping`)
    const altumPingMap = await AltumTransactionService.pingBatch(
      deduped.map((item) => {
        const surf = enrichedSurfaceMap.get(
          item.kadastraleAanduiding.toUpperCase()
        );
        return {
          kadastraleAanduiding: item.kadastraleAanduiding,
          bagAdres: item.bagAdres ?? surf?.bagAdres ?? null,
          postcode: item.postcode ?? surf?.postcode ?? null,
          huisnummer: item.huisnummer ?? surf?.huisnummer ?? null,
        };
      })
    );

    await prisma.$transaction(async (tx) => {
      for (const item of deduped) {
        const { x, y } = item.centroidMercator;
        const surf = enrichedSurfaceMap.get(
          item.kadastraleAanduiding.toUpperCase()
        );
        const pingHit = altumPingMap.get(item.kadastraleAanduiding.toUpperCase());
        const perceelM2 =
          item.perceelOppervlakteM2 ?? surf?.perceelOppervlakteM2 ?? null;
        const woonM2 =
          item.woonOppervlakteM2 ?? surf?.woonOppervlakteM2 ?? null;
        const bagAdres = item.bagAdres ?? surf?.bagAdres ?? null;
        const postcode = item.postcode ?? surf?.postcode ?? null;
        const huisnummer = item.huisnummer ?? surf?.huisnummer ?? null;
        const latestTxDate = pingHit?.latestTransactiedatum ?? null;

        const parcelRows = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO parcels (
            kadastrale_aanduiding,
            bag_adres,
            postcode,
            huisnummer,
            perceel_oppervlakte_m2,
            woon_oppervlakte_m2,
            latest_transactiedatum,
            centroid
          )
          VALUES (
            ${item.kadastraleAanduiding},
            ${bagAdres},
            ${postcode},
            ${huisnummer},
            ${perceelM2},
            ${woonM2},
            ${latestTxDate}::date,
            ST_SetSRID(ST_MakePoint(${x}, ${y}), 3857)
          )
          ON CONFLICT (kadastrale_aanduiding) DO UPDATE SET
            bag_adres = COALESCE(EXCLUDED.bag_adres, parcels.bag_adres),
            postcode = COALESCE(EXCLUDED.postcode, parcels.postcode),
            huisnummer = COALESCE(EXCLUDED.huisnummer, parcels.huisnummer),
            perceel_oppervlakte_m2 = COALESCE(EXCLUDED.perceel_oppervlakte_m2, parcels.perceel_oppervlakte_m2),
            woon_oppervlakte_m2 = COALESCE(EXCLUDED.woon_oppervlakte_m2, parcels.woon_oppervlakte_m2),
            latest_transactiedatum = COALESCE(EXCLUDED.latest_transactiedatum, parcels.latest_transactiedatum)
          RETURNING id::text AS id
        `;
        const parcelId = parcelRows[0].id;

        await tx.$executeRaw`
          INSERT INTO followed_parcels (user_id, parcel_id)
          VALUES (${userId}::uuid, ${parcelId}::uuid)
          ON CONFLICT (user_id, parcel_id) DO NOTHING
        `;
      }
    });

    const [followed, account] = await Promise.all([
      this.getUnlockedParcelsByCodes(userId, codes),
      this.getAccountSummary(userId),
    ]);

    return { followed, account };
  }

  async unfollowParcels(
    userId: string,
    kadastraleAanduidingen: string[]
  ): Promise<{ removedCount: number; account: UserAccountSummary }> {
    await this.ensureUserExists(userId);
    if (kadastraleAanduidingen.length === 0) {
      return { removedCount: 0, account: await this.getAccountSummary(userId) };
    }

    const removedCount = await prisma.$executeRaw`
      DELETE FROM followed_parcels fp
      USING parcels p
      WHERE fp.parcel_id = p.id
        AND fp.user_id = ${userId}::uuid
        AND p.kadastrale_aanduiding = ANY(${kadastraleAanduidingen}::text[])
    `;

    const account = await this.getAccountSummary(userId);
    return { removedCount: Number(removedCount), account };
  }

  /**
   * Viewport-based PostGIS query op `parcels.centroid` (GiST Spatial Index in EPSG:3857).
   */
  async getViewportParcels(
    userId: string,
    bbox: ViewportBBox3857
  ): Promise<PortfolioParcelItem[]> {
    await this.ensureUserExists(userId);
    const rows = await prisma.$queryRaw<RawPortfolioRow[]>`
      SELECT
        p.id::text AS parcel_id,
        p.kadastrale_aanduiding,
        p.bag_adres,
        p.postcode,
        p.huisnummer,
        p.perceel_oppervlakte_m2,
        p.woon_oppervlakte_m2,
        ST_X(p.centroid) AS cx_3857,
        ST_Y(p.centroid) AS cy_3857,
        unlocked.koopsom AS unlocked_koopsom,
        unlocked.transactiedatum AS unlocked_transactiedatum,
        unlocked.rechtensituatie_datum AS unlocked_rechtensituatie_datum,
        p.latest_transactiedatum,
        p.actualiteit_rechtensituatie,
        true AS is_followed,
        fp.has_unread_mutation,
        fp.created_at AS followed_at
      FROM followed_parcels fp
      JOIN parcels p ON p.id = fp.parcel_id
      LEFT JOIN LATERAL (
        SELECT pph.koopsom, pph.transactiedatum, pph.rechtensituatie_datum
        FROM user_parcel_unlocks upu
        JOIN parcel_price_history pph ON pph.id = upu.price_history_id
        WHERE upu.user_id = ${userId}::uuid
          AND upu.parcel_id = p.id
        ORDER BY pph.rechtensituatie_datum DESC
        LIMIT 1
      ) unlocked ON true
      WHERE fp.user_id = ${userId}::uuid
        AND ST_Intersects(
          p.centroid,
          ST_MakeEnvelope(${bbox.minX}, ${bbox.minY}, ${bbox.maxX}, ${bbox.maxY}, 3857)
        )
      ORDER BY fp.has_unread_mutation DESC, fp.created_at DESC
    `;

    return rows.map(mapRawRowToItem);
  }

  async getAllFollowedParcels(userId: string): Promise<PortfolioParcelItem[]> {
    await this.ensureUserExists(userId);
    const rows = await prisma.$queryRaw<RawPortfolioRow[]>`
      SELECT
        p.id::text AS parcel_id,
        p.kadastrale_aanduiding,
        p.bag_adres,
        p.postcode,
        p.huisnummer,
        p.perceel_oppervlakte_m2,
        p.woon_oppervlakte_m2,
        ST_X(p.centroid) AS cx_3857,
        ST_Y(p.centroid) AS cy_3857,
        unlocked.koopsom AS unlocked_koopsom,
        unlocked.transactiedatum AS unlocked_transactiedatum,
        unlocked.rechtensituatie_datum AS unlocked_rechtensituatie_datum,
        p.latest_transactiedatum,
        p.actualiteit_rechtensituatie,
        true AS is_followed,
        fp.has_unread_mutation,
        fp.created_at AS followed_at
      FROM followed_parcels fp
      JOIN parcels p ON p.id = fp.parcel_id
      LEFT JOIN LATERAL (
        SELECT pph.koopsom, pph.transactiedatum, pph.rechtensituatie_datum
        FROM user_parcel_unlocks upu
        JOIN parcel_price_history pph ON pph.id = upu.price_history_id
        WHERE upu.user_id = ${userId}::uuid
          AND upu.parcel_id = p.id
        ORDER BY pph.rechtensituatie_datum DESC
        LIMIT 1
      ) unlocked ON true
      WHERE fp.user_id = ${userId}::uuid
      ORDER BY fp.has_unread_mutation DESC, fp.created_at DESC
    `;

    return rows.map(mapRawRowToItem);
  }

  async getUnlockedParcelsByCodes(
    userId: string,
    codes: string[]
  ): Promise<PortfolioParcelItem[]> {
    if (codes.length === 0) return [];
    await this.ensureUserExists(userId);
    const rows = await prisma.$queryRaw<RawPortfolioRow[]>`
      SELECT
        p.id::text AS parcel_id,
        p.kadastrale_aanduiding,
        p.bag_adres,
        p.postcode,
        p.huisnummer,
        p.perceel_oppervlakte_m2,
        p.woon_oppervlakte_m2,
        ST_X(p.centroid) AS cx_3857,
        ST_Y(p.centroid) AS cy_3857,
        unlocked.koopsom AS unlocked_koopsom,
        unlocked.transactiedatum AS unlocked_transactiedatum,
        unlocked.rechtensituatie_datum AS unlocked_rechtensituatie_datum,
        p.latest_transactiedatum,
        p.actualiteit_rechtensituatie,
        (fp.id IS NOT NULL) AS is_followed,
        COALESCE(fp.has_unread_mutation, false) AS has_unread_mutation,
        fp.created_at AS followed_at
      FROM parcels p
      LEFT JOIN followed_parcels fp
        ON fp.parcel_id = p.id AND fp.user_id = ${userId}::uuid
      LEFT JOIN LATERAL (
        SELECT pph.koopsom, pph.transactiedatum, pph.rechtensituatie_datum
        FROM user_parcel_unlocks upu
        JOIN parcel_price_history pph ON pph.id = upu.price_history_id
        WHERE upu.user_id = ${userId}::uuid
          AND upu.parcel_id = p.id
        ORDER BY pph.rechtensituatie_datum DESC
        LIMIT 1
      ) unlocked ON true
      WHERE p.kadastrale_aanduiding = ANY(${codes}::text[])
    `;
    return rows.map(mapRawRowToItem);
  }

  /**
   * Bulk Unlock met:
   * 1. Eén SQL-query voor bestaande unlocks & cache
   * 2. Eén ACID-transactie met `FOR UPDATE` op `users.credits_balance`
   * 3. Gecontroleerde concurrency (`p-limit(5)`) + Redis distributed lock
   * 4. Automatische terugboeking bij falende Kadaster-calls
   */
  async unlockParcelsBulk(
    userId: string,
    items: BulkUnlockParcelInput[]
  ): Promise<BulkUnlockResponse> {
    await this.ensureUserExists(userId);

    const uniqueByCode = new Map<string, BulkUnlockParcelInput>();
    for (const item of items) {
      const code = item.kadastraleAanduiding.trim();
      if (code && !uniqueByCode.has(code)) {
        uniqueByCode.set(code, { ...item, kadastraleAanduiding: code });
      }
    }
    const deduped = Array.from(uniqueByCode.values());
    const codes = deduped.map((i) => i.kadastraleAanduiding);

    // Verrijk ontbrekende perceel- en binnenruimte-m² automatisch via PDOK BRK + BAG
    const defaultMercator = lngLatToWebMercator(4.8937, 52.3733);
    const enrichedSurfaceMap = await enrichParcelsSurfaceAreasBatch(
      deduped.map((item) => {
        const pt = item.centroidMercator ?? defaultMercator;
        return {
          kadastraleAanduiding: item.kadastraleAanduiding,
          bagAdres: item.bagAdres,
          postcode: item.postcode,
          huisnummer: item.huisnummer,
          centroidLngLat:
            item.centroidLngLat ?? webMercatorToLngLat(pt.x, pt.y),
          perceelOppervlakteM2: item.perceelOppervlakteM2,
          woonOppervlakteM2: item.woonOppervlakteM2,
        };
      })
    );

    // Zorg dat alle gevraagde percelen in `parcels` staan (centroid in EPSG:3857)
    await prisma.$transaction(async (tx) => {
      for (const item of deduped) {
        const pt = item.centroidMercator ?? defaultMercator;
        const surf = enrichedSurfaceMap.get(
          item.kadastraleAanduiding.toUpperCase()
        );
        const perceelM2 =
          item.perceelOppervlakteM2 ?? surf?.perceelOppervlakteM2 ?? null;
        const woonM2 =
          item.woonOppervlakteM2 ?? surf?.woonOppervlakteM2 ?? null;
        const bagAdres = item.bagAdres ?? surf?.bagAdres ?? null;
        const postcode = item.postcode ?? surf?.postcode ?? null;
        const huisnummer = item.huisnummer ?? surf?.huisnummer ?? null;

        await tx.$executeRaw`
          INSERT INTO parcels (
            kadastrale_aanduiding,
            bag_adres,
            postcode,
            huisnummer,
            perceel_oppervlakte_m2,
            woon_oppervlakte_m2,
            centroid
          )
          VALUES (
            ${item.kadastraleAanduiding},
            ${bagAdres},
            ${postcode},
            ${huisnummer},
            ${perceelM2},
            ${woonM2},
            ST_SetSRID(ST_MakePoint(${pt.x}, ${pt.y}), 3857)
          )
          ON CONFLICT (kadastrale_aanduiding) DO UPDATE SET
            bag_adres = COALESCE(EXCLUDED.bag_adres, parcels.bag_adres),
            postcode = COALESCE(EXCLUDED.postcode, parcels.postcode),
            huisnummer = COALESCE(EXCLUDED.huisnummer, parcels.huisnummer),
            perceel_oppervlakte_m2 = COALESCE(EXCLUDED.perceel_oppervlakte_m2, parcels.perceel_oppervlakte_m2),
            woon_oppervlakte_m2 = COALESCE(EXCLUDED.woon_oppervlakte_m2, parcels.woon_oppervlakte_m2)
        `;
      }
    });

    // Stap 1: Eén SQL-query controleert per perceel:
    // - of de gebruiker de nieuwste koopsom al heeft ontgrendeld (en geen ongelezen mutatie heeft)
    // - of er al een recente `parcel_price_history` in de database staat
    interface PrecheckRow {
      parcel_id: string;
      kadastrale_aanduiding: string;
      bag_adres: string | null;
      postcode: string | null;
      huisnummer: string | null;
      perceel_oppervlakte_m2: number | null;
      woon_oppervlakte_m2: number | null;
      has_unread_mutation: boolean;
      user_unlocked_price_id: string | null;
      user_unlocked_koopsom: bigint | null;
      user_unlocked_tx_date: Date | null;
      user_unlocked_recht_date: Date | null;
      cached_price_id: string | null;
      cached_koopsom: bigint | null;
      cached_tx_date: Date | null;
      cached_recht_date: Date | null;
    }

    const precheckRows = await prisma.$queryRaw<PrecheckRow[]>`
      SELECT
        p.id::text AS parcel_id,
        p.kadastrale_aanduiding,
        p.bag_adres,
        p.postcode,
        p.huisnummer,
        p.perceel_oppervlakte_m2,
        p.woon_oppervlakte_m2,
        COALESCE(fp.has_unread_mutation, false) AS has_unread_mutation,
        uu.price_history_id::text AS user_unlocked_price_id,
        uu.koopsom AS user_unlocked_koopsom,
        uu.transactiedatum AS user_unlocked_tx_date,
        uu.rechtensituatie_datum AS user_unlocked_recht_date,
        latest.id::text AS cached_price_id,
        latest.koopsom AS cached_koopsom,
        latest.transactiedatum AS cached_tx_date,
        latest.rechtensituatie_datum AS cached_recht_date
      FROM parcels p
      LEFT JOIN followed_parcels fp
        ON fp.parcel_id = p.id AND fp.user_id = ${userId}::uuid
      LEFT JOIN LATERAL (
        SELECT upu.price_history_id, pph.koopsom, pph.transactiedatum, pph.rechtensituatie_datum
        FROM user_parcel_unlocks upu
        JOIN parcel_price_history pph ON pph.id = upu.price_history_id
        WHERE upu.user_id = ${userId}::uuid AND upu.parcel_id = p.id
        ORDER BY pph.rechtensituatie_datum DESC
        LIMIT 1
      ) uu ON true
      LEFT JOIN LATERAL (
        SELECT pph.id, pph.koopsom, pph.transactiedatum, pph.rechtensituatie_datum
        FROM parcel_price_history pph
        WHERE pph.parcel_id = p.id
        ORDER BY pph.rechtensituatie_datum DESC
        LIMIT 1
      ) latest ON true
      WHERE p.kadastrale_aanduiding = ANY(${codes}::text[])
    `;

    const precheckByCode = new Map(
      precheckRows.map((row) => [row.kadastrale_aanduiding, row])
    );

    const alreadyUnlocked: PrecheckRow[] = [];
    const needCreditRows: PrecheckRow[] = [];

    for (const code of codes) {
      const row = precheckByCode.get(code);
      if (!row) continue;
      if (row.user_unlocked_price_id && !row.has_unread_mutation) {
        alreadyUnlocked.push(row);
      } else {
        needCreditRows.push(row);
      }
    }

    const creditsNeeded = needCreditRows.length;

    // Stap 2: Eén ACID-transactie (`FOR UPDATE`) voor credit-afschrijving
    let balanceAfterCharge = 0;
    if (creditsNeeded > 0) {
      balanceAfterCharge = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ credits_balance: number }[]>`
          SELECT credits_balance
          FROM users
          WHERE id = ${userId}::uuid
          FOR UPDATE
        `;
        const currentBalance = locked[0]?.credits_balance ?? 0;

        if (currentBalance < creditsNeeded) {
          throw new AppError(
            `Onvoldoende credits: je hebt ${currentBalance} credits maar ${creditsNeeded} nodig voor deze selectie.`,
            402,
            "INSUFFICIENT_CREDITS"
          );
        }

        const updated = await tx.$queryRaw<{ credits_balance: number }[]>`
          UPDATE users
          SET credits_balance = credits_balance - ${creditsNeeded}
          WHERE id = ${userId}::uuid
          RETURNING credits_balance
        `;

        await tx.creditTransaction.create({
          data: {
            userId,
            amount: -creditsNeeded,
            type: "lookup",
            description: `Koopsom opvraging (${creditsNeeded} ${
              creditsNeeded === 1 ? "perceel" : "percelen"
            })`,
          },
        });

        return updated[0].credits_balance;
      });
    } else {
      const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      balanceAfterCharge = u.creditsBalance;
    }

    // Stap 3: Haal ontbrekende koopsommen op met gecontroleerde concurrency (`p-limit(5)`)
    const limit = pLimit(5);
    const results: BulkUnlockItemResult[] = alreadyUnlocked.map((row) => ({
      kadastraleAanduiding: row.kadastrale_aanduiding,
      status: "already_unlocked",
      creditsCharged: 0,
      koopsomCents:
        row.user_unlocked_koopsom != null ? Number(row.user_unlocked_koopsom) : null,
      transactiedatum: toIsoDate(row.user_unlocked_tx_date),
      rechtensituatieDatum: toIsoDate(row.user_unlocked_recht_date),
      perceelOppervlakteM2: row.perceel_oppervlakte_m2,
      woonOppervlakteM2: row.woon_oppervlakte_m2,
    }));

    const fetchedOutcomes = await Promise.all(
      needCreditRows.map((row) =>
        limit(async (): Promise<BulkUnlockItemResult> => {
          try {
            // Als er al een gecachete `parcel_price_history` is en geen mutatie-alert -> direct koppelen
            if (row.cached_price_id && !row.has_unread_mutation) {
              await prisma.$transaction(async (tx) => {
                await tx.$executeRaw`
                  INSERT INTO user_parcel_unlocks (user_id, parcel_id, price_history_id)
                  VALUES (${userId}::uuid, ${row.parcel_id}::uuid, ${row.cached_price_id}::uuid)
                  ON CONFLICT (user_id, price_history_id) DO NOTHING
                `;
                await tx.$executeRaw`
                  UPDATE followed_parcels
                  SET has_unread_mutation = false
                  WHERE user_id = ${userId}::uuid AND parcel_id = ${row.parcel_id}::uuid
                `;
              });

              return {
                kadastraleAanduiding: row.kadastrale_aanduiding,
                status: "unlocked_from_cache",
                creditsCharged: 1,
                koopsomCents:
                  row.cached_koopsom != null ? Number(row.cached_koopsom) : null,
                transactiedatum: toIsoDate(row.cached_tx_date),
                rechtensituatieDatum: toIsoDate(row.cached_recht_date),
                perceelOppervlakteM2: row.perceel_oppervlakte_m2,
                woonOppervlakteM2: row.woon_oppervlakte_m2,
              };
            }

            // Anders: haal op bij KadasterService / Altum (met Redis lock `lock:kadaster:${code}`)
            const koopsom = await KadasterService.getKoopsomLocked(
              row.kadastrale_aanduiding,
              {
                bagAdres: row.bag_adres,
                postcode: row.postcode,
                huisnummer: row.huisnummer,
              }
            );

            await prisma.$transaction(async (tx) => {
              const historyRows = await tx.$queryRaw<{ id: string }[]>`
                INSERT INTO parcel_price_history (parcel_id, koopsom, transactiedatum, rechtensituatie_datum)
                VALUES (
                  ${row.parcel_id}::uuid,
                  ${BigInt(koopsom.koopsomCents)},
                  ${koopsom.transactiedatum}::date,
                  ${koopsom.rechtensituatieDatum}::date
                )
                ON CONFLICT (parcel_id, rechtensituatie_datum) DO UPDATE SET
                  koopsom = EXCLUDED.koopsom,
                  transactiedatum = EXCLUDED.transactiedatum,
                  fetched_at = NOW()
                RETURNING id::text AS id
              `;
              const historyId = historyRows[0].id;

              await tx.$executeRaw`
                INSERT INTO user_parcel_unlocks (user_id, parcel_id, price_history_id)
                VALUES (${userId}::uuid, ${row.parcel_id}::uuid, ${historyId}::uuid)
                ON CONFLICT (user_id, price_history_id) DO NOTHING
              `;

              // Denormalisatie voor razendsnelle kaartkleuren zonder JOINs
              await tx.$executeRaw`
                UPDATE parcels
                SET
                  latest_koopsom = ${BigInt(koopsom.koopsomCents)},
                  latest_transactiedatum = ${koopsom.transactiedatum}::date,
                  actualiteit_rechtensituatie = ${koopsom.rechtensituatieDatum}::timestamptz,
                  last_checked_at = NOW()
                WHERE id = ${row.parcel_id}::uuid
              `;

              await tx.$executeRaw`
                UPDATE followed_parcels
                SET has_unread_mutation = false
                WHERE user_id = ${userId}::uuid AND parcel_id = ${row.parcel_id}::uuid
              `;
            });

            return {
              kadastraleAanduiding: row.kadastrale_aanduiding,
              status: "unlocked_from_kadaster",
              creditsCharged: 1,
              koopsomCents: koopsom.koopsomCents,
              transactiedatum: koopsom.transactiedatum,
              rechtensituatieDatum: koopsom.rechtensituatieDatum,
              perceelOppervlakteM2: row.perceel_oppervlakte_m2,
              woonOppervlakteM2: row.woon_oppervlakte_m2,
            };
          } catch (err) {
            return {
              kadastraleAanduiding: row.kadastrale_aanduiding,
              status: "failed",
              creditsCharged: 0,
              koopsomCents: null,
              transactiedatum: null,
              rechtensituatieDatum: null,
              perceelOppervlakteM2: row.perceel_oppervlakte_m2,
              woonOppervlakteM2: row.woon_oppervlakte_m2,
              error: (err as Error).message,
            };
          }
        })
      )
    );

    results.push(...fetchedOutcomes);

    // Stap 4: Automatische terugboeking voor eventueel gefaalde lookups
    const failedCount = fetchedOutcomes.filter((r) => r.status === "failed").length;
    if (failedCount > 0) {
      balanceAfterCharge = await prisma.$transaction(async (tx) => {
        const updated = await tx.$queryRaw<{ credits_balance: number }[]>`
          UPDATE users
          SET credits_balance = credits_balance + ${failedCount}
          WHERE id = ${userId}::uuid
          RETURNING credits_balance
        `;
        await tx.creditTransaction.create({
          data: {
            userId,
            amount: failedCount,
            type: "refund",
            description: `Automatische terugboeking (${failedCount} mislukte Kadaster-opvraging)`,
          },
        });
        return updated[0].credits_balance;
      });
    }

    return {
      creditsChargedTotal: creditsNeeded - failedCount,
      creditsRefundedTotal: failedCount,
      newCreditsBalance: balanceAfterCharge,
      alreadyUnlockedCount: alreadyUnlocked.length,
      newlyUnlockedCount: fetchedOutcomes.length - failedCount,
      failedCount,
      results,
    };
  }
}

// =============================================================================
// 2. Graceful In-Memory Demo Fallback (als lokale/Supabase PostGIS nog offline is)
// =============================================================================

interface DemoParcelRecord {
  id: string;
  kadastraleAanduiding: string;
  bagAdres: string | null;
  postcode: string | null;
  huisnummer: string | null;
  perceelOppervlakteM2: number | null;
  woonOppervlakteM2: number | null;
  centroidMercator: { x: number; y: number };
  latestKoopsomCents: number | null;
  latestTransactiedatum: string | null;
  latestRechtensituatieDatum: string | null;
  actualiteitRechtensituatie: string | null;
}

interface DemoUserRecord {
  id: string;
  email: string;
  name: string;
  creditsBalance: number;
  subscriptionTier: SubscriptionTier;
  followed: Map<string, { hasUnreadMutation: boolean; followedAt: string }>;
  unlocked: Map<
    string,
    { koopsomCents: number; transactiedatum: string; rechtensituatieDatum: string }
  >;
}

interface DemoStore {
  parcelsByCode: Map<string, DemoParcelRecord>;
  usersById: Map<string, DemoUserRecord>;
}

const globalForDemo = globalThis as unknown as {
  koopsomDemoStore?: DemoStore;
};

function createSeededDemoStore(): DemoStore {
  const parcelsByCode = new Map<string, DemoParcelRecord>();

  const seedParcels: Array<{
    code: string;
    adres: string;
    postcode: string;
    huisnummer: string;
    perceelOppervlakteM2: number;
    woonOppervlakteM2: number;
    lngLat: [number, number];
    koopsomCents: number | null;
    txDate: string | null;
    latestTxDate: string | null;
    rechtDate: string | null;
    actualiteit: string | null;
    unlocked: boolean;
    hasUnreadMutation: boolean;
  }> = [
    {
      code: "ASD04-F-6417",
      adres: "Dam 1, 1012JS Amsterdam",
      postcode: "1012JS",
      huisnummer: "1",
      perceelOppervlakteM2: 2770,
      woonOppervlakteM2: 23820,
      lngLat: [4.89448, 52.37364],
      koopsomCents: 135_000_000, // € 1.350.000
      txDate: "2024-09-18",
      latestTxDate: "2024-09-18",
      rechtDate: "2024-09-21",
      actualiteit: "2024-09-21T00:00:00.000Z",
      unlocked: true,
      hasUnreadMutation: false,
    },
    {
      code: "ASD04-F-7285",
      adres: "Warmoesstraat 152, 1012JG Amsterdam",
      postcode: "1012JG",
      huisnummer: "152",
      perceelOppervlakteM2: 1164,
      woonOppervlakteM2: 142,
      lngLat: [4.89485, 52.37352],
      koopsomCents: 68_500_000, // € 685.000 (eerder gekocht + nieuwe mutatie)
      txDate: "2023-05-12",
      latestTxDate: "2026-11-29",
      rechtDate: "2023-05-15",
      actualiteit: "2026-12-01T07:30:00.000Z",
      unlocked: true,
      hasUnreadMutation: true,
    },
    {
      code: "ASD04-F-7143",
      adres: "Nieuwendijk 196, 1012MV Amsterdam",
      postcode: "1012MV",
      huisnummer: "196",
      perceelOppervlakteM2: 337,
      woonOppervlakteM2: 2978,
      lngLat: [4.89265, 52.37388],
      koopsomCents: 24_500_000, // € 245.000
      txDate: "2022-11-04",
      latestTxDate: "2022-11-04",
      rechtDate: "2022-11-07",
      actualiteit: "2022-11-07T00:00:00.000Z",
      unlocked: true,
      hasUnreadMutation: false,
    },
    {
      code: "ASD05-G-7855",
      adres: "Damrak 92, 1012LP Amsterdam",
      postcode: "1012LP",
      huisnummer: "92",
      perceelOppervlakteM2: 590,
      woonOppervlakteM2: 364,
      lngLat: [4.89455, 52.37282],
      koopsomCents: null,
      txDate: null,
      latestTxDate: "2026-11-28",
      rechtDate: null,
      actualiteit: "2026-11-28T07:30:00.000Z",
      unlocked: false,
      hasUnreadMutation: true, // Knipperend! 1-klik koop demo
    },
    {
      code: "ASD05-G-9645",
      adres: "Dam 10, 1012NP Amsterdam",
      postcode: "1012NP",
      huisnummer: "10",
      perceelOppervlakteM2: 2181,
      woonOppervlakteM2: 119,
      lngLat: [4.89368, 52.37272],
      koopsomCents: null,
      txDate: null,
      latestTxDate: "2025-02-14",
      rechtDate: null,
      actualiteit: "2025-02-14T00:00:00.000Z",
      unlocked: false,
      hasUnreadMutation: false, // Neutraal blauw
    },
  ];

  const followed = new Map<string, { hasUnreadMutation: boolean; followedAt: string }>();
  const unlocked = new Map<
    string,
    { koopsomCents: number; transactiedatum: string; rechtensituatieDatum: string }
  >();

  seedParcels.forEach((s, idx) => {
    const pt = lngLatToWebMercator(s.lngLat[0], s.lngLat[1]);
    parcelsByCode.set(s.code, {
      id: crypto.randomUUID(),
      kadastraleAanduiding: s.code,
      bagAdres: s.adres,
      postcode: s.postcode,
      huisnummer: s.huisnummer,
      perceelOppervlakteM2: s.perceelOppervlakteM2,
      woonOppervlakteM2: s.woonOppervlakteM2,
      centroidMercator: pt,
      latestKoopsomCents: s.koopsomCents,
      latestTransactiedatum: s.latestTxDate,
      latestRechtensituatieDatum: s.rechtDate,
      actualiteitRechtensituatie: s.actualiteit,
    });

    followed.set(s.code, {
      hasUnreadMutation: s.hasUnreadMutation,
      followedAt: new Date(Date.now() - (idx + 1) * 86_400_000).toISOString(),
    });

    if (s.unlocked && s.koopsomCents != null && s.txDate && s.rechtDate) {
      unlocked.set(s.code, {
        koopsomCents: s.koopsomCents,
        transactiedatum: s.txDate,
        rechtensituatieDatum: s.rechtDate,
      });
    }
  });

  const usersById = new Map<string, DemoUserRecord>();
  usersById.set(DEMO_USER_ID, {
    id: DEMO_USER_ID,
    email: "demo@koopsomradar.nl",
    name: "Demo Portefeuille",
    creditsBalance: 15,
    subscriptionTier: "pro",
    followed,
    unlocked,
  });

  return { parcelsByCode, usersById };
}

export function getDemoStore(): DemoStore {
  if (!globalForDemo.koopsomDemoStore) {
    globalForDemo.koopsomDemoStore = createSeededDemoStore();
  }
  return globalForDemo.koopsomDemoStore;
}

class InMemoryDemoRepository implements PortfolioRepository {
  private getOrCreateUser(userId: string): DemoUserRecord {
    const store = getDemoStore();
    let user = store.usersById.get(userId);
    if (!user) {
      user = {
        id: userId,
        email: `user-${userId.slice(0, 8)}@koopsomradar.nl`,
        name: "Demo Gebruiker",
        creditsBalance: 15,
        subscriptionTier: "pro",
        followed: new Map(),
        unlocked: new Map(),
      };
      store.usersById.set(userId, user);
    }
    return user;
  }

  private toItem(
    user: DemoUserRecord,
    parcel: DemoParcelRecord
  ): PortfolioParcelItem {
    const followInfo = user.followed.get(parcel.kadastraleAanduiding);
    const unlockInfo = user.unlocked.get(parcel.kadastraleAanduiding);
    return {
      parcelId: parcel.id,
      kadastraleAanduiding: parcel.kadastraleAanduiding,
      bagAdres: parcel.bagAdres,
      postcode: parcel.postcode,
      huisnummer: parcel.huisnummer,
      perceelOppervlakteM2: parcel.perceelOppervlakteM2,
      woonOppervlakteM2: parcel.woonOppervlakteM2,
      centroidMercator: parcel.centroidMercator,
      centroidLngLat: webMercatorToLngLat(
        parcel.centroidMercator.x,
        parcel.centroidMercator.y
      ),
      unlockedKoopsomCents: unlockInfo?.koopsomCents ?? null,
      unlockedTransactiedatum: unlockInfo?.transactiedatum ?? null,
      unlockedRechtensituatieDatum: unlockInfo?.rechtensituatieDatum ?? null,
      latestTransactiedatum:
        parcel.latestTransactiedatum ?? unlockInfo?.transactiedatum ?? null,
      actualiteitRechtensituatie: parcel.actualiteitRechtensituatie,
      isFollowed: Boolean(followInfo),
      hasUnreadMutation: followInfo?.hasUnreadMutation ?? false,
      followedAt: followInfo?.followedAt ?? null,
    };
  }

  async getAccountSummary(userId: string): Promise<UserAccountSummary> {
    const user = this.getOrCreateUser(userId);
    const limits = TIER_LIMITS[user.subscriptionTier];
    let unread = 0;
    for (const f of user.followed.values()) {
      if (f.hasUnreadMutation) unread++;
    }
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      creditsBalance: user.creditsBalance,
      subscriptionTier: user.subscriptionTier,
      followedCount: user.followed.size,
      maxFollowedLimit: limits.maxFollowedParcels,
      unreadMutationsCount: unread,
      canExportCsv: limits.canExportCsv,
      storageMode: "demo",
      kadasterMode: KadasterService.getMode(),
    };
  }

  async followParcels(
    userId: string,
    parcels: FollowParcelInput[]
  ): Promise<{ followed: PortfolioParcelItem[]; account: UserAccountSummary }> {
    const store = getDemoStore();
    const user = this.getOrCreateUser(userId);
    const maxAllowed = TIER_LIMITS[user.subscriptionTier].maxFollowedParcels;

    const netNew = parcels.filter(
      (p) => !user.followed.has(p.kadastraleAanduiding.trim())
    ).length;

    if (user.followed.size + netNew > maxAllowed) {
      throw new AppError(
        `Limiet bereikt: maximaal ${maxAllowed} gevolgde percelen in ${TIER_LIMITS[user.subscriptionTier].label}-tier.`,
        403,
        "FOLLOW_LIMIT_EXCEEDED"
      );
    }

    // Verrijk ontbrekende perceel- en binnenruimte-m² automatisch via PDOK BRK + BAG
    const enrichedSurfaceMap = await enrichParcelsSurfaceAreasBatch(
      parcels.map((input) => {
        const existing = store.parcelsByCode.get(input.kadastraleAanduiding.trim());
        return {
          kadastraleAanduiding: input.kadastraleAanduiding.trim(),
          bagAdres: input.bagAdres ?? existing?.bagAdres,
          postcode: input.postcode ?? existing?.postcode,
          huisnummer: input.huisnummer ?? existing?.huisnummer,
          centroidLngLat:
            input.centroidLngLat ??
            webMercatorToLngLat(
              input.centroidMercator.x,
              input.centroidMercator.y
            ),
          perceelOppervlakteM2:
            input.perceelOppervlakteM2 ?? existing?.perceelOppervlakteM2,
          woonOppervlakteM2:
            input.woonOppervlakteM2 ?? existing?.woonOppervlakteM2,
        };
      })
    );

    const altumPingMap = await AltumTransactionService.pingBatch(
      parcels
        .map((input) => {
          const code = input.kadastraleAanduiding.trim();
          const surf = enrichedSurfaceMap.get(code.toUpperCase());
          return {
            kadastraleAanduiding: code,
            bagAdres: input.bagAdres ?? surf?.bagAdres ?? null,
            postcode: input.postcode ?? surf?.postcode ?? null,
            huisnummer: input.huisnummer ?? surf?.huisnummer ?? null,
          };
        })
        .filter((p) => Boolean(p.kadastraleAanduiding))
    );

    const out: PortfolioParcelItem[] = [];
    for (const input of parcels) {
      const code = input.kadastraleAanduiding.trim();
      if (!code) continue;
      const surf = enrichedSurfaceMap.get(code.toUpperCase());
      const pingHit = altumPingMap.get(code.toUpperCase());
      let record = store.parcelsByCode.get(code);
      if (!record) {
        record = {
          id: crypto.randomUUID(),
          kadastraleAanduiding: code,
          bagAdres: input.bagAdres ?? surf?.bagAdres ?? null,
          postcode: input.postcode ?? surf?.postcode ?? null,
          huisnummer: input.huisnummer ?? surf?.huisnummer ?? null,
          perceelOppervlakteM2:
            input.perceelOppervlakteM2 ?? surf?.perceelOppervlakteM2 ?? null,
          woonOppervlakteM2:
            input.woonOppervlakteM2 ?? surf?.woonOppervlakteM2 ?? null,
          centroidMercator: input.centroidMercator,
          latestKoopsomCents: null,
          latestTransactiedatum: pingHit?.latestTransactiedatum ?? null,
          latestRechtensituatieDatum: null,
          actualiteitRechtensituatie: null,
        };
        store.parcelsByCode.set(code, record);
      } else {
        if (input.bagAdres ?? surf?.bagAdres) {
          record.bagAdres = input.bagAdres ?? surf?.bagAdres ?? record.bagAdres;
        }
        if (input.postcode ?? surf?.postcode) {
          record.postcode = input.postcode ?? surf?.postcode ?? record.postcode;
        }
        if (input.huisnummer ?? surf?.huisnummer) {
          record.huisnummer =
            input.huisnummer ?? surf?.huisnummer ?? record.huisnummer;
        }
        if (record.perceelOppervlakteM2 == null) {
          record.perceelOppervlakteM2 =
            input.perceelOppervlakteM2 ?? surf?.perceelOppervlakteM2 ?? null;
        }
        if (record.woonOppervlakteM2 == null) {
          record.woonOppervlakteM2 =
            input.woonOppervlakteM2 ?? surf?.woonOppervlakteM2 ?? null;
        }
        if (!record.latestTransactiedatum && pingHit?.latestTransactiedatum) {
          record.latestTransactiedatum = pingHit.latestTransactiedatum;
        }
      }

      if (!user.followed.has(code)) {
        user.followed.set(code, {
          hasUnreadMutation: false,
          followedAt: new Date().toISOString(),
        });
      }
      out.push(this.toItem(user, record));
    }

    return { followed: out, account: await this.getAccountSummary(userId) };
  }

  async unfollowParcels(
    userId: string,
    kadastraleAanduidingen: string[]
  ): Promise<{ removedCount: number; account: UserAccountSummary }> {
    const user = this.getOrCreateUser(userId);
    let removedCount = 0;
    for (const code of kadastraleAanduidingen) {
      if (user.followed.delete(code)) removedCount++;
    }
    return { removedCount, account: await this.getAccountSummary(userId) };
  }

  async getViewportParcels(
    userId: string,
    bbox: ViewportBBox3857
  ): Promise<PortfolioParcelItem[]> {
    const store = getDemoStore();
    const user = this.getOrCreateUser(userId);
    const items: PortfolioParcelItem[] = [];

    for (const code of user.followed.keys()) {
      const record = store.parcelsByCode.get(code);
      if (!record) continue;
      const { x, y } = record.centroidMercator;
      if (x >= bbox.minX && x <= bbox.maxX && y >= bbox.minY && y <= bbox.maxY) {
        items.push(this.toItem(user, record));
      }
    }

    return items.sort(
      (a, b) => Number(b.hasUnreadMutation) - Number(a.hasUnreadMutation)
    );
  }

  async getAllFollowedParcels(userId: string): Promise<PortfolioParcelItem[]> {
    const store = getDemoStore();
    const user = this.getOrCreateUser(userId);
    const allCodes = new Set<string>([
      ...user.followed.keys(),
      ...user.unlocked.keys(),
    ]);
    const items: PortfolioParcelItem[] = [];
    for (const code of allCodes) {
      const record = store.parcelsByCode.get(code);
      if (record) items.push(this.toItem(user, record));
    }
    return items.sort((a, b) => {
      if (a.hasUnreadMutation !== b.hasUnreadMutation) {
        return Number(b.hasUnreadMutation) - Number(a.hasUnreadMutation);
      }
      return (b.followedAt ?? "").localeCompare(a.followedAt ?? "");
    });
  }

  async getUnlockedParcelsByCodes(
    userId: string,
    codes: string[]
  ): Promise<PortfolioParcelItem[]> {
    const store = getDemoStore();
    const user = this.getOrCreateUser(userId);
    const items: PortfolioParcelItem[] = [];
    for (const code of codes) {
      const record = store.parcelsByCode.get(code);
      if (record) items.push(this.toItem(user, record));
    }
    return items;
  }

  async unlockParcelsBulk(
    userId: string,
    items: BulkUnlockParcelInput[]
  ): Promise<BulkUnlockResponse> {
    const store = getDemoStore();
    const user = this.getOrCreateUser(userId);
    const defaultMercator = lngLatToWebMercator(4.8937, 52.3733);

    const uniqueByCode = new Map<string, BulkUnlockParcelInput>();
    for (const item of items) {
      const code = item.kadastraleAanduiding.trim();
      if (code && !uniqueByCode.has(code)) {
        uniqueByCode.set(code, { ...item, kadastraleAanduiding: code });
      }
    }

    const deduped = Array.from(uniqueByCode.values());

    // Verrijk ontbrekende perceel- en binnenruimte-m² automatisch via PDOK BRK + BAG
    const enrichedSurfaceMap = await enrichParcelsSurfaceAreasBatch(
      deduped.map((item) => {
        const existing = store.parcelsByCode.get(item.kadastraleAanduiding);
        const pt =
          item.centroidMercator ?? existing?.centroidMercator ?? defaultMercator;
        return {
          kadastraleAanduiding: item.kadastraleAanduiding,
          bagAdres: item.bagAdres ?? existing?.bagAdres,
          postcode: item.postcode ?? existing?.postcode,
          huisnummer: item.huisnummer ?? existing?.huisnummer,
          centroidLngLat:
            item.centroidLngLat ?? webMercatorToLngLat(pt.x, pt.y),
          perceelOppervlakteM2:
            item.perceelOppervlakteM2 ?? existing?.perceelOppervlakteM2,
          woonOppervlakteM2:
            item.woonOppervlakteM2 ?? existing?.woonOppervlakteM2,
        };
      })
    );

    const alreadyUnlocked: BulkUnlockItemResult[] = [];
    const needCharge: BulkUnlockParcelInput[] = [];

    for (const item of deduped) {
      const surf = enrichedSurfaceMap.get(item.kadastraleAanduiding.toUpperCase());
      let record = store.parcelsByCode.get(item.kadastraleAanduiding);
      if (!record) {
        record = {
          id: crypto.randomUUID(),
          kadastraleAanduiding: item.kadastraleAanduiding,
          bagAdres: item.bagAdres ?? surf?.bagAdres ?? null,
          postcode: item.postcode ?? surf?.postcode ?? null,
          huisnummer: item.huisnummer ?? surf?.huisnummer ?? null,
          perceelOppervlakteM2:
            item.perceelOppervlakteM2 ?? surf?.perceelOppervlakteM2 ?? null,
          woonOppervlakteM2:
            item.woonOppervlakteM2 ?? surf?.woonOppervlakteM2 ?? null,
          centroidMercator: item.centroidMercator ?? defaultMercator,
          latestKoopsomCents: null,
          latestTransactiedatum: null,
          latestRechtensituatieDatum: null,
          actualiteitRechtensituatie: null,
        };
        store.parcelsByCode.set(item.kadastraleAanduiding, record);
      } else {
        if (record.perceelOppervlakteM2 == null) {
          record.perceelOppervlakteM2 =
            item.perceelOppervlakteM2 ?? surf?.perceelOppervlakteM2 ?? null;
        }
        if (record.woonOppervlakteM2 == null) {
          record.woonOppervlakteM2 =
            item.woonOppervlakteM2 ?? surf?.woonOppervlakteM2 ?? null;
        }
        if (!record.bagAdres && (item.bagAdres ?? surf?.bagAdres)) {
          record.bagAdres = item.bagAdres ?? surf?.bagAdres ?? null;
        }
        if (!record.postcode && (item.postcode ?? surf?.postcode)) {
          record.postcode = item.postcode ?? surf?.postcode ?? null;
        }
        if (!record.huisnummer && (item.huisnummer ?? surf?.huisnummer)) {
          record.huisnummer = item.huisnummer ?? surf?.huisnummer ?? null;
        }
      }

      const existingUnlock = user.unlocked.get(item.kadastraleAanduiding);
      const followInfo = user.followed.get(item.kadastraleAanduiding);

      if (existingUnlock && !followInfo?.hasUnreadMutation) {
        alreadyUnlocked.push({
          kadastraleAanduiding: item.kadastraleAanduiding,
          status: "already_unlocked",
          creditsCharged: 0,
          koopsomCents: existingUnlock.koopsomCents,
          transactiedatum: existingUnlock.transactiedatum,
          rechtensituatieDatum: existingUnlock.rechtensituatieDatum,
          perceelOppervlakteM2: record.perceelOppervlakteM2,
          woonOppervlakteM2: record.woonOppervlakteM2,
        });
      } else {
        needCharge.push(item);
      }
    }

    const creditsNeeded = needCharge.length;
    if (user.creditsBalance < creditsNeeded) {
      throw new AppError(
        `Onvoldoende credits: je hebt ${user.creditsBalance} credits maar ${creditsNeeded} nodig voor deze selectie.`,
        402,
        "INSUFFICIENT_CREDITS"
      );
    }

    // Atomische afschrijving vooraf
    user.creditsBalance -= creditsNeeded;

    const limit = pLimit(5);
    const fetched = await Promise.all(
      needCharge.map((item) =>
        limit(async (): Promise<BulkUnlockItemResult> => {
          const record = store.parcelsByCode.get(item.kadastraleAanduiding)!;
          try {
            const followInfo = user.followed.get(item.kadastraleAanduiding);

            if (
              record.latestKoopsomCents != null &&
              record.latestTransactiedatum &&
              record.latestRechtensituatieDatum &&
              !followInfo?.hasUnreadMutation
            ) {
              user.unlocked.set(item.kadastraleAanduiding, {
                koopsomCents: record.latestKoopsomCents,
                transactiedatum: record.latestTransactiedatum,
                rechtensituatieDatum: record.latestRechtensituatieDatum,
              });
              if (followInfo) followInfo.hasUnreadMutation = false;

              return {
                kadastraleAanduiding: item.kadastraleAanduiding,
                status: "unlocked_from_cache",
                creditsCharged: 1,
                koopsomCents: record.latestKoopsomCents,
                transactiedatum: record.latestTransactiedatum,
                rechtensituatieDatum: record.latestRechtensituatieDatum,
                perceelOppervlakteM2: record.perceelOppervlakteM2,
                woonOppervlakteM2: record.woonOppervlakteM2,
              };
            }

            const koopsom = await KadasterService.getKoopsomLocked(
              item.kadastraleAanduiding,
              {
                bagAdres: record.bagAdres,
                postcode: record.postcode,
                huisnummer: record.huisnummer,
              }
            );

            record.latestKoopsomCents = koopsom.koopsomCents;
            record.latestTransactiedatum = koopsom.transactiedatum;
            record.latestRechtensituatieDatum = koopsom.rechtensituatieDatum;
            record.actualiteitRechtensituatie = `${koopsom.rechtensituatieDatum}T00:00:00.000Z`;

            user.unlocked.set(item.kadastraleAanduiding, {
              koopsomCents: koopsom.koopsomCents,
              transactiedatum: koopsom.transactiedatum,
              rechtensituatieDatum: koopsom.rechtensituatieDatum,
            });
            if (followInfo) followInfo.hasUnreadMutation = false;

            return {
              kadastraleAanduiding: item.kadastraleAanduiding,
              status: "unlocked_from_kadaster",
              creditsCharged: 1,
              koopsomCents: koopsom.koopsomCents,
              transactiedatum: koopsom.transactiedatum,
              rechtensituatieDatum: koopsom.rechtensituatieDatum,
              perceelOppervlakteM2: record.perceelOppervlakteM2,
              woonOppervlakteM2: record.woonOppervlakteM2,
            };
          } catch (err) {
            return {
              kadastraleAanduiding: item.kadastraleAanduiding,
              status: "failed",
              creditsCharged: 0,
              koopsomCents: null,
              transactiedatum: null,
              rechtensituatieDatum: null,
              perceelOppervlakteM2: record.perceelOppervlakteM2,
              woonOppervlakteM2: record.woonOppervlakteM2,
              error: (err as Error).message,
            };
          }
        })
      )
    );

    const failedCount = fetched.filter((f) => f.status === "failed").length;
    if (failedCount > 0) {
      user.creditsBalance += failedCount;
    }

    return {
      creditsChargedTotal: creditsNeeded - failedCount,
      creditsRefundedTotal: failedCount,
      newCreditsBalance: user.creditsBalance,
      alreadyUnlockedCount: alreadyUnlocked.length,
      newlyUnlockedCount: fetched.length - failedCount,
      failedCount,
      results: [...alreadyUnlocked, ...fetched],
    };
  }
}

// =============================================================================
// 3. Automatische selectie: PostGIS zodra DATABASE_URL bereikbaar is, anders Demo
// =============================================================================

const prismaRepo = new PrismaPostGisRepository();
const demoRepo = new InMemoryDemoRepository();

let dbHealthCheckedAt = 0;
let lastDbStatus:
  | "unconfigured"
  | "postgis_ready"
  | "missing_tables_or_postgis"
  | "unreachable" = "unconfigured";
const DB_HEALTH_TTL_MS = 30_000;

export async function checkDatabaseHealth(force = false): Promise<{
  status: "unconfigured" | "postgis_ready" | "missing_tables_or_postgis" | "unreachable";
  postgisVersion: string | null;
}> {
  const dbUrl = getRuntimeDatabaseUrl();
  if (!dbUrl) {
    lastDbStatus = "unconfigured";
    return { status: "unconfigured", postgisVersion: null };
  }

  const now = Date.now();
  if (!force && now - dbHealthCheckedAt < DB_HEALTH_TTL_MS && dbHealthCheckedAt > 0) {
    return { status: lastDbStatus, postgisVersion: null };
  }

  try {
    const rows = await prisma.$queryRaw<
      { parcels_table: string | null; postgis_ver: string | null }[]
    >`
      SELECT
        to_regclass('public.parcels')::text AS parcels_table,
        (SELECT extversion FROM pg_extension WHERE extname = 'postgis') AS postgis_ver
    `;
    const row = rows[0];
    dbHealthCheckedAt = now;

    if (row?.parcels_table && row?.postgis_ver) {
      lastDbStatus = "postgis_ready";
      return { status: "postgis_ready", postgisVersion: row.postgis_ver };
    }

    lastDbStatus = "missing_tables_or_postgis";
    return {
      status: "missing_tables_or_postgis",
      postgisVersion: row?.postgis_ver ?? null,
    };
  } catch {
    dbHealthCheckedAt = now;
    lastDbStatus = "unreachable";
    return { status: "unreachable", postgisVersion: null };
  }
}

export async function getPortfolioRepository(): Promise<PortfolioRepository> {
  const health = await checkDatabaseHealth(false);
  return health.status === "postgis_ready" ? prismaRepo : demoRepo;
}
