"use client";

import * as React from "react";
import {
  Bell,
  Check,
  ChevronRight,
  Layers,
  Loader2,
  Search,
  X,
} from "lucide-react";
import {
  AREA_LEVEL_META,
  type AreaChildItem,
  type AreaDetails,
  type AreaLevel,
} from "@/lib/areas/types";
import { useAreaChildrenQuery } from "@/hooks/use-areas";
import { Button } from "@/components/ui/button";
import { cn, formatEuroFromCents } from "@/lib/utils";

interface AreaPanelProps {
  area: AreaDetails;
  isFollowed: boolean;
  isFollowPending?: boolean;
  isNavigating?: boolean;
  onToggleFollow: (area: AreaDetails) => void;
  onNavigateToArea: (level: AreaLevel, code: string) => void;
  onSelectAddressChild?: (child: AreaChildItem) => void;
  onSelectAllLinkedParcels?: (area: AreaDetails) => void;
  onClose: () => void;
}

export function AreaPanel({
  area,
  isFollowed,
  isFollowPending = false,
  isNavigating = false,
  onToggleFollow,
  onNavigateToArea,
  onSelectAddressChild,
  onSelectAllLinkedParcels,
  onClose,
}: AreaPanelProps) {
  const [filterState, setFilterState] = React.useState<{
    areaCode: string;
    query: string;
  }>({ areaCode: area.areaCode, query: "" });

  const childFilter =
    filterState.areaCode === area.areaCode ? filterState.query : "";
  const setChildFilter = (query: string) =>
    setFilterState({ areaCode: area.areaCode, query });

  const meta = AREA_LEVEL_META[area.level];
  const { data: childrenData, isLoading: isChildrenLoading } =
    useAreaChildrenQuery(area.level, area.areaCode);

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

  const linkedCount = area.linkedParcels?.length ?? 0;

  return (
    <aside
      aria-label={`Gebied ${area.name}`}
      className="pointer-events-auto flex max-h-[calc(100vh-15.5rem)] w-[348px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white/96 shadow-[0_12px_40px_rgba(15,23,42,0.12)] backdrop-blur-md"
    >
      {/* Header + Klikbare hiërarchie-breadcrumbs */}
      <div className="border-b border-slate-100 px-4 pt-3.5 pb-3">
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

          <button
            type="button"
            onClick={onClose}
            aria-label="Gebiedspaneel sluiten"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {/* Subtiele CBS kerncijfers */}
        {(area.stats.woningvoorraad != null ||
          area.stats.aantalInwoners != null ||
          area.stats.gemiddeldeWozEuro != null) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 tabular-nums">
            {area.stats.woningvoorraad != null && (
              <span>
                <strong className="font-mono font-medium text-slate-800">
                  {area.stats.woningvoorraad.toLocaleString("nl-NL")}
                </strong>{" "}
                {area.level === "postcode6" ? "adressen" : "woningen"}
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

        {/* Primaire acties: Volg gebied + (voor PC6) selecteer alle percelen */}
        <div className="mt-3 flex items-center gap-2">
          <Button
            type="button"
            id="btn-follow-area"
            variant={isFollowed ? "secondary" : "primary"}
            size="sm"
            disabled={isFollowPending}
            onClick={() => onToggleFollow(area)}
            className="h-9 flex-1 rounded-xl"
          >
            {isFollowPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : isFollowed ? (
              <Check className="h-3.5 w-3.5" strokeWidth={2} />
            ) : (
              <Bell className="h-3.5 w-3.5" strokeWidth={1.75} />
            )}
            {isFollowed ? "Gebied gevolgd" : `Volg ${meta.shortLabel.toLowerCase()}`}
          </Button>

          {area.level === "postcode6" &&
            linkedCount > 0 &&
            onSelectAllLinkedParcels && (
              <Button
                type="button"
                id="btn-select-pc6-parcels"
                variant="outline"
                size="sm"
                onClick={() => onSelectAllLinkedParcels(area)}
                className="h-9 rounded-xl"
              >
                <Layers className="h-3.5 w-3.5" strokeWidth={1.75} />
                {linkedCount} percelen
              </Button>
            )}
        </div>
      </div>

      {/* Interactieve drill-down naar onderliggende niveaus */}
      {meta.childLabel && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
            <span className="text-[11px] font-medium text-slate-500">
              {meta.childLabel}
              {!isChildrenLoading && children.length > 0 && (
                <span className="ml-1.5 font-mono text-slate-400 tabular-nums">
                  {children.length}
                </span>
              )}
            </span>

            {children.length > 6 && (
              <div className="relative w-36">
                <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={childFilter}
                  onChange={(e) => setChildFilter(e.target.value)}
                  placeholder="Filter..."
                  className="h-6 w-full rounded-md border border-slate-200/80 bg-slate-50/70 pr-2 pl-6 text-[11px] text-slate-800 placeholder:text-slate-400 focus:border-slate-300 focus:bg-white focus:outline-none"
                />
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto">
            {isChildrenLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {meta.childLabel} laden...
              </div>
            ) : filteredChildren.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-400">
                Geen {meta.childLabel.toLowerCase()} gevonden.
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {filteredChildren.map((child) => (
                  <li key={`${child.level}-${child.areaCode}`}>
                    <button
                      type="button"
                      onClick={() => {
                        if (child.level === "adres") {
                          onSelectAddressChild?.(child);
                        } else {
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
    </aside>
  );
}
