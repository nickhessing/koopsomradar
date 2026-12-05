import { NextRequest, NextResponse } from "next/server";
import { syncEpOnlineDailyMutations } from "@/lib/ep-online/bulk-sync";
import { verifyQueueRequest } from "@/lib/monitoring/qstash";

export const maxDuration = 60;

async function handleSync(request: NextRequest) {
  const rawBody = request.method === "POST" ? await request.text() : "";
  const auth = await verifyQueueRequest(request, rawBody);
  if (!auth.authorized) {
    return NextResponse.json(
      { error: "Niet geautoriseerd voor EP-Online mutatie-sync" },
      { status: 401 }
    );
  }

  let datum: string | undefined =
    request.nextUrl.searchParams.get("datum") ?? undefined;
  let force = request.nextUrl.searchParams.get("force") === "1";

  if (rawBody) {
    try {
      const body = JSON.parse(rawBody) as { datum?: string; force?: boolean };
      if (body.datum) datum = body.datum;
      if (body.force !== undefined) force = Boolean(body.force);
    } catch {
      // Lege of niet-JSON body negeren
    }
  }

  if (datum && !/^\d{4}-\d{2}-\d{2}$/.test(datum)) {
    return NextResponse.json(
      { error: "Ongeldig datumformaat (verwacht YYYY-MM-DD)" },
      { status: 400 }
    );
  }

  const summary = await syncEpOnlineDailyMutations({ datum, force });
  return NextResponse.json(summary, {
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * Dagelijkse RVO EP-Online mutatie-sync (~350 KB/dag):
 * Werkt zowel de lokale `ep_energy_labels` mirror als alle matchende gevolgde percelen
 * bij in 1 enkele HTTP-download en emiteert `energielabel_changed` CDC-events.
 */
export async function GET(request: NextRequest) {
  try {
    return await handleSync(request);
  } catch (err) {
    console.error("[EP-Online Daily Sync] Fout:", err);
    return NextResponse.json(
      { error: "EP-Online mutatie-sync mislukt" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    return await handleSync(request);
  } catch (err) {
    console.error("[EP-Online Daily Sync] Fout:", err);
    return NextResponse.json(
      { error: "EP-Online mutatie-sync mislukt" },
      { status: 500 }
    );
  }
}
