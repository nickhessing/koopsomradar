import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import { getPipelineRepository } from "@/lib/pipeline/repository";

const PreferencesPatchSchema = z.object({
  inAppEnabled: z.boolean().optional(),
  emailCadence: z
    .enum(["instant", "daily_digest", "weekly_digest", "off"])
    .optional(),
  notifyTransactions: z.boolean().optional(),
  notifyWozUpdates: z.boolean().optional(),
  notifyEnergielabelChanges: z.boolean().optional(),
  notifyFollowedAreas: z.boolean().optional(),
  minWozChangePct: z.number().min(0).max(100).optional(),
  quietHoursStart: z.number().int().min(0).max(23).nullable().optional(),
  quietHoursEnd: z.number().int().min(0).max(23).nullable().optional(),
  digestHourCet: z.number().int().min(0).max(23).optional(),
});

export async function GET() {
  try {
    const userId = await getCurrentUserId();
    const repo = await getPipelineRepository();
    const preferences = await repo.getNotificationPreferences(userId);
    return NextResponse.json(preferences, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[Notifications Preferences GET] Fout:", err);
    return NextResponse.json(
      { error: "Kon meldingsvoorkeuren niet ophalen" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = PreferencesPatchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldige meldingsvoorkeuren", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const userId = await getCurrentUserId();
    const repo = await getPipelineRepository();
    const updated = await repo.updateNotificationPreferences(
      userId,
      parsed.data
    );
    return NextResponse.json(updated, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[Notifications Preferences PUT] Fout:", err);
    return NextResponse.json(
      { error: "Kon meldingsvoorkeuren niet opslaan" },
      { status: 500 }
    );
  }
}
