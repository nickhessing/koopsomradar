"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Bell,
  BellRing,
  Check,
  CheckCheck,
  Clock,
  Layers,
  Loader2,
  Mail,
  Play,
  ShieldCheck,
  Zap,
} from "lucide-react";
import type {
  NotificationItem,
  SchedulerRunSummary,
} from "@/lib/monitoring/types";
import { PORTFOLIO_QUERY_KEYS } from "@/hooks/use-portfolio";
import { DashboardSubnav } from "@/components/dashboard/dashboard-subnav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, formatDutchDate } from "@/lib/utils";

interface NotificationsApiResponse {
  notifications: NotificationItem[];
  unreadCount: number;
  pendingDigestCount: number;
  digestPreviewHtml: string | null;
  lastRun: SchedulerRunSummary | null;
  queueConfig: {
    qstashConfigured: boolean;
    resendConfigured: boolean;
    scheduleLabel: string;
    batchSize: number;
    rateLimitPerSec: number;
  };
}

export function NotificationsCenter() {
  const queryClient = useQueryClient();
  const [simulateMutation, setSimulateMutation] = React.useState(true);
  const [lastRunResult, setLastRunResult] =
    React.useState<SchedulerRunSummary | null>(null);
  const [runError, setRunError] = React.useState<string | null>(null);

  const { data, isLoading } = useQuery<NotificationsApiResponse>({
    queryKey: ["notifications"],
    queryFn: async () => {
      const res = await fetch("/api/notifications");
      if (!res.ok) throw new Error("Kon meldingen niet ophalen");
      return res.json();
    },
  });

  const markReadMutation = useMutation({
    mutationFn: async (payload: { notificationId?: string; markAll?: boolean }) => {
      const res = await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("Bijwerken mislukt");
      return res.json();
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
  });

  const triggerFanOutMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/cron/mutations-scheduler", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-koopsomradar-manual-test": "1",
        },
        body: JSON.stringify({
          forceRecheck: true,
          simulateMutation,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as SchedulerRunSummary & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error ?? "Fan-Out run mislukt");
      }
      return json;
    },
    onMutate: () => {
      setRunError(null);
    },
    onSuccess: (summary) => {
      setLastRunResult(summary);
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.account });
      void queryClient.invalidateQueries({ queryKey: PORTFOLIO_QUERY_KEYS.portfolio });
      void queryClient.invalidateQueries({ queryKey: ["viewport-parcels"] });
    },
    onError: (err) => {
      setRunError((err as Error).message);
    },
  });

  const notifications = data?.notifications ?? [];
  const activeRun = lastRunResult ?? data?.lastRun ?? null;
  const digestHtml =
    activeRun?.digestSummary?.sampleHtmlPreview ??
    data?.digestPreviewHtml ??
    null;

  return (
    <div className="min-h-[calc(100vh-3.5rem)] bg-slate-50/60">
      <DashboardSubnav />

      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <Badge variant="blue" className="mb-2">
              2-traps Fan-Out Queue · Upstash QStash + Resend Digest
            </Badge>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Mutatie-Monitoring & Digest Alerts
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Dagelijkse controle om 07:30 CET op{" "}
              <code className="font-mono text-xs">actualiteitRechtensituatie</code>{" "}
              in batches van 100 met max 10 requests/sec richting het Kadaster.
            </p>
          </div>

          <Link href="/dashboard">
            <Button variant="outline" size="sm">
              Naar Portefeuillekaart
            </Button>
          </Link>
        </div>

        {/* 2-Traps Fan-Out Queue Controlepaneel */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-blue-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  Fan-Out Monitoring Pipeline
                </h2>
                <Badge
                  variant={
                    data?.queueConfig.qstashConfigured ? "emerald" : "default"
                  }
                >
                  {data?.queueConfig.qstashConfigured
                    ? "Upstash QStash Live"
                    : "Lokale / Inline Fan-Out"}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                  {data?.queueConfig.scheduleLabel ?? "Dagelijks om 07:30 CET"}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Layers className="h-3.5 w-3.5 text-slate-400" />
                  Batches van {data?.queueConfig.batchSize ?? 100} unieke percelen
                </span>
                <span className="inline-flex items-center gap-1">
                  <Zap className="h-3.5 w-3.5 text-slate-400" />
                  Worker rate-limit: max {data?.queueConfig.rateLimitPerSec ?? 10}{" "}
                  req/sec
                </span>
              </div>
            </div>

            <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600 select-none">
                <input
                  type="checkbox"
                  checked={simulateMutation}
                  onChange={(e) => setSimulateMutation(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                />
                Simuleer nieuwe mutatie
              </label>

              <Button
                type="button"
                id="btn-run-fanout-test"
                variant="primary"
                size="sm"
                disabled={triggerFanOutMutation.isPending}
                onClick={() => triggerFanOutMutation.mutate()}
              >
                {triggerFanOutMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Start 07:30 mutatie-run
              </Button>
            </div>
          </div>

          {runError && (
            <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {runError}
            </div>
          )}

          {/* Live Run Telemetry */}
          {activeRun && (
            <div
              id="fanout-run-summary"
              className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-950">
                  <Check className="h-4 w-4 text-emerald-600" />
                  Run <code className="font-mono">{activeRun.runId}</code> afgerond (
                  {activeRun.queueMode === "qstash"
                    ? `${activeRun.batchesEnqueued} batch(es) in QStash geplaatst`
                    : `${activeRun.batchesProcessedInline.length} batch(es) verwerkt`}
                  )
                </span>
                <span className="text-[11px] text-emerald-800">
                  {formatDutchDate(activeRun.startedAt)}
                </span>
              </div>

              <div className="mt-3 grid gap-2.5 sm:grid-cols-4">
                <div className="rounded-lg border border-emerald-200/70 bg-white px-3 py-2">
                  <div className="text-[10px] font-medium text-slate-500 uppercase">
                    Unieke percelen
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                    {activeRun.totalUniqueParcels}
                  </div>
                </div>

                <div className="rounded-lg border border-emerald-200/70 bg-white px-3 py-2">
                  <div className="text-[10px] font-medium text-slate-500 uppercase">
                    Mutaties gevonden
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-amber-700">
                    {activeRun.batchesProcessedInline.reduce(
                      (acc, b) => acc + b.mutationsDetected,
                      0
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-emerald-200/70 bg-white px-3 py-2">
                  <div className="text-[10px] font-medium text-slate-500 uppercase">
                    Gem. snelheid
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                    {activeRun.batchesProcessedInline[0]
                      ? `${activeRun.batchesProcessedInline[0].effectiveRatePerSec} req/s`
                      : "≤ 10 req/s"}
                  </div>
                </div>

                <div className="rounded-lg border border-emerald-200/70 bg-white px-3 py-2">
                  <div className="text-[10px] font-medium text-slate-500 uppercase">
                    Digest verzamelmail
                  </div>
                  <div className="mt-0.5 font-mono text-xs font-semibold text-slate-900">
                    {activeRun.digestSummary
                      ? activeRun.digestSummary.emailsSent > 0
                        ? `${activeRun.digestSummary.emailsSent} verzonden`
                        : `${activeRun.digestSummary.usersWithMutations} gebundeld (preview)`
                      : "Gepland in QStash"}
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          {/* In-app Notificaties */}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-amber-600" />
                <h2 className="text-sm font-semibold text-slate-900">
                  In-app meldingen ({data?.unreadCount ?? 0} ongelezen)
                </h2>
              </div>
              {(data?.unreadCount ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => markReadMutation.mutate({ markAll: true })}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline cursor-pointer"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  Alles gelezen
                </button>
              )}
            </div>

            {isLoading ? (
              <div className="flex items-center gap-2 px-5 py-10 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                Meldingen laden...
              </div>
            ) : notifications.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-slate-500">
                Geen mutatie-meldingen gevonden.
              </div>
            ) : (
              <ul className="max-h-[460px] divide-y divide-slate-100 overflow-y-auto">
                {notifications.map((n) => (
                  <li
                    key={n.id}
                    className={cn(
                      "px-5 py-3.5 transition-colors",
                      !n.isRead && "bg-amber-50/45"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <BellRing
                          className={cn(
                            "h-3.5 w-3.5 shrink-0",
                            n.isRead ? "text-slate-400" : "text-amber-600"
                          )}
                        />
                        <span className="text-xs font-semibold text-slate-900">
                          {n.title}
                        </span>
                      </div>
                      {!n.isRead && (
                        <button
                          type="button"
                          onClick={() =>
                            markReadMutation.mutate({ notificationId: n.id })
                          }
                          className="shrink-0 text-[11px] font-medium text-blue-600 hover:underline cursor-pointer"
                        >
                          Gelezen
                        </button>
                      )}
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                      {n.message}
                    </p>
                    <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400">
                      <span>{formatDutchDate(n.createdAt)}</span>
                      <Link
                        href="/dashboard"
                        className="font-medium text-blue-600 hover:underline"
                      >
                        Bekijk op kaart →
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Dagelijkse Verzamelmail (Digest) Voorbeeld */}
          <section className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-blue-600" />
                <h2 className="text-sm font-semibold text-slate-900">
                  Dagelijkse Digest Verzamelmail
                </h2>
              </div>
              <Badge
                variant={
                  data?.queueConfig.resendConfigured ? "emerald" : "default"
                }
              >
                {data?.queueConfig.resendConfigured
                  ? "Resend Actief"
                  : "Preview (Resend key nodig)"}
              </Badge>
            </div>

            {digestHtml ? (
              <iframe
                title="Dagelijkse mutatie-digest e-mail voorbeeld"
                srcDoc={digestHtml}
                sandbox=""
                className="h-[460px] w-full border-0 bg-white"
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
                <Mail className="mb-2.5 h-8 w-8 text-slate-300" />
                <p className="text-sm font-medium text-slate-800">
                  Geen openstaande mutaties voor verzamelmail
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Zodra één of meer gevolgde percelen een gewijzigde
                  rechtensituatie hebben, worden ze automatisch gebundeld in één
                  overzichtelijke dagelijkse e-mail.
                </p>
              </div>
            )}
          </section>
        </div>

        <footer className="mt-8 flex items-center gap-2 text-xs text-slate-500">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>
            KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
            onderdeel uit van het Kadaster. Mutatie-alerts bevatten nooit namen van
            natuurlijke personen of eigenaren (AVG).
          </span>
        </footer>
      </div>
    </div>
  );
}
