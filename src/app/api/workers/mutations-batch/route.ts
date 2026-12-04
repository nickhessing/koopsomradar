import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyQueueRequest } from "@/lib/monitoring/qstash";
import {
  MUTATION_BATCH_SIZE,
  processMutationBatch,
} from "@/lib/monitoring/worker";

const BatchBodySchema = z.object({
  batchIndex: z.number().int().min(0).default(0),
  simulateMutation: z.boolean().optional(),
  parcels: z
    .array(
      z.object({
        parcelId: z.string().min(1),
        kadastraleAanduiding: z.string().min(3),
        bagAdres: z.string().nullable(),
        postcode: z.string().nullable().optional(),
        huisnummer: z.string().nullable().optional(),
        previousLatestTransactiedatum: z.string().nullable().optional(),
        previousActualiteit: z.string().nullable(),
        followerCount: z.number().int().min(0).optional(),
        consecutiveFailures: z.number().int().min(0).optional(),
      })
    )
    .max(MUTATION_BATCH_SIZE),
});

/**
 * Worker Pool endpoint (`POST /api/workers/mutations-batch`) aangeroepen door
 * Upstash QStash voor elke batch van max 100 percelen (rate-limited op max 10 req/s).
 */
export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text();
    const auth = await verifyQueueRequest(request, rawBody);
    if (!auth.authorized) {
      return NextResponse.json(
        { error: "Ongeldige QStash handtekening" },
        { status: 401 }
      );
    }

    const json = JSON.parse(rawBody || "{}");
    const parsed = BatchBodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldige batch-payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const result = await processMutationBatch({
      batchIndex: parsed.data.batchIndex,
      parcels: parsed.data.parcels,
      simulateMutation: parsed.data.simulateMutation,
      origin: request.nextUrl.origin,
    });

    return NextResponse.json(result);
  } catch (err) {
    console.error("[Mutations Batch Worker] Fout:", err);
    return NextResponse.json(
      { error: "Batch verwerking mislukt" },
      { status: 500 }
    );
  }
}
