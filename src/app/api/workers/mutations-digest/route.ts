import { NextRequest, NextResponse } from "next/server";
import { verifyQueueRequest } from "@/lib/monitoring/qstash";
import { runDailyDigestDispatch } from "@/lib/monitoring/worker";

/**
 * Dagelijkse Digest Worker (`POST /api/workers/mutations-digest`):
 * Bundelt alle ongelezen mutaties per gebruiker in één overzichtelijke verzamelmail via Resend.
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

    const summary = await runDailyDigestDispatch(request.nextUrl.origin);
    return NextResponse.json(summary);
  } catch (err) {
    console.error("[Mutations Digest Worker] Fout:", err);
    return NextResponse.json(
      { error: "Digest verzending mislukt" },
      { status: 500 }
    );
  }
}
