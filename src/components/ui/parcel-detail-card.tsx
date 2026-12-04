"use client";

import * as React from "react";
import {
  Calendar,
  FileText,
  Home,
  Landmark,
  Maximize,
  Ruler,
  Sparkles,
} from "lucide-react";
import {
  cn,
  computeEuroPerM2,
  formatAreaM2,
  formatDutchDate,
  formatEuro,
  formatEuroFromCents,
  formatEuroPerM2,
} from "@/lib/utils";
import { buildParcelSummaryText } from "@/lib/parcels/summary";
import { EnergyLabelBadge } from "./energy-label-badge";
import { StreetViewPreview } from "./street-view-preview";

export interface ParcelDetailCardProps {
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  centroidLngLat: [number, number];
  perceelOppervlakteM2?: number | null;
  woonOppervlakteM2?: number | null;
  bouwjaar?: number | null;
  gebruiksdoel?: string | null;
  woningtype?: string | null;
  energielabel?: string | null;
  energielabelGeldigTot?: string | null;
  omschrijving?: string | null;
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  /** Volledige chronologische WOZ-reeks (oplopend op peildatum) */
  wozHistory?: Array<{ peildatum: string; waardeEuro: number }>;
  /** Tijdstip waarop WOZ gecontroleerd is (null = nog in batch-wachtrij) */
  wozFetchedAt?: string | null;
  unlockedKoopsomCents?: number | null;
  unlockedTransactiedatum?: string | null;
  latestTransactiedatum?: string | null;
  hasUnreadMutation?: boolean;
  /** True wanneer het perceel gevolgd of gekocht is (toont WOZ-tegel ook tijdens ophalen) */
  isFollowedOrUnlocked?: boolean;
  /** Toon het Google Maps Street View vooraanzicht iframe (standaard true) */
  showStreetView?: boolean;
  /** Hoogte van het Street View iframe */
  streetViewHeightClass?: string;
  /** Optionele extra statusmelding (bijv. voor gebiedslijst-tiers) */
  statusNote?: React.ReactNode;
  className?: string;
}

function capitalizeNl(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Volledige, onafgekapte perceeldetailkaart met Google Maps Vooraanzicht iframe,
 * complete beschrijving en alle gestructureerde kadaster-, BAG-, WOZ- en RVO-kenmerken.
 */
export function ParcelDetailCard({
  kadastraleAanduiding,
  bagAdres,
  centroidLngLat,
  perceelOppervlakteM2,
  woonOppervlakteM2,
  bouwjaar,
  gebruiksdoel,
  woningtype,
  energielabel,
  energielabelGeldigTot,
  omschrijving,
  wozWaardeEuro,
  wozPeildatum,
  wozHistory,
  wozFetchedAt,
  unlockedKoopsomCents,
  unlockedTransactiedatum,
  latestTransactiedatum,
  hasUnreadMutation = false,
  isFollowedOrUnlocked = false,
  showStreetView = true,
  streetViewHeightClass = "h-[172px]",
  statusNote,
  className,
}: ParcelDetailCardProps) {
  const effectiveTxDate = unlockedTransactiedatum ?? latestTransactiedatum ?? null;
  const fullDescription = React.useMemo(() => {
    if (omschrijving && omschrijving.trim().length > 0) {
      return omschrijving.trim();
    }
    return buildParcelSummaryText({
      kadastraleAanduiding,
      bagAdres,
      woningtype,
      gebruiksdoel,
      bouwjaar,
      woonOppervlakteM2,
      perceelOppervlakteM2,
      energielabel,
      energielabelGeldigTot,
      wozWaardeEuro,
      wozPeildatum,
      latestTransactiedatum: effectiveTxDate,
    });
  }, [
    omschrijving,
    kadastraleAanduiding,
    bagAdres,
    woningtype,
    gebruiksdoel,
    bouwjaar,
    woonOppervlakteM2,
    perceelOppervlakteM2,
    energielabel,
    energielabelGeldigTot,
    wozWaardeEuro,
    wozPeildatum,
    effectiveTxDate,
  ]);

  const euroPerWoonM2 = computeEuroPerM2(unlockedKoopsomCents, woonOppervlakteM2);
  const euroPerPerceelM2 = computeEuroPerM2(
    unlockedKoopsomCents,
    perceelOppervlakteM2
  );
  const wozDiffPct = React.useMemo(() => {
    if (
      unlockedKoopsomCents == null ||
      wozWaardeEuro == null ||
      wozWaardeEuro <= 0
    ) {
      return null;
    }
    const koopsomEuro = unlockedKoopsomCents / 100;
    return Math.round(((koopsomEuro - wozWaardeEuro) / wozWaardeEuro) * 100);
  }, [unlockedKoopsomCents, wozWaardeEuro]);

  const objectTypeLabel =
    woningtype ?? (gebruiksdoel ? capitalizeNl(gebruiksdoel) : null);

  const showWozTile =
    (wozWaardeEuro != null && wozWaardeEuro > 0) || isFollowedOrUnlocked;
  const wozPeilYear = wozPeildatum ? wozPeildatum.slice(0, 4) : null;

  return (
    <div
      className={cn(
        "space-y-2.5 rounded-xl border border-violet-200/75 bg-white p-2.5 shadow-[0_2px_10px_rgba(124,58,237,0.06)]",
        className
      )}
    >
      {/* 1. Google Maps Street View Vooraanzicht iframe */}
      {showStreetView && (
        <StreetViewPreview
          centroidLngLat={centroidLngLat}
          address={bagAdres}
          kadastraleAanduiding={kadastraleAanduiding}
          heightClass={streetViewHeightClass}
        />
      )}

      {/* 2. Ontgrendelde koopsom-highlight (indien beschikbaar) */}
      {unlockedKoopsomCents != null && (
        <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-emerald-200/70 bg-emerald-50/70 px-2.5 py-2">
          <div>
            <div className="text-[10px] font-semibold tracking-wider text-emerald-700/80 uppercase">
              {hasUnreadMutation ? "Eerder ontgrendelde koopsom" : "Koopsom"}
            </div>
            <div className="flex flex-wrap items-baseline gap-1.5">
              <span className="font-mono text-[15px] font-bold text-emerald-800 tabular-nums">
                {formatEuroFromCents(unlockedKoopsomCents)}
              </span>
              {wozDiffPct != null && (
                <span className="rounded bg-emerald-100/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800 tabular-nums">
                  {wozDiffPct > 0 ? `+${wozDiffPct}%` : `${wozDiffPct}%`} t.o.v. WOZ
                </span>
              )}
            </div>
          </div>
          <div className="text-right font-mono text-[10.5px] text-emerald-800/90 tabular-nums">
            {euroPerWoonM2 != null && (
              <div>{formatEuroPerM2(euroPerWoonM2)} binnen</div>
            )}
            {euroPerPerceelM2 != null && (
              <div className="text-emerald-700/75">
                {formatEuroPerM2(euroPerPerceelM2)} perceel
              </div>
            )}
            {unlockedTransactiedatum && (
              <div className="font-sans text-[10px] text-emerald-700/80">
                Verkocht op {formatDutchDate(unlockedTransactiedatum)}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. Volledige, onafgekapte beschrijving */}
      {fullDescription && (
        <div className="rounded-lg bg-slate-50/90 px-2.5 py-2">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
            <FileText className="h-3 w-3 text-violet-500" strokeWidth={1.8} />
            Beschrijving
          </div>
          <p className="text-[11.5px] leading-relaxed text-slate-700">
            {fullDescription}
          </p>
        </div>
      )}

      {/* 4. Optionele statusnotitie (mutatie / gebiedsinfo) */}
      {statusNote && (
        <div className="rounded-lg border border-amber-200/70 bg-amber-50/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-900">
          {statusNote}
        </div>
      )}

      {/* 5. Gestructureerde kenmerken-grid */}
      <dl className="grid grid-cols-2 gap-1.5 text-[11px]">
        <div className="rounded-lg border border-slate-100 bg-slate-50/50 px-2 py-1.5">
          <dt className="text-[10px] text-slate-400">Kadastraal</dt>
          <dd className="mt-0.5 truncate font-mono text-[11px] font-medium text-slate-800">
            {kadastraleAanduiding}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-100 bg-slate-50/50 px-2 py-1.5">
          <dt className="flex items-center gap-1 text-[10px] text-slate-400">
            <Sparkles className="h-2.5 w-2.5" strokeWidth={1.75} />
            Energielabel
          </dt>
          <dd className="mt-0.5 flex flex-wrap items-center gap-1.5">
            {energielabel ? (
              <>
                <EnergyLabelBadge
                  label={energielabel}
                  validUntil={energielabelGeldigTot}
                />
                {energielabelGeldigTot && (
                  <span className="text-[10px] text-slate-400 tabular-nums">
                    t/m {formatDutchDate(energielabelGeldigTot)}
                  </span>
                )}
              </>
            ) : (
              <span className="text-slate-400">Niet geregistreerd</span>
            )}
          </dd>
        </div>

        {showWozTile && (
          <div className="rounded-lg border border-blue-100/90 bg-blue-50/40 px-2 py-1.5">
            <dt className="flex items-center gap-1 text-[10px] text-blue-700/75">
              <Landmark className="h-2.5 w-2.5" strokeWidth={1.75} />
              WOZ-waarde
            </dt>
            <dd className="mt-0.5 space-y-0.5">
              <div className="flex flex-wrap items-baseline gap-1.5">
                {wozWaardeEuro != null && wozWaardeEuro > 0 ? (
                  <>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      {formatEuro(wozWaardeEuro)}
                    </span>
                    {wozPeilYear && (
                      <span className="text-[10px] text-slate-400 tabular-nums">
                        peil {wozPeilYear}
                      </span>
                    )}
                  </>
                ) : wozFetchedAt ? (
                  <span className="font-normal text-slate-400">
                    Geen WOZ geregistreerd
                  </span>
                ) : (
                  <span className="font-normal text-slate-400">
                    Wordt opgehaald…
                  </span>
                )}
              </div>
              {wozFetchedAt && (
                <div className="text-[9.5px] text-slate-400 tabular-nums">
                  Opgehaald {formatDutchDate(wozFetchedAt)}
                </div>
              )}
            </dd>
          </div>
        )}

        {perceelOppervlakteM2 != null && perceelOppervlakteM2 > 0 && (
          <div className="rounded-lg border border-slate-100 bg-slate-50/50 px-2 py-1.5">
            <dt className="flex items-center gap-1 text-[10px] text-slate-400">
              <Maximize className="h-2.5 w-2.5" strokeWidth={1.75} />
              Perceeloppervlakte
            </dt>
            <dd className="mt-0.5 font-mono font-medium text-slate-800 tabular-nums">
              {formatAreaM2(perceelOppervlakteM2)}
            </dd>
          </div>
        )}

        {woonOppervlakteM2 != null && woonOppervlakteM2 > 0 && (
          <div className="rounded-lg border border-slate-100 bg-slate-50/50 px-2 py-1.5">
            <dt className="flex items-center gap-1 text-[10px] text-slate-400">
              <Ruler className="h-2.5 w-2.5" strokeWidth={1.75} />
              Binnenruimte (BAG)
            </dt>
            <dd className="mt-0.5 font-mono font-medium text-slate-800 tabular-nums">
              {formatAreaM2(woonOppervlakteM2)}
            </dd>
          </div>
        )}

        {(objectTypeLabel || bouwjaar != null) && (
          <div className="rounded-lg border border-slate-100 bg-slate-50/50 px-2 py-1.5">
            <dt className="flex items-center gap-1 text-[10px] text-slate-400">
              <Home className="h-2.5 w-2.5" strokeWidth={1.75} />
              Type &amp; bouwjaar
            </dt>
            <dd className="mt-0.5 truncate font-medium text-slate-800">
              {[objectTypeLabel, bouwjaar != null ? String(bouwjaar) : null]
                .filter(Boolean)
                .join(" · ")}
            </dd>
          </div>
        )}

        <div className="rounded-lg border border-slate-100 bg-slate-50/50 px-2 py-1.5">
          <dt className="flex items-center gap-1 text-[10px] text-slate-400">
            <Calendar className="h-2.5 w-2.5" strokeWidth={1.75} />
            Laatste transactie
          </dt>
          <dd className="mt-0.5 font-medium text-slate-800 tabular-nums">
            {effectiveTxDate ? (
              formatDutchDate(effectiveTxDate)
            ) : (
              <span className="font-normal text-slate-400">
                Beschikbaar bij ontgrendelen
              </span>
            )}
          </dd>
        </div>
      </dl>

      {/* 6. Compacte WOZ-waarde ontwikkeling over tijd (indien meerjarige reeks beschikbaar) */}
      {wozHistory && wozHistory.length >= 2 && isFollowedOrUnlocked && (() => {
        const sorted = [...wozHistory].sort((a, b) =>
          a.peildatum.localeCompare(b.peildatum)
        );
        const first = sorted[0];
        const last = sorted[sorted.length - 1];
        const maxVal = Math.max(...sorted.map((p) => p.waardeEuro));
        const minVal = Math.min(...sorted.map((p) => p.waardeEuro));
        const span = Math.max(1, maxVal - minVal);
        const totalPct =
          first.waardeEuro > 0
            ? Math.round(
                ((last.waardeEuro - first.waardeEuro) / first.waardeEuro) * 100
              )
            : null;

        return (
          <div className="rounded-lg border border-blue-100/80 bg-blue-50/35 px-2.5 py-2">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px]">
              <span className="font-semibold tracking-wider text-blue-800/80 uppercase">
                WOZ-ontwikkeling ({first.peildatum.slice(0, 4)}–
                {last.peildatum.slice(0, 4)})
              </span>
              {totalPct != null && (
                <span className="font-mono font-semibold text-blue-700 tabular-nums">
                  {totalPct >= 0 ? `+${totalPct}%` : `${totalPct}%`}
                </span>
              )}
            </div>
            <div className="flex h-8 items-end gap-1">
              {sorted.map((pt) => {
                const yr = pt.peildatum.slice(0, 4);
                const isActiveYear = wozPeilYear === yr;
                const heightPct = Math.max(
                  22,
                  Math.round(((pt.waardeEuro - minVal) / span) * 78 + 22)
                );
                return (
                  <div
                    key={pt.peildatum}
                    title={`Peiljaar ${yr}: ${formatEuro(pt.waardeEuro)}`}
                    className="flex h-full flex-1 flex-col items-center justify-end"
                  >
                    <div
                      className={cn(
                        "w-full rounded-t-xs transition-all duration-300",
                        isActiveYear
                          ? "bg-blue-600 shadow-[0_0_6px_rgba(37,99,235,0.45)]"
                          : "bg-blue-300/75"
                      )}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="mt-1 flex items-center justify-between font-mono text-[9.5px] text-slate-400 tabular-nums">
              <span>
                {first.peildatum.slice(0, 4)}: {formatEuro(first.waardeEuro)}
              </span>
              <span>
                {last.peildatum.slice(0, 4)}: {formatEuro(last.waardeEuro)}
              </span>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
