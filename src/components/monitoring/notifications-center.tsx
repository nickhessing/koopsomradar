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
import {
  Button,
  EmptyState,
  FeedbackBanner,
  LegalFooter,
  PageHeader,
  PageShell,
  Surface,
  SurfaceHeader,
} from "@/components/ui";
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
    <PageShell subnav={<DashboardSubnav />}>
      <PageHeader
        title="Meldingen"
        description="Dagelijkse controle om 07:30 op nieuwe kadastrale mutaties in je portefeuille."
        actions={
          <>
            <label className="inline-flex min-h-[38px] cursor-pointer items-center gap-2 text-xs text-slate-500 select-none">
              <input
                type="checkbox"
                checked={simulateMutation}
                onChange={(e) => setSimulateMutation(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-slate-900"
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
            >
              {triggerFanOutMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
              Controle nu uitvoeren
            </Button>
          </>
        }
      />

      {runError && (
        <FeedbackBanner
          type="error"
          message={runError}
          variant="card"
          onDismiss={() => setRunError(null)}
          className="mb-6"
        />
      )}

      {activeRun && (
        <Surface
          id="fanout-run-summary"
          padding="sm"
          className="mb-6 flex flex-wrap items-center justify-between gap-3 border-emerald-200/80 text-xs"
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
        </Surface>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* In-app meldingen */}
        <Surface className="overflow-hidden">
          <SurfaceHeader
            title="Overzicht"
            count={
              (data?.unreadCount ?? 0) > 0
                ? `${data?.unreadCount} nieuw`
                : undefined
            }
            right={
              (data?.unreadCount ?? 0) > 0 ? (
                <button
                  type="button"
                  onClick={() => markReadMutation.mutate({ markAll: true })}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 cursor-pointer"
                >
                  <CheckCheck className="h-3.5 w-3.5" strokeWidth={1.75} />
                  Alles gelezen
                </button>
              ) : undefined
            }
          />

          {isLoading ? (
            <div className="flex items-center gap-2 px-5 py-12 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              Laden...
            </div>
          ) : notifications.length === 0 ? (
            <EmptyState
              title="Geen mutatie-meldingen"
              description="Zodra er een kadastrale wijziging plaatsvindt in je portefeuille zie je dat hier."
            />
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
        </Surface>

        {/* Dagelijkse verzamelmail */}
        <Surface className="flex flex-col overflow-hidden">
          <SurfaceHeader
            title="Dagelijkse e-mailupdate"
            right={
              <span className="text-xs text-slate-400">
                {data?.queueConfig.resendConfigured ? "Actief" : "Voorbeeld"}
              </span>
            }
          />

          {digestHtml ? (
            <iframe
              title="Dagelijkse mutatie-digest e-mail voorbeeld"
              srcDoc={digestHtml}
              sandbox=""
              className="h-[440px] w-full border-0 bg-white md:h-[480px]"
            />
          ) : (
            <EmptyState
              icon={<Mail className="h-7 w-7" strokeWidth={1.5} />}
              title="Geen openstaande updates"
              description="Nieuwe mutaties in je portefeuille worden dagelijks gebundeld in één overzichtelijke e-mail."
              className="flex-1"
            />
          )}
        </Surface>
      </div>

      <LegalFooter extraNote="Mutatie-meldingen bevatten nooit namen van natuurlijke personen of eigenaren (AVG)." />
    </PageShell>
  );
}
