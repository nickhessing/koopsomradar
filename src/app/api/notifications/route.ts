import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import { getQStashConfig, getResendConfig } from "@/lib/env";
import {
  getLastSchedulerRun,
  getMonitoringRepository,
} from "@/lib/monitoring/repository";
import {
  buildMutationDigestHtml,
  buildSmartNotificationEmailHtml,
} from "@/lib/email/resend";
import { getPipelineRepository } from "@/lib/pipeline/repository";

const MarkReadSchema = z.object({
  notificationId: z.string().uuid().optional(),
  markAll: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const userId = await getCurrentUserId();
    const repo = await getMonitoringRepository();
    const pipelineRepo = await getPipelineRepository();

    const [
      { notifications, unreadCount },
      digestBundles,
      preferences,
      outboxItems,
      dataPlatform,
    ] = await Promise.all([
      repo.listNotifications(userId),
      repo.getUsersWithPendingDigestMutations(),
      pipelineRepo.getNotificationPreferences(userId),
      pipelineRepo.listDueOutboxDeliveries(["email_digest", "email_instant"], {
        forceIncludeFuture: true,
        userId,
      }),
      pipelineRepo.getDataPlatformHealthSnapshot(),
    ]);

    const userDigest = digestBundles.find((b) => b.userId === userId);
    let digestPreviewHtml: string | null = null;
    if (outboxItems.length > 0) {
      digestPreviewHtml = buildSmartNotificationEmailHtml({
        recipientName: outboxItems[0].recipientName,
        mode: preferences.emailCadence === "instant" ? "instant" : "digest",
        items: outboxItems.map((item) => ({
          kadastraleAanduiding: item.kadastraleAanduiding,
          bagAdres: item.bagAdres,
          eventType: item.eventType,
          eventDate: item.eventDate,
          previousValue: item.previousValue,
          newValue: item.newValue,
        })),
        appUrl: request.nextUrl.origin,
      });
    } else if (userDigest) {
      digestPreviewHtml = buildMutationDigestHtml({
        recipientName: userDigest.name,
        mutations: userDigest.mutations,
        appUrl: request.nextUrl.origin,
      });
    }

    const qstash = getQStashConfig();
    const resend = getResendConfig();

    return NextResponse.json({
      notifications,
      unreadCount,
      pendingDigestCount:
        outboxItems.length > 0
          ? outboxItems.length
          : (userDigest?.mutations.length ?? 0),
      digestPreviewHtml,
      preferences,
      dataPlatform,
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
