import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError, enrichPendingPortfolioBatch } from "@/lib/data/repository";

export const maxDuration = 60;

const EnrichBatchBodySchema = z.object({
  codes: z.array(z.string().trim().min(3).max(64)).max(500).optional(),
  excludeCodes: z.array(z.string().trim().min(3).max(64)).max(500).optional(),
  priorityCodes: z.array(z.string().trim().min(3).max(64)).max(250).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

/**
 * POST /api/parcels/enrich-batch
 * Verrijkt één rustige, rate-limit-veilige batch (standaard 8 percelen, zichtbare viewport eerst)
 * uit de portefeuille van de huidige gebruiker met ontbrekende WOZ-waarden, BAG/EP-Online kenmerken en ping-status.
 *
 * Wordt automatisch aangestuurd door `usePortfolioEnrichmentQueue` bij grotere selecties
 * (bijv. 100+ gevolgde percelen), zodat zowel Vercel serverless-timeouts als externe
 * API rate-limits (Altum/PDOK/RVO) volledig worden gerespecteerd.
 */
export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.json().catch(() => ({}));
    const parsed = EnrichBatchBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldig batch-verrijkingsverzoek" },
        { status: 400 }
      );
    }

    const userId = await getCurrentUserId();
    const result = await enrichPendingPortfolioBatch(userId, {
      codes: parsed.data.codes,
      excludeCodes: parsed.data.excludeCodes,
      priorityCodes: parsed.data.priorityCodes,
      limit: parsed.data.limit ?? 8,
      signal: request.signal,
    });

    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return new NextResponse(null, { status: 499 });
    }
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Batch-verrijking tijdelijk mislukt" },
      { status: 500 }
    );
  }
}
