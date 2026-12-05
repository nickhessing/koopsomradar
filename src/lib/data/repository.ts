import crypto from "crypto";
import pLimit from "p-limit";
import { prisma } from "@/lib/prisma";
import { getRuntimeDatabaseUrl } from "@/lib/env";
import {
  AltumTransactionService,
  isLegacyMockTransactionDate,
} from "@/lib/altum/service";
import { generateMockWozHistory } from "@/lib/altum/woz";
import { KadasterService } from "@/lib/kadaster/service";
import {
  buildParcelSummaryText,
  enrichParcelsDatabaseFirst,
  stripSaleDateSentence,
  type CachedParcelEnrichmentRecord,
  type EnrichedParcelData,
} from "@/lib/parcels/enrichment";
import { syncEnrichmentToDataPlatform } from "@/lib/pipeline/enrichment-sync";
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
  type WozHistoryPoint,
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

export interface BulkUnlockOptions {
  /** Optionele bundelprijs (bijv. 15 credits voor 15–25 panden in een PC6/straat) */
  overrideCreditsTotal?: number;
  /** Herberekeningsfunctie voor eerlijke terugboeking bij gedeeltelijk falen */
  computeCreditsForCount?: (succeededCount: number) => number;
  /** Omschrijving in credit_transactions */
  transactionDescription?: string;
  /** Automatisch volgen van alle ontgrendelde percelen in Mijn Omgeving */
  autoFollow?: boolean;
}

export interface PortfolioRepository {
  getAccountSummary(userId: string): Promise<UserAccountSummary>;
  getSharedParcelsByCodes(
    codes: string[]
  ): Promise<Map<string, CachedParcelEnrichmentRecord>>;
  upsertSharedParcelEnrichment(
    items: Array<
      EnrichedParcelData & {
        centroidMercator?: { x: number; y: number } | null;
      }
    >
  ): Promise<void>;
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
  getParcelsPendingEnrichment(
    userId: string,
    options?: {
      codes?: string[];
      excludeCodes?: string[];
      priorityCodes?: string[];
      limit?: number;
    }
  ): Promise<{ items: PortfolioParcelItem[]; totalPendingCount: number }>;
  getUnlockedParcelsByCodes(
    userId: string,
    codes: string[]
  ): Promise<PortfolioParcelItem[]>;
  unlockParcelsBulk(
    userId: string,
    items: BulkUnlockParcelInput[],
    options?: BulkUnlockOptions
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
  bag_verblijfsobject_id: string | null;
  perceel_oppervlakte_m2: number | null;
  woon_oppervlakte_m2: number | null;
  bouwjaar: number | null;
  gebruiksdoel: string | null;
  woningtype: string | null;
  energielabel: string | null;
  energielabel_geldig_tot: Date | string | null;
  omschrijving: string | null;
  woz_waarde_euro: number | null;
  woz_peildatum: Date | string | null;
  woz_history_json?: unknown;
  woz_fetched_at: Date | string | null;
  enriched_at: Date | string | null;
  last_checked_at: Date | string | null;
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

interface RawSharedEnrichmentRow {
  kadastrale_aanduiding: string;
  bag_adres: string | null;
  postcode: string | null;
  huisnummer: string | null;
  bag_verblijfsobject_id: string | null;
  perceel_oppervlakte_m2: number | null;
  woon_oppervlakte_m2: number | null;
  bouwjaar: number | null;
  gebruiksdoel: string | null;
  woningtype: string | null;
  energielabel: string | null;
  energielabel_geldig_tot: Date | string | null;
  omschrijving: string | null;
  woz_waarde_euro: number | null;
  woz_peildatum: Date | string | null;
  woz_history_json?: unknown;
  woz_fetched_at: Date | string | null;
  latest_transactiedatum: Date | string | null;
  has_verified_unlock: boolean;
  enriched_at: Date | string | null;
  last_checked_at: Date | string | null;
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

function parseWozHistoryJson(raw: unknown): WozHistoryPoint[] {
  if (!raw) return [];
  const parsed =
    typeof raw === "string"
      ? (() => {
          try {
            return JSON.parse(raw) as unknown;
          } catch {
            return [];
          }
        })()
      : raw;
  if (!Array.isArray(parsed)) return [];
  const byDate = new Map<string, number>();
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const peildatum = toIsoDate(rec.peildatum as Date | string | null | undefined);
    const val = Number(rec.waardeEuro ?? rec.woz_waarde_euro);
    if (peildatum && Number.isFinite(val) && val > 0) {
      byDate.set(peildatum, Math.round(val));
    }
  }
  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([peildatum, waardeEuro]) => ({ peildatum, waardeEuro }));
}

function mapRawRowToItem(row: RawPortfolioRow): PortfolioParcelItem {
  const x = Number(row.cx_3857);
  const y = Number(row.cy_3857);
  const unlockedTx = toIsoDate(row.unlocked_transactiedatum);
  const rawLatestTx = toIsoDate(row.latest_transactiedatum);
  const isLegacyMock =
    unlockedTx == null &&
    AltumTransactionService.getMode() !== "mock" &&
    isLegacyMockTransactionDate(
      row.kadastrale_aanduiding,
      rawLatestTx,
      toIsoDateTime(row.last_checked_at)
    );
  const latestTx = isLegacyMock ? null : (rawLatestTx ?? unlockedTx);
  const omschrijving = isLegacyMock
    ? stripSaleDateSentence(row.omschrijving)
    : row.omschrijving;
  const wozHistory = parseWozHistoryJson(row.woz_history_json);
  const latestHistoryPoint =
    wozHistory.length > 0 ? wozHistory[wozHistory.length - 1] : null;
  const wozWaardeEuro =
    row.woz_waarde_euro != null
      ? Number(row.woz_waarde_euro)
      : (latestHistoryPoint?.waardeEuro ?? null);
  const wozPeildatum =
    toIsoDate(row.woz_peildatum) ?? latestHistoryPoint?.peildatum ?? null;

  return {
    parcelId: row.parcel_id,
    kadastraleAanduiding: row.kadastrale_aanduiding,
    bagAdres: row.bag_adres,
    postcode: row.postcode,
    huisnummer: row.huisnummer,
    bagVerblijfsobjectId: row.bag_verblijfsobject_id,
    perceelOppervlakteM2:
      row.perceel_oppervlakte_m2 != null
        ? Number(row.perceel_oppervlakte_m2)
        : null,
    woonOppervlakteM2:
      row.woon_oppervlakte_m2 != null ? Number(row.woon_oppervlakte_m2) : null,
    bouwjaar: row.bouwjaar != null ? Number(row.bouwjaar) : null,
    gebruiksdoel: row.gebruiksdoel,
    woningtype: row.woningtype,
    energielabel: row.energielabel,
    energielabelGeldigTot: toIsoDate(row.energielabel_geldig_tot),
    omschrijving,
    wozWaardeEuro,
    wozPeildatum,
    wozHistory,
    wozFetchedAt: toIsoDateTime(row.woz_fetched_at),
    enrichedAt: toIsoDateTime(row.enriched_at),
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

let enrichmentColumnsEnsured = false;

class PrismaPostGisRepository implements PortfolioRepository {
  private async ensureEnrichmentColumns() {
    if (enrichmentColumnsEnsured) return;
    try {
      await prisma.$executeRaw`
        ALTER TABLE parcels
        ADD COLUMN IF NOT EXISTS bag_verblijfsobject_id TEXT,
        ADD COLUMN IF NOT EXISTS perceel_oppervlakte_m2 INTEGER,
        ADD COLUMN IF NOT EXISTS woon_oppervlakte_m2 INTEGER,
        ADD COLUMN IF NOT EXISTS bouwjaar INTEGER,
        ADD COLUMN IF NOT EXISTS gebruiksdoel TEXT,
        ADD COLUMN IF NOT EXISTS woningtype TEXT,
        ADD COLUMN IF NOT EXISTS energielabel TEXT,
        ADD COLUMN IF NOT EXISTS energielabel_geldig_tot DATE,
        ADD COLUMN IF NOT EXISTS omschrijving TEXT,
        ADD COLUMN IF NOT EXISTS woz_waarde_euro INTEGER,
        ADD COLUMN IF NOT EXISTS woz_peildatum DATE,
        ADD COLUMN IF NOT EXISTS woz_fetched_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS enriched_at TIMESTAMPTZ
      `;
      await prisma.$executeRaw`
        CREATE TABLE IF NOT EXISTS parcel_woz_history (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          parcel_id UUID NOT NULL REFERENCES parcels(id) ON DELETE CASCADE,
          peildatum DATE NOT NULL,
          woz_waarde_euro INTEGER NOT NULL CHECK (woz_waarde_euro > 0),
          source TEXT NOT NULL DEFAULT 'altum',
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT uq_parcel_woz_history_parcel_peildatum UNIQUE (parcel_id, peildatum)
        )
      `;
    } catch {
      // Kolommen/tabel bestaan mogelijk al of DB-rol heeft beperkte DDL-rechten
    } finally {
      enrichmentColumnsEnsured = true;
    }
  }

  private async ensureUserExists(userId: string) {
    await this.ensureEnrichmentColumns();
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

  async getSharedParcelsByCodes(
    codes: string[]
  ): Promise<Map<string, CachedParcelEnrichmentRecord>> {
    const normalized = Array.from(
      new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean))
    );
    const map = new Map<string, CachedParcelEnrichmentRecord>();
    if (normalized.length === 0) return map;

    await this.ensureEnrichmentColumns();
    const rows = await prisma.$queryRaw<RawSharedEnrichmentRow[]>`
      SELECT
        p.kadastrale_aanduiding,
        p.bag_adres,
        p.postcode,
        p.huisnummer,
        p.bag_verblijfsobject_id,
        p.perceel_oppervlakte_m2,
        p.woon_oppervlakte_m2,
        p.bouwjaar,
        p.gebruiksdoel,
        p.woningtype,
        p.energielabel,
        p.energielabel_geldig_tot,
        p.omschrijving,
        p.woz_waarde_euro,
        p.woz_peildatum,
        woz_hist.items AS woz_history_json,
        p.woz_fetched_at,
        p.latest_transactiedatum,
        EXISTS (
          SELECT 1 FROM parcel_price_history h WHERE h.parcel_id = p.id
        ) AS has_verified_unlock,
        p.enriched_at,
        p.last_checked_at
      FROM parcels p
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          json_agg(
            json_build_object(
              'peildatum', to_char(wh.peildatum, 'YYYY-MM-DD'),
              'waardeEuro', wh.woz_waarde_euro
            )
            ORDER BY wh.peildatum ASC
          ),
          '[]'::json
        ) AS items
        FROM parcel_woz_history wh
        WHERE wh.parcel_id = p.id
      ) woz_hist ON true
      WHERE UPPER(p.kadastrale_aanduiding) = ANY(${normalized}::text[])
    `;

    for (const r of rows) {
      const key = r.kadastrale_aanduiding.trim().toUpperCase();
      map.set(key, {
        kadastraleAanduiding: key,
        bagAdres: r.bag_adres,
        postcode: r.postcode,
        huisnummer: r.huisnummer,
        bagVerblijfsobjectId: r.bag_verblijfsobject_id,
        perceelOppervlakteM2:
          r.perceel_oppervlakte_m2 != null
            ? Number(r.perceel_oppervlakte_m2)
            : null,
        woonOppervlakteM2:
          r.woon_oppervlakte_m2 != null ? Number(r.woon_oppervlakte_m2) : null,
        bouwjaar: r.bouwjaar != null ? Number(r.bouwjaar) : null,
        gebruiksdoel: r.gebruiksdoel,
        woningtype: r.woningtype,
        energielabel: r.energielabel,
        energielabelGeldigTot: toIsoDate(r.energielabel_geldig_tot),
        omschrijving: r.omschrijving,
        wozWaardeEuro:
          r.woz_waarde_euro != null ? Number(r.woz_waarde_euro) : null,
        wozPeildatum: toIsoDate(r.woz_peildatum),
        wozHistory: parseWozHistoryJson(r.woz_history_json),
        wozFetchedAt: toIsoDateTime(r.woz_fetched_at),
        latestTransactiedatum: toIsoDate(r.latest_transactiedatum),
        hasVerifiedUnlock: Boolean(r.has_verified_unlock),
        enrichedAt: toIsoDateTime(r.enriched_at),
        lastCheckedAt: toIsoDateTime(r.last_checked_at),
      });
    }
    return map;
  }

  async upsertSharedParcelEnrichment(
    items: Array<
      EnrichedParcelData & {
        centroidMercator?: { x: number; y: number } | null;
      }
    >
  ): Promise<void> {
    const toWrite = items.filter((item) => !item.fromDatabaseCache);
    if (toWrite.length === 0) return;
    await this.ensureEnrichmentColumns();
    const defaultMercator = lngLatToWebMercator(4.8937, 52.3733);

    const runBulkUpsert = async (
      batch: typeof toWrite,
      pingCheckedLive: boolean
    ) => {
      if (batch.length === 0) return;
      const codes = batch.map((i) => i.kadastraleAanduiding);
      const bagAdressen = batch.map((i) => i.bagAdres);
      const postcodes = batch.map((i) => i.postcode);
      const huisnummers = batch.map((i) => i.huisnummer);
      const vboIds = batch.map((i) => i.bagVerblijfsobjectId);
      const perceelM2s = batch.map((i) =>
        i.perceelOppervlakteM2 != null ? Math.round(i.perceelOppervlakteM2) : null
      );
      const woonM2s = batch.map((i) =>
        i.woonOppervlakteM2 != null ? Math.round(i.woonOppervlakteM2) : null
      );
      const bouwjaren = batch.map((i) => i.bouwjaar);
      const gebruiksdoelen = batch.map((i) => i.gebruiksdoel);
      const woningtypes = batch.map((i) => i.woningtype);
      const energielabels = batch.map((i) => i.energielabel);
      const labelGeldigTots = batch.map((i) => i.energielabelGeldigTot);
      const omschrijvingen = batch.map((i) => i.omschrijving);
      const wozWaardes = batch.map((i) => i.wozWaardeEuro);
      const wozPeildatums = batch.map((i) => i.wozPeildatum);
      const wozFetchedAts = batch.map((i) => i.wozFetchedAt);
      const enrichedAts = batch.map((i) => i.enrichedAt);
      const latestTxDates = batch.map((i) => i.latestTransactiedatum);
      const lastCheckedAts = batch.map((i) => i.lastCheckedAt);
      const centroidXs = batch.map(
        (i) => (i.centroidMercator ?? defaultMercator).x
      );
      const centroidYs = batch.map(
        (i) => (i.centroidMercator ?? defaultMercator).y
      );

      await prisma.$executeRaw`
        INSERT INTO parcels (
          kadastrale_aanduiding,
          bag_adres,
          postcode,
          huisnummer,
          bag_verblijfsobject_id,
          perceel_oppervlakte_m2,
          woon_oppervlakte_m2,
          bouwjaar,
          gebruiksdoel,
          woningtype,
          energielabel,
          energielabel_geldig_tot,
          omschrijving,
          woz_waarde_euro,
          woz_peildatum,
          woz_fetched_at,
          enriched_at,
          latest_transactiedatum,
          last_checked_at,
          centroid_x,
          centroid_y
        )
        SELECT
          u.kadastrale_aanduiding,
          u.bag_adres,
          u.postcode,
          u.huisnummer,
          u.bag_verblijfsobject_id,
          u.perceel_oppervlakte_m2,
          u.woon_oppervlakte_m2,
          u.bouwjaar,
          u.gebruiksdoel,
          u.woningtype,
          u.energielabel,
          u.energielabel_geldig_tot::date,
          u.omschrijving,
          u.woz_waarde_euro,
          u.woz_peildatum::date,
          u.woz_fetched_at::timestamptz,
          u.enriched_at::timestamptz,
          u.latest_transactiedatum::date,
          u.last_checked_at::timestamptz,
          u.centroid_x,
          u.centroid_y
        FROM UNNEST(
          ${codes}::text[],
          ${bagAdressen}::text[],
          ${postcodes}::text[],
          ${huisnummers}::text[],
          ${vboIds}::text[],
          ${perceelM2s}::int[],
          ${woonM2s}::int[],
          ${bouwjaren}::int[],
          ${gebruiksdoelen}::text[],
          ${woningtypes}::text[],
          ${energielabels}::text[],
          ${labelGeldigTots}::text[],
          ${omschrijvingen}::text[],
          ${wozWaardes}::int[],
          ${wozPeildatums}::text[],
          ${wozFetchedAts}::text[],
          ${enrichedAts}::text[],
          ${latestTxDates}::text[],
          ${lastCheckedAts}::text[],
          ${centroidXs}::double precision[],
          ${centroidYs}::double precision[]
        ) AS u(
          kadastrale_aanduiding,
          bag_adres,
          postcode,
          huisnummer,
          bag_verblijfsobject_id,
          perceel_oppervlakte_m2,
          woon_oppervlakte_m2,
          bouwjaar,
          gebruiksdoel,
          woningtype,
          energielabel,
          energielabel_geldig_tot,
          omschrijving,
          woz_waarde_euro,
          woz_peildatum,
          woz_fetched_at,
          enriched_at,
          latest_transactiedatum,
          last_checked_at,
          centroid_x,
          centroid_y
        )
        ON CONFLICT (kadastrale_aanduiding) DO UPDATE SET
          bag_adres = COALESCE(EXCLUDED.bag_adres, parcels.bag_adres),
          postcode = COALESCE(EXCLUDED.postcode, parcels.postcode),
          huisnummer = COALESCE(EXCLUDED.huisnummer, parcels.huisnummer),
          bag_verblijfsobject_id = COALESCE(EXCLUDED.bag_verblijfsobject_id, parcels.bag_verblijfsobject_id),
          perceel_oppervlakte_m2 = COALESCE(EXCLUDED.perceel_oppervlakte_m2, parcels.perceel_oppervlakte_m2),
          woon_oppervlakte_m2 = COALESCE(EXCLUDED.woon_oppervlakte_m2, parcels.woon_oppervlakte_m2),
          bouwjaar = COALESCE(EXCLUDED.bouwjaar, parcels.bouwjaar),
          gebruiksdoel = COALESCE(EXCLUDED.gebruiksdoel, parcels.gebruiksdoel),
          woningtype = COALESCE(EXCLUDED.woningtype, parcels.woningtype),
          energielabel = COALESCE(EXCLUDED.energielabel, parcels.energielabel),
          energielabel_geldig_tot = COALESCE(EXCLUDED.energielabel_geldig_tot, parcels.energielabel_geldig_tot),
          omschrijving = COALESCE(EXCLUDED.omschrijving, parcels.omschrijving),
          woz_waarde_euro = COALESCE(EXCLUDED.woz_waarde_euro, parcels.woz_waarde_euro),
          woz_peildatum = COALESCE(EXCLUDED.woz_peildatum, parcels.woz_peildatum),
          woz_fetched_at = COALESCE(EXCLUDED.woz_fetched_at, parcels.woz_fetched_at),
          enriched_at = COALESCE(EXCLUDED.enriched_at, parcels.enriched_at),
          latest_transactiedatum = CASE
            WHEN ${pingCheckedLive} AND NOT EXISTS (
              SELECT 1 FROM parcel_price_history h WHERE h.parcel_id = parcels.id
            ) THEN EXCLUDED.latest_transactiedatum
            ELSE COALESCE(EXCLUDED.latest_transactiedatum, parcels.latest_transactiedatum)
          END,
          last_checked_at = COALESCE(EXCLUDED.last_checked_at, parcels.last_checked_at)
      `;
    };

    const livePingItems = toWrite.filter((i) => Boolean(i.pingCheckedLive));
    const standardItems = toWrite.filter((i) => !i.pingCheckedLive);
    await runBulkUpsert(livePingItems, true);
    await runBulkUpsert(standardItems, false);

    // Sla de volledige historische WOZ-reeks in één bulk UNNEST-query op in `parcel_woz_history`
    const historyCodes: string[] = [];
    const historyDates: string[] = [];
    const historyValues: number[] = [];
    const historyFetchedAts: string[] = [];
    const nowIso = new Date().toISOString();

    for (const item of toWrite) {
      const points =
        item.wozHistory && item.wozHistory.length > 0
          ? item.wozHistory
          : item.wozWaardeEuro != null &&
              item.wozWaardeEuro > 0 &&
              item.wozPeildatum
            ? [{ peildatum: item.wozPeildatum, waardeEuro: item.wozWaardeEuro }]
            : [];
      if (points.length === 0) continue;
      const fetchedIso = item.wozFetchedAt ?? nowIso;
      for (const pt of points) {
        if (!pt.peildatum || !Number.isFinite(pt.waardeEuro) || pt.waardeEuro <= 0) {
          continue;
        }
        historyCodes.push(item.kadastraleAanduiding.trim().toUpperCase());
        historyDates.push(pt.peildatum.slice(0, 10));
        historyValues.push(Math.round(pt.waardeEuro));
        historyFetchedAts.push(fetchedIso);
      }
    }

    if (historyCodes.length > 0) {
      await prisma.$executeRaw`
        INSERT INTO parcel_woz_history (
          parcel_id,
          peildatum,
          woz_waarde_euro,
          source,
          fetched_at
        )
        SELECT
          p.id,
          u.peildatum::date,
          u.woz_waarde_euro,
          'altum',
          u.fetched_at::timestamptz
        FROM UNNEST(
          ${historyCodes}::text[],
          ${historyDates}::text[],
          ${historyValues}::int[],
          ${historyFetchedAts}::text[]
        ) AS u(
          kadastrale_aanduiding,
          peildatum,
          woz_waarde_euro,
          fetched_at
        )
        JOIN parcels p
          ON UPPER(p.kadastrale_aanduiding) = u.kadastrale_aanduiding
        ON CONFLICT (parcel_id, peildatum) DO UPDATE SET
          woz_waarde_euro = EXCLUDED.woz_waarde_euro,
          fetched_at = EXCLUDED.fetched_at
      `;
    }
  }

  async followParcels(
    userId: string,
    parcels: FollowParcelInput[]
  ): Promise<{ followed: PortfolioParcelItem[]; account: UserAccountSummary }> {
    await this.ensureUserExists(userId);

    const uniqueMap = new Map<string, FollowParcelInput>();
    for (const p of parcels) {
      const code = p.kadastraleAanduiding.trim().toUpperCase();
      if (code && !uniqueMap.has(code)) {
        uniqueMap.set(code, { ...p, kadastraleAanduiding: code });
      }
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

    const [alreadyFollowedRows, existingSharedMap] = await Promise.all([
      prisma.$queryRaw<{ kadastrale_aanduiding: string }[]>`
        SELECT p.kadastrale_aanduiding
        FROM followed_parcels fp
        JOIN parcels p ON p.id = fp.parcel_id
        WHERE fp.user_id = ${userId}::uuid
          AND UPPER(p.kadastrale_aanduiding) = ANY(${codes}::text[])
      `,
      this.getSharedParcelsByCodes(codes),
    ]);
    const alreadySet = new Set(
      alreadyFollowedRows.map((r) => r.kadastrale_aanduiding.trim().toUpperCase())
    );
    const netNewCount = codes.filter((c) => !alreadySet.has(c)).length;

    if (existingCount + netNewCount > maxAllowed) {
      throw new AppError(
        `Limiet bereikt: je ${TIER_LIMITS[tier].label}-account ondersteunt maximaal ${maxAllowed} gevolgde percelen (huidig: ${existingCount}).`,
        403,
        "FOLLOW_LIMIT_EXCEEDED"
      );
    }

    // Bulk UNNEST-upsert: 2 SQL-statements voor 1 tot 500 percelen (~30ms, nooit P2028 timeout).
    // Ontbrekende externe verrijking (PDOK/EP-Online/Altum/WOZ) loopt daarna rustig in batches.
    const nowIso = new Date().toISOString();
    const prepared = deduped.map((item) => {
      const { x, y } = item.centroidMercator;
      const cached = existingSharedMap.get(item.kadastraleAanduiding);
      const hasClientEnrichment = Boolean(
        item.energielabel || item.omschrijving || item.bouwjaar != null
      );
      const wozWaardeEuro =
        item.wozWaardeEuro ?? cached?.wozWaardeEuro ?? null;
      const wozPeildatum = item.wozPeildatum ?? cached?.wozPeildatum ?? null;
      const summary =
        item.omschrijving ??
        cached?.omschrijving ??
        buildParcelSummaryText({
          kadastraleAanduiding: item.kadastraleAanduiding,
          bagAdres: item.bagAdres ?? cached?.bagAdres ?? null,
          woningtype: item.woningtype ?? cached?.woningtype ?? null,
          gebruiksdoel: item.gebruiksdoel ?? cached?.gebruiksdoel ?? null,
          bouwjaar: item.bouwjaar ?? cached?.bouwjaar ?? null,
          woonOppervlakteM2:
            item.woonOppervlakteM2 ?? cached?.woonOppervlakteM2 ?? null,
          perceelOppervlakteM2:
            item.perceelOppervlakteM2 ?? cached?.perceelOppervlakteM2 ?? null,
          energielabel: item.energielabel ?? cached?.energielabel ?? null,
          energielabelGeldigTot:
            item.energielabelGeldigTot ?? cached?.energielabelGeldigTot ?? null,
          wozWaardeEuro,
          wozPeildatum,
          latestTransactiedatum:
            item.latestTransactiedatum ?? cached?.latestTransactiedatum ?? null,
        });
      const enrichedAt =
        cached?.enrichedAt ?? (hasClientEnrichment ? nowIso : null);
      const lastCheckedAt =
        cached?.lastCheckedAt ?? (item.latestTransactiedatum ? nowIso : null);
      const perceelM2Raw =
        item.perceelOppervlakteM2 ?? cached?.perceelOppervlakteM2 ?? null;
      const woonM2Raw =
        item.woonOppervlakteM2 ?? cached?.woonOppervlakteM2 ?? null;

      return {
        code: item.kadastraleAanduiding,
        bagAdres: item.bagAdres ?? cached?.bagAdres ?? null,
        postcode: item.postcode ?? cached?.postcode ?? null,
        huisnummer: item.huisnummer ?? cached?.huisnummer ?? null,
        bagVerblijfsobjectId:
          item.bagVerblijfsobjectId ?? cached?.bagVerblijfsobjectId ?? null,
        perceelOppervlakteM2:
          perceelM2Raw != null ? Math.round(perceelM2Raw) : null,
        woonOppervlakteM2: woonM2Raw != null ? Math.round(woonM2Raw) : null,
        bouwjaar: item.bouwjaar ?? cached?.bouwjaar ?? null,
        gebruiksdoel: item.gebruiksdoel ?? cached?.gebruiksdoel ?? null,
        woningtype: item.woningtype ?? cached?.woningtype ?? null,
        energielabel: item.energielabel ?? cached?.energielabel ?? null,
        energielabelGeldigTot:
          item.energielabelGeldigTot ?? cached?.energielabelGeldigTot ?? null,
        omschrijving: summary ?? null,
        wozWaardeEuro,
        wozPeildatum,
        enrichedAt,
        latestTransactiedatum:
          item.latestTransactiedatum ?? cached?.latestTransactiedatum ?? null,
        lastCheckedAt,
        x,
        y,
      };
    });

    await prisma.$transaction(
      async (tx) => {
        const upsertedRows = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO parcels (
            kadastrale_aanduiding,
            bag_adres,
            postcode,
            huisnummer,
            bag_verblijfsobject_id,
            perceel_oppervlakte_m2,
            woon_oppervlakte_m2,
            bouwjaar,
            gebruiksdoel,
            woningtype,
            energielabel,
            energielabel_geldig_tot,
            omschrijving,
            woz_waarde_euro,
            woz_peildatum,
            enriched_at,
            latest_transactiedatum,
            last_checked_at,
            centroid_x,
            centroid_y
          )
          SELECT
            u.kadastrale_aanduiding,
            u.bag_adres,
            u.postcode,
            u.huisnummer,
            u.bag_verblijfsobject_id,
            u.perceel_oppervlakte_m2,
            u.woon_oppervlakte_m2,
            u.bouwjaar,
            u.gebruiksdoel,
            u.woningtype,
            u.energielabel,
            u.energielabel_geldig_tot::date,
            u.omschrijving,
            u.woz_waarde_euro,
            u.woz_peildatum::date,
            u.enriched_at::timestamptz,
            u.latest_transactiedatum::date,
            u.last_checked_at::timestamptz,
            u.centroid_x,
            u.centroid_y
          FROM UNNEST(
            ${prepared.map((r) => r.code)}::text[],
            ${prepared.map((r) => r.bagAdres)}::text[],
            ${prepared.map((r) => r.postcode)}::text[],
            ${prepared.map((r) => r.huisnummer)}::text[],
            ${prepared.map((r) => r.bagVerblijfsobjectId)}::text[],
            ${prepared.map((r) => r.perceelOppervlakteM2)}::int[],
            ${prepared.map((r) => r.woonOppervlakteM2)}::int[],
            ${prepared.map((r) => r.bouwjaar)}::int[],
            ${prepared.map((r) => r.gebruiksdoel)}::text[],
            ${prepared.map((r) => r.woningtype)}::text[],
            ${prepared.map((r) => r.energielabel)}::text[],
            ${prepared.map((r) => r.energielabelGeldigTot)}::text[],
            ${prepared.map((r) => r.omschrijving)}::text[],
            ${prepared.map((r) => r.wozWaardeEuro)}::int[],
            ${prepared.map((r) => r.wozPeildatum)}::text[],
            ${prepared.map((r) => r.enrichedAt)}::text[],
            ${prepared.map((r) => r.latestTransactiedatum)}::text[],
            ${prepared.map((r) => r.lastCheckedAt)}::text[],
            ${prepared.map((r) => r.x)}::double precision[],
            ${prepared.map((r) => r.y)}::double precision[]
          ) AS u(
            kadastrale_aanduiding,
            bag_adres,
            postcode,
            huisnummer,
            bag_verblijfsobject_id,
            perceel_oppervlakte_m2,
            woon_oppervlakte_m2,
            bouwjaar,
            gebruiksdoel,
            woningtype,
            energielabel,
            energielabel_geldig_tot,
            omschrijving,
            woz_waarde_euro,
            woz_peildatum,
            enriched_at,
            latest_transactiedatum,
            last_checked_at,
            centroid_x,
            centroid_y
          )
          ON CONFLICT (kadastrale_aanduiding) DO UPDATE SET
            bag_adres = COALESCE(EXCLUDED.bag_adres, parcels.bag_adres),
            postcode = COALESCE(EXCLUDED.postcode, parcels.postcode),
            huisnummer = COALESCE(EXCLUDED.huisnummer, parcels.huisnummer),
            bag_verblijfsobject_id = COALESCE(EXCLUDED.bag_verblijfsobject_id, parcels.bag_verblijfsobject_id),
            perceel_oppervlakte_m2 = COALESCE(EXCLUDED.perceel_oppervlakte_m2, parcels.perceel_oppervlakte_m2),
            woon_oppervlakte_m2 = COALESCE(EXCLUDED.woon_oppervlakte_m2, parcels.woon_oppervlakte_m2),
            bouwjaar = COALESCE(EXCLUDED.bouwjaar, parcels.bouwjaar),
            gebruiksdoel = COALESCE(EXCLUDED.gebruiksdoel, parcels.gebruiksdoel),
            woningtype = COALESCE(EXCLUDED.woningtype, parcels.woningtype),
            energielabel = COALESCE(EXCLUDED.energielabel, parcels.energielabel),
            energielabel_geldig_tot = COALESCE(EXCLUDED.energielabel_geldig_tot, parcels.energielabel_geldig_tot),
            omschrijving = COALESCE(EXCLUDED.omschrijving, parcels.omschrijving),
            woz_waarde_euro = COALESCE(EXCLUDED.woz_waarde_euro, parcels.woz_waarde_euro),
            woz_peildatum = COALESCE(EXCLUDED.woz_peildatum, parcels.woz_peildatum),
            enriched_at = COALESCE(EXCLUDED.enriched_at, parcels.enriched_at),
            latest_transactiedatum = COALESCE(EXCLUDED.latest_transactiedatum, parcels.latest_transactiedatum),
            last_checked_at = COALESCE(EXCLUDED.last_checked_at, parcels.last_checked_at)
          RETURNING id::text AS id
        `;

        const parcelIds = upsertedRows.map((r) => r.id);
        if (parcelIds.length > 0) {
          await tx.$executeRaw`
            INSERT INTO followed_parcels (user_id, parcel_id)
            SELECT ${userId}::uuid, pid
            FROM UNNEST(${parcelIds}::uuid[]) AS pid
            ON CONFLICT (user_id, parcel_id) DO NOTHING
          `;
        }
      },
      { timeout: 15_000 }
    );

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
    const normalizedCodes = kadastraleAanduidingen
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    if (normalizedCodes.length === 0) {
      return { removedCount: 0, account: await this.getAccountSummary(userId) };
    }

    const removedCount = await prisma.$executeRaw`
      DELETE FROM followed_parcels fp
      USING parcels p
      WHERE fp.parcel_id = p.id
        AND fp.user_id = ${userId}::uuid
        AND UPPER(p.kadastrale_aanduiding) = ANY(${normalizedCodes}::text[])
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
        p.bag_verblijfsobject_id,
        p.perceel_oppervlakte_m2,
        p.woon_oppervlakte_m2,
        p.bouwjaar,
        p.gebruiksdoel,
        p.woningtype,
        p.energielabel,
        p.energielabel_geldig_tot,
        p.omschrijving,
        p.woz_waarde_euro,
        p.woz_peildatum,
        woz_hist.items AS woz_history_json,
        p.woz_fetched_at,
        p.enriched_at,
        p.last_checked_at,
        p.centroid_x AS cx_3857,
        p.centroid_y AS cy_3857,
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
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          json_agg(
            json_build_object(
              'peildatum', to_char(wh.peildatum, 'YYYY-MM-DD'),
              'waardeEuro', wh.woz_waarde_euro
            )
            ORDER BY wh.peildatum ASC
          ),
          '[]'::json
        ) AS items
        FROM parcel_woz_history wh
        WHERE wh.parcel_id = p.id
      ) woz_hist ON true
      WHERE fp.user_id = ${userId}::uuid
        AND p.centroid_x BETWEEN ${bbox.minX} AND ${bbox.maxX}
        AND p.centroid_y BETWEEN ${bbox.minY} AND ${bbox.maxY}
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
        p.bag_verblijfsobject_id,
        p.perceel_oppervlakte_m2,
        p.woon_oppervlakte_m2,
        p.bouwjaar,
        p.gebruiksdoel,
        p.woningtype,
        p.energielabel,
        p.energielabel_geldig_tot,
        p.omschrijving,
        p.woz_waarde_euro,
        p.woz_peildatum,
        woz_hist.items AS woz_history_json,
        p.woz_fetched_at,
        p.enriched_at,
        p.last_checked_at,
        p.centroid_x AS cx_3857,
        p.centroid_y AS cy_3857,
        unlocked.koopsom AS unlocked_koopsom,
        unlocked.transactiedatum AS unlocked_transactiedatum,
        unlocked.rechtensituatie_datum AS unlocked_rechtensituatie_datum,
        p.latest_transactiedatum,
        p.actualiteit_rechtensituatie,
        (fp.id IS NOT NULL) AS is_followed,
        COALESCE(fp.has_unread_mutation, false) AS has_unread_mutation,
        COALESCE(fp.created_at, unlocked.unlocked_at) AS followed_at
      FROM parcels p
      LEFT JOIN followed_parcels fp
        ON fp.parcel_id = p.id AND fp.user_id = ${userId}::uuid
      LEFT JOIN LATERAL (
        SELECT pph.koopsom, pph.transactiedatum, pph.rechtensituatie_datum, upu.unlocked_at
        FROM user_parcel_unlocks upu
        JOIN parcel_price_history pph ON pph.id = upu.price_history_id
        WHERE upu.user_id = ${userId}::uuid
          AND upu.parcel_id = p.id
        ORDER BY pph.rechtensituatie_datum DESC
        LIMIT 1
      ) unlocked ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          json_agg(
            json_build_object(
              'peildatum', to_char(wh.peildatum, 'YYYY-MM-DD'),
              'waardeEuro', wh.woz_waarde_euro
            )
            ORDER BY wh.peildatum ASC
          ),
          '[]'::json
        ) AS items
        FROM parcel_woz_history wh
        WHERE wh.parcel_id = p.id
      ) woz_hist ON true
      WHERE fp.id IS NOT NULL OR unlocked.koopsom IS NOT NULL
      ORDER BY COALESCE(fp.has_unread_mutation, false) DESC, COALESCE(fp.created_at, unlocked.unlocked_at) DESC
    `;

    return rows.map(mapRawRowToItem);
  }

  async getParcelsPendingEnrichment(
    userId: string,
    options?: {
      codes?: string[];
      excludeCodes?: string[];
      priorityCodes?: string[];
      limit?: number;
    }
  ): Promise<{ items: PortfolioParcelItem[]; totalPendingCount: number }> {
    await this.ensureUserExists(userId);
    const take = Math.max(1, Math.min(25, options?.limit ?? 8));
    const filterCodes = (options?.codes ?? [])
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    const excludeCodes = (options?.excludeCodes ?? [])
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    const priorityCodes = (options?.priorityCodes ?? [])
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    const hasFilter = filterCodes.length > 0;

    const [countRows, rows] = await Promise.all([
      hasFilter
        ? prisma.$queryRaw<{ cnt: bigint }[]>`
            SELECT COUNT(*)::bigint AS cnt
            FROM parcels p
            LEFT JOIN followed_parcels fp
              ON fp.parcel_id = p.id AND fp.user_id = ${userId}::uuid
            WHERE (
                fp.id IS NOT NULL
                OR EXISTS (
                  SELECT 1 FROM user_parcel_unlocks upu
                  WHERE upu.user_id = ${userId}::uuid AND upu.parcel_id = p.id
                )
              )
              AND UPPER(p.kadastrale_aanduiding) = ANY(${filterCodes}::text[])
              AND (
                cardinality(${excludeCodes}::text[]) = 0
                OR NOT (UPPER(p.kadastrale_aanduiding) = ANY(${excludeCodes}::text[]))
              )
              AND (
                p.woz_fetched_at IS NULL
                OR p.enriched_at IS NULL
                OR (
                  p.woz_waarde_euro IS NOT NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM parcel_woz_history wh WHERE wh.parcel_id = p.id
                  )
                )
              )
          `
        : prisma.$queryRaw<{ cnt: bigint }[]>`
            SELECT COUNT(*)::bigint AS cnt
            FROM parcels p
            LEFT JOIN followed_parcels fp
              ON fp.parcel_id = p.id AND fp.user_id = ${userId}::uuid
            WHERE (
                fp.id IS NOT NULL
                OR EXISTS (
                  SELECT 1 FROM user_parcel_unlocks upu
                  WHERE upu.user_id = ${userId}::uuid AND upu.parcel_id = p.id
                )
              )
              AND (
                cardinality(${excludeCodes}::text[]) = 0
                OR NOT (UPPER(p.kadastrale_aanduiding) = ANY(${excludeCodes}::text[]))
              )
              AND (
                p.woz_fetched_at IS NULL
                OR p.enriched_at IS NULL
                OR (
                  p.woz_waarde_euro IS NOT NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM parcel_woz_history wh WHERE wh.parcel_id = p.id
                  )
                )
              )
          `,
      hasFilter
        ? prisma.$queryRaw<RawPortfolioRow[]>`
            SELECT
              p.id::text AS parcel_id,
              p.kadastrale_aanduiding,
              p.bag_adres,
              p.postcode,
              p.huisnummer,
              p.bag_verblijfsobject_id,
              p.perceel_oppervlakte_m2,
              p.woon_oppervlakte_m2,
              p.bouwjaar,
              p.gebruiksdoel,
              p.woningtype,
              p.energielabel,
              p.energielabel_geldig_tot,
              p.omschrijving,
              p.woz_waarde_euro,
              p.woz_peildatum,
              woz_hist.items AS woz_history_json,
              p.woz_fetched_at,
              p.enriched_at,
              p.last_checked_at,
              p.centroid_x AS cx_3857,
              p.centroid_y AS cy_3857,
              unlocked.koopsom AS unlocked_koopsom,
              unlocked.transactiedatum AS unlocked_transactiedatum,
              unlocked.rechtensituatie_datum AS unlocked_rechtensituatie_datum,
              p.latest_transactiedatum,
              p.actualiteit_rechtensituatie,
              (fp.id IS NOT NULL) AS is_followed,
              COALESCE(fp.has_unread_mutation, false) AS has_unread_mutation,
              COALESCE(fp.created_at, unlocked.unlocked_at) AS followed_at
            FROM parcels p
            LEFT JOIN followed_parcels fp
              ON fp.parcel_id = p.id AND fp.user_id = ${userId}::uuid
            LEFT JOIN LATERAL (
              SELECT pph.koopsom, pph.transactiedatum, pph.rechtensituatie_datum, upu.unlocked_at
              FROM user_parcel_unlocks upu
              JOIN parcel_price_history pph ON pph.id = upu.price_history_id
              WHERE upu.user_id = ${userId}::uuid
                AND upu.parcel_id = p.id
              ORDER BY pph.rechtensituatie_datum DESC
              LIMIT 1
            ) unlocked ON true
            LEFT JOIN LATERAL (
              SELECT COALESCE(
                json_agg(
                  json_build_object(
                    'peildatum', to_char(wh.peildatum, 'YYYY-MM-DD'),
                    'waardeEuro', wh.woz_waarde_euro
                  )
                  ORDER BY wh.peildatum ASC
                ),
                '[]'::json
              ) AS items
              FROM parcel_woz_history wh
              WHERE wh.parcel_id = p.id
            ) woz_hist ON true
            WHERE (fp.id IS NOT NULL OR unlocked.koopsom IS NOT NULL)
              AND UPPER(p.kadastrale_aanduiding) = ANY(${filterCodes}::text[])
              AND (
                cardinality(${excludeCodes}::text[]) = 0
                OR NOT (UPPER(p.kadastrale_aanduiding) = ANY(${excludeCodes}::text[]))
              )
              AND (
                p.woz_fetched_at IS NULL
                OR p.enriched_at IS NULL
                OR (
                  p.woz_waarde_euro IS NOT NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM parcel_woz_history wh WHERE wh.parcel_id = p.id
                  )
                )
              )
            ORDER BY
              (UPPER(p.kadastrale_aanduiding) = ANY(${priorityCodes}::text[])) DESC,
              COALESCE(fp.created_at, unlocked.unlocked_at) DESC
            LIMIT ${take}
          `
        : prisma.$queryRaw<RawPortfolioRow[]>`
            SELECT
              p.id::text AS parcel_id,
              p.kadastrale_aanduiding,
              p.bag_adres,
              p.postcode,
              p.huisnummer,
              p.bag_verblijfsobject_id,
              p.perceel_oppervlakte_m2,
              p.woon_oppervlakte_m2,
              p.bouwjaar,
              p.gebruiksdoel,
              p.woningtype,
              p.energielabel,
              p.energielabel_geldig_tot,
              p.omschrijving,
              p.woz_waarde_euro,
              p.woz_peildatum,
              woz_hist.items AS woz_history_json,
              p.woz_fetched_at,
              p.enriched_at,
              p.last_checked_at,
              p.centroid_x AS cx_3857,
              p.centroid_y AS cy_3857,
              unlocked.koopsom AS unlocked_koopsom,
              unlocked.transactiedatum AS unlocked_transactiedatum,
              unlocked.rechtensituatie_datum AS unlocked_rechtensituatie_datum,
              p.latest_transactiedatum,
              p.actualiteit_rechtensituatie,
              (fp.id IS NOT NULL) AS is_followed,
              COALESCE(fp.has_unread_mutation, false) AS has_unread_mutation,
              COALESCE(fp.created_at, unlocked.unlocked_at) AS followed_at
            FROM parcels p
            LEFT JOIN followed_parcels fp
              ON fp.parcel_id = p.id AND fp.user_id = ${userId}::uuid
            LEFT JOIN LATERAL (
              SELECT pph.koopsom, pph.transactiedatum, pph.rechtensituatie_datum, upu.unlocked_at
              FROM user_parcel_unlocks upu
              JOIN parcel_price_history pph ON pph.id = upu.price_history_id
              WHERE upu.user_id = ${userId}::uuid
                AND upu.parcel_id = p.id
              ORDER BY pph.rechtensituatie_datum DESC
              LIMIT 1
            ) unlocked ON true
            LEFT JOIN LATERAL (
              SELECT COALESCE(
                json_agg(
                  json_build_object(
                    'peildatum', to_char(wh.peildatum, 'YYYY-MM-DD'),
                    'waardeEuro', wh.woz_waarde_euro
                  )
                  ORDER BY wh.peildatum ASC
                ),
                '[]'::json
              ) AS items
              FROM parcel_woz_history wh
              WHERE wh.parcel_id = p.id
            ) woz_hist ON true
            WHERE (fp.id IS NOT NULL OR unlocked.koopsom IS NOT NULL)
              AND (
                cardinality(${excludeCodes}::text[]) = 0
                OR NOT (UPPER(p.kadastrale_aanduiding) = ANY(${excludeCodes}::text[]))
              )
              AND (
                p.woz_fetched_at IS NULL
                OR p.enriched_at IS NULL
                OR (
                  p.woz_waarde_euro IS NOT NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM parcel_woz_history wh WHERE wh.parcel_id = p.id
                  )
                )
              )
            ORDER BY
              (UPPER(p.kadastrale_aanduiding) = ANY(${priorityCodes}::text[])) DESC,
              COALESCE(fp.created_at, unlocked.unlocked_at) DESC
            LIMIT ${take}
          `,
    ]);

    return {
      items: rows.map(mapRawRowToItem),
      totalPendingCount: Number(countRows[0]?.cnt ?? 0),
    };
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
        p.bag_verblijfsobject_id,
        p.perceel_oppervlakte_m2,
        p.woon_oppervlakte_m2,
        p.bouwjaar,
        p.gebruiksdoel,
        p.woningtype,
        p.energielabel,
        p.energielabel_geldig_tot,
        p.omschrijving,
        p.woz_waarde_euro,
        p.woz_peildatum,
        woz_hist.items AS woz_history_json,
        p.woz_fetched_at,
        p.enriched_at,
        p.last_checked_at,
        p.centroid_x AS cx_3857,
        p.centroid_y AS cy_3857,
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
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          json_agg(
            json_build_object(
              'peildatum', to_char(wh.peildatum, 'YYYY-MM-DD'),
              'waardeEuro', wh.woz_waarde_euro
            )
            ORDER BY wh.peildatum ASC
          ),
          '[]'::json
        ) AS items
        FROM parcel_woz_history wh
        WHERE wh.parcel_id = p.id
      ) woz_hist ON true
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
    items: BulkUnlockParcelInput[],
    options?: BulkUnlockOptions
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

    // Database-first verrijking (gedeeld over alle gebruikers): haalt alleen ontbrekende
    // BAG-, EP-Online- en WOZ-gegevens eenmalig op en slaat ze centraal op in `parcels`.
    const defaultMercator = lngLatToWebMercator(4.8937, 52.3733);
    const existingSharedMap = await this.getSharedParcelsByCodes(codes);
    const enrichedMap = await enrichParcelsDatabaseFirst(
      deduped.map((item) => {
        const pt = item.centroidMercator ?? defaultMercator;
        return {
          kadastraleAanduiding: item.kadastraleAanduiding,
          bagAdres: item.bagAdres,
          postcode: item.postcode,
          huisnummer: item.huisnummer,
          bagVerblijfsobjectId: item.bagVerblijfsobjectId,
          centroidLngLat:
            item.centroidLngLat ?? webMercatorToLngLat(pt.x, pt.y),
          perceelOppervlakteM2: item.perceelOppervlakteM2,
          woonOppervlakteM2: item.woonOppervlakteM2,
        };
      }),
      existingSharedMap,
      { includeTransactionPing: false, includeWoz: true }
    );

    // Zorg dat alle gevraagde percelen + verrijkte kenmerken (incl. WOZ) in `parcels` staan
    await prisma.$transaction(async (tx) => {
      for (const item of deduped) {
        const pt = item.centroidMercator ?? defaultMercator;
        const enriched = enrichedMap.get(item.kadastraleAanduiding.toUpperCase());

        await tx.$executeRaw`
          INSERT INTO parcels (
            kadastrale_aanduiding,
            bag_adres,
            postcode,
            huisnummer,
            bag_verblijfsobject_id,
            perceel_oppervlakte_m2,
            woon_oppervlakte_m2,
            bouwjaar,
            gebruiksdoel,
            woningtype,
            energielabel,
            energielabel_geldig_tot,
            omschrijving,
            woz_waarde_euro,
            woz_peildatum,
            woz_fetched_at,
            enriched_at,
            centroid_x,
            centroid_y
          )
          VALUES (
            ${item.kadastraleAanduiding},
            ${enriched?.bagAdres ?? item.bagAdres ?? null},
            ${enriched?.postcode ?? item.postcode ?? null},
            ${enriched?.huisnummer ?? item.huisnummer ?? null},
            ${enriched?.bagVerblijfsobjectId ?? item.bagVerblijfsobjectId ?? null},
            ${enriched?.perceelOppervlakteM2 ?? item.perceelOppervlakteM2 ?? null},
            ${enriched?.woonOppervlakteM2 ?? item.woonOppervlakteM2 ?? null},
            ${enriched?.bouwjaar ?? null},
            ${enriched?.gebruiksdoel ?? null},
            ${enriched?.woningtype ?? null},
            ${enriched?.energielabel ?? null},
            ${enriched?.energielabelGeldigTot ?? null}::date,
            ${enriched?.omschrijving ?? null},
            ${enriched?.wozWaardeEuro ?? null},
            ${enriched?.wozPeildatum ?? null}::date,
            ${enriched?.wozFetchedAt ?? null}::timestamptz,
            ${enriched?.enrichedAt ?? null}::timestamptz,
            ${pt.x},
            ${pt.y}
          )
          ON CONFLICT (kadastrale_aanduiding) DO UPDATE SET
            bag_adres = COALESCE(EXCLUDED.bag_adres, parcels.bag_adres),
            postcode = COALESCE(EXCLUDED.postcode, parcels.postcode),
            huisnummer = COALESCE(EXCLUDED.huisnummer, parcels.huisnummer),
            bag_verblijfsobject_id = COALESCE(EXCLUDED.bag_verblijfsobject_id, parcels.bag_verblijfsobject_id),
            perceel_oppervlakte_m2 = COALESCE(EXCLUDED.perceel_oppervlakte_m2, parcels.perceel_oppervlakte_m2),
            woon_oppervlakte_m2 = COALESCE(EXCLUDED.woon_oppervlakte_m2, parcels.woon_oppervlakte_m2),
            bouwjaar = COALESCE(EXCLUDED.bouwjaar, parcels.bouwjaar),
            gebruiksdoel = COALESCE(EXCLUDED.gebruiksdoel, parcels.gebruiksdoel),
            woningtype = COALESCE(EXCLUDED.woningtype, parcels.woningtype),
            energielabel = COALESCE(EXCLUDED.energielabel, parcels.energielabel),
            energielabel_geldig_tot = COALESCE(EXCLUDED.energielabel_geldig_tot, parcels.energielabel_geldig_tot),
            omschrijving = COALESCE(EXCLUDED.omschrijving, parcels.omschrijving),
            woz_waarde_euro = COALESCE(EXCLUDED.woz_waarde_euro, parcels.woz_waarde_euro),
            woz_peildatum = COALESCE(EXCLUDED.woz_peildatum, parcels.woz_peildatum),
            woz_fetched_at = COALESCE(EXCLUDED.woz_fetched_at, parcels.woz_fetched_at),
            enriched_at = COALESCE(EXCLUDED.enriched_at, parcels.enriched_at)
        `;
      }
    });

    // Sla ook de volledige WOZ-historie van de ontgrendelde percelen centraal op in `parcel_woz_history`
    const unlockHistoryCodes: string[] = [];
    const unlockHistoryDates: string[] = [];
    const unlockHistoryValues: number[] = [];
    const unlockHistoryFetchedAts: string[] = [];
    const unlockNowIso = new Date().toISOString();
    for (const item of deduped) {
      const enriched = enrichedMap.get(item.kadastraleAanduiding.toUpperCase());
      if (!enriched || enriched.fromDatabaseCache) continue;
      const points =
        enriched.wozHistory && enriched.wozHistory.length > 0
          ? enriched.wozHistory
          : enriched.wozWaardeEuro != null &&
              enriched.wozWaardeEuro > 0 &&
              enriched.wozPeildatum
            ? [
                {
                  peildatum: enriched.wozPeildatum,
                  waardeEuro: enriched.wozWaardeEuro,
                },
              ]
            : [];
      const fetchedIso = enriched.wozFetchedAt ?? unlockNowIso;
      for (const pt of points) {
        if (!pt.peildatum || !Number.isFinite(pt.waardeEuro) || pt.waardeEuro <= 0) {
          continue;
        }
        unlockHistoryCodes.push(item.kadastraleAanduiding.trim().toUpperCase());
        unlockHistoryDates.push(pt.peildatum.slice(0, 10));
        unlockHistoryValues.push(Math.round(pt.waardeEuro));
        unlockHistoryFetchedAts.push(fetchedIso);
      }
    }
    if (unlockHistoryCodes.length > 0) {
      await prisma.$executeRaw`
        INSERT INTO parcel_woz_history (
          parcel_id,
          peildatum,
          woz_waarde_euro,
          source,
          fetched_at
        )
        SELECT
          p.id,
          u.peildatum::date,
          u.woz_waarde_euro,
          'altum',
          u.fetched_at::timestamptz
        FROM UNNEST(
          ${unlockHistoryCodes}::text[],
          ${unlockHistoryDates}::text[],
          ${unlockHistoryValues}::int[],
          ${unlockHistoryFetchedAts}::text[]
        ) AS u(
          kadastrale_aanduiding,
          peildatum,
          woz_waarde_euro,
          fetched_at
        )
        JOIN parcels p
          ON UPPER(p.kadastrale_aanduiding) = u.kadastrale_aanduiding
        ON CONFLICT (parcel_id, peildatum) DO UPDATE SET
          woz_waarde_euro = EXCLUDED.woz_waarde_euro,
          fetched_at = EXCLUDED.fetched_at
      `;
    }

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
      bouwjaar: number | null;
      gebruiksdoel: string | null;
      woningtype: string | null;
      energielabel: string | null;
      energielabel_geldig_tot: Date | string | null;
      omschrijving: string | null;
      woz_waarde_euro: number | null;
      woz_peildatum: Date | string | null;
      woz_history_json?: unknown;
      woz_fetched_at: Date | string | null;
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
        p.bouwjaar,
        p.gebruiksdoel,
        p.woningtype,
        p.energielabel,
        p.energielabel_geldig_tot,
        p.omschrijving,
        p.woz_waarde_euro,
        p.woz_peildatum,
        woz_hist.items AS woz_history_json,
        p.woz_fetched_at,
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
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          json_agg(
            json_build_object(
              'peildatum', to_char(wh.peildatum, 'YYYY-MM-DD'),
              'waardeEuro', wh.woz_waarde_euro
            )
            ORDER BY wh.peildatum ASC
          ),
          '[]'::json
        ) AS items
        FROM parcel_woz_history wh
        WHERE wh.parcel_id = p.id
      ) woz_hist ON true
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

    const rawNeededCount = needCreditRows.length;
    const creditsNeeded =
      rawNeededCount === 0
        ? 0
        : options?.overrideCreditsTotal != null
          ? Math.min(rawNeededCount, Math.max(0, options.overrideCreditsTotal))
          : options?.computeCreditsForCount
            ? Math.min(rawNeededCount, Math.max(0, options.computeCreditsForCount(rawNeededCount)))
            : rawNeededCount;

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
            description:
              options?.transactionDescription ??
              `Koopsom opvraging (${rawNeededCount} ${
                rawNeededCount === 1 ? "perceel" : "percelen"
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
      bouwjaar: row.bouwjaar,
      gebruiksdoel: row.gebruiksdoel,
      woningtype: row.woningtype,
      energielabel: row.energielabel,
      energielabelGeldigTot: toIsoDate(row.energielabel_geldig_tot),
      omschrijving: row.omschrijving,
      wozWaardeEuro: row.woz_waarde_euro != null ? Number(row.woz_waarde_euro) : null,
      wozPeildatum: toIsoDate(row.woz_peildatum),
      wozHistory: parseWozHistoryJson(row.woz_history_json),
      wozFetchedAt: toIsoDateTime(row.woz_fetched_at),
    }));

    const fetchedOutcomes = await Promise.all(
      needCreditRows.map((row) =>
        limit(async (): Promise<BulkUnlockItemResult> => {
          const rowWozHistory = parseWozHistoryJson(row.woz_history_json);
          const rowWozFetchedAt = toIsoDateTime(row.woz_fetched_at);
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
                bouwjaar: row.bouwjaar,
                gebruiksdoel: row.gebruiksdoel,
                woningtype: row.woningtype,
                energielabel: row.energielabel,
                energielabelGeldigTot: toIsoDate(row.energielabel_geldig_tot),
                omschrijving: row.omschrijving,
                wozWaardeEuro:
                  row.woz_waarde_euro != null ? Number(row.woz_waarde_euro) : null,
                wozPeildatum: toIsoDate(row.woz_peildatum),
                wozHistory: rowWozHistory,
                wozFetchedAt: rowWozFetchedAt,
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

            const refreshedSummary =
              buildParcelSummaryText({
                kadastraleAanduiding: row.kadastrale_aanduiding,
                bagAdres: row.bag_adres,
                woningtype: row.woningtype,
                gebruiksdoel: row.gebruiksdoel,
                bouwjaar: row.bouwjaar,
                woonOppervlakteM2: row.woon_oppervlakte_m2,
                perceelOppervlakteM2: row.perceel_oppervlakte_m2,
                energielabel: row.energielabel,
                energielabelGeldigTot: toIsoDate(row.energielabel_geldig_tot),
                wozWaardeEuro:
                  row.woz_waarde_euro != null ? Number(row.woz_waarde_euro) : null,
                wozPeildatum: toIsoDate(row.woz_peildatum),
                latestTransactiedatum: koopsom.transactiedatum,
              }) ?? row.omschrijving;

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

              // Denormalisatie voor razendsnelle kaartkleuren & gedeelde omschrijving zonder JOINs
              await tx.$executeRaw`
                UPDATE parcels
                SET
                  latest_koopsom = ${BigInt(koopsom.koopsomCents)},
                  latest_transactiedatum = ${koopsom.transactiedatum}::date,
                  actualiteit_rechtensituatie = ${koopsom.rechtensituatieDatum}::timestamptz,
                  omschrijving = COALESCE(${refreshedSummary}, parcels.omschrijving),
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
              bouwjaar: row.bouwjaar,
              gebruiksdoel: row.gebruiksdoel,
              woningtype: row.woningtype,
              energielabel: row.energielabel,
              energielabelGeldigTot: toIsoDate(row.energielabel_geldig_tot),
              omschrijving: refreshedSummary,
              wozWaardeEuro:
                row.woz_waarde_euro != null ? Number(row.woz_waarde_euro) : null,
              wozPeildatum: toIsoDate(row.woz_peildatum),
              wozHistory: rowWozHistory,
              wozFetchedAt: rowWozFetchedAt,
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
              bouwjaar: row.bouwjaar,
              gebruiksdoel: row.gebruiksdoel,
              woningtype: row.woningtype,
              energielabel: row.energielabel,
              energielabelGeldigTot: toIsoDate(row.energielabel_geldig_tot),
              omschrijving: row.omschrijving,
              wozWaardeEuro:
                row.woz_waarde_euro != null ? Number(row.woz_waarde_euro) : null,
              wozPeildatum: toIsoDate(row.woz_peildatum),
              wozHistory: rowWozHistory,
              wozFetchedAt: rowWozFetchedAt,
              error: (err as Error).message,
            };
          }
        })
      )
    );

    results.push(...fetchedOutcomes);

    // Stap 4: Automatische terugboeking voor eventueel gefaalde lookups
    const failedCount = fetchedOutcomes.filter((r) => r.status === "failed").length;
    const succeededCount = fetchedOutcomes.length - failedCount;
    const expectedCreditsForSucceeded =
      succeededCount === 0
        ? 0
        : options?.computeCreditsForCount
          ? Math.min(
              succeededCount,
              Math.max(0, options.computeCreditsForCount(succeededCount))
            )
          : succeededCount;
    const refundCredits =
      failedCount > 0
        ? Math.max(0, creditsNeeded - expectedCreditsForSucceeded)
        : 0;

    if (refundCredits > 0) {
      balanceAfterCharge = await prisma.$transaction(async (tx) => {
        const updated = await tx.$queryRaw<{ credits_balance: number }[]>`
          UPDATE users
          SET credits_balance = credits_balance + ${refundCredits}
          WHERE id = ${userId}::uuid
          RETURNING credits_balance
        `;
        await tx.creditTransaction.create({
          data: {
            userId,
            amount: refundCredits,
            type: "refund",
            description: `Automatische terugboeking (${failedCount} mislukte Kadaster-opvraging)`,
          },
        });
        return updated[0].credits_balance;
      });
    }

    // Stap 5: Indien autoFollow is ingeschakeld (bijv. straat/PC6-bundel), sla alle ontgrendelde percelen direct op in Mijn Omgeving
    if (options?.autoFollow) {
      const followParcelIds = [
        ...alreadyUnlocked.map((r) => r.parcel_id),
        ...needCreditRows
          .filter((r) => {
            const out = fetchedOutcomes.find(
              (f) => f.kadastraleAanduiding === r.kadastrale_aanduiding
            );
            return out && out.status !== "failed";
          })
          .map((r) => r.parcel_id),
      ];
      if (followParcelIds.length > 0) {
        await prisma.$executeRaw`
          INSERT INTO followed_parcels (user_id, parcel_id, has_unread_mutation)
          SELECT ${userId}::uuid, pid, false
          FROM UNNEST(${followParcelIds}::uuid[]) AS pid
          ON CONFLICT (user_id, parcel_id) DO NOTHING
        `;
      }
    }

    return {
      creditsChargedTotal: creditsNeeded - refundCredits,
      creditsRefundedTotal: refundCredits,
      newCreditsBalance: balanceAfterCharge,
      alreadyUnlockedCount: alreadyUnlocked.length,
      newlyUnlockedCount: succeededCount,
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
  bagVerblijfsobjectId: string | null;
  perceelOppervlakteM2: number | null;
  woonOppervlakteM2: number | null;
  bouwjaar: number | null;
  gebruiksdoel: string | null;
  woningtype: string | null;
  energielabel: string | null;
  energielabelGeldigTot: string | null;
  omschrijving: string | null;
  wozWaardeEuro: number | null;
  wozPeildatum: string | null;
  wozHistory: WozHistoryPoint[];
  wozFetchedAt: string | null;
  enrichedAt: string | null;
  lastCheckedAt: string | null;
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
  const nowIso = new Date().toISOString();

  const seedParcels: Array<{
    code: string;
    adres: string;
    postcode: string;
    huisnummer: string;
    vboId: string;
    perceelOppervlakteM2: number;
    woonOppervlakteM2: number;
    bouwjaar: number;
    gebruiksdoel: string;
    woningtype: string;
    energielabel: string;
    energielabelGeldigTot: string;
    wozWaardeEuro: number;
    wozPeildatum: string;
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
      vboId: "0363010000731101",
      perceelOppervlakteM2: 2770,
      woonOppervlakteM2: 23820,
      bouwjaar: 1914,
      gebruiksdoel: "winkelfunctie",
      woningtype: "Utiliteitsgebouw",
      energielabel: "A+",
      energielabelGeldigTot: "2034-04-12",
      wozWaardeEuro: 1_240_000,
      wozPeildatum: "2025-01-01",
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
      vboId: "0363010000734285",
      perceelOppervlakteM2: 1164,
      woonOppervlakteM2: 142,
      bouwjaar: 1898,
      gebruiksdoel: "woonfunctie",
      woningtype: "Appartement",
      energielabel: "B",
      energielabelGeldigTot: "2033-08-20",
      wozWaardeEuro: 715_000,
      wozPeildatum: "2025-01-01",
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
      vboId: "0363010000729143",
      perceelOppervlakteM2: 337,
      woonOppervlakteM2: 2978,
      bouwjaar: 1906,
      gebruiksdoel: "winkelfunctie",
      woningtype: "Utiliteitsgebouw",
      energielabel: "C",
      energielabelGeldigTot: "2032-11-04",
      wozWaardeEuro: 268_000,
      wozPeildatum: "2025-01-01",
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
      vboId: "0363010000741855",
      perceelOppervlakteM2: 590,
      woonOppervlakteM2: 364,
      bouwjaar: 1922,
      gebruiksdoel: "woonfunctie",
      woningtype: "Herenhuis",
      energielabel: "D",
      energielabelGeldigTot: "2034-02-10",
      wozWaardeEuro: 1_120_000,
      wozPeildatum: "2025-01-01",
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
      vboId: "0363010000759645",
      perceelOppervlakteM2: 2181,
      woonOppervlakteM2: 119,
      bouwjaar: 1938,
      gebruiksdoel: "woonfunctie",
      woningtype: "Appartement",
      energielabel: "A",
      energielabelGeldigTot: "2035-01-19",
      wozWaardeEuro: 645_000,
      wozPeildatum: "2025-01-01",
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
    const omschrijving = buildParcelSummaryText({
      kadastraleAanduiding: s.code,
      bagAdres: s.adres,
      woningtype: s.woningtype,
      gebruiksdoel: s.gebruiksdoel,
      bouwjaar: s.bouwjaar,
      woonOppervlakteM2: s.woonOppervlakteM2,
      perceelOppervlakteM2: s.perceelOppervlakteM2,
      energielabel: s.energielabel,
      energielabelGeldigTot: s.energielabelGeldigTot,
      wozWaardeEuro: s.wozWaardeEuro,
      wozPeildatum: s.wozPeildatum,
      latestTransactiedatum: s.latestTxDate,
    });

    parcelsByCode.set(s.code, {
      id: crypto.randomUUID(),
      kadastraleAanduiding: s.code,
      bagAdres: s.adres,
      postcode: s.postcode,
      huisnummer: s.huisnummer,
      bagVerblijfsobjectId: s.vboId,
      perceelOppervlakteM2: s.perceelOppervlakteM2,
      woonOppervlakteM2: s.woonOppervlakteM2,
      bouwjaar: s.bouwjaar,
      gebruiksdoel: s.gebruiksdoel,
      woningtype: s.woningtype,
      energielabel: s.energielabel,
      energielabelGeldigTot: s.energielabelGeldigTot,
      omschrijving,
      wozWaardeEuro: s.wozWaardeEuro,
      wozPeildatum: s.wozPeildatum,
      wozHistory: generateMockWozHistory(s.code, s.wozWaardeEuro),
      wozFetchedAt: nowIso,
      enrichedAt: nowIso,
      lastCheckedAt: nowIso,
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
      bagVerblijfsobjectId: parcel.bagVerblijfsobjectId,
      perceelOppervlakteM2: parcel.perceelOppervlakteM2,
      woonOppervlakteM2: parcel.woonOppervlakteM2,
      bouwjaar: parcel.bouwjaar,
      gebruiksdoel: parcel.gebruiksdoel,
      woningtype: parcel.woningtype,
      energielabel: parcel.energielabel,
      energielabelGeldigTot: parcel.energielabelGeldigTot,
      omschrijving: parcel.omschrijving,
      wozWaardeEuro: parcel.wozWaardeEuro,
      wozPeildatum: parcel.wozPeildatum,
      wozHistory: parcel.wozHistory,
      wozFetchedAt: parcel.wozFetchedAt,
      enrichedAt: parcel.enrichedAt,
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

  async getSharedParcelsByCodes(
    codes: string[]
  ): Promise<Map<string, CachedParcelEnrichmentRecord>> {
    const store = getDemoStore();
    const map = new Map<string, CachedParcelEnrichmentRecord>();
    for (const raw of codes) {
      const code = raw.trim().toUpperCase();
      if (!code) continue;
      const rec = store.parcelsByCode.get(code);
      if (!rec) continue;
      map.set(code, {
        kadastraleAanduiding: code,
        bagAdres: rec.bagAdres,
        postcode: rec.postcode,
        huisnummer: rec.huisnummer,
        bagVerblijfsobjectId: rec.bagVerblijfsobjectId,
        perceelOppervlakteM2: rec.perceelOppervlakteM2,
        woonOppervlakteM2: rec.woonOppervlakteM2,
        bouwjaar: rec.bouwjaar,
        gebruiksdoel: rec.gebruiksdoel,
        woningtype: rec.woningtype,
        energielabel: rec.energielabel,
        energielabelGeldigTot: rec.energielabelGeldigTot,
        omschrijving: rec.omschrijving,
        wozWaardeEuro: rec.wozWaardeEuro,
        wozPeildatum: rec.wozPeildatum,
        wozHistory: rec.wozHistory,
        wozFetchedAt: rec.wozFetchedAt,
        latestTransactiedatum: rec.latestTransactiedatum,
        hasVerifiedUnlock: rec.latestKoopsomCents != null,
        enrichedAt: rec.enrichedAt,
        lastCheckedAt: rec.lastCheckedAt,
      });
    }
    return map;
  }

  async upsertSharedParcelEnrichment(
    items: Array<
      EnrichedParcelData & {
        centroidMercator?: { x: number; y: number } | null;
      }
    >
  ): Promise<void> {
    const store = getDemoStore();
    const defaultMercator = lngLatToWebMercator(4.8937, 52.3733);
    for (const item of items) {
      if (item.fromDatabaseCache) continue;
      const code = item.kadastraleAanduiding.trim().toUpperCase();
      const existing = store.parcelsByCode.get(code);
      const nextHistory =
        item.wozHistory && item.wozHistory.length > 0
          ? item.wozHistory
          : (existing?.wozHistory ?? []);
      if (!existing) {
        store.parcelsByCode.set(code, {
          id: crypto.randomUUID(),
          kadastraleAanduiding: code,
          bagAdres: item.bagAdres,
          postcode: item.postcode,
          huisnummer: item.huisnummer,
          bagVerblijfsobjectId: item.bagVerblijfsobjectId,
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
          wozHistory: nextHistory,
          wozFetchedAt: item.wozFetchedAt,
          enrichedAt: item.enrichedAt,
          lastCheckedAt: item.lastCheckedAt,
          centroidMercator: item.centroidMercator ?? defaultMercator,
          latestKoopsomCents: null,
          latestTransactiedatum: item.latestTransactiedatum,
          latestRechtensituatieDatum: null,
          actualiteitRechtensituatie: null,
        });
      } else {
        existing.bagAdres = item.bagAdres ?? existing.bagAdres;
        existing.postcode = item.postcode ?? existing.postcode;
        existing.huisnummer = item.huisnummer ?? existing.huisnummer;
        existing.bagVerblijfsobjectId =
          item.bagVerblijfsobjectId ?? existing.bagVerblijfsobjectId;
        existing.perceelOppervlakteM2 =
          item.perceelOppervlakteM2 ?? existing.perceelOppervlakteM2;
        existing.woonOppervlakteM2 =
          item.woonOppervlakteM2 ?? existing.woonOppervlakteM2;
        existing.bouwjaar = item.bouwjaar ?? existing.bouwjaar;
        existing.gebruiksdoel = item.gebruiksdoel ?? existing.gebruiksdoel;
        existing.woningtype = item.woningtype ?? existing.woningtype;
        existing.energielabel = item.energielabel ?? existing.energielabel;
        existing.energielabelGeldigTot =
          item.energielabelGeldigTot ?? existing.energielabelGeldigTot;
        existing.omschrijving = item.omschrijving ?? existing.omschrijving;
        existing.wozWaardeEuro = item.wozWaardeEuro ?? existing.wozWaardeEuro;
        existing.wozPeildatum = item.wozPeildatum ?? existing.wozPeildatum;
        if (nextHistory.length > 0) {
          existing.wozHistory = nextHistory;
        }
        existing.wozFetchedAt = item.wozFetchedAt ?? existing.wozFetchedAt;
        existing.enrichedAt = item.enrichedAt ?? existing.enrichedAt;
        existing.latestTransactiedatum =
          item.pingCheckedLive && existing.latestKoopsomCents == null
            ? item.latestTransactiedatum
            : (item.latestTransactiedatum ?? existing.latestTransactiedatum);
        existing.lastCheckedAt = item.lastCheckedAt ?? existing.lastCheckedAt;
      }
    }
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

    const deduped = new Map<string, FollowParcelInput>();
    for (const p of parcels) {
      const code = p.kadastraleAanduiding.trim().toUpperCase();
      if (code && !deduped.has(code)) {
        deduped.set(code, { ...p, kadastraleAanduiding: code });
      }
    }
    const items = Array.from(deduped.values());

    const netNew = items.filter(
      (p) => !user.followed.has(p.kadastraleAanduiding)
    ).length;

    if (user.followed.size + netNew > maxAllowed) {
      throw new AppError(
        `Limiet bereikt: maximaal ${maxAllowed} gevolgde percelen in ${TIER_LIMITS[user.subscriptionTier].label}-tier.`,
        403,
        "FOLLOW_LIMIT_EXCEEDED"
      );
    }

    const nowIso = new Date().toISOString();
    const out: PortfolioParcelItem[] = [];
    for (const input of items) {
      const code = input.kadastraleAanduiding;
      let record = store.parcelsByCode.get(code);
      const hasClientEnrichment = Boolean(
        input.energielabel || input.omschrijving || input.bouwjaar != null
      );

      if (!record) {
        const summary =
          input.omschrijving ??
          buildParcelSummaryText({
            kadastraleAanduiding: code,
            bagAdres: input.bagAdres ?? null,
            woningtype: input.woningtype ?? null,
            gebruiksdoel: input.gebruiksdoel ?? null,
            bouwjaar: input.bouwjaar ?? null,
            woonOppervlakteM2: input.woonOppervlakteM2 ?? null,
            perceelOppervlakteM2: input.perceelOppervlakteM2 ?? null,
            energielabel: input.energielabel ?? null,
            energielabelGeldigTot: input.energielabelGeldigTot ?? null,
            wozWaardeEuro: input.wozWaardeEuro ?? null,
            wozPeildatum: input.wozPeildatum ?? null,
            latestTransactiedatum: input.latestTransactiedatum ?? null,
          });
        record = {
          id: crypto.randomUUID(),
          kadastraleAanduiding: code,
          bagAdres: input.bagAdres ?? null,
          postcode: input.postcode ?? null,
          huisnummer: input.huisnummer ?? null,
          bagVerblijfsobjectId: input.bagVerblijfsobjectId ?? null,
          perceelOppervlakteM2: input.perceelOppervlakteM2 ?? null,
          woonOppervlakteM2: input.woonOppervlakteM2 ?? null,
          bouwjaar: input.bouwjaar ?? null,
          gebruiksdoel: input.gebruiksdoel ?? null,
          woningtype: input.woningtype ?? null,
          energielabel: input.energielabel ?? null,
          energielabelGeldigTot: input.energielabelGeldigTot ?? null,
          omschrijving: summary,
          wozWaardeEuro: input.wozWaardeEuro ?? null,
          wozPeildatum: input.wozPeildatum ?? null,
          wozHistory: input.wozHistory ?? [],
          wozFetchedAt:
            input.wozHistory && input.wozHistory.length > 0 ? nowIso : null,
          enrichedAt: hasClientEnrichment ? nowIso : null,
          lastCheckedAt: input.latestTransactiedatum ? nowIso : null,
          centroidMercator: input.centroidMercator,
          latestKoopsomCents: null,
          latestTransactiedatum: input.latestTransactiedatum ?? null,
          latestRechtensituatieDatum: null,
          actualiteitRechtensituatie: null,
        };
        store.parcelsByCode.set(code, record);
      } else {
        record.bagAdres = input.bagAdres ?? record.bagAdres;
        record.postcode = input.postcode ?? record.postcode;
        record.huisnummer = input.huisnummer ?? record.huisnummer;
        record.bagVerblijfsobjectId =
          input.bagVerblijfsobjectId ?? record.bagVerblijfsobjectId;
        record.perceelOppervlakteM2 =
          input.perceelOppervlakteM2 ?? record.perceelOppervlakteM2;
        record.woonOppervlakteM2 =
          input.woonOppervlakteM2 ?? record.woonOppervlakteM2;
        record.bouwjaar = input.bouwjaar ?? record.bouwjaar;
        record.gebruiksdoel = input.gebruiksdoel ?? record.gebruiksdoel;
        record.woningtype = input.woningtype ?? record.woningtype;
        record.energielabel = input.energielabel ?? record.energielabel;
        record.energielabelGeldigTot =
          input.energielabelGeldigTot ?? record.energielabelGeldigTot;
        record.omschrijving = input.omschrijving ?? record.omschrijving;
        record.wozWaardeEuro = input.wozWaardeEuro ?? record.wozWaardeEuro;
        record.wozPeildatum = input.wozPeildatum ?? record.wozPeildatum;
        if (input.wozHistory && input.wozHistory.length > 0) {
          record.wozHistory = input.wozHistory;
        }
        record.latestTransactiedatum =
          input.latestTransactiedatum ?? record.latestTransactiedatum;
      }

      if (!user.followed.has(code)) {
        user.followed.set(code, {
          hasUnreadMutation: false,
          followedAt: nowIso,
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
    for (const raw of kadastraleAanduidingen) {
      const code = raw.trim().toUpperCase();
      if (code && user.followed.delete(code)) removedCount++;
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

  async getParcelsPendingEnrichment(
    userId: string,
    options?: {
      codes?: string[];
      excludeCodes?: string[];
      priorityCodes?: string[];
      limit?: number;
    }
  ): Promise<{ items: PortfolioParcelItem[]; totalPendingCount: number }> {
    const all = await this.getAllFollowedParcels(userId);
    const take = Math.max(1, Math.min(25, options?.limit ?? 8));
    const filterSet =
      options?.codes && options.codes.length > 0
        ? new Set(options.codes.map((c) => c.trim().toUpperCase()).filter(Boolean))
        : null;
    const excludeSet =
      options?.excludeCodes && options.excludeCodes.length > 0
        ? new Set(
            options.excludeCodes.map((c) => c.trim().toUpperCase()).filter(Boolean)
          )
        : null;
    const prioritySet =
      options?.priorityCodes && options.priorityCodes.length > 0
        ? new Set(
            options.priorityCodes.map((c) => c.trim().toUpperCase()).filter(Boolean)
          )
        : null;

    const pending = all.filter((item) => {
      const code = item.kadastraleAanduiding.toUpperCase();
      if (filterSet && !filterSet.has(code)) {
        return false;
      }
      if (excludeSet && excludeSet.has(code)) {
        return false;
      }
      return (
        item.wozFetchedAt == null ||
        item.enrichedAt == null ||
        (item.wozWaardeEuro != null &&
          (!item.wozHistory || item.wozHistory.length === 0))
      );
    });

    if (prioritySet && prioritySet.size > 0) {
      pending.sort((a, b) => {
        const aPrio = prioritySet.has(a.kadastraleAanduiding.toUpperCase()) ? 1 : 0;
        const bPrio = prioritySet.has(b.kadastraleAanduiding.toUpperCase()) ? 1 : 0;
        return bPrio - aPrio;
      });
    }

    return {
      items: pending.slice(0, take),
      totalPendingCount: pending.length,
    };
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
    items: BulkUnlockParcelInput[],
    options?: BulkUnlockOptions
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
    const codes = deduped.map((i) => i.kadastraleAanduiding);

    const existingSharedMap = await this.getSharedParcelsByCodes(codes);
    const enrichedMap = await enrichParcelsDatabaseFirst(
      deduped.map((item) => {
        const existing = store.parcelsByCode.get(item.kadastraleAanduiding);
        const pt =
          item.centroidMercator ?? existing?.centroidMercator ?? defaultMercator;
        return {
          kadastraleAanduiding: item.kadastraleAanduiding,
          bagAdres: item.bagAdres ?? existing?.bagAdres,
          postcode: item.postcode ?? existing?.postcode,
          huisnummer: item.huisnummer ?? existing?.huisnummer,
          bagVerblijfsobjectId:
            item.bagVerblijfsobjectId ?? existing?.bagVerblijfsobjectId,
          centroidLngLat:
            item.centroidLngLat ?? webMercatorToLngLat(pt.x, pt.y),
          perceelOppervlakteM2:
            item.perceelOppervlakteM2 ?? existing?.perceelOppervlakteM2,
          woonOppervlakteM2:
            item.woonOppervlakteM2 ?? existing?.woonOppervlakteM2,
        };
      }),
      existingSharedMap,
      { includeTransactionPing: false, includeWoz: true }
    );

    await this.upsertSharedParcelEnrichment(
      deduped
        .map((item) => {
          const enriched = enrichedMap.get(
            item.kadastraleAanduiding.toUpperCase()
          );
          if (!enriched) return null;
          return {
            ...enriched,
            centroidMercator: item.centroidMercator ?? defaultMercator,
          };
        })
        .filter((x): x is EnrichedParcelData & { centroidMercator: { x: number; y: number } } => Boolean(x))
    );

    const alreadyUnlocked: BulkUnlockItemResult[] = [];
    const needCharge: BulkUnlockParcelInput[] = [];

    for (const item of deduped) {
      const enriched = enrichedMap.get(item.kadastraleAanduiding.toUpperCase());
      let record = store.parcelsByCode.get(item.kadastraleAanduiding);
      if (!record) {
        record = {
          id: crypto.randomUUID(),
          kadastraleAanduiding: item.kadastraleAanduiding,
          bagAdres: enriched?.bagAdres ?? item.bagAdres ?? null,
          postcode: enriched?.postcode ?? item.postcode ?? null,
          huisnummer: enriched?.huisnummer ?? item.huisnummer ?? null,
          bagVerblijfsobjectId:
            enriched?.bagVerblijfsobjectId ?? item.bagVerblijfsobjectId ?? null,
          perceelOppervlakteM2:
            enriched?.perceelOppervlakteM2 ?? item.perceelOppervlakteM2 ?? null,
          woonOppervlakteM2:
            enriched?.woonOppervlakteM2 ?? item.woonOppervlakteM2 ?? null,
          bouwjaar: enriched?.bouwjaar ?? null,
          gebruiksdoel: enriched?.gebruiksdoel ?? null,
          woningtype: enriched?.woningtype ?? null,
          energielabel: enriched?.energielabel ?? null,
          energielabelGeldigTot: enriched?.energielabelGeldigTot ?? null,
          omschrijving: enriched?.omschrijving ?? null,
          wozWaardeEuro: enriched?.wozWaardeEuro ?? null,
          wozPeildatum: enriched?.wozPeildatum ?? null,
          wozHistory: enriched?.wozHistory ?? [],
          wozFetchedAt: enriched?.wozFetchedAt ?? null,
          enrichedAt: enriched?.enrichedAt ?? null,
          lastCheckedAt: enriched?.lastCheckedAt ?? null,
          centroidMercator: item.centroidMercator ?? defaultMercator,
          latestKoopsomCents: null,
          latestTransactiedatum: enriched?.latestTransactiedatum ?? null,
          latestRechtensituatieDatum: null,
          actualiteitRechtensituatie: null,
        };
        store.parcelsByCode.set(item.kadastraleAanduiding, record);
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
          bouwjaar: record.bouwjaar,
          gebruiksdoel: record.gebruiksdoel,
          woningtype: record.woningtype,
          energielabel: record.energielabel,
          energielabelGeldigTot: record.energielabelGeldigTot,
          omschrijving: record.omschrijving,
          wozWaardeEuro: record.wozWaardeEuro,
          wozPeildatum: record.wozPeildatum,
          wozHistory: record.wozHistory,
          wozFetchedAt: record.wozFetchedAt,
        });
      } else {
        needCharge.push(item);
      }
    }

    const rawNeededCount = needCharge.length;
    const creditsNeeded =
      rawNeededCount === 0
        ? 0
        : options?.overrideCreditsTotal != null
          ? Math.min(rawNeededCount, Math.max(0, options.overrideCreditsTotal))
          : options?.computeCreditsForCount
            ? Math.min(
                rawNeededCount,
                Math.max(0, options.computeCreditsForCount(rawNeededCount))
              )
            : rawNeededCount;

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
                bouwjaar: record.bouwjaar,
                gebruiksdoel: record.gebruiksdoel,
                woningtype: record.woningtype,
                energielabel: record.energielabel,
                energielabelGeldigTot: record.energielabelGeldigTot,
                omschrijving: record.omschrijving,
                wozWaardeEuro: record.wozWaardeEuro,
                wozPeildatum: record.wozPeildatum,
                wozHistory: record.wozHistory,
                wozFetchedAt: record.wozFetchedAt,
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
            record.lastCheckedAt = new Date().toISOString();
            record.omschrijving =
              buildParcelSummaryText({
                kadastraleAanduiding: record.kadastraleAanduiding,
                bagAdres: record.bagAdres,
                woningtype: record.woningtype,
                gebruiksdoel: record.gebruiksdoel,
                bouwjaar: record.bouwjaar,
                woonOppervlakteM2: record.woonOppervlakteM2,
                perceelOppervlakteM2: record.perceelOppervlakteM2,
                energielabel: record.energielabel,
                energielabelGeldigTot: record.energielabelGeldigTot,
                wozWaardeEuro: record.wozWaardeEuro,
                wozPeildatum: record.wozPeildatum,
                latestTransactiedatum: koopsom.transactiedatum,
              }) ?? record.omschrijving;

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
              bouwjaar: record.bouwjaar,
              gebruiksdoel: record.gebruiksdoel,
              woningtype: record.woningtype,
              energielabel: record.energielabel,
              energielabelGeldigTot: record.energielabelGeldigTot,
              omschrijving: record.omschrijving,
              wozWaardeEuro: record.wozWaardeEuro,
              wozPeildatum: record.wozPeildatum,
              wozHistory: record.wozHistory,
              wozFetchedAt: record.wozFetchedAt,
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
              bouwjaar: record.bouwjaar,
              gebruiksdoel: record.gebruiksdoel,
              woningtype: record.woningtype,
              energielabel: record.energielabel,
              energielabelGeldigTot: record.energielabelGeldigTot,
              omschrijving: record.omschrijving,
              wozWaardeEuro: record.wozWaardeEuro,
              wozPeildatum: record.wozPeildatum,
              wozHistory: record.wozHistory,
              wozFetchedAt: record.wozFetchedAt,
              error: (err as Error).message,
            };
          }
        })
      )
    );

    const failedCount = fetched.filter((f) => f.status === "failed").length;
    const succeededCount = fetched.length - failedCount;
    const expectedCreditsForSucceeded =
      succeededCount === 0
        ? 0
        : options?.computeCreditsForCount
          ? Math.min(
              succeededCount,
              Math.max(0, options.computeCreditsForCount(succeededCount))
            )
          : succeededCount;
    const refundCredits =
      failedCount > 0
        ? Math.max(0, creditsNeeded - expectedCreditsForSucceeded)
        : 0;

    if (refundCredits > 0) {
      user.creditsBalance += refundCredits;
    }

    if (options?.autoFollow) {
      const nowIso = new Date().toISOString();
      for (const r of [...alreadyUnlocked, ...fetched]) {
        if (r.status === "failed") continue;
        if (!user.followed.has(r.kadastraleAanduiding)) {
          user.followed.set(r.kadastraleAanduiding, {
            hasUnreadMutation: false,
            followedAt: nowIso,
          });
        }
      }
    }

    return {
      creditsChargedTotal: creditsNeeded - refundCredits,
      creditsRefundedTotal: refundCredits,
      newCreditsBalance: user.creditsBalance,
      alreadyUnlockedCount: alreadyUnlocked.length,
      newlyUnlockedCount: succeededCount,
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
const DB_HEALTH_READY_TTL_MS = 5 * 60_000;
const DB_HEALTH_RETRY_TTL_MS = 30_000;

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
  const ttl =
    lastDbStatus === "postgis_ready"
      ? DB_HEALTH_READY_TTL_MS
      : DB_HEALTH_RETRY_TTL_MS;
  if (!force && now - dbHealthCheckedAt < ttl && dbHealthCheckedAt > 0) {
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

    if (row?.parcels_table) {
      lastDbStatus = "postgis_ready";
      return {
        status: "postgis_ready",
        postgisVersion: row.postgis_ver ?? "native-postgresql",
      };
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

/**
 * Verrijkt ontbrekende perceelkenmerken (PDOK BRK/BAG + RVO EP-Online + Altum ping + WOZ-waarde)
 * geruisloos op de achtergrond via Next.js `after()` en slaat ze centraal op in `parcels`,
 * zodat de Follow-actie zelf binnen ~15ms voltooid is.
 */
export async function enrichFollowedParcelsInBackground(
  items: FollowParcelInput[]
): Promise<void> {
  if (items.length === 0) return;
  try {
    const repo = await getPortfolioRepository();
    const codes = items.map((i) => i.kadastraleAanduiding.trim().toUpperCase());
    const existingSharedMap = await repo.getSharedParcelsByCodes(codes);

    const enrichedMap = await enrichParcelsDatabaseFirst(
      items.map((item) => ({
        kadastraleAanduiding: item.kadastraleAanduiding,
        bagAdres: item.bagAdres,
        postcode: item.postcode,
        huisnummer: item.huisnummer,
        bagVerblijfsobjectId: item.bagVerblijfsobjectId,
        centroidLngLat:
          item.centroidLngLat ??
          webMercatorToLngLat(item.centroidMercator.x, item.centroidMercator.y),
        perceelOppervlakteM2: item.perceelOppervlakteM2,
        woonOppervlakteM2: item.woonOppervlakteM2,
      })),
      existingSharedMap,
      { includeTransactionPing: true, includeWoz: true }
    );

    const mercatorByCode = new Map(
      items.map((i) => [
        i.kadastraleAanduiding.trim().toUpperCase(),
        i.centroidMercator,
      ])
    );

    const toPersist = Array.from(enrichedMap.values())
      .filter((r) => !r.fromDatabaseCache)
      .map((r) => ({
        ...r,
        centroidMercator: mercatorByCode.get(r.kadastraleAanduiding) ?? null,
      }));

    if (toPersist.length > 0) {
      await repo.upsertSharedParcelEnrichment(toPersist);
      await syncEnrichmentToDataPlatform({
        enriched: toPersist,
        existingByCode: existingSharedMap,
      });
    }
  } catch {
    // Achtergrondverrijking mag nooit de hoofdactie blokkeren of laten falen
  }
}

export interface EnrichPendingBatchResult {
  processedCount: number;
  wozFoundCount: number;
  totalPendingBefore: number;
  remainingCount: number;
  rateLimited: boolean;
  retryAfterMs: number;
  updatedParcels: PortfolioParcelItem[];
}

/**
 * Verrijkt één rustige, API-vriendelijke batch (standaard 12 percelen) uit de portefeuille
 * van een gebruiker (PDOK BRK/BAG + EP-Online + Altum ping + WOZ-waarde) met database-first
 * deduplicatie, bulk UNNEST opslag en automatische rate-limit rapportage (HTTP 429).
 */
export async function enrichPendingPortfolioBatch(
  userId: string,
  options?: {
    codes?: string[];
    excludeCodes?: string[];
    priorityCodes?: string[];
    limit?: number;
    signal?: AbortSignal;
  }
): Promise<EnrichPendingBatchResult> {
  const repo = await getPortfolioRepository();
  const batchLimit = Math.max(1, Math.min(20, options?.limit ?? 8));
  const { items, totalPendingCount } = await repo.getParcelsPendingEnrichment(
    userId,
    {
      codes: options?.codes,
      excludeCodes: options?.excludeCodes,
      priorityCodes: options?.priorityCodes,
      limit: batchLimit,
    }
  );

  if (items.length === 0) {
    return {
      processedCount: 0,
      wozFoundCount: 0,
      totalPendingBefore: 0,
      remainingCount: 0,
      rateLimited: false,
      retryAfterMs: 0,
      updatedParcels: [],
    };
  }

  const codes = items.map((i) => i.kadastraleAanduiding.trim().toUpperCase());
  const existingSharedMap = await repo.getSharedParcelsByCodes(codes);

  const enrichedMap = await enrichParcelsDatabaseFirst(
    items.map((item) => ({
      kadastraleAanduiding: item.kadastraleAanduiding,
      bagAdres: item.bagAdres,
      postcode: item.postcode,
      huisnummer: item.huisnummer,
      bagVerblijfsobjectId: item.bagVerblijfsobjectId,
      centroidLngLat: item.centroidLngLat,
      perceelOppervlakteM2: item.perceelOppervlakteM2,
      woonOppervlakteM2: item.woonOppervlakteM2,
    })),
    existingSharedMap,
    {
      includeTransactionPing: true,
      includeWoz: true,
      signal: options?.signal,
    }
  );

  const mercatorByCode = new Map(
    items.map((i) => [
      i.kadastraleAanduiding.trim().toUpperCase(),
      i.centroidMercator,
    ])
  );

  const allEnriched = Array.from(enrichedMap.values());
  const toPersist = allEnriched
    .filter((r) => !r.fromDatabaseCache || r.wozHistory.length > 0)
    .map((r) => ({
      ...r,
      centroidMercator: mercatorByCode.get(r.kadastraleAanduiding) ?? null,
    }));

  if (toPersist.length > 0) {
    await repo.upsertSharedParcelEnrichment(toPersist);
    await syncEnrichmentToDataPlatform({
      enriched: toPersist,
      existingByCode: existingSharedMap,
    });
  }

  let rateLimited = false;
  let retryAfterMs = 0;
  let wozFoundCount = 0;
  let completedWozCount = 0;
  for (const r of allEnriched) {
    if (r.wozWaardeEuro != null && r.wozWaardeEuro > 0) wozFoundCount++;
    if (r.wozFetchedAt != null) completedWozCount++;
    if (r.wozRateLimited) {
      rateLimited = true;
      retryAfterMs = Math.max(retryAfterMs, r.wozRetryAfterMs ?? 3000);
    }
  }

  const [updatedParcels, remainingCheck] = await Promise.all([
    repo.getUnlockedParcelsByCodes(userId, codes),
    repo.getParcelsPendingEnrichment(userId, {
      codes: options?.codes,
      excludeCodes: options?.excludeCodes,
      limit: 1,
    }),
  ]);

  const remainingCount = Math.max(
    0,
    Math.min(remainingCheck.totalPendingCount, totalPendingCount)
  );
  const netReduced = Math.max(0, totalPendingCount - remainingCount);

  return {
    processedCount: netReduced > 0 ? netReduced : completedWozCount,
    wozFoundCount,
    totalPendingBefore: totalPendingCount,
    remainingCount,
    rateLimited,
    retryAfterMs,
    updatedParcels,
  };
}
