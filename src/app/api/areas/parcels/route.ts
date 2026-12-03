import { NextRequest, NextResponse } from "next/server";
import { fetchAreaParcels } from "@/lib/areas/pdok-cbs";
import type { AreaLevel } from "@/lib/areas/types";

const ALLOWED_LEVELS = new Set<AreaLevel>([
  "gemeente",
  "wijk",
  "buurt",
  "postcode4",
  "postcode6",
]);

export async function GET(request: NextRequest) {
  const level = request.nextUrl.searchParams.get("level") as AreaLevel | null;
  const code = request.nextUrl.searchParams.get("code")?.trim() ?? "";
  const q = request.nextUrl.searchParams.get("q")?.trim() ?? "";
  const start = Math.max(
    0,
    Number.parseInt(request.nextUrl.searchParams.get("start") ?? "0", 10) || 0
  );
  const limit = Math.min(
    100,
    Math.max(
      10,
      Number.parseInt(request.nextUrl.searchParams.get("limit") ?? "40", 10) || 40
    )
  );

  if (!level || !ALLOWED_LEVELS.has(level) || !code) {
    return NextResponse.json(
      { error: "Ongeldige parameters 'level' of 'code'" },
      { status: 400 }
    );
  }

  try {
    const result = await fetchAreaParcels({
      level,
      code,
      query: q || undefined,
      start,
      limit,
      signal: request.signal,
    });

    return NextResponse.json(result, {
      headers: {
        "Cache-Control": "public, s-maxage=600, stale-while-revalidate=3600",
      },
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return new NextResponse(null, { status: 499 });
    }
    return NextResponse.json(
      { error: "Kon percelen in dit gebied niet ophalen", parcels: [], totalFound: 0, hasMore: false },
      { status: 502 }
    );
  }
}
