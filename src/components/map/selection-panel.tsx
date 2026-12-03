"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bell,
  BellRing,
  Check,
  ChevronRight,
  Crosshair,
  Layers,
  Loader2,
  Lock,
  LockOpen,
  MapPin,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { PdokLookupDoc, SelectedParcel } from "@/lib/pdok/types";
import type { PortfolioParcelItem } from "@/lib/data/types";
import {
  cn,
  formatAreaM2,
  formatDutchDate,
  formatEuroFromCents,
} from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

interface SelectionPanelProps {
  selectedParcels: SelectedParcel[];
  followedIds: Set<string>;
  portfolioByCode: Record<string, PortfolioParcelItem>;
  activeLookup: PdokLookupDoc | null;
  lastSelectionMetric: { count: number; durationMs: number; mode: "click" | "box" } | null;
  creditsBalance?: number;
  isFollowPending?: boolean;
  isUnlockPending?: boolean;
  actionFeedback?: { type: "success" | "error"; message: string } | null;
  onRemoveParcel: (kadastraleAanduiding: string) => void;
  onClearAll: () => void;
  onFlyToParcel: (parcel: SelectedParcel) => void;
  onToggleFollowAll: () => void;
  onToggleFollowSingle: (parcel: SelectedParcel) => void;
  onBulkUnlockSelected: () => void;
  onDismissLookup: () => void;
  onDismissFeedback: () => void;
}

export function SelectionPanel({
  selectedParcels,
  followedIds,
  portfolioByCode,
  activeLookup,
  lastSelectionMetric,
  creditsBalance,
  isFollowPending = false,
  isUnlockPending = false,
  actionFeedback,
  onRemoveParcel,
  onClearAll,
  onFlyToParcel,
  onToggleFollowAll,
  onToggleFollowSingle,
  onBulkUnlockSelected,
  onDismissLookup,
  onDismissFeedback,
}: SelectionPanelProps) {
  const [isCollapsed, setIsCollapsed] = React.useState(false);

  const totalAreaM2 = React.useMemo(
    () =>
      selectedParcels.reduce(
        (acc, p) => acc + (p.oppervlakte && p.oppervlakte > 0 ? p.oppervlakte : 0),
        0
      ),
    [selectedParcels]
  );

  const allSelectedFollowed =
    selectedParcels.length > 0 &&
    selectedParcels.every((p) => followedIds.has(p.kadastraleAanduiding));

  const creditsRequired = React.useMemo(() => {
    return selectedParcels.reduce((acc, p) => {
      const info = portfolioByCode[p.kadastraleAanduiding];
      const alreadyUnlocked =
        info?.unlockedKoopsomCents != null && !info.hasUnreadMutation;
      return acc + (alreadyUnlocked ? 0 : 1);
    }, 0);
  }, [selectedParcels, portfolioByCode]);

  if (isCollapsed) {
    return (
      <div className="pointer-events-auto">
        <button
          type="button"
          onClick={() => setIsCollapsed(false)}
          className="flex items-center gap-2 rounded-xl border border-slate-200/90 bg-white/95 px-3.5 py-2.5 text-sm font-medium text-slate-800 shadow-[0_8px_30px_rgba(15,23,42,0.12)] backdrop-blur-md transition-all hover:border-blue-300 hover:text-blue-700 cursor-pointer"
        >
          <Layers className="h-4 w-4 text-blue-600" />
          <span>Selectie</span>
          <Badge variant="blue" className="font-mono">
            {selectedParcels.length}
          </Badge>
        </button>
      </div>
    );
  }

  return (
    <aside
      aria-label="Geselecteerde percelen"
      className="pointer-events-auto flex max-h-[calc(100vh-11rem)] w-[364px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white/95 shadow-[0_14px_40px_rgba(15,23,42,0.12)] backdrop-blur-md"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
            <Layers className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold tracking-tight text-slate-900">
              Perceelselectie
            </h2>
            <p className="text-[11px] text-slate-500">
              {selectedParcels.length === 0
                ? "Klik of sleep over percelen op de kaart"
                : `${selectedParcels.length} ${
                    selectedParcels.length === 1 ? "perceel" : "percelen"
                  }${totalAreaM2 > 0 ? ` · ${formatAreaM2(totalAreaM2)}` : ""}`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          {selectedParcels.length > 0 && (
            <button
              type="button"
              onClick={onClearAll}
              title="Selectie wissen"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsCollapsed(true)}
            title="Paneel inklappen"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Actief gezocht BAG-adres */}
      {activeLookup && (
        <div className="border-b border-slate-100 bg-slate-50/80 px-4 py-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-start gap-2">
              <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-slate-800">
                  {activeLookup.weergavenaam}
                </p>
                {activeLookup.gekoppeld_perceel &&
                activeLookup.gekoppeld_perceel.length > 0 ? (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {activeLookup.gekoppeld_perceel.map((code) => (
                      <span
                        key={code}
                        className="rounded border border-blue-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-700"
                      >
                        {code}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {activeLookup.gemeentenaam ?? "BAG-locatie"}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissLookup}
              aria-label="Adreskaart sluiten"
              className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Zero-latency selectiemetrie */}
      {lastSelectionMetric && (
        <div className="flex items-center justify-between border-b border-blue-100/80 bg-blue-50/60 px-4 py-1.5 text-[11px] text-blue-800">
          <span className="flex items-center gap-1.5 font-medium">
            <Sparkles className="h-3 w-3 text-blue-600" />
            {lastSelectionMetric.mode === "box"
              ? `${lastSelectionMetric.count} percelen via blokselectie`
              : "Direct uit vector tile gelezen"}
          </span>
          <span className="font-mono text-[10px] font-semibold text-blue-700">
            {lastSelectionMetric.durationMs < 1
              ? "<1 ms"
              : `${Math.round(lastSelectionMetric.durationMs)} ms`}
          </span>
        </div>
      )}

      {/* Feedback banner (bulk unlock / follow resultaat of fout) */}
      {actionFeedback && (
        <div
          className={cn(
            "flex items-start justify-between gap-2 border-b px-3.5 py-2 text-[11px]",
            actionFeedback.type === "success"
              ? "border-emerald-200 bg-emerald-50/90 text-emerald-900"
              : "border-red-200 bg-red-50/90 text-red-800"
          )}
        >
          <div className="flex items-start gap-1.5 leading-snug">
            {actionFeedback.type === "error" ? (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
            ) : (
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
            )}
            <span>{actionFeedback.message}</span>
          </div>
          <button
            type="button"
            onClick={onDismissFeedback}
            className="rounded p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Lijst met geselecteerde percelen */}
      <div className="flex-1 overflow-y-auto px-3 py-2.5">
        {selectedParcels.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-3 py-7 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-400">
              <Crosshair className="h-5 w-5" />
            </div>
            <p className="text-sm font-medium text-slate-800">
              Geen percelen geselecteerd
            </p>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Klik op een kadastraal perceel op de kaart of gebruik{" "}
              <strong className="font-semibold text-slate-700">
                Shift + slepen
              </strong>{" "}
              om direct een hele straat of huizenblok te selecteren.
            </p>
            <Link
              href="/dashboard"
              className="mt-3 text-xs font-medium text-blue-600 hover:underline"
            >
              Bekijk gevolgde percelen in Mijn Omgeving →
            </Link>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {selectedParcels.map((parcel) => {
              const isFollowed = followedIds.has(parcel.kadastraleAanduiding);
              const portfolioEntry = portfolioByCode[parcel.kadastraleAanduiding];
              const unlockedCents = portfolioEntry?.unlockedKoopsomCents ?? null;
              const unlockedDate = portfolioEntry?.unlockedTransactiedatum ?? null;
              const hasMutation = portfolioEntry?.hasUnreadMutation ?? false;

              return (
                <li
                  key={parcel.kadastraleAanduiding}
                  className={cn(
                    "group flex items-start justify-between gap-2 rounded-xl border px-3 py-2.5 transition-all",
                    hasMutation
                      ? "border-amber-300 bg-amber-50/60"
                      : unlockedCents != null
                        ? "border-emerald-200 bg-emerald-50/45"
                        : isFollowed
                          ? "border-blue-200 bg-blue-50/45"
                          : "border-slate-200/80 bg-white hover:border-slate-300"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onFlyToParcel(parcel)}
                    className="min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs font-semibold tracking-tight text-slate-900">
                        {parcel.kadastraleAanduiding}
                      </span>
                      {isFollowed && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-medium text-white">
                          <Check className="h-2.5 w-2.5" />
                          Gevolgd
                        </span>
                      )}
                      {hasMutation && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          Mutatie
                        </span>
                      )}
                    </div>

                    {unlockedCents != null && (
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2 py-0.5 font-mono text-xs font-semibold text-white">
                          <LockOpen className="h-3 w-3" />
                          {formatEuroFromCents(unlockedCents)}
                        </span>
                        {unlockedDate && (
                          <span className="text-[11px] text-emerald-900/80">
                            {formatDutchDate(unlockedDate)}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                      <span>{parcel.kadastraleGemeente ?? "Kadastraal perceel"}</span>
                      {parcel.oppervlakte ? (
                        <>
                          <span className="text-slate-300">•</span>
                          <span className="font-mono text-slate-700">
                            {formatAreaM2(parcel.oppervlakte)}
                          </span>
                        </>
                      ) : null}
                    </div>

                    {(parcel.bagAdres || portfolioEntry?.bagAdres) && (
                      <p className="mt-0.5 truncate text-[11px] text-slate-500">
                        {parcel.bagAdres ?? portfolioEntry?.bagAdres}
                      </p>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-1 pt-0.5">
                    <button
                      type="button"
                      onClick={() => onToggleFollowSingle(parcel)}
                      title={isFollowed ? "Stoppen met volgen" : "Volg dit perceel"}
                      className={cn(
                        "flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer",
                        isFollowed
                          ? "bg-blue-100 text-blue-700 hover:bg-blue-200/70"
                          : "text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      )}
                    >
                      {isFollowed ? (
                        <BellRing className="h-3.5 w-3.5" />
                      ) : (
                        <Bell className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveParcel(parcel.kadastraleAanduiding)}
                      title="Verwijder uit selectie"
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Actiebalk: Optimistic UI Volgen + ACID Bulk Unlock */}
      {selectedParcels.length > 0 && (
        <div className="space-y-2 border-t border-slate-100 bg-slate-50/70 p-3">
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              id="btn-follow-selection"
              variant={allSelectedFollowed ? "secondary" : "primary"}
              size="sm"
              disabled={isFollowPending}
              onClick={onToggleFollowAll}
              className="w-full"
            >
              {isFollowPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : allSelectedFollowed ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Bell className="h-3.5 w-3.5" />
              )}
              {allSelectedFollowed
                ? `Gevolgd (${selectedParcels.length})`
                : "Volg selectie"}
            </Button>

            <Button
              type="button"
              id="btn-unlock-bulk"
              variant="emerald"
              size="sm"
              disabled={isUnlockPending || creditsRequired === 0}
              onClick={onBulkUnlockSelected}
              className="w-full"
            >
              {isUnlockPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : creditsRequired === 0 ? (
                <LockOpen className="h-3.5 w-3.5" />
              ) : (
                <Lock className="h-3.5 w-3.5" />
              )}
              {creditsRequired === 0
                ? "Al ontgrendeld"
                : `Koopsom (${creditsRequired} cr)`}
            </Button>
          </div>

          {creditsBalance !== undefined && creditsRequired > creditsBalance && (
            <div className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
              <span>
                Saldo ({creditsBalance} cr) te laag voor {creditsRequired} percelen.
              </span>
              <Link href="/prijzen" className="font-semibold underline">
                Opwaarderen
              </Link>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
