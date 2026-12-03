import { NextRequest, NextResponse } from "next/server";

const PDOK_LOOKUP_URL =
  "https://api.pdok.nl/bzk/locatieserver/search/v3_1/lookup";

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id")?.trim() ?? "";

  if (!id) {
    return NextResponse.json(
      { error: "Parameter 'id' is verplicht" },
      { status: 400 }
    );
  }

  const params = new URLSearchParams({ id });

  try {
    const upstream = await fetch(`${PDOK_LOOKUP_URL}?${params.toString()}`, {
      method: "GET",
      signal: request.signal,
      headers: { Accept: "application/json" },
      next: { revalidate: 3600 },
    });

    if (!upstream.ok) {
      return NextResponse.json(
        { error: `PDOK Lookup fout (${upstream.status})` },
        { status: upstream.status }
      );
    }

    const data = await upstream.json();
    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return new NextResponse(null, { status: 499 });
    }
    return NextResponse.json(
      { error: "Kon geen verbinding maken met PDOK Locatieserver" },
      { status: 502 }
    );
  }
}
