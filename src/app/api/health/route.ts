import { NextRequest, NextResponse } from "next/server";
import { Redis } from "@upstash/redis";
import {
  getDirectDatabaseUrl,
  getMollieConfig,
  getQStashConfig,
  getResendConfig,
  getRuntimeDatabaseUrl,
  getSupabaseConfig,
  getUpstashRedisConfig,
} from "@/lib/env";
import { checkDatabaseHealth } from "@/lib/data/repository";
import { prisma } from "@/lib/prisma";
import { KadasterService } from "@/lib/kadaster/service";
import { getAltumMode, probeAltumPingLive } from "@/lib/altum/service";
import { probeAltumWozLive } from "@/lib/altum/woz";
import { getEpOnlineMode } from "@/lib/ep-online/service";

/**
 * Diagnostisch health-endpoint (`/api/health`) waarmee je op Vercel direct kunt
 * verifiëren of PostgreSQL, migraties, Altum AI, EP-Online, Upstash Redis/QStash,
 * Supabase, Mollie en Resend correct zijn gekoppeld.
 * Optioneel: `/api/health?probe=2241BT-9` test live zowel Altum ping als Altum WOZ.
 * Geeft nooit geheime waarden terug.
 */
export async function GET(request: NextRequest) {
  const probeParam = request.nextUrl.searchParams.get("probe")?.trim() ?? "";
  const probeMatch = probeParam.match(
    /^([1-9]\d{3}\s*[A-Za-z]{2})[-_\s]+(\d+)(?:[-_\s]*(.*))?$/
  );

  const [dbHealth, redisStatus, altumProbe, wozProbe] = await Promise.all([
    checkDatabaseHealth(true),
    (async () => {
      const cfg = getUpstashRedisConfig();
      if (!cfg.configured || !cfg.url || !cfg.token) {
        return { status: "memory_fallback" as const };
      }
      try {
        const redis = new Redis({ url: cfg.url, token: cfg.token });
        const pong = await redis.ping();
        return {
          status:
            pong === "PONG"
              ? ("upstash_connected" as const)
              : ("upstash_error" as const),
        };
      } catch {
        return { status: "upstash_error" as const };
      }
    })(),
    probeMatch
      ? probeAltumPingLive(
          probeMatch[1],
          Number.parseInt(probeMatch[2], 10),
          probeMatch[3]?.trim() || undefined
        )
      : Promise.resolve(undefined),
    probeMatch
      ? probeAltumWozLive(
          probeMatch[1],
          Number.parseInt(probeMatch[2], 10),
          probeMatch[3]?.trim() || undefined
        )
      : Promise.resolve(undefined),
  ]);

  let appliedMigrations: string[] = [];
  let enrichmentColumnsReady = false;
  let wozColumnsReady = false;
  let wozHistoryTableReady = false;
  if (dbHealth.status === "postgis_ready") {
    const [migRows, colRows, tblRows] = await Promise.all([
      prisma
        .$queryRawUnsafe<Array<{ filename: string }>>(
          `SELECT filename FROM _koopsomradar_migrations ORDER BY filename ASC`
        )
        .catch(() => []),
      prisma
        .$queryRawUnsafe<Array<{ column_name: string }>>(
          `SELECT column_name
           FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name = 'parcels'
             AND column_name IN ('energielabel', 'bouwjaar', 'omschrijving', 'latest_transactiedatum', 'enriched_at', 'woz_waarde_euro', 'woz_peildatum', 'woz_fetched_at')`
        )
        .catch(() => []),
      prisma
        .$queryRawUnsafe<Array<{ exists: boolean }>>(
          `SELECT to_regclass('public.parcel_woz_history') IS NOT NULL AS exists`
        )
        .catch(() => []),
    ]);
    appliedMigrations = migRows.map((r) => r.filename);
    const colSet = new Set(colRows.map((r) => r.column_name));
    enrichmentColumnsReady =
      colSet.has("energielabel") &&
      colSet.has("bouwjaar") &&
      colSet.has("omschrijving") &&
      colSet.has("latest_transactiedatum") &&
      colSet.has("enriched_at");
    wozColumnsReady =
      colSet.has("woz_waarde_euro") &&
      colSet.has("woz_peildatum") &&
      colSet.has("woz_fetched_at");
    wozHistoryTableReady = Boolean(tblRows[0]?.exists);
  }

  const supabase = getSupabaseConfig();
  const mollie = getMollieConfig();
  const resend = getResendConfig();
  const qstash = getQStashConfig();

  return NextResponse.json(
    {
      ok: true,
      database: {
        status: dbHealth.status,
        postgisVersion: dbHealth.postgisVersion,
        hasRuntimeUrl: Boolean(getRuntimeDatabaseUrl()),
        hasDirectUrl: Boolean(getDirectDatabaseUrl()),
        enrichmentColumnsReady,
        wozColumnsReady,
        wozHistoryTableReady,
        appliedMigrations,
      },
      redis: redisStatus,
      altum: {
        mode: getAltumMode(),
        ...(altumProbe ? { probe: altumProbe } : {}),
        ...(wozProbe ? { wozProbe } : {}),
      },
      epOnline: {
        mode: getEpOnlineMode(),
      },
      qstash: {
        configured: qstash.configured,
        canVerifySignatures: qstash.canVerifySignatures,
      },
      supabase: {
        hasUrl: Boolean(supabase.url),
        hasPublishableKey: Boolean(supabase.publishableKey),
        hasClientNextPublicKey: supabase.hasClientPublicKey,
        hasSecretKey: Boolean(supabase.secretKey),
      },
      kadaster: {
        mode: KadasterService.getMode(),
        activeKoopsomProvider:
          KadasterService.getMode() === "live"
            ? "kadaster_direct"
            : getAltumMode() === "live"
              ? "altum_transaction"
              : "mock",
      },
      mollie: {
        mode: mollie.mode,
      },
      resend: {
        configured: resend.configured,
      },
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
