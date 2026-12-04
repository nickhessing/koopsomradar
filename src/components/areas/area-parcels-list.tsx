"use client";

import * as React from "react";
import { Layers, Loader2, Lock } from "lucide-react";
import type { PortfolioParcelItem } from "@/lib/data/types";
import type {
  AreaLevel,
  GeoJsonPolygonGeometry,
} from "@/lib/areas/types";
import {
  buildPrioritizedAreaParcels,
  type PrioritizedAreaParcel,
} from "@/lib/areas/parcel-sorting";
import { useAreaParcelsQuery } from "@/hooks/use-areas";
import { SearchInput, StatusDot } from "@/components/ui";
import {
  cn,
  computeEuroPerM2,
  formatAreaM2,
  formatDutchDate,
  formatEuroFromCents,
  formatEuroPerM2,
} from "@/lib/utils";
import type { PeriodFilterValue } from "@/lib/period-filter";

export interface AreaParcelsListProps {
  area: {
    areaCode: string;
    level: AreaLevel;
    name: string;
    geometry: GeoJsonPolygonGeometry | null;
    bbox: [number, number, number, number];
  };
  portfolioParcels: PortfolioParcelItem[];
  ephemeralUnlocks?: Record<
    string,
    {
      koopsomCents: number;
      transactiedatum: string | null;
      perceelOppervlakteM2?: number | null;
      woonOppervlakteM2?: number | null;
    }
  >;
  periodFilter?: PeriodFilterValue;
  unlockingCode?: string | null;
  isBulkUnlockPending?: boolean;
  onFocusParcel: (parcel: PrioritizedAreaParcel) => void;
  onUnlockSingle: (parcel: PrioritizedAreaParcel) => void;
  onSelectGroup?: (parcels: PrioritizedAreaParcel[]) => void;
}

export function AreaParcelsList({
  area,
  portfolioParcels,
  ephemeralUnlocks,
  periodFilter,
  unlockingCode = null,
  isBulkUnlockPending = false,
  onFocusParcel,
  onUnlockSingle,
  onSelectGroup,
}: AreaParcelsListProps) {
  const [state, setState] = React.useState<{
    areaCode: string;
    query: string;
    limit: number;
    activeParcelCode: string | null;
  }>({
    areaCode: area.areaCode,
    query: "",
    limit: 40,
    activeParcelCode: null,
  });

  const query = state.areaCode === area.areaCode ? state.query : "";
  const limit = state.areaCode === area.areaCode ? state.limit : 40;
  const activeParcelCode =
    state.areaCode === area.areaCode ? state.activeParcelCode : null;

  const setQuery = (nextQuery: string) =>
    setState({
      areaCode: area.areaCode,
      query: nextQuery,
      limit: 40,
      activeParcelCode,
    });

  const [debouncedQuery, setDebouncedQuery] = React.useState("");
  React.useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(t);
  }, [query]);

  const { data, isLoading, isFetching } = useAreaParcelsQuery(
    area.level,
    area.areaCode,
    debouncedQuery,
    limit
  );

  const prioritized = React.useMemo(
    () =>
      buildPrioritizedAreaParcels({
        area,
        portfolioParcels,
        discoveredParcels: data?.parcels ?? [],
        ephemeralUnlocks,
        searchFilter: query,
        periodFilter,
      }),
    [area, portfolioParcels, data?.parcels, ephemeralUnlocks, query, periodFilter]
  );

  const totalAreaAddresses = data?.totalFound ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Zoekfilter + Snelle groepsselectie */}
      <div className="space-y-2 border-b border-slate-100 px-4 py-2.5">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder={`Filter percelen in ${area.name}...`}
        />

        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <span className="tabular-nums">
            {prioritized.all.length} geladen
            {totalAreaAddresses > prioritized.all.length
              ? ` · ${totalAreaAddresses.toLocaleString("nl-NL")} adressen`
              : ""}
          </span>

          {onSelectGroup && prioritized.all.length > 0 && (
            <button
              type="button"
              id="btn-select-area-parcels"
              onClick={() => onSelectGroup(prioritized.all)}
              className="inline-flex items-center gap-1 font-medium text-slate-700 transition-colors hover:text-slate-950 cursor-pointer"
            >
              <Layers className="h-3 w-3" strokeWidth={1.75} />
              Selecteer groep ({prioritized.all.length})
            </button>
          )}
        </div>
      </div>

      {/* 4-traps geprioriteerde perceellijst */}
      <div className="flex-1 overflow-y-auto">
        {isLoading && prioritized.all.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Percelen in {area.name} laden...
          </div>
        ) : prioritized.groups.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-400">
            Geen percelen gevonden in dit gebied.
          </div>
        ) : (
          <div>
            {prioritized.groups.map((group) => (
              <div key={group.tier} className="border-b border-slate-100 last:border-b-0">
                <div
                  className={cn(
                    "sticky top-0 z-10 flex items-center justify-between px-4 py-1.5 text-[10px] font-semibold tracking-wider uppercase backdrop-blur-sm",
                    group.tier === "bought_mutation" || group.tier === "mutation"
                      ? "bg-amber-50/90 text-amber-800"
                      : group.tier === "bought"
                        ? "bg-emerald-50/85 text-emerald-800"
                        : "bg-slate-50/95 text-slate-400"
                  )}
                >
                  <span>{group.label}</span>
                  <span className="font-mono tabular-nums">
                    {group.items.length}
                  </span>
                </div>

                <ul className="divide-y divide-slate-100">
                  {group.items.map((parcel) => {
                    const isActive =
                      activeParcelCode === parcel.kadastraleAanduiding;
                    const isThisUnlocking =
                      isBulkUnlockPending &&
                      unlockingCode === parcel.kadastraleAanduiding;
                    const needsUnlock =
                      parcel.tier === "bought_mutation" ||
                      parcel.tier === "mutation" ||
                      parcel.tier === "area_parcel";

                    const dotTone =
                      parcel.tier === "bought_mutation" ||
                      parcel.tier === "mutation"
                        ? "mutation"
                        : parcel.tier === "bought"
                          ? "unlocked"
                          : parcel.isFollowed
                            ? "followed"
                            : "neutral";

                    return (
                      <li
                        key={parcel.kadastraleAanduiding}
                        className={cn(
                          "px-4 py-3 transition-colors",
                          isActive
                            ? "bg-slate-50"
                            : parcel.tier === "bought_mutation" ||
                                parcel.tier === "mutation"
                              ? "bg-amber-50/25 hover:bg-amber-50/50"
                              : "hover:bg-slate-50/70"
                        )}
                      >
                        <div className="flex items-start justify-between gap-2.5">
                          {/* Klik op perceelnaam: vlieg naar perceel & toon details */}
                          <button
                            type="button"
                            onClick={() => {
                              setState({
                                areaCode: area.areaCode,
                                query,
                                limit,
                                activeParcelCode: parcel.kadastraleAanduiding,
                              });
                              onFocusParcel(parcel);
                            }}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div className="flex items-center gap-2">
                              <StatusDot
                                tone={dotTone}
                                pulse={
                                  parcel.tier === "bought_mutation" ||
                                  parcel.tier === "mutation"
                                }
                              />
                              <span className="truncate text-[13px] font-medium text-slate-900">
                                {parcel.bagAdres}
                              </span>
                            </div>

                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4 text-[11px] text-slate-400">
                              <span className="font-mono text-slate-500">
                                {parcel.kadastraleAanduiding}
                              </span>
                              {parcel.perceelOppervlakteM2 ? (
                                <span className="font-mono tabular-nums">
                                  · Perceel{" "}
                                  {formatAreaM2(parcel.perceelOppervlakteM2)}
                                </span>
                              ) : null}
                              {parcel.woonOppervlakteM2 ? (
                                <span className="font-mono tabular-nums">
                                  · Binnen{" "}
                                  {formatAreaM2(parcel.woonOppervlakteM2)}
                                </span>
                              ) : null}
                              {parcel.tier === "bought_mutation" &&
                                parcel.unlockedKoopsomCents != null && (
                                  <span className="font-mono text-emerald-700 tabular-nums">
                                    · Eerder{" "}
                                    {formatEuroFromCents(
                                      parcel.unlockedKoopsomCents
                                    )}
                                  </span>
                                )}
                              {(parcel.tier === "bought_mutation" ||
                                parcel.tier === "mutation") &&
                              (parcel.latestTransactiedatum ||
                                parcel.actualiteitRechtensituatie) ? (
                                <span className="font-medium text-amber-700 tabular-nums">
                                  · Transactie{" "}
                                  {formatDutchDate(
                                    parcel.latestTransactiedatum ??
                                      parcel.actualiteitRechtensituatie
                                  )}
                                </span>
                              ) : parcel.tier === "area_parcel" &&
                                parcel.latestTransactiedatum ? (
                                <span className="font-medium text-slate-600 tabular-nums">
                                  · Transactie{" "}
                                  {formatDutchDate(parcel.latestTransactiedatum)}
                                </span>
                              ) : null}
                            </div>
                          </button>

                          {/* Rechts: Prijs (Tier 2) OF directe 1-credit koopknop (Tier 1, 3, 4) */}
                          <div className="shrink-0">
                            {parcel.tier === "bought" &&
                            parcel.unlockedKoopsomCents != null ? (
                              <div className="text-right">
                                <div className="font-mono text-[13px] font-semibold text-emerald-700 tabular-nums">
                                  {formatEuroFromCents(
                                    parcel.unlockedKoopsomCents
                                  )}
                                </div>
                                {(() => {
                                  const woonPerM2 = computeEuroPerM2(
                                    parcel.unlockedKoopsomCents,
                                    parcel.woonOppervlakteM2
                                  );
                                  const perceelPerM2 = computeEuroPerM2(
                                    parcel.unlockedKoopsomCents,
                                    parcel.perceelOppervlakteM2
                                  );
                                  if (woonPerM2 != null) {
                                    return (
                                      <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                                        {formatEuroPerM2(woonPerM2)} bin.
                                      </div>
                                    );
                                  }
                                  if (perceelPerM2 != null) {
                                    return (
                                      <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                                        {formatEuroPerM2(perceelPerM2)} perc.
                                      </div>
                                    );
                                  }
                                  return null;
                                })()}
                                {(parcel.unlockedTransactiedatum ||
                                  parcel.latestTransactiedatum) && (
                                  <div className="text-[10px] text-slate-400 tabular-nums">
                                    {formatDutchDate(
                                      parcel.unlockedTransactiedatum ??
                                        parcel.latestTransactiedatum
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : needsUnlock ? (
                              <button
                                type="button"
                                disabled={isBulkUnlockPending}
                                onClick={() => onUnlockSingle(parcel)}
                                className={cn(
                                  "inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer md:h-7",
                                  parcel.tier === "bought_mutation" ||
                                    parcel.tier === "mutation"
                                    ? "bg-amber-600 text-white hover:bg-amber-700"
                                    : "border border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800"
                                )}
                              >
                                {isThisUnlocking ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Lock className="h-3 w-3" strokeWidth={1.75} />
                                )}
                                1 cr
                              </button>
                            ) : null}
                          </div>
                        </div>

                        {/* Uitgeklapte perceeldetails na klikken op perceelnaam */}
                        {isActive && (
                          <div className="mt-2 ml-4 space-y-1.5 rounded-xl border border-slate-200/70 bg-white px-3 py-2 text-[11px] text-slate-600">
                            {(parcel.perceelOppervlakteM2 ||
                              parcel.woonOppervlakteM2) && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-slate-500 tabular-nums">
                                {parcel.perceelOppervlakteM2 ? (
                                  <span>
                                    Perceel:{" "}
                                    <strong className="text-slate-800">
                                      {formatAreaM2(parcel.perceelOppervlakteM2)}
                                    </strong>
                                    {parcel.unlockedKoopsomCents != null &&
                                      ` (${formatEuroPerM2(
                                        computeEuroPerM2(
                                          parcel.unlockedKoopsomCents,
                                          parcel.perceelOppervlakteM2
                                        )
                                      )})`}
                                  </span>
                                ) : null}
                                {parcel.woonOppervlakteM2 ? (
                                  <span>
                                    Binnen:{" "}
                                    <strong className="text-slate-800">
                                      {formatAreaM2(parcel.woonOppervlakteM2)}
                                    </strong>
                                    {parcel.unlockedKoopsomCents != null &&
                                      ` (${formatEuroPerM2(
                                        computeEuroPerM2(
                                          parcel.unlockedKoopsomCents,
                                          parcel.woonOppervlakteM2
                                        )
                                      )})`}
                                  </span>
                                ) : null}
                              </div>
                            )}
                            {parcel.tier === "bought_mutation" && (
                              <p className="leading-relaxed">
                                Eerder gekocht voor{" "}
                                <strong className="font-mono text-emerald-700">
                                  {parcel.unlockedKoopsomCents != null
                                    ? formatEuroFromCents(
                                        parcel.unlockedKoopsomCents
                                      )
                                    : "—"}
                                </strong>
                                {parcel.unlockedTransactiedatum
                                  ? ` (${formatDutchDate(parcel.unlockedTransactiedatum)})`
                                  : ""}
                                . Er is een nieuwe verkooptransactie geregistreerd op{" "}
                                <strong className="text-amber-800">
                                  {formatDutchDate(
                                    parcel.latestTransactiedatum ??
                                      parcel.actualiteitRechtensituatie
                                  )}
                                </strong>
                                .
                              </p>
                            )}
                            {parcel.tier === "bought" && (
                              <p className="leading-relaxed">
                                Laatst ontgrendelde koopsom:{" "}
                                <strong className="font-mono text-emerald-700">
                                  {parcel.unlockedKoopsomCents != null
                                    ? formatEuroFromCents(
                                        parcel.unlockedKoopsomCents
                                      )
                                    : "—"}
                                </strong>
                                {parcel.unlockedTransactiedatum
                                  ? ` op ${formatDutchDate(parcel.unlockedTransactiedatum)}`
                                  : ""}
                                . Geen nieuwe mutaties bekend.
                              </p>
                            )}
                            {parcel.tier === "mutation" && (
                              <p className="leading-relaxed">
                                Nieuwe verkooptransactie geregistreerd op{" "}
                                <strong className="text-amber-800">
                                  {formatDutchDate(
                                    parcel.latestTransactiedatum ??
                                      parcel.actualiteitRechtensituatie
                                  )}
                                </strong>
                                . Haal direct de actuele koopsom op voor 1 credit.
                              </p>
                            )}
                            {parcel.tier === "area_parcel" && (
                              <p className="leading-relaxed">
                                Kadastraal perceel{" "}
                                <span className="font-mono text-slate-800">
                                  {parcel.kadastraleAanduiding}
                                </span>{" "}
                                in {area.name}
                                {parcel.latestTransactiedatum ? (
                                  <>
                                    {" · "}laatste transactie op{" "}
                                    <strong className="text-slate-900">
                                      {formatDutchDate(
                                        parcel.latestTransactiedatum
                                      )}
                                    </strong>
                                  </>
                                ) : null}
                                . Koop direct de meest recente koopsom voor 1 credit.
                              </p>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}

            {data?.hasMore && limit < 100 && (
              <div className="p-3 text-center">
                <button
                  type="button"
                  disabled={isFetching}
                  onClick={() =>
                    setState({
                      areaCode: area.areaCode,
                      query,
                      limit: Math.min(100, limit + 30),
                      activeParcelCode,
                    })
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white px-3.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
                >
                  {isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Meer percelen laden
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
