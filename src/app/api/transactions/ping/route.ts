import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  AltumTransactionService,
  parseDutchAddressForAltum,
} from "@/lib/altum/service";
import { getPortfolioRepository } from "@/lib/data/repository";
import { TX_PING_FRESHNESS_MS } from "@/lib/parcels/enrichment";
import { enrichParcelsSurfaceAreasBatch } from "@/lib/pdok/surface-area";

const PingParcelSchema = z.object({
  kadastraleAanduiding: z.string().trim().min(3).max(64),
  bagAdres: z.string().max(255).nullable().optional(),
  postcode: z.string().max(16).nullable().optional(),
  huisnummer: z.string().max(32).nullable().optional(),
  centroidLngLat: z
    .tuple([z.number().finite(), z.number().finite()])
    .nullable()
    .optional(),
});

const PingBatchSchema = z.object({
  parcels: z.array(PingParcelSchema).min(1).max(50),
});

/**
 * Database-first 0-credits transactiedatum-check via gedeelde `parcels`-cache
 * en Altum AI (`POST /v2/transaction/ping`).
 */
export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = PingBatchSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldig transactiedatum-verzoek", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const mode = AltumTransactionService.getMode();
    const repo = await getPortfolioRepository();
    const sharedMap = await repo.getSharedParcelsByCodes(
      parsed.data.parcels.map((p) => p.kadastraleAanduiding)
    );

    const now = Date.now();
    const cachedResults: Array<{
      kadastraleAanduiding: string;
      latestTransactiedatum: string | null;
      hasTransaction: boolean;
      source: "db_cache" | "altum_live" | "altum_cache" | "mock" | "unconfigured";
    }> = [];
    const needPing: typeof parsed.data.parcels = [];

    for (const p of parsed.data.parcels) {
      const code = p.kadastraleAanduiding.trim().toUpperCase();
      const dbRow = sharedMap.get(code);
      const checkedTs = dbRow?.lastCheckedAt ? Date.parse(dbRow.lastCheckedAt) : NaN;
      if (dbRow && !Number.isNaN(checkedTs) && now - checkedTs < TX_PING_FRESHNESS_MS) {
        cachedResults.push({
          kadastraleAanduiding: code,
          latestTransactiedatum: dbRow.latestTransactiedatum,
          hasTransaction: Boolean(dbRow.latestTransactiedatum),
          source: "db_cache",
        });
      } else {
        needPing.push(p);
      }
    }

    let enrichedInputs = needPing;

    // Alleen in live-modus hebben we voor Altum verplicht postcode + huisnummer nodig
    if (mode === "live" && needPing.length > 0) {
      const missingAddress = needPing.filter(
        (p) => !parseDutchAddressForAltum(p) && p.centroidLngLat
      );
      if (missingAddress.length > 0) {
        const surfaceMap = await enrichParcelsSurfaceAreasBatch(
          missingAddress.map((p) => ({
            kadastraleAanduiding: p.kadastraleAanduiding,
            bagAdres: p.bagAdres ?? null,
            postcode: p.postcode ?? null,
            huisnummer: p.huisnummer ?? null,
            centroidLngLat: p.centroidLngLat ?? null,
          })),
          request.signal
        );
        enrichedInputs = needPing.map((p) => {
          const code = p.kadastraleAanduiding.trim().toUpperCase();
          const hit = surfaceMap.get(code);
          if (!hit) return p;
          return {
            ...p,
            bagAdres: p.bagAdres ?? hit.bagAdres ?? null,
            postcode: p.postcode ?? hit.postcode ?? null,
            huisnummer: p.huisnummer ?? hit.huisnummer ?? null,
          };
        });
      }
    }

    const pingMap =
      enrichedInputs.length > 0
        ? await AltumTransactionService.pingBatch(enrichedInputs, request.signal)
        : new Map();

    return NextResponse.json(
      {
        provider: "altum",
        mode,
        results: [...cachedResults, ...Array.from(pingMap.values())],
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "private, max-age=300",
        },
      }
    );
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return new NextResponse(null, { status: 499 });
    }
    return NextResponse.json(
      { error: "Ophalen van laatste transactiedatum mislukt", results: [] },
      { status: 502 }
    );
  }
}
