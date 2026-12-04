import { NextRequest, NextResponse } from "next/server";
import { lookupAreaDetails } from "@/lib/areas/pdok-cbs";
import type { AreaLevel } from "@/lib/areas/types";

const ALLOWED_LEVELS = new Set<AreaLevel>([
  "gemeente",
  "wijk",
  "buurt",
  "postcode4",
  "postcode6",
  "straat",
]);

export async function GET(request: NextRequest) {
  const level = request.nextUrl.searchParams.get("level") as AreaLevel | null;
  const code = request.nextUrl.searchParams.get("code")?.trim() ?? "";

  if (!level || !ALLOWED_LEVELS.has(level) || !code) {
    return NextResponse.json(
      { error: "Ongeldige parameters 'level' of 'code'" },
      { status: 400 }
    );
  }

  try {
    const area = await lookupAreaDetails(level, code, request.signal);
    if (!area) {
      return NextResponse.json(
        { error: "Gebied niet gevonden" },
        { status: 404 }
      );
    }

    return NextResponse.json(
      { area },
      {
        headers: {
          "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
        },
      }
    );
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return new NextResponse(null, { status: 499 });
    }
    return NextResponse.json(
      { error: "Kon gebiedsgegevens niet ophalen" },
      { status: 502 }
    );
  }
}
