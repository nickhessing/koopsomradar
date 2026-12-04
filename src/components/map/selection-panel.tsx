"use client";

import * as React from "react";
import Link from "next/link";
import {
  Bell,
  BellRing,
  Check,
  Loader2,
  Lock,
  LockOpen,
  MapPin,
  X,
} from "lucide-react";
import type { PdokLookupDoc, SelectedParcel } from "@/lib/pdok/types";
import type { PortfolioParcelItem } from "@/lib/data/types";
import {
  computeEuroPerM2,
  formatAreaM2,
  formatDutchDate,
  formatEuroFromCents,
  formatEuroPerM2,
} from "@/lib/utils";
import {
  Button,
  EnergyLabelBadge,
  FeedbackBanner,
  IconButton,
  ResponsiveSheet,
  StatusDot,
} from "@/components/ui";

interface SelectionPanelProps {
  selectedParcels: SelectedParcel[];
  followedIds: Set<string>;
  portfolioByCode: Record<string, PortfolioParcelItem>;
  activeLookup: PdokLookupDoc | null;
  creditsBalance?: number;
  isFollowPending?: boolean;
  isUnlockPending?: boolean;
  actionFeedback?: {
    type: "success" | "error";
    message: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null;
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
  const { totalPerceelM2, totalWoonM2 } = React.useMemo(
    () =>
      selectedParcels.reduce(
        (acc, p) => {
          const entry = portfolioByCode[p.kadastraleAanduiding];
          const perceelM2 = p.oppervlakte ?? entry?.perceelOppervlakteM2 ?? 0;
          const woonM2 = p.woonOppervlakteM2 ?? entry?.woonOppervlakteM2 ?? 0;
          return {
            totalPerceelM2: acc.totalPerceelM2 + (perceelM2 > 0 ? perceelM2 : 0),
            totalWoonM2: acc.totalWoonM2 + (woonM2 > 0 ? woonM2 : 0),
          };
        },
        { totalPerceelM2: 0, totalWoonM2: 0 }
      ),
    [selectedParcels, portfolioByCode]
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

  // Progressive disclosure: paneel blijft verborgen zolang er niets geselecteerd is
  if (selectedParcels.length === 0 && !activeLookup) {
    return null;
  }

  return (
    <ResponsiveSheet ariaLabel="Geselecteerde percelen">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 md:py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {selectedParcels.length > 0 && (
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 shrink-0 rounded-full bg-violet-600 ring-2 ring-violet-200"
              />
            )}
            <h2 className="text-[13px] font-semibold tracking-tight text-slate-900">
              {selectedParcels.length > 0
                ? `${selectedParcels.length} ${
                    selectedParcels.length === 1 ? "perceel" : "percelen"
                  } aangeklikt`
                : "Gevonden locatie"}
            </h2>
          </div>
          {(totalPerceelM2 > 0 || totalWoonM2 > 0) && (
            <p className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
              {totalPerceelM2 > 0 ? `Perceel ${formatAreaM2(totalPerceelM2)}` : ""}
              {totalPerceelM2 > 0 && totalWoonM2 > 0 ? " · " : ""}
              {totalWoonM2 > 0 ? `Binnen ${formatAreaM2(totalWoonM2)}` : ""}
            </p>
          )}
        </div>

        <IconButton
          onClick={() => {
            onClearAll();
            onDismissLookup();
          }}
          aria-label="Selectie sluiten"
          title="Sluiten"
        >
          <X className="h-4 w-4" strokeWidth={1.75} />
        </IconButton>
      </div>

      {/* Actief gezocht BAG-adres */}
      {activeLookup && (
        <div className="flex items-start justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5">
          <div className="flex min-w-0 items-start gap-2">
            <MapPin
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400"
              strokeWidth={1.75}
            />
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-slate-800">
                {activeLookup.weergavenaam}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-400">
                {activeLookup.gemeentenaam && (
                  <span>{activeLookup.gemeentenaam}</span>
                )}
                {activeLookup.perceelOppervlakteM2 ? (
                  <span className="font-mono tabular-nums">
                    · Perceel {formatAreaM2(activeLookup.perceelOppervlakteM2)}
                  </span>
                ) : null}
                {activeLookup.woonOppervlakteM2 ? (
                  <span className="font-mono tabular-nums">
                    · Binnen {formatAreaM2(activeLookup.woonOppervlakteM2)}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
          {selectedParcels.length > 0 && (
            <IconButton onClick={onDismissLookup} aria-label="Adres verbergen">
              <X className="h-3.5 w-3.5" strokeWidth={1.75} />
            </IconButton>
          )}
        </div>
      )}

      {/* Feedback banner */}
      {actionFeedback && (
        <FeedbackBanner
          type={actionFeedback.type}
          message={actionFeedback.message}
          actionLabel={actionFeedback.actionLabel}
          onAction={actionFeedback.onAction}
          variant="inline"
          onDismiss={onDismissFeedback}
        />
      )}

      {/* Lijst met geselecteerde percelen */}
      {selectedParcels.length > 0 && (
        <div className="flex-1 overflow-y-auto">
          <ul className="divide-y divide-slate-100">
            {selectedParcels.map((parcel) => {
              const isFollowed = followedIds.has(parcel.kadastraleAanduiding);
              const portfolioEntry = portfolioByCode[parcel.kadastraleAanduiding];
              const unlockedCents = portfolioEntry?.unlockedKoopsomCents ?? null;
              const unlockedDate = portfolioEntry?.unlockedTransactiedatum ?? null;
              const latestTxDate =
                portfolioEntry?.latestTransactiedatum ??
                parcel.latestTransactiedatum ??
                unlockedDate ??
                null;
              const hasMutation = portfolioEntry?.hasUnreadMutation ?? false;
              const bagAddress = parcel.bagAdres ?? portfolioEntry?.bagAdres;
              const perceelM2 =
                parcel.oppervlakte ?? portfolioEntry?.perceelOppervlakteM2 ?? null;
              const woonM2 =
                parcel.woonOppervlakteM2 ?? portfolioEntry?.woonOppervlakteM2 ?? null;
              const energielabel =
                portfolioEntry?.energielabel ?? parcel.energielabel ?? null;
              const energielabelGeldigTot =
                portfolioEntry?.energielabelGeldigTot ??
                parcel.energielabelGeldigTot ??
                null;
              const bouwjaar =
                portfolioEntry?.bouwjaar ?? parcel.bouwjaar ?? null;
              const woningtype =
                portfolioEntry?.woningtype ?? parcel.woningtype ?? null;
              const omschrijving =
                portfolioEntry?.omschrijving ?? parcel.omschrijving ?? null;
              const euroPerWoonM2 = computeEuroPerM2(unlockedCents, woonM2);
              const euroPerPerceelM2 = computeEuroPerM2(unlockedCents, perceelM2);

              const dotTone = hasMutation
                ? "mutation"
                : unlockedCents != null
                  ? "unlocked"
                  : isFollowed
                    ? "followed"
                    : "selected";

              return (
                <li
                  key={parcel.kadastraleAanduiding}
                  className="group flex items-start justify-between gap-2 px-4 py-3 transition-colors hover:bg-slate-50/80"
                >
                  <button
                    type="button"
                    onClick={() => onFlyToParcel(parcel)}
                    className="min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-2">
                      <StatusDot tone={dotTone} />
                      <span className="truncate text-[13px] font-medium text-slate-900">
                        {bagAddress ?? parcel.kadastraleAanduiding}
                      </span>
                      <EnergyLabelBadge
                        label={energielabel}
                        validUntil={energielabelGeldigTot}
                      />
                    </div>

                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4 text-[11px] text-slate-400">
                      <span className="font-mono text-slate-500">
                        {parcel.kadastraleAanduiding}
                      </span>
                      {woningtype ? <span>· {woningtype}</span> : null}
                      {bouwjaar ? (
                        <span className="font-mono tabular-nums">
                          · {bouwjaar}
                        </span>
                      ) : null}
                      {perceelM2 ? (
                        <span className="font-mono tabular-nums">
                          · Perceel {formatAreaM2(perceelM2)}
                        </span>
                      ) : null}
                      {woonM2 ? (
                        <span className="font-mono tabular-nums">
                          · Binnen {formatAreaM2(woonM2)}
                        </span>
                      ) : null}
                      {hasMutation ? (
                        <span className="font-medium text-amber-600">
                          · Nieuwe transactie
                          {latestTxDate ? ` ${formatDutchDate(latestTxDate)}` : ""}
                        </span>
                      ) : latestTxDate && unlockedCents == null ? (
                        <span className="font-medium text-slate-600 tabular-nums">
                          · Transactie {formatDutchDate(latestTxDate)}
                        </span>
                      ) : null}
                    </div>

                    {unlockedCents != null && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4">
                        <span className="font-mono text-[13px] font-semibold text-emerald-700 tabular-nums">
                          {formatEuroFromCents(unlockedCents)}
                        </span>
                        {euroPerWoonM2 != null && (
                          <span className="font-mono text-[10.5px] text-slate-500 tabular-nums">
                            {formatEuroPerM2(euroPerWoonM2)} bin.
                          </span>
                        )}
                        {euroPerPerceelM2 != null && (
                          <span className="font-mono text-[10.5px] text-slate-400 tabular-nums">
                            · {formatEuroPerM2(euroPerPerceelM2)} perc.
                          </span>
                        )}
                        {unlockedDate && (
                          <span className="text-[11px] text-slate-400">
                            · {formatDutchDate(unlockedDate)}
                          </span>
                        )}
                      </div>
                    )}

                    {omschrijving && (
                      <p className="mt-1.5 pl-4 text-[11px] leading-relaxed text-slate-500 line-clamp-3">
                        {omschrijving}
                      </p>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                    <IconButton
                      tone={isFollowed ? "active" : "neutral"}
                      onClick={() => onToggleFollowSingle(parcel)}
                      title={
                        isFollowed ? "Stoppen met volgen" : "Volg dit perceel"
                      }
                    >
                      {isFollowed ? (
                        <BellRing className="h-3.5 w-3.5" strokeWidth={1.75} />
                      ) : (
                        <Bell className="h-3.5 w-3.5" strokeWidth={1.75} />
                      )}
                    </IconButton>
                    <IconButton
                      onClick={() => onRemoveParcel(parcel.kadastraleAanduiding)}
                      title="Verwijder uit selectie"
                      className="md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Actiebalk */}
      {selectedParcels.length > 0 && (
        <div className="space-y-2 border-t border-slate-100 bg-slate-50/50 p-3">
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              id="btn-follow-selection"
              variant={allSelectedFollowed ? "secondary" : "outline"}
              size="sm"
              disabled={isFollowPending}
              onClick={onToggleFollowAll}
              className="w-full"
            >
              {isFollowPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : allSelectedFollowed ? (
                <Check className="h-3.5 w-3.5" strokeWidth={2} />
              ) : (
                <Bell className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
              {allSelectedFollowed ? "Gevolgd" : "Volgen"}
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
                <LockOpen className="h-3.5 w-3.5" strokeWidth={1.75} />
              ) : (
                <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
              {creditsRequired === 0
                ? "Ontgrendeld"
                : `Koopsom (${creditsRequired} cr)`}
            </Button>
          </div>

          {creditsBalance !== undefined && creditsRequired > creditsBalance && (
            <div className="flex items-center justify-between rounded-xl bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
              <span>Saldo ({creditsBalance} cr) te laag.</span>
              <Link href="/prijzen" className="font-semibold underline">
                Opwaarderen
              </Link>
            </div>
          )}
        </div>
      )}
    </ResponsiveSheet>
  );
}
