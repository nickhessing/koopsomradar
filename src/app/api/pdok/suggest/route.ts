import { NextRequest, NextResponse } from "next/server";

const PDOK_SUGGEST_URL =
  "https://api.pdok.nl/bzk/locatieserver/search/v3_1/suggest";

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams.get("q")?.trim() ?? "";

  if (q.length < 2) {
    return NextResponse.json({ response: { numFound: 0, docs: [] } });
  }

  const params = new URLSearchParams({
    q,
    rows: "8",
    fq: "type:(adres OR perceel OR postcode OR weg OR woonplaats)",
    bq: "type:adres^2.0 type:perceel^1.8 type:postcode^1.2",
  });

  try {
    const upstream = await fetch(`${PDOK_SUGGEST_URL}?${params.toString()}`, {
      method: "GET",
      signal: request.signal,
      headers: { Accept: "application/json" },
      next: { revalidate: 300 },
    });

    if (!upstream.ok) {
      return NextResponse.json(
        { error: `PDOK Locatieserver fout (${upstream.status})` },
        { status: upstream.status }
      );
    }

    const data = await upstream.json();
    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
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
