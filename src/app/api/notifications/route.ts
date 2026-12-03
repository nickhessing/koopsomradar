import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import { getQStashConfig, getResendConfig } from "@/lib/env";
import {
  getLastSchedulerRun,
  getMonitoringRepository,
} from "@/lib/monitoring/repository";
import { buildMutationDigestHtml } from "@/lib/email/resend";

const MarkReadSchema = z.object({
  notificationId: z.string().uuid().optional(),
  markAll: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const userId = await getCurrentUserId();
    const repo = await getMonitoringRepository();
    const [{ notifications, unreadCount }, digestBundles] = await Promise.all([
      repo.listNotifications(userId),
      repo.getUsersWithPendingDigestMutations(),
    ]);

    const userDigest = digestBundles.find((b) => b.userId === userId);
    const digestPreviewHtml = userDigest
      ? buildMutationDigestHtml({
          recipientName: userDigest.name,
          mutations: userDigest.mutations,
          appUrl: request.nextUrl.origin,
        })
      : null;

    const qstash = getQStashConfig();
    const resend = getResendConfig();

    return NextResponse.json({
      notifications,
      unreadCount,
      pendingDigestCount: userDigest?.mutations.length ?? 0,
      digestPreviewHtml,
      lastRun: getLastSchedulerRun(),
      queueConfig: {
        qstashConfigured: qstash.configured,
        resendConfigured: resend.configured,
        scheduleLabel: "Dagelijks om 07:30 CET",
        batchSize: 100,
        rateLimitPerSec: 10,
      },
    });
  } catch (err) {
    console.error("[Notifications GET] Fout:", err);
    return NextResponse.json(
      { error: "Kon meldingen niet ophalen" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const json = await request.json().catch(() => ({}));
    const parsed = MarkReadSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: "Ongeldig verzoek" }, { status: 400 });
    }

    const userId = await getCurrentUserId();
    const repo = await getMonitoringRepository();
    const result = await repo.markNotificationsRead(
      userId,
      parsed.data.markAll ? undefined : parsed.data.notificationId
    );

    return NextResponse.json(result);
  } catch (err) {
    console.error("[Notifications PATCH] Fout:", err);
    return NextResponse.json(
      { error: "Kon meldingen niet bijwerken" },
      { status: 500 }
    );
  }
}
