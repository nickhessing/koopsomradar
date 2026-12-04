import { sendSmartNotificationEmail } from "@/lib/email/resend";
import {
  getPipelineRepository,
  type DeliveryOutcomeUpdate,
} from "./repository";
import type { DeliveryChannel, PendingOutboxItem } from "./types";

export interface OutboxDispatchSummary {
  usersTargeted: number;
  deliveriesProcessed: number;
  emailsSent: number;
  emailsSkippedUnconfigured: number;
  emailsFailed: number;
  sampleHtmlPreview: string | null;
}

/**
 * Exactly-Once Outbox Dispatcher:
 * 1. Haalt alle openstaande, opeisbare `notification_deliveries` op (gesorteerd en
 *    gegroepeerd per gebruiker + kanaal zodat 10 mutaties = 1 overzichtelijke e-mail).
 * 2. Verstuurt via Resend en slaat `provider_message_id` + `sent_at` op zodat een
 *    gebeurtenis NOOIT een tweede keer wordt gemaild.
 * 3. Bij tijdelijke verzendfout wordt exponentiële retry-backoff gepland (15m -> 60m -> failed).
 */
export async function dispatchPendingOutboxDeliveries(params: {
  channels: DeliveryChannel[];
  origin?: string;
  forceIncludeFuture?: boolean;
  userId?: string;
}): Promise<OutboxDispatchSummary> {
  const repo = await getPipelineRepository();
  const pending = await repo.listDueOutboxDeliveries(params.channels, {
    forceIncludeFuture: params.forceIncludeFuture,
    userId: params.userId,
  });

  if (pending.length === 0) {
    return {
      usersTargeted: 0,
      deliveriesProcessed: 0,
      emailsSent: 0,
      emailsSkippedUnconfigured: 0,
      emailsFailed: 0,
      sampleHtmlPreview: null,
    };
  }

  // Groepeer op `(userId, channel)` voor automatische coalescing per gebruiker
  const grouped = new Map<string, PendingOutboxItem[]>();
  for (const item of pending) {
    const key = `${item.userId}::${item.channel}`;
    const list = grouped.get(key);
    if (list) list.push(item);
    else grouped.set(key, [item]);
  }

  let emailsSent = 0;
  let emailsSkippedUnconfigured = 0;
  let emailsFailed = 0;
  let sampleHtmlPreview: string | null = null;
  const outcomeUpdates: DeliveryOutcomeUpdate[] = [];

  for (const group of grouped.values()) {
    const first = group[0];
    const mode = first.channel === "email_instant" ? "instant" : "digest";

    const res = await sendSmartNotificationEmail({
      to: first.email,
      recipientName: first.recipientName,
      mode,
      appUrl: params.origin,
      items: group.map((g) => ({
        kadastraleAanduiding: g.kadastraleAanduiding,
        bagAdres: g.bagAdres,
        eventType: g.eventType,
        eventDate: g.eventDate,
        previousValue: g.previousValue,
        newValue: g.newValue,
      })),
    });

    if (!sampleHtmlPreview) {
      sampleHtmlPreview = res.htmlPreview;
    }

    if (res.sent) {
      emailsSent++;
      for (const item of group) {
        outcomeUpdates.push({
          deliveryId: item.deliveryId,
          status: "sent",
          providerMessageId: res.messageId ?? null,
        });
      }
    } else if (res.reason === "resend_unconfigured") {
      emailsSkippedUnconfigured++;
      // In demo/unconfigured-modus laten we de delivery niet op 'failed' klappen;
      // we markeren hem als 'skipped' zodat hij niet oneindig opnieuw blijft openstaan.
      for (const item of group) {
        outcomeUpdates.push({
          deliveryId: item.deliveryId,
          status: "skipped",
          lastError: "resend_unconfigured",
        });
      }
    } else {
      emailsFailed++;
      const retryMinutes = Math.min(180, 15 * Math.pow(4, Math.min(first.attempts, 2)));
      const retryAt = new Date(
        Date.now() + retryMinutes * 60 * 1000
      ).toISOString();
      for (const item of group) {
        outcomeUpdates.push({
          deliveryId: item.deliveryId,
          status: "failed",
          lastError: res.reason ?? "send_failed",
          retryScheduledFor: retryAt,
        });
      }
    }
  }

  await repo.markDeliveriesOutcome(outcomeUpdates);

  return {
    usersTargeted: grouped.size,
    deliveriesProcessed: pending.length,
    emailsSent,
    emailsSkippedUnconfigured,
    emailsFailed,
    sampleHtmlPreview,
  };
}
