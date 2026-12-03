import { Client, Receiver } from "@upstash/qstash";
import type { NextRequest } from "next/server";
import { getAppUrl, getQStashConfig } from "@/lib/env";
import type { UncheckedParcelCandidate } from "./types";

function getQStashClient(): Client | null {
  const cfg = getQStashConfig();
  if (!cfg.configured || !cfg.token) return null;
  return new Client({ token: cfg.token, baseUrl: cfg.url });
}

/**
 * Verifieert of een inkomend cron/worker-verzoek afkomstig is van:
 * - Upstash QStash (cryptografische `Upstash-Signature`), OF
 * - Vercel Cron (`Authorization: Bearer ${CRON_SECRET}`), OF
 * - Lokale/demo omgeving wanneer signing keys nog niet zijn geconfigureerd.
 */
export async function verifyQueueRequest(
  request: NextRequest,
  rawBody: string
): Promise<{ authorized: boolean; source: "qstash" | "cron_secret" | "dev_open" }> {
  const cfg = getQStashConfig();

  // 1. Upstash QStash cryptografische handtekening
  const signature = request.headers.get("upstash-signature");
  if (signature && cfg.canVerifySignatures && cfg.currentSigningKey && cfg.nextSigningKey) {
    try {
      const receiver = new Receiver({
        currentSigningKey: cfg.currentSigningKey,
        nextSigningKey: cfg.nextSigningKey,
      });
      const valid = await receiver.verify({
        signature,
        body: rawBody,
        url: request.url,
      });
      if (valid) return { authorized: true, source: "qstash" };
      return { authorized: false, source: "qstash" };
    } catch {
      return { authorized: false, source: "qstash" };
    }
  }

  // 2. Vercel Cron Bearer secret
  const authHeader = request.headers.get("authorization");
  if (cfg.cronSecret) {
    if (authHeader === `Bearer ${cfg.cronSecret}`) {
      return { authorized: true, source: "cron_secret" };
    }
  }

  // 3. Als QStash signing keys en CRON_SECRET niet geconfigureerd zijn -> toegestaan voor demo/test
  if (!cfg.canVerifySignatures && !cfg.cronSecret) {
    return { authorized: true, source: "dev_open" };
  }

  // In browser-test vanuit dezelfde origin toestaan wanneer expliciet getriggerd in demo-modus
  const isSameOriginManualTest =
    request.headers.get("x-koopsomradar-manual-test") === "1";
  if (isSameOriginManualTest && !cfg.configured) {
    return { authorized: true, source: "dev_open" };
  }

  return { authorized: false, source: "cron_secret" };
}

/**
 * Zet een batch van max 100 percelen op de Upstash QStash Fan-Out Queue met
 * exponential backoff (retries: 3) en flowControl (max 10 req/sec richting Kadaster).
 */
export async function enqueueMutationBatch(params: {
  batchIndex: number;
  parcels: UncheckedParcelCandidate[];
  simulateMutation?: boolean;
  origin?: string;
}): Promise<{ enqueued: boolean; messageId?: string }> {
  const client = getQStashClient();
  const baseUrl = getAppUrl(params.origin);

  // QStash vereist een publiek bereikbare HTTPS-URL
  if (!client || !baseUrl.startsWith("https://")) {
    return { enqueued: false };
  }

  const res = await client.publishJSON({
    url: `${baseUrl}/api/workers/mutations-batch`,
    body: {
      batchIndex: params.batchIndex,
      parcels: params.parcels,
      simulateMutation: Boolean(params.simulateMutation),
    },
    retries: 3,
    flowControl: {
      key: "kadaster-algemeen-pool",
      parallelism: 2,
      rate: 10,
      period: "1s",
    },
  });

  return { enqueued: true, messageId: res.messageId };
}

/**
 * Plant de gegroepeerde dagelijkse Digest-worker met vertraging nadat alle
 * fan-out batches zijn geplaatst.
 */
export async function enqueueDigestDispatch(params: {
  delaySeconds?: number;
  origin?: string;
}): Promise<{ enqueued: boolean; messageId?: string }> {
  const client = getQStashClient();
  const baseUrl = getAppUrl(params.origin);

  if (!client || !baseUrl.startsWith("https://")) {
    return { enqueued: false };
  }

  const res = await client.publishJSON({
    url: `${baseUrl}/api/workers/mutations-digest`,
    body: { triggeredAt: new Date().toISOString() },
    delay: params.delaySeconds ?? 45,
    retries: 3,
  });

  return { enqueued: true, messageId: res.messageId };
}
