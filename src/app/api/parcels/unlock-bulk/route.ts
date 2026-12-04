import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError, getPortfolioRepository } from "@/lib/data/repository";
import { lngLatToWebMercator } from "@/lib/utils";

const ParcelMetadataSchema = z.object({
  kadastraleAanduiding: z.string().trim().min(3).max(64),
  bagAdres: z.string().max(255).nullable().optional(),
  postcode: z.string().max(16).nullable().optional(),
  huisnummer: z.string().max(32).nullable().optional(),
  bagVerblijfsobjectId: z.string().max(64).nullable().optional(),
  perceelOppervlakteM2: z.number().finite().positive().nullable().optional(),
  woonOppervlakteM2: z.number().finite().positive().nullable().optional(),
  centroidMercator: z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
    })
    .optional(),
  centroidLngLat: z.tuple([z.number().finite(), z.number().finite()]).optional(),
});

/**
 * Accepteert zowel een simpele lijst `{ kadastraleAanduidingen: string[] }`
 * als verrijkte objecten `{ parcels: [...] }` (bijv. direct na straatselectie).
 */
const BulkUnlockBodySchema = z
  .object({
    kadastraleAanduidingen: z.array(z.string().trim().min(3).max(64)).max(100).optional(),
    parcels: z.array(ParcelMetadataSchema).max(100).optional(),
  })
  .refine(
    (d) =>
      (d.kadastraleAanduidingen && d.kadastraleAanduidingen.length > 0) ||
      (d.parcels && d.parcels.length > 0),
    { message: "Geef minimaal één kadastrale aanduiding op." }
  );

export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = BulkUnlockBodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldig bulk-unlock verzoek", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const items =
      parsed.data.parcels && parsed.data.parcels.length > 0
        ? parsed.data.parcels.map((p) => ({
            kadastraleAanduiding: p.kadastraleAanduiding,
            bagAdres: p.bagAdres ?? null,
            postcode: p.postcode ?? null,
            huisnummer: p.huisnummer ?? null,
            bagVerblijfsobjectId: p.bagVerblijfsobjectId ?? null,
            perceelOppervlakteM2: p.perceelOppervlakteM2 ?? null,
            woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
            centroidMercator:
              p.centroidMercator ??
              (p.centroidLngLat
                ? lngLatToWebMercator(p.centroidLngLat[0], p.centroidLngLat[1])
                : undefined),
            centroidLngLat: p.centroidLngLat,
          }))
        : (parsed.data.kadastraleAanduidingen ?? []).map((code) => ({
            kadastraleAanduiding: code,
          }));

    const userId = await getCurrentUserId();
    const repo = await getPortfolioRepository();
    const response = await repo.unlockParcelsBulk(userId, items);

    return NextResponse.json(response, { status: 200 });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Bulk koopsom-ontgrendeling mislukt" },
      { status: 500 }
    );
  }
}
