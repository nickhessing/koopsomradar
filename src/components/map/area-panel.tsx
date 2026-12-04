"use client";

import * as React from "react";
import {
  Bell,
  Check,
  ChevronRight,
  Loader2,
  Search,
  X,
} from "lucide-react";
import {
  AREA_LEVEL_META,
  type AreaDetails,
  type AreaLevel,
} from "@/lib/areas/types";
import type { PortfolioParcelItem } from "@/lib/data/types";
import type { PrioritizedAreaParcel } from "@/lib/areas/parcel-sorting";
import { useAreaChildrenQuery } from "@/hooks/use-areas";
import { AreaParcelsList } from "@/components/areas/area-parcels-list";
import {
  Button,
  IconButton,
  ResponsiveSheet,
  SegmentedControl,
} from "@/components/ui";
import { cn, formatEuroFromCents } from "@/lib/utils";
import type { PeriodFilterValue } from "@/lib/period-filter";

type AreaPanelTab = "parcels" | "subareas";

interface AreaPanelProps {
  area: AreaDetails;
  isFollowed: boolean;
  isFollowPending?: boolean;
  isNavigating?: boolean;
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
  onToggleFollow: (area: AreaDetails) => void;
  onNavigateToArea: (level: AreaLevel, code: string) => void;
  onFocusParcel: (parcel: PrioritizedAreaParcel) => void;
  onUnlockParcel: (parcel: PrioritizedAreaParcel) => void;
  onSelectParcelsGroup: (parcels: PrioritizedAreaParcel[]) => void;
  onClose: () => void;
}

export function AreaPanel({
  area,
  isFollowed,
  isFollowPending = false,
  isNavigating = false,
  portfolioParcels,
  ephemeralUnlocks,
  periodFilter,
  unlockingCode = null,
  isBulkUnlockPending = false,
  onToggleFollow,
  onNavigateToArea,
  onFocusParcel,
  onUnlockParcel,
  onSelectParcelsGroup,
  onClose,
}: AreaPanelProps) {
  const hasSubAreas =
    area.level === "gemeente" ||
    area.level === "wijk" ||
    area.level === "postcode4" ||
    area.level === "straat";

  const [tabState, setTabState] = React.useState<{
    areaCode: string;
    tab: AreaPanelTab;
    childFilter: string;
  }>({
    areaCode: area.areaCode,
    tab: "parcels",
    childFilter: "",
  });

  const activeTab: AreaPanelTab =
    tabState.areaCode === area.areaCode && hasSubAreas
      ? tabState.tab
      : "parcels";
  const childFilter =
    tabState.areaCode === area.areaCode ? tabState.childFilter : "";

  const meta = AREA_LEVEL_META[area.level];
  const { data: childrenData, isLoading: isChildrenLoading } =
    useAreaChildrenQuery(
      hasSubAreas ? area.level : null,
      hasSubAreas ? area.areaCode : null
    );

  const children = React.useMemo(
    () => childrenData?.children ?? [],
    [childrenData?.children]
  );

  const filteredChildren = React.useMemo(() => {
    const q = childFilter.trim().toLowerCase();
    if (!q) return children;
    return children.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.subtitle ?? "").toLowerCase().includes(q)
    );
  }, [children, childFilter]);

  return (
    <ResponsiveSheet ariaLabel={`Gebied ${area.name}`}>
      {/* Header + Klikbare hiërarchie-breadcrumbs */}
      <div className="shrink-0 border-b border-slate-100 px-4 pt-2.5 pb-3 md:pt-3.5">
        {area.breadcrumbs.length > 1 && (
          <nav
            aria-label="Gebiedshiërarchie"
            className="mb-1.5 flex flex-wrap items-center gap-1 text-[11px] text-slate-400"
          >
            {area.breadcrumbs.map((crumb, idx) => {
              const isLast = idx === area.breadcrumbs.length - 1;
              return (
                <React.Fragment key={`${crumb.level}-${crumb.code}`}>
                  {idx > 0 && (
                    <ChevronRight className="h-3 w-3 shrink-0 text-slate-300" />
                  )}
                  {isLast ? (
                    <span className="truncate font-medium text-slate-600">
                      {crumb.name}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onNavigateToArea(crumb.level, crumb.code)}
                      className="truncate transition-colors hover:text-slate-900 cursor-pointer"
                    >
                      {crumb.name}
                    </button>
                  )}
                </React.Fragment>
              );
            })}
          </nav>
        )}

        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-[15px] font-semibold tracking-tight text-slate-950">
                {area.name}
              </h2>
              {isNavigating && (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-slate-400" />
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              {meta.label} ·{" "}
              <span className="font-mono text-[11px]">{area.areaCode}</span>
            </p>
          </div>

          <IconButton onClick={onClose} aria-label="Gebiedspaneel sluiten">
            <X className="h-4 w-4" strokeWidth={1.75} />
          </IconButton>
        </div>

        {/* Subtiele CBS kerncijfers */}
        {(area.stats.woningvoorraad != null ||
          area.stats.aantalInwoners != null ||
          area.stats.gemiddeldeWozEuro != null) && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 tabular-nums">
            {area.stats.woningvoorraad != null && (
              <span>
                <strong className="font-mono font-medium text-slate-800">
                  {area.stats.woningvoorraad.toLocaleString("nl-NL")}
                </strong>{" "}
                {area.level === "postcode6" || area.level === "straat"
                  ? "adressen"
                  : "woningen"}
              </span>
            )}
            {area.stats.aantalInwoners != null && (
              <span>
                <strong className="font-mono font-medium text-slate-800">
                  {area.stats.aantalInwoners.toLocaleString("nl-NL")}
                </strong>{" "}
                inwoners
              </span>
            )}
            {area.stats.gemiddeldeWozEuro != null && (
              <span>
                WOZ{" "}
                <strong className="font-mono font-medium text-slate-800">
                  {formatEuroFromCents(area.stats.gemiddeldeWozEuro * 100)}
                </strong>
              </span>
            )}
          </div>
        )}

        {/* Volg gebied knop */}
        <div className="mt-3">
          <Button
            type="button"
            id="btn-follow-area"
            variant={isFollowed ? "secondary" : "primary"}
            size="sm"
            disabled={isFollowPending}
            onClick={() => onToggleFollow(area)}
            className="w-full"
          >
            {isFollowPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : isFollowed ? (
              <Check className="h-3.5 w-3.5" strokeWidth={2} />
            ) : (
              <Bell className="h-3.5 w-3.5" strokeWidth={1.75} />
            )}
            {isFollowed
              ? "Gebied gevolgd"
              : `Volg ${meta.shortLabel.toLowerCase()}`}
          </Button>
        </div>

        {/* Tab-switcher tussen Percelen (4-traps geprioriteerd) & Onderliggende gebieden */}
        {hasSubAreas && meta.childLabel && (
          <SegmentedControl<AreaPanelTab>
            ariaLabel="Gebiedsweergave"
            value={activeTab}
            onChange={(nextTab) =>
              setTabState({
                areaCode: area.areaCode,
                tab: nextTab,
                childFilter,
              })
            }
            className="mt-2.5 w-full"
            options={[
              { id: "parcels", label: "Percelen" },
              {
                id: "subareas",
                label: meta.childLabel,
                count: !isChildrenLoading ? children.length : undefined,
              },
            ]}
          />
        )}
      </div>

      {/* Inhoud: 4-traps Percelenlijst OF Subgebieden drill-down */}
      {activeTab === "parcels" ? (
        <AreaParcelsList
          area={area}
          portfolioParcels={portfolioParcels}
          ephemeralUnlocks={ephemeralUnlocks}
          periodFilter={periodFilter}
          unlockingCode={unlockingCode}
          isBulkUnlockPending={isBulkUnlockPending}
          onFocusParcel={onFocusParcel}
          onUnlockSingle={onUnlockParcel}
          onSelectGroup={onSelectParcelsGroup}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {children.length > 6 && (
            <div className="border-b border-slate-100 px-4 py-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={childFilter}
                  onChange={(e) =>
                    setTabState({
                      areaCode: area.areaCode,
                      tab: "subareas",
                      childFilter: e.target.value,
                    })
                  }
                  placeholder={`Filter ${meta.childLabel?.toLowerCase()}...`}
                  className="h-8 w-full rounded-lg border border-slate-200/80 bg-slate-50/70 pr-2.5 pl-8 text-[16px] text-slate-800 placeholder:text-slate-400 focus:border-slate-300 focus:bg-white focus:outline-none md:text-xs"
                />
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto">
            {isChildrenLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {meta.childLabel} laden...
              </div>
            ) : filteredChildren.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-400">
                Geen {meta.childLabel?.toLowerCase()} gevonden.
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {filteredChildren.map((child) => (
                  <li key={`${child.level}-${child.areaCode}`}>
                    <button
                      type="button"
                      onClick={() => {
                        if (child.level !== "adres") {
                          onNavigateToArea(child.level, child.areaCode);
                        }
                      }}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors hover:bg-slate-50 cursor-pointer"
                      )}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-slate-800">
                          {child.name}
                        </div>
                        {child.subtitle && (
                          <div className="truncate font-mono text-[11px] text-slate-400">
                            {child.subtitle}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5 text-slate-400">
                        {child.woningvoorraad != null && (
                          <span className="font-mono text-[11px] tabular-nums">
                            {child.woningvoorraad.toLocaleString("nl-NL")}
                          </span>
                        )}
                        <ChevronRight className="h-3.5 w-3.5 text-slate-300" />
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </ResponsiveSheet>
  );
}
