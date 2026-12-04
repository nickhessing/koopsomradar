import { NextRequest, NextResponse } from "next/server";
import { verifyQueueRequest } from "@/lib/monitoring/qstash";
import { runSchedulerFanOut } from "@/lib/monitoring/worker";

async function handleScheduler(request: NextRequest) {
  const rawBody = request.method === "POST" ? await request.text() : "";
  const auth = await verifyQueueRequest(request, rawBody);

  if (!auth.authorized) {
    return NextResponse.json(
      { error: "Niet geautoriseerd voor mutatie-scheduler" },
      { status: 401 }
    );
  }

  let forceRecheck = false;
  let simulateMutation = false;

  if (rawBody) {
    try {
      const parsed = JSON.parse(rawBody) as {
        forceRecheck?: boolean;
        simulateMutation?: boolean;
      };
      forceRecheck = Boolean(parsed.forceRecheck);
      simulateMutation = Boolean(parsed.simulateMutation);
    } catch {
      // Lege of niet-JSON cron body negeren
    }
  }

  const triggerSource =
    request.headers.get("x-koopsomradar-manual-test") === "1"
      ? "manual"
      : auth.source === "qstash"
        ? "qstash"
        : "cron";

  const summary = await runSchedulerFanOut({
    origin: request.nextUrl.origin,
    forceRecheck,
    simulateMutation,
    triggerSource,
  });

  return NextResponse.json(summary, {
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * Vercel Cron roept dagelijks om 07:30 CET (`30 6 * * *` UTC) dit GET-endpoint aan.
 */
export async function GET(request: NextRequest) {
  try {
    return await handleScheduler(request);
  } catch (err) {
    console.error("[Mutations Scheduler] Fout:", err);
    return NextResponse.json(
      { error: "Mutatie-scheduler mislukt" },
      { status: 500 }
    );
  }
}

/**
 * QStash Schedule of handmatige test-trigger vanuit `/dashboard/meldingen`.
 */
export async function POST(request: NextRequest) {
  try {
    return await handleScheduler(request);
  } catch (err) {
    console.error("[Mutations Scheduler] Fout:", err);
    return NextResponse.json(
      { error: "Mutatie-scheduler mislukt" },
      { status: 500 }
    );
  }
}
