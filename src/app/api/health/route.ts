import { NextResponse } from "next/server";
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
import { getAltumMode } from "@/lib/altum/service";
import { getEpOnlineMode } from "@/lib/ep-online/service";

/**
 * Diagnostisch health-endpoint (`/api/health`) waarmee je op Vercel direct kunt
 * verifiëren of PostGIS, migraties, Altum AI, EP-Online, Upstash Redis/QStash,
 * Supabase, Mollie en Resend correct zijn gekoppeld.
 * Geeft nooit geheime waarden terug.
 */
export async function GET() {
  const [dbHealth, redisStatus] = await Promise.all([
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
  ]);

  let appliedMigrations: string[] = [];
  let enrichmentColumnsReady = false;

  if (dbHealth.status === "postgis_ready") {
    const [migRows, colRows] = await Promise.all([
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
             AND column_name IN ('energielabel', 'bouwjaar', 'omschrijving', 'latest_transactiedatum', 'enriched_at')`
        )
        .catch(() => []),
    ]);
    appliedMigrations = migRows.map((r) => r.filename);
    enrichmentColumnsReady = colRows.length >= 5;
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
        appliedMigrations,
      },
      redis: redisStatus,
      altum: {
        mode: getAltumMode(),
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
