import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  AltumTransactionService,
  parseDutchAddressForAltum,
} from "@/lib/altum/service";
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
 * 0-credits transactiedatum-check via Altum AI `POST /v2/transaction/ping`.
 * Haalt voor één of meerdere percelen de laatste geregistreerde transactiedatum
 * op zonder de koopsom te kopen. Indien postcode/huisnummer nog ontbreken
 * (bijv. na een klik op de kadastrale kaart) en Altum live is, wordt eerst
 * het BAG-adres via PDOK opgehaald.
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
    let enrichedInputs = parsed.data.parcels;

    // Alleen in live-modus hebben we voor Altum verplicht postcode + huisnummer nodig
    if (mode === "live") {
      const missingAddress = parsed.data.parcels.filter(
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
        enrichedInputs = parsed.data.parcels.map((p) => {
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

    const pingMap = await AltumTransactionService.pingBatch(
      enrichedInputs,
      request.signal
    );

    return NextResponse.json(
      {
        provider: "altum",
        mode,
        results: Array.from(pingMap.values()),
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
