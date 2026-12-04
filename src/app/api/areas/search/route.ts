import { NextRequest, NextResponse } from "next/server";
import { searchAreaHierarchy } from "@/lib/areas/pdok-cbs";
import type { SearchLevelFilter } from "@/lib/areas/types";

const ALLOWED_LEVELS = new Set<SearchLevelFilter>([
  "all",
  "gemeente",
  "wijk",
  "buurt",
  "postcode4",
  "postcode6",
  "straat",
  "adres",
]);

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams.get("q")?.trim() ?? "";
  const rawLevel = (request.nextUrl.searchParams.get("level") ?? "all") as SearchLevelFilter;
  const level: SearchLevelFilter = ALLOWED_LEVELS.has(rawLevel) ? rawLevel : "all";

  if (q.length < 2) {
    return NextResponse.json({ results: [] });
  }

  try {
    const results = await searchAreaHierarchy(q, level, request.signal);
    return NextResponse.json(
      { results },
      {
        headers: {
          "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
        },
      }
    );
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return new NextResponse(null, { status: 499 });
    }
    return NextResponse.json(
      { error: "Kon gebieden niet doorzoeken", results: [] },
      { status: 502 }
    );
  }
}
