import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { enrichParcelsSurfaceAreasBatch } from "@/lib/pdok/surface-area";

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
 * Verrijkt één of meerdere percelen met officiële perceel-m² (Kadaster BRK)
 * en binnenruimte/woonoppervlakte-m² (BAG verblijfsobject).
 */
export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = SurfaceAreaBatchSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldig oppervlakte-verzoek", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const enrichedMap = await enrichParcelsSurfaceAreasBatch(
      parsed.data.parcels,
      request.signal
    );

    return NextResponse.json(
      { results: Array.from(enrichedMap.values()) },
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
      { error: "Ophalen van perceel- en woonoppervlakte mislukt", results: [] },
      { status: 502 }
    );
  }
}
