import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getPortfolioRepository } from "@/lib/data/repository";
import { enrichParcelsDatabaseFirst } from "@/lib/parcels/enrichment";
import { lngLatToWebMercator } from "@/lib/utils";

const SurfaceAreaItemSchema = z.object({
  kadastraleAanduiding: z.string().trim().min(3).max(64),
  bagAdres: z.string().max(255).nullable().optional(),
  postcode: z.string().max(16).nullable().optional(),
  huisnummer: z.string().max(32).nullable().optional(),
  adresseerbaarobjectId: z.string().max(64).nullable().optional(),
  centroidLngLat: z
    .tuple([z.number().finite(), z.number().finite()])
    .nullable()
    .optional(),
  perceelOppervlakteM2: z.number().finite().positive().nullable().optional(),
  woonOppervlakteM2: z.number().finite().positive().nullable().optional(),
});

const SurfaceAreaBatchSchema = z.object({
  parcels: z.array(SurfaceAreaItemSchema).min(1).max(50),
});

/**
 * Database-first perceelverrijking (gedeeld over alle gebruikers):
 * 1. Leest eerst centraal opgeslagen kenmerken uit `parcels` (0 externe calls bij hit).
 * 2. Haalt ontbrekende gegevens eenmalig gratis op via PDOK BRK + BAG WFS,
 *    RVO EP-Online (energielabel + woningtype) en Altum 0-credit ping (transactiedatum).
 * 3. Slaat de resultaten centraal op in `parcels` voor deze én alle volgende gebruikers.
 */
export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = SurfaceAreaBatchSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldig verrijkingsverzoek", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const repo = await getPortfolioRepository();
    const codes = parsed.data.parcels.map((p) => p.kadastraleAanduiding);
    const existingSharedMap = await repo.getSharedParcelsByCodes(codes);

    const enrichedMap = await enrichParcelsDatabaseFirst(
      parsed.data.parcels.map((p) => ({
        kadastraleAanduiding: p.kadastraleAanduiding,
        bagAdres: p.bagAdres ?? null,
        postcode: p.postcode ?? null,
        huisnummer: p.huisnummer ?? null,
        bagVerblijfsobjectId: p.adresseerbaarobjectId ?? null,
        centroidLngLat: p.centroidLngLat ?? null,
        perceelOppervlakteM2: p.perceelOppervlakteM2 ?? null,
        woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
      })),
      existingSharedMap,
      { includeTransactionPing: true, includeWoz: false, signal: request.signal }
    );

    // Sla nieuw verrijkte percelen direct gedeeld op in de database
    const inputByCode = new Map(
      parsed.data.parcels.map((p) => [
        p.kadastraleAanduiding.trim().toUpperCase(),
        p,
      ])
    );
    const toPersist = Array.from(enrichedMap.values())
      .filter((r) => !r.fromDatabaseCache)
      .map((r) => {
        const src = inputByCode.get(r.kadastraleAanduiding);
        const centroidMercator = src?.centroidLngLat
          ? lngLatToWebMercator(src.centroidLngLat[0], src.centroidLngLat[1])
          : null;
        return { ...r, centroidMercator };
      });
    if (toPersist.length > 0) {
      await repo.upsertSharedParcelEnrichment(toPersist).catch(() => {
        // Negeer incidentele DB-schrijffout zodat het client-antwoord altijd slaagt
      });
    }

    // WOZ-waarden worden uitsluitend opgehaald en getoond voor gevolgde of gekochte percelen
    const previewResults = Array.from(enrichedMap.values()).map((r) => ({
      ...r,
      wozWaardeEuro: null,
      wozPeildatum: null,
      wozHistory: [],
      wozFetchedAt: null,
    }));

    return NextResponse.json(
      { results: previewResults },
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
      { error: "Ophalen van perceelkenmerken mislukt", results: [] },
      { status: 502 }
    );
  }
}
