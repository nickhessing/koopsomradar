import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import {
  followArea,
  listFollowedAreas,
  unfollowArea,
} from "@/lib/areas/repository";
import type { GeoJsonPolygonGeometry } from "@/lib/areas/types";

const followAreaSchema = z.object({
  areaCode: z.string().min(2).max(64),
  level: z.enum(["gemeente", "wijk", "buurt", "postcode4", "postcode6", "straat"]),
  name: z.string().min(1).max(200),
  subtitle: z.string().max(240).default(""),
  parentCode: z.string().nullable().optional(),
  parentName: z.string().nullable().optional(),
  gemeenteCode: z.string().nullable().optional(),
  gemeenteName: z.string().nullable().optional(),
  centroidLngLat: z.tuple([z.number(), z.number()]),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  geometry: z
    .object({
      type: z.enum(["Polygon", "MultiPolygon"]),
      coordinates: z.unknown(),
    })
    .nullable()
    .optional(),
  stats: z
    .object({
      woningvoorraad: z.number().nullable().optional(),
      aantalInwoners: z.number().nullable().optional(),
      gemiddeldeWozEuro: z.number().nullable().optional(),
    })
    .optional(),
});

const unfollowAreaSchema = z.object({
  areaCode: z.string().min(2).max(64),
});

export async function GET() {
  const userId = await getCurrentUserId();
  const areas = await listFollowedAreas(userId);
  return NextResponse.json(
    { areas },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}

export async function POST(request: NextRequest) {
  const userId = await getCurrentUserId();
  const body = await request.json().catch(() => null);
  const parsed = followAreaSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Ongeldige gebiedsgegevens", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const saved = await followArea(userId, {
    areaCode: d.areaCode,
    level: d.level,
    name: d.name,
    subtitle: d.subtitle,
    parentCode: d.parentCode ?? null,
    parentName: d.parentName ?? null,
    gemeenteCode: d.gemeenteCode ?? null,
    gemeenteName: d.gemeenteName ?? null,
    centroidLngLat: d.centroidLngLat,
    bbox: d.bbox,
    geometry: (d.geometry as GeoJsonPolygonGeometry | null) ?? null,
    stats: d.stats ?? {},
  });

  const areas = await listFollowedAreas(userId);
  return NextResponse.json({ area: saved, areas });
}

export async function DELETE(request: NextRequest) {
  const userId = await getCurrentUserId();
  const body = await request.json().catch(() => null);
  const parsed = unfollowAreaSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Parameter 'areaCode' is verplicht" },
      { status: 400 }
    );
  }

  const result = await unfollowArea(userId, parsed.data.areaCode);
  const areas = await listFollowedAreas(userId);
  return NextResponse.json({ removed: result.removed, areas });
}
