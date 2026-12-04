"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  BellRing,
  Check,
  CheckCheck,
  Database,
  Loader2,
  Mail,
  Moon,
  Play,
  SlidersHorizontal,
} from "lucide-react";
import type {
  NotificationItem,
  SchedulerRunSummary,
} from "@/lib/monitoring/types";
import type {
  DataPlatformHealthSnapshot,
  DataSourceName,
  EmailCadence,
  NotificationPreferences,
  NotificationPreferencesPatch,
  ParcelEventType,
} from "@/lib/pipeline/types";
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
  preferences?: NotificationPreferences;
  dataPlatform?: DataPlatformHealthSnapshot;
  lastRun: SchedulerRunSummary | null;
  queueConfig: {
    qstashConfigured: boolean;
    resendConfigured: boolean;
    scheduleLabel: string;
    batchSize: number;
    rateLimitPerSec: number;
  };
}

const CADENCE_OPTIONS: { value: EmailCadence; label: string; hint: string }[] = [
  { value: "instant", label: "Direct", hint: "Zodra gedetecteerd (buiten stille uren)" },
  { value: "daily_digest", label: "Dagelijks", hint: "Gebundeld om 07:30" },
  { value: "weekly_digest", label: "Wekelijks", hint: "Maandag om 07:30" },
  { value: "off", label: "Uit", hint: "Alleen in-app meldingen" },
];

const WOZ_THRESHOLD_OPTIONS = [0, 3, 5, 10] as const;

const SOURCE_LABELS: Record<DataSourceName, { label: string; cadence: string }> = {
  altum_ping: { label: "Altum Transactie-ping", cadence: "12–24u adaptief" },
  altum_woz: { label: "Altum WOZ-historie", cadence: "Kalendergestuurd (feb–mei)" },
  pdok_bag: { label: "PDOK BRK & BAG", cadence: "180d + hash-diff" },
  ep_online: { label: "RVO EP-Online", cadence: "90–180d / +30d na verkoop" },
};

function getEventBadgeStyle(eventType?: ParcelEventType): {
  label: string;
  className: string;
} {
  switch (eventType) {
    case "woz_updated":
      return {
        label: "WOZ-waarde",
        className: "bg-emerald-50 text-emerald-700 border-emerald-200/70",
      };
    case "energielabel_changed":
      return {
        label: "Energielabel",
        className: "bg-blue-50 text-blue-700 border-blue-200/70",
      };
    case "surface_area_changed":
      return {
        label: "BAG-kenmerk",
        className: "bg-slate-100 text-slate-600 border-slate-200/70",
      };
    default:
      return {
        label: "Transactie",
        className: "bg-amber-50 text-amber-700 border-amber-200/70",
      };
  }
}

export function NotificationsCenter() {
  const queryClient = useQueryClient();
  const [simulateMutation, setSimulateMutation] = React.useState(true);
  const [lastRunResult, setLastRunResult] =
    React.useState<SchedulerRunSummary | null>(null);
  const [runError, setRunError] = React.useState<string | null>(null);
  const [prefsSavedNotice, setPrefsSavedNotice] = React.useState(false);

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

  const updatePrefsMutation = useMutation({
    mutationFn: async (patch: NotificationPreferencesPatch) => {
      const res = await fetch("/api/notifications/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error("Opslaan mislukt");
      return (await res.json()) as NotificationPreferences;
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<NotificationsApiResponse | undefined>(
        ["notifications"],
        (old) => (old ? { ...old, preferences: updated } : old)
      );
      setPrefsSavedNotice(true);
      window.setTimeout(() => setPrefsSavedNotice(false), 2000);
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
  const preferences = data?.preferences;
  const dataPlatform = data?.dataPlatform;
  const activeRun = lastRunResult ?? data?.lastRun ?? null;
  const digestHtml =
    activeRun?.digestSummary?.sampleHtmlPreview ??
    data?.digestPreviewHtml ??
    null;

  const quietHoursEnabled = Boolean(
    preferences &&
      preferences.quietHoursStart != null &&
      preferences.quietHoursEnd != null
  );

  return (
    <PageShell subnav={<DashboardSubnav />}>
      <PageHeader
        title="Meldingen & Datastromen"
        description="Slimme event-gestuurde meldingen, meldingsvoorkeuren en per-bron verversingsstatus."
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
              events
            </span>
            {(activeRun.wozRefreshedCount ?? 0) > 0 && (
              <span>
                <strong className="font-mono text-emerald-700">
                  {activeRun.wozRefreshedCount}
                </strong>{" "}
                WOZ ververst
              </span>
            )}
            <span>
              {activeRun.digestSummary
                ? activeRun.digestSummary.emailsSent > 0
                  ? `${activeRun.digestSummary.emailsSent} mail verzonden`
                  : "Outbox verwerkt"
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
              description="Zodra er een kadastrale wijziging, WOZ-update of energielabel-wijziging plaatsvindt in je portefeuille zie je dat hier."
            />
          ) : (
            <ul className="max-h-[480px] divide-y divide-slate-100 overflow-y-auto">
              {notifications.map((n) => {
                const badge = getEventBadgeStyle(n.eventType);
                return (
                  <li
                    key={n.id}
                    className={cn(
                      "px-5 py-4 transition-colors",
                      !n.isRead ? "bg-amber-50/35" : "hover:bg-slate-50/60"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <BellRing
                          className={cn(
                            "h-3.5 w-3.5 shrink-0",
                            n.isRead ? "text-slate-300" : "text-amber-500"
                          )}
                          strokeWidth={1.75}
                        />
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium",
                            badge.className
                          )}
                        >
                          {badge.label}
                        </span>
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
                );
              })}
            </ul>
          )}
        </Surface>

        {/* E-mailupdate voorbeeld (outbox) */}
        <Surface className="flex flex-col overflow-hidden">
          <SurfaceHeader
            title="E-mailupdate (Exactly-Once Outbox)"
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
              description="Nieuwe gebeurtenissen worden eenmalig en zonder duplicaten gebundeld volgens jouw voorkeurscadans."
              className="flex-1"
            />
          )}
        </Surface>
      </div>

      {/* Slimme Meldingsvoorkeuren + Datastroom & Bronactualiteit */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {/* Meldingsvoorkeuren */}
        <Surface className="overflow-hidden">
          <SurfaceHeader
            title="Meldingsvoorkeuren & Routering"
            right={
              prefsSavedNotice ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                  <Check className="h-3 w-3" />
                  Opgeslagen
                </span>
              ) : updatePrefsMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
              ) : (
                <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />
              )
            }
          />

          {preferences ? (
            <div className="space-y-4 p-5 text-xs">
              <div>
                <div className="mb-2 font-medium text-slate-800">
                  E-mailcadans
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {CADENCE_OPTIONS.map((opt) => {
                    const active = preferences.emailCadence === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() =>
                          updatePrefsMutation.mutate({ emailCadence: opt.value })
                        }
                        title={opt.hint}
                        className={cn(
                          "rounded-lg border px-2.5 py-2 text-center font-medium transition-all cursor-pointer",
                          active
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2 border-t border-slate-100 pt-3.5">
                <div className="font-medium text-slate-800">
                  Gebeurtenissen om te melden
                </div>
                <label className="flex cursor-pointer items-center justify-between py-1 text-slate-600">
                  <span>Nieuwe verkooptransacties (Altum ping)</span>
                  <input
                    type="checkbox"
                    checked={preferences.notifyTransactions}
                    onChange={(e) =>
                      updatePrefsMutation.mutate({
                        notifyTransactions: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-slate-900"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between py-1 text-slate-600">
                  <span>Jaarlijkse WOZ-beschikkingen &amp; waardewijzigingen</span>
                  <input
                    type="checkbox"
                    checked={preferences.notifyWozUpdates}
                    onChange={(e) =>
                      updatePrefsMutation.mutate({
                        notifyWozUpdates: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-slate-900"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between py-1 text-slate-600">
                  <span>Energielabel-wijzigingen (RVO EP-Online)</span>
                  <input
                    type="checkbox"
                    checked={preferences.notifyEnergielabelChanges}
                    onChange={(e) =>
                      updatePrefsMutation.mutate({
                        notifyEnergielabelChanges: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-slate-900"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3.5">
                <div>
                  <div className="font-medium text-slate-800">
                    WOZ-ruisfilter
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Meld alleen vanaf minimale wijziging
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  {WOZ_THRESHOLD_OPTIONS.map((pct) => {
                    const active = preferences.minWozChangePct === pct;
                    return (
                      <button
                        key={pct}
                        type="button"
                        onClick={() =>
                          updatePrefsMutation.mutate({ minWozChangePct: pct })
                        }
                        className={cn(
                          "rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                          active
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-200 text-slate-600 hover:border-slate-300"
                        )}
                      >
                        {pct === 0 ? "Alle" : `≥ ${pct}%`}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between border-t border-slate-100 pt-3.5 text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <Moon className="h-3.5 w-3.5 text-slate-400" />
                  <span>Stille uren voor directe alerts (22:00 – 07:00 CET)</span>
                </span>
                <input
                  type="checkbox"
                  checked={quietHoursEnabled}
                  onChange={(e) =>
                    updatePrefsMutation.mutate(
                      e.target.checked
                        ? { quietHoursStart: 22, quietHoursEnd: 7 }
                        : { quietHoursStart: null, quietHoursEnd: null }
                    )
                  }
                  className="h-4 w-4 rounded border-slate-300 text-slate-900"
                />
              </label>
            </div>
          ) : (
            <div className="px-5 py-8 text-xs text-slate-400">
              Voorkeuren laden...
            </div>
          )}
        </Surface>

        {/* Datastroom & Bronactualiteit */}
        <Surface className="overflow-hidden">
          <SurfaceHeader
            title="Datastroom & Bronactualiteit"
            right={<Database className="h-3.5 w-3.5 text-slate-400" />}
          />

          {dataPlatform ? (
            <div className="space-y-4 p-5 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
                  <div className="text-[10.5px] text-slate-400">Events (30d)</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {dataPlatform.totalEventsLast30d}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
                  <div className="text-[10.5px] text-slate-400">Outbox wachtrij</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {dataPlatform.pendingOutboxDeliveries}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
                  <div className="text-[10.5px] text-slate-400">Pipeline-runs</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {dataPlatform.recentRuns.length}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="font-medium text-slate-800">
                  Watermarks per databron
                </div>
                <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                  {dataPlatform.sources.map((src) => {
                    const meta = SOURCE_LABELS[src.source];
                    return (
                      <div
                        key={src.source}
                        className="flex items-center justify-between px-3 py-2"
                      >
                        <div>
                          <div className="font-medium text-slate-800">
                            {meta.label}
                          </div>
                          <div className="text-[10.5px] text-slate-400">
                            {meta.cadence}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                          <span className="text-emerald-700">
                            {src.freshCount} actueel
                          </span>
                          {src.dueCount > 0 && (
                            <span className="text-amber-700">
                              {src.dueCount} gepland
                            </span>
                          )}
                          {src.errorCount > 0 && (
                            <span className="text-rose-600">
                              {src.errorCount} backoff
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {dataPlatform.recentRuns.length > 0 && (
                <div className="space-y-1.5">
                  <div className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                    <Activity className="h-3.5 w-3.5 text-slate-400" />
                    Recente pipeline-runs
                  </div>
                  <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                    {dataPlatform.recentRuns.slice(0, 4).map((run) => (
                      <div
                        key={run.id}
                        className="flex items-center justify-between px-3 py-1.5 text-[11px]"
                      >
                        <div className="flex items-center gap-2 text-slate-600">
                          <span
                            className={cn(
                              "h-1.5 w-1.5 rounded-full",
                              run.status === "completed"
                                ? "bg-emerald-500"
                                : run.status === "failed"
                                  ? "bg-rose-500"
                                  : "bg-amber-500"
                            )}
                          />
                          <span>{formatDutchDate(run.startedAt)}</span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                            {run.triggerSource}
                          </span>
                        </div>
                        <div className="font-mono text-slate-500 tabular-nums">
                          {run.itemsScanned} gecheckt · {run.eventsEmitted} events
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="px-5 py-8 text-xs text-slate-400">
              Status laden...
            </div>
          )}
        </Surface>
      </div>

      <LegalFooter extraNote="Mutatie-meldingen bevatten nooit namen van natuurlijke personen of eigenaren (AVG)." />
    </PageShell>
  );
}
