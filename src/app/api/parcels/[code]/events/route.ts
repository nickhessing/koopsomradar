import { NextRequest, NextResponse } from "next/server";
import { getPipelineRepository } from "@/lib/pipeline/repository";

/**
 * GET /api/parcels/[code]/events
 * Retourneert de onveranderlijke CDC-gebeurtenishistorie (`parcel_events`) voor een perceel:
 * transacties, WOZ-wijzigingen, energielabel-updates en BAG-oppervlaktewijzigingen.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ code: string }> }
) {
  try {
    const { code } = await context.params;
    const normalized = decodeURIComponent(code || "").trim().toUpperCase();
    if (normalized.length < 3 || normalized.length > 64) {
      return NextResponse.json(
        { error: "Ongeldige kadastrale aanduiding" },
        { status: 400 }
      );
    }

    const limitParam = Number.parseInt(
      request.nextUrl.searchParams.get("limit") ?? "25",
      10
    );
    const limit = Number.isFinite(limitParam)
      ? Math.max(1, Math.min(100, limitParam))
      : 25;

    const repo = await getPipelineRepository();
    const events = await repo.getParcelEventHistory(normalized, limit);

    return NextResponse.json(
      { kadastraleAanduiding: normalized, events },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[Parcel Events GET] Fout:", err);
    return NextResponse.json(
      { error: "Kon gebeurtenishistorie niet ophalen" },
      { status: 500 }
    );
  }
}
