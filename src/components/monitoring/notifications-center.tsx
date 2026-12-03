"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BellRing,
  Check,
  CheckCheck,
  Loader2,
  Mail,
  Play,
} from "lucide-react";
import type {
  NotificationItem,
  SchedulerRunSummary,
} from "@/lib/monitoring/types";
import { PORTFOLIO_QUERY_KEYS } from "@/hooks/use-portfolio";
import { DashboardSubnav } from "@/components/dashboard/dashboard-subnav";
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
        throw new Error(json.error ?? "Controle mislukt");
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
    <div className="min-h-[calc(100vh-3.5rem)] bg-[#fafafa]">
      <DashboardSubnav />

      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
        <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
              Meldingen
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              Dagelijkse controle om 07:30 op nieuwe kadastrale mutaties in je
              portefeuille.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-500 select-none">
              <input
                type="checkbox"
                checked={simulateMutation}
                onChange={(e) => setSimulateMutation(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900"
              />
              Simuleer mutatie
            </label>

            <Button
              type="button"
              id="btn-run-fanout-test"
              variant="primary"
              size="sm"
              disabled={triggerFanOutMutation.isPending}
              onClick={() => triggerFanOutMutation.mutate()}
              className="h-9 rounded-xl"
            >
              {triggerFanOutMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
              Controle nu uitvoeren
            </Button>
          </div>
        </div>

        {runError && (
          <div className="mb-6 rounded-xl border border-red-200/80 bg-white px-4 py-3 text-xs text-red-700">
            {runError}
          </div>
        )}

        {activeRun && (
          <div
            id="fanout-run-summary"
            className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-200/80 bg-white px-5 py-3.5 text-xs"
          >
            <div className="flex items-center gap-2 text-slate-800">
              <Check className="h-4 w-4 text-emerald-600" strokeWidth={2} />
              <span className="font-medium">
                Laatste controle op {formatDutchDate(activeRun.startedAt)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-slate-500 tabular-nums">
              <span>
                <strong className="font-mono text-slate-900">
                  {activeRun.totalUniqueParcels}
                </strong>{" "}
                percelen
              </span>
              <span>
                <strong className="font-mono text-amber-700">
                  {activeRun.batchesProcessedInline.reduce(
                    (acc, b) => acc + b.mutationsDetected,
                    0
                  )}
                </strong>{" "}
                mutaties
              </span>
              <span>
                {activeRun.digestSummary
                  ? activeRun.digestSummary.emailsSent > 0
                    ? `${activeRun.digestSummary.emailsSent} mail verzonden`
                    : "Overzichtsmail klaar"
                  : "In wachtrij"}
              </span>
            </div>
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-2">
          {/* In-app meldingen */}
          <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <h2 className="text-sm font-semibold text-slate-900">
                Overzicht
                {(data?.unreadCount ?? 0) > 0 && (
                  <span className="ml-2 font-mono text-xs font-medium text-amber-600 tabular-nums">
                    {data?.unreadCount} nieuw
                  </span>
                )}
              </h2>
              {(data?.unreadCount ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => markReadMutation.mutate({ markAll: true })}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 cursor-pointer"
                >
                  <CheckCheck className="h-3.5 w-3.5" strokeWidth={1.75} />
                  Alles gelezen
                </button>
              )}
            </div>

            {isLoading ? (
              <div className="flex items-center gap-2 px-5 py-12 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                Laden...
              </div>
            ) : notifications.length === 0 ? (
              <div className="px-6 py-14 text-center text-xs text-slate-500">
                Geen mutatie-meldingen gevonden.
              </div>
            ) : (
              <ul className="max-h-[480px] divide-y divide-slate-100 overflow-y-auto">
                {notifications.map((n) => (
                  <li
                    key={n.id}
                    className={cn(
                      "px-5 py-4 transition-colors",
                      !n.isRead ? "bg-amber-50/35" : "hover:bg-slate-50/60"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <BellRing
                          className={cn(
                            "h-3.5 w-3.5 shrink-0",
                            n.isRead ? "text-slate-300" : "text-amber-500"
                          )}
                          strokeWidth={1.75}
                        />
                        <span className="text-[13px] font-medium text-slate-900">
                          {n.title}
                        </span>
                      </div>
                      {!n.isRead && (
                        <button
                          type="button"
                          onClick={() =>
                            markReadMutation.mutate({ notificationId: n.id })
                          }
                          className="shrink-0 text-[11px] font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                        >
                          Gelezen
                        </button>
                      )}
                    </div>
                    <p className="mt-1.5 pl-5.5 text-xs leading-relaxed text-slate-500">
                      {n.message}
                    </p>
                    <div className="mt-2 flex items-center justify-between pl-5.5 text-[11px] text-slate-400">
                      <span>{formatDutchDate(n.createdAt)}</span>
                      <Link
                        href="/dashboard"
                        className="font-medium text-slate-700 hover:text-slate-950"
                      >
                        Bekijk op kaart →
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Dagelijkse verzamelmail */}
          <section className="flex flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <h2 className="text-sm font-semibold text-slate-900">
                Dagelijkse e-mailupdate
              </h2>
              <span className="text-xs text-slate-400">
                {data?.queueConfig.resendConfigured ? "Actief" : "Voorbeeld"}
              </span>
            </div>

            {digestHtml ? (
              <iframe
                title="Dagelijkse mutatie-digest e-mail voorbeeld"
                srcDoc={digestHtml}
                sandbox=""
                className="h-[480px] w-full border-0 bg-white"
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center px-6 py-14 text-center">
                <Mail
                  className="mb-2.5 h-7 w-7 text-slate-300"
                  strokeWidth={1.5}
                />
                <p className="text-sm font-medium text-slate-800">
                  Geen openstaande updates
                </p>
                <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-500">
                  Nieuwe mutaties in je portefeuille worden dagelijks gebundeld in
                  één overzichtelijke e-mail.
                </p>
              </div>
            )}
          </section>
        </div>

        <footer className="mt-10 text-xs text-slate-400">
          KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
          onderdeel uit van het Kadaster. Mutatie-meldingen bevatten nooit namen
          van natuurlijke personen of eigenaren (AVG).
        </footer>
      </div>
    </div>
  );
}
