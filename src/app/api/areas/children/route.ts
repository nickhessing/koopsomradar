import { NextRequest, NextResponse } from "next/server";
import { fetchAreaChildren } from "@/lib/areas/pdok-cbs";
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
    const children = await fetchAreaChildren(level, code, request.signal);
    return NextResponse.json(
      { children },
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
      { error: "Kon onderliggende gebieden niet ophalen", children: [] },
      { status: 502 }
    );
  }
}
