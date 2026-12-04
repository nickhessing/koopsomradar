import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError, getPortfolioRepository } from "@/lib/data/repository";
import { lngLatToWebMercator } from "@/lib/utils";

const MercatorQuerySchema = z.object({
  minX: z.coerce.number().finite(),
  minY: z.coerce.number().finite(),
  maxX: z.coerce.number().finite(),
  maxY: z.coerce.number().finite(),
});

const Wgs84QuerySchema = z.object({
  west: z.coerce.number().min(-180).max(180),
  south: z.coerce.number().min(-85.06).max(85.06),
  east: z.coerce.number().min(-180).max(180),
  north: z.coerce.number().min(-85.06).max(85.06),
});

/**
 * Viewport-based PostGIS spatial query (`ST_Intersects` op `centroid` met GiST-index).
 * Ondersteunt zowel EPSG:3857 (`minX,minY,maxX,maxY`) als WGS84 (`west,south,east,north`).
 */
export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    let bbox: { minX: number; minY: number; maxX: number; maxY: number };

    if (sp.has("minX") && sp.has("minY") && sp.has("maxX") && sp.has("maxY")) {
      const parsed = MercatorQuerySchema.safeParse({
        minX: sp.get("minX"),
        minY: sp.get("minY"),
        maxX: sp.get("maxX"),
        maxY: sp.get("maxY"),
      });
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Ongeldige EPSG:3857 bounding box" },
          { status: 400 }
        );
      }
      bbox = parsed.data;
    } else {
      const parsed = Wgs84QuerySchema.safeParse({
        west: sp.get("west"),
        south: sp.get("south"),
        east: sp.get("east"),
        north: sp.get("north"),
      });
      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              "Geef een geldige bounding box op (minX/minY/maxX/maxY in EPSG:3857 of west/south/east/north in WGS84)",
          },
          { status: 400 }
        );
      }
      const sw = lngLatToWebMercator(parsed.data.west, parsed.data.south);
      const ne = lngLatToWebMercator(parsed.data.east, parsed.data.north);
      bbox = {
        minX: Math.min(sw.x, ne.x),
        minY: Math.min(sw.y, ne.y),
        maxX: Math.max(sw.x, ne.x),
        maxY: Math.max(sw.y, ne.y),
      };
    }

    const t0 = performance.now();
    const userId = await getCurrentUserId();
    const repo = await getPortfolioRepository();
    const parcels = await repo.getViewportParcels(userId, bbox);
    const queryMs = Math.round((performance.now() - t0) * 10) / 10;

    return NextResponse.json(
      {
        parcels,
        count: parcels.length,
        bbox3857: bbox,
        queryMs,
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Viewport-query mislukt" },
      { status: 500 }
    );
  }
}
