import { after, NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import {
  AppError,
  enrichFollowedParcelsInBackground,
  getPortfolioRepository,
} from "@/lib/data/repository";
import { lngLatToWebMercator } from "@/lib/utils";

const FollowItemSchema = z.object({
  kadastraleAanduiding: z.string().trim().min(3).max(64),
  bagAdres: z.string().max(255).nullable().optional(),
  postcode: z.string().max(16).nullable().optional(),
  huisnummer: z.string().max(32).nullable().optional(),
  bagVerblijfsobjectId: z.string().max(64).nullable().optional(),
  perceelOppervlakteM2: z.number().finite().positive().nullable().optional(),
  woonOppervlakteM2: z.number().finite().positive().nullable().optional(),
  bouwjaar: z.number().int().min(1000).max(2100).nullable().optional(),
  gebruiksdoel: z.string().max(120).nullable().optional(),
  woningtype: z.string().max(120).nullable().optional(),
  energielabel: z.string().max(16).nullable().optional(),
  energielabelGeldigTot: z.string().max(32).nullable().optional(),
  omschrijving: z.string().max(1000).nullable().optional(),
  wozWaardeEuro: z.number().int().positive().nullable().optional(),
  wozPeildatum: z.string().max(32).nullable().optional(),
  latestTransactiedatum: z.string().max(32).nullable().optional(),
  centroidMercator: z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
    })
    .optional(),
  centroidLngLat: z.tuple([z.number().finite(), z.number().finite()]).optional(),
});

const FollowBodySchema = z.object({
  parcels: z.array(FollowItemSchema).min(1).max(500),
});

const UnfollowBodySchema = z.object({
  kadastraleAanduidingen: z.array(z.string().trim().min(3).max(64)).min(1).max(500),
});

export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = FollowBodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldige perceelselectie", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const defaultMercator = lngLatToWebMercator(4.8937, 52.3733);
    const normalized = parsed.data.parcels.map((p) => ({
      kadastraleAanduiding: p.kadastraleAanduiding.trim().toUpperCase(),
      bagAdres: p.bagAdres ?? null,
      postcode: p.postcode ?? null,
      huisnummer: p.huisnummer ?? null,
      bagVerblijfsobjectId: p.bagVerblijfsobjectId ?? null,
      perceelOppervlakteM2: p.perceelOppervlakteM2 ?? null,
      woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
      bouwjaar: p.bouwjaar ?? null,
      gebruiksdoel: p.gebruiksdoel ?? null,
      woningtype: p.woningtype ?? null,
      energielabel: p.energielabel ?? null,
      energielabelGeldigTot: p.energielabelGeldigTot ?? null,
      omschrijving: p.omschrijving ?? null,
      wozWaardeEuro: p.wozWaardeEuro ?? null,
      wozPeildatum: p.wozPeildatum ?? null,
      latestTransactiedatum: p.latestTransactiedatum ?? null,
      centroidMercator:
        p.centroidMercator ??
        (p.centroidLngLat
          ? lngLatToWebMercator(p.centroidLngLat[0], p.centroidLngLat[1])
          : defaultMercator),
      centroidLngLat: p.centroidLngLat,
    }));

    const userId = await getCurrentUserId();
    const repo = await getPortfolioRepository();
    const result = await repo.followParcels(userId, normalized);

    // Warm direct de eerste 12 percelen op via `after()` zodat kleine selecties direct
    // compleet zijn (ook als het tabblad sluit). Bij grotere selecties (bijv. 100+) pakt
    // `usePortfolioEnrichmentQueue` de rest rustig in batches van 12 via `/api/parcels/enrich-batch`.
    const immediateWarmup = normalized.slice(0, 12);
    after(async () => {
      await enrichFollowedParcelsInBackground(immediateWarmup);
    });

    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Opslaan van gevolgde percelen mislukt" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = UnfollowBodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldige kadastrale aanduidingen" },
        { status: 400 }
      );
    }

    const userId = await getCurrentUserId();
    const repo = await getPortfolioRepository();
    const result = await repo.unfollowParcels(
      userId,
      parsed.data.kadastraleAanduidingen
    );

    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Verwijderen uit gevolgde percelen mislukt" },
      { status: 500 }
    );
  }
}
