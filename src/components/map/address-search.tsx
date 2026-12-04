"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Building2,
  Clock,
  Grid2x2,
  Hash,
  Layers,
  Loader2,
  Map as MapIcon,
  MapPin,
  Navigation,
  Search,
  X,
} from "lucide-react";
import {
  fetchPdokLookup,
  parseWktPoint,
} from "@/lib/pdok/locatieserver";
import type { PdokLookupDoc } from "@/lib/pdok/types";
import {
  AREA_QUERY_KEYS,
  fetchAreaLookup,
  fetchAreaSearch,
} from "@/hooks/use-areas";
import type {
  AreaDetails,
  AreaLevel,
  SearchLevelFilter,
  UnifiedSearchResult,
} from "@/lib/areas/types";
import { useRecentSearches } from "@/lib/map-preferences";
import { cn } from "@/lib/utils";

interface AddressSearchProps {
  onSelectLocation: (payload: {
    lngLat: [number, number];
    lookup: PdokLookupDoc;
  }) => void;
  onSelectArea: (area: AreaDetails) => void;
}

const FILTER_TABS: Array<{ id: SearchLevelFilter; label: string }> = [
  { id: "all", label: "Alles" },
  { id: "gemeente", label: "Stad" },
  { id: "wijk", label: "Wijk" },
  { id: "buurt", label: "Buurt" },
  { id: "postcode4", label: "PC4" },
  { id: "postcode6", label: "PC6" },
  { id: "straat", label: "Straat" },
  { id: "adres", label: "Adres" },
];

const GROUP_LABELS: Record<UnifiedSearchResult["level"], string> = {
  gemeente: "Steden & gemeenten",
  wijk: "Wijken",
  buurt: "Buurten",
  postcode4: "Postcode 4",
  postcode6: "Postcode 6",
  straat: "Straten",
  weg: "Straten",
  adres: "Adressen",
  perceel: "Percelen",
};

const LEVEL_ORDER: Record<UnifiedSearchResult["level"], number> = {
  gemeente: 1,
  wijk: 2,
  buurt: 3,
  postcode4: 4,
  postcode6: 5,
  straat: 6,
  weg: 6,
  adres: 7,
  perceel: 8,
};

const QUICK_EXAMPLES: UnifiedSearchResult[] = [
  {
    id: "area:gemeente:GM0363",
    kind: "area",
    level: "gemeente",
    code: "GM0363",
    title: "Amsterdam",
    subtitle: "Stad / Gemeente · bekijk wijken",
  },
  {
    id: "area:wijk:WK0363AB",
    kind: "area",
    level: "wijk",
    code: "WK0363AB",
    title: "Jordaan",
    subtitle: "Wijk · Amsterdam",
  },
  {
    id: "area:postcode4:PC4-1012",
    kind: "area",
    level: "postcode4",
    code: "1012",
    title: "Postcode 1012",
    subtitle: "Postcode 4 · Amsterdam Centrum",
  },
  {
    id: "area:postcode6:PC6-1012JS",
    kind: "area",
    level: "postcode6",
    code: "1012JS",
    title: "1012JS",
    subtitle: "Postcode 6 · Dam, Amsterdam · bundel mogelijk",
  },
];

function LevelIcon({
  level,
  active,
}: {
  level: UnifiedSearchResult["level"];
  active: boolean;
}) {
  const base = cn(
    "h-3.5 w-3.5 shrink-0",
    active ? "text-slate-900" : "text-slate-400"
  );
  switch (level) {
    case "gemeente":
      return <Building2 className={base} strokeWidth={1.75} />;
    case "wijk":
      return <MapIcon className={base} strokeWidth={1.75} />;
    case "buurt":
      return <Layers className={base} strokeWidth={1.75} />;
    case "postcode4":
      return <Grid2x2 className={base} strokeWidth={1.75} />;
    case "postcode6":
      return <Hash className={base} strokeWidth={1.75} />;
    case "straat":
    case "weg":
      return <Navigation className={base} strokeWidth={1.75} />;
    case "perceel":
      return (
        <Building2
          className="h-3.5 w-3.5 shrink-0 text-emerald-600"
          strokeWidth={1.75}
        />
      );
    default:
      return <MapPin className={base} strokeWidth={1.75} />;
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export function AddressSearch({
  onSelectLocation,
  onSelectArea,
}: AddressSearchProps) {
  const [inputValue, setInputValue] = React.useState("");
  const [debouncedQuery, setDebouncedQuery] = React.useState("");
  const [levelFilter, setLevelFilter] =
    React.useState<SearchLevelFilter>("all");
  const [isOpen, setIsOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const [isLookingUp, setIsLookingUp] = React.useState(false);
  const [lookupError, setLookupError] = React.useState<string | null>(null);

  const {
    recentSearches,
    addRecentSearch,
    removeRecentSearch,
    clearRecentSearches,
  } = useRecentSearches();

  const containerRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const lookupAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(inputValue.trim());
    }, 150);
    return () => window.clearTimeout(timer);
  }, [inputValue]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isCmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      const isSlash =
        e.key === "/" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isEditableElement(e.target);

      if (isCmdK || isSlash) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setIsOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  React.useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const {
    data: rawResults = [],
    isFetching,
    error: searchError,
  } = useQuery({
    queryKey: AREA_QUERY_KEYS.search(debouncedQuery, levelFilter),
    queryFn: ({ signal }) =>
      fetchAreaSearch(debouncedQuery, levelFilter, signal),
    enabled: debouncedQuery.length >= 2,
    staleTime: 5 * 60 * 1000,
    gcTime: 15 * 60 * 1000,
    placeholderData: (prev) => prev,
  });

  const filteredRecent = React.useMemo(() => {
    if (levelFilter === "all") return recentSearches;
    if (levelFilter === "adres") {
      return recentSearches.filter(
        (r) => r.level === "adres" || r.level === "weg" || r.level === "perceel"
      );
    }
    return recentSearches.filter((r) => r.level === levelFilter);
  }, [recentSearches, levelFilter]);

  const filteredExamples = React.useMemo(() => {
    const recentIds = new Set(filteredRecent.map((r) => r.id));
    const base =
      levelFilter === "all"
        ? QUICK_EXAMPLES
        : QUICK_EXAMPLES.filter((e) => e.level === levelFilter);
    return base.filter((e) => !recentIds.has(e.id));
  }, [filteredRecent, levelFilter]);

  // Sorteer en groepeer resultaten op officiële hiërarchievolgorde
  const orderedResults = React.useMemo(() => {
    if (debouncedQuery.length < 2) {
      return [...filteredRecent, ...filteredExamples];
    }
    return [...rawResults].sort(
      (a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]
    );
  }, [rawResults, debouncedQuery, filteredRecent, filteredExamples]);

  const groupedResults = React.useMemo(() => {
    const groups: Array<{
      level: UnifiedSearchResult["level"];
      label: string;
      items: Array<{ item: UnifiedSearchResult; flatIndex: number }>;
    }> = [];

    const byLevel = new Map<
      UnifiedSearchResult["level"],
      Array<{ item: UnifiedSearchResult; flatIndex: number }>
    >();

    orderedResults.forEach((item, flatIndex) => {
      const list = byLevel.get(item.level) ?? [];
      list.push({ item, flatIndex });
      byLevel.set(item.level, list);
    });

    for (const [level, items] of byLevel.entries()) {
      groups.push({
        level,
        label: GROUP_LABELS[level],
        items,
      });
    }

    return groups;
  }, [orderedResults]);

  const clampedActiveIndex =
    orderedResults.length === 0
      ? -1
      : activeIndex >= 0 && activeIndex < orderedResults.length
        ? activeIndex
        : 0;

  const handleSelectItem = React.useCallback(
    async (item: UnifiedSearchResult) => {
      lookupAbortRef.current?.abort();
      const controller = new AbortController();
      lookupAbortRef.current = controller;

      setInputValue(item.title);
      setIsOpen(false);
      setLookupError(null);
      setIsLookingUp(true);

      try {
        if (item.kind === "area") {
          const area = await fetchAreaLookup(
            item.level as AreaLevel,
            item.code,
            controller.signal
          );
          if (!area) {
            setLookupError("Gebiedsgrenzen konden niet worden geladen.");
            return;
          }
          addRecentSearch(item);
          onSelectArea(area);
        } else if (item.pdokId) {
          const lookup = await fetchPdokLookup(item.pdokId, controller.signal);
          if (!lookup) {
            setLookupError("Geen kadastrale locatie gevonden voor dit adres.");
            return;
          }
          const lngLat = parseWktPoint(lookup.centroide_ll);
          if (!lngLat) {
            setLookupError("Coördinaten ontbreken in PDOK-resultaat.");
            return;
          }
          addRecentSearch(item);
          onSelectLocation({ lngLat, lookup });
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setLookupError("Locatie ophalen mislukt. Probeer opnieuw.");
        }
      } finally {
        if (lookupAbortRef.current === controller) {
          setIsLookingUp(false);
        }
      }
    },
    [addRecentSearch, onSelectArea, onSelectLocation]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      setIsOpen(true);
      return;
    }

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActiveIndex(
          orderedResults.length === 0
            ? -1
            : (clampedActiveIndex + 1) % orderedResults.length
        );
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIndex(
          orderedResults.length === 0
            ? -1
            : (clampedActiveIndex - 1 + orderedResults.length) %
                orderedResults.length
        );
        break;
      case "Enter":
        if (
          isOpen &&
          clampedActiveIndex >= 0 &&
          orderedResults[clampedActiveIndex]
        ) {
          e.preventDefault();
          void handleSelectItem(orderedResults[clampedActiveIndex]);
        }
        break;
      case "Escape":
        setIsOpen(false);
        inputRef.current?.blur();
        break;
    }
  };

  const handleClear = () => {
    lookupAbortRef.current?.abort();
    setInputValue("");
    setDebouncedQuery("");
    setActiveIndex(0);
    setLookupError(null);
    inputRef.current?.focus();
  };

  return (
    <div ref={containerRef} className="relative w-full md:max-w-[400px]">
      <div
        className={cn(
          "flex h-11 items-center gap-2.5 rounded-xl border bg-white/95 px-3.5 shadow-[0_4px_24px_rgba(15,23,42,0.08)] backdrop-blur-md transition-all",
          isOpen
            ? "border-slate-300 ring-2 ring-slate-900/5"
            : "border-slate-200/80 hover:border-slate-300/90"
        )}
      >
        {isFetching || isLookingUp ? (
          <Loader2
            className="h-4 w-4 shrink-0 animate-spin text-slate-500"
            strokeWidth={1.75}
          />
        ) : (
          <Search
            className="h-4 w-4 shrink-0 text-slate-400"
            strokeWidth={1.75}
          />
        )}

        <input
          ref={inputRef}
          id="pdok-address-search"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-controls="pdok-suggest-listbox"
          aria-activedescendant={
            clampedActiveIndex >= 0
              ? `pdok-option-${clampedActiveIndex}`
              : undefined
          }
          value={inputValue}
          onChange={(e) => {
            setInputValue(e.target.value);
            setActiveIndex(0);
            setLookupError(null);
            setIsOpen(true);
          }}
          onFocus={() => setIsOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder="Zoek stad, wijk, postcode of adres..."
          className="h-full w-full bg-transparent text-[16px] text-slate-900 placeholder:text-slate-400 focus:outline-none md:text-[13px]"
        />

        {inputValue ? (
          <button
            type="button"
            onClick={handleClear}
            aria-label="Zoekveld wissen"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer md:h-6 md:w-6"
          >
            <X className="h-4 w-4 md:h-3.5 md:w-3.5" strokeWidth={1.75} />
          </button>
        ) : (
          <kbd className="hidden shrink-0 items-center rounded-md border border-slate-200/80 bg-slate-50/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-400 md:inline-flex">
            ⌘K
          </kbd>
        )}
      </div>

      {lookupError && (
        <div className="mt-1.5 rounded-xl border border-red-200/80 bg-white/95 px-3 py-2 text-xs text-red-600 shadow-sm backdrop-blur-md">
          {lookupError}
        </div>
      )}

      {isOpen && (
        <div
          id="pdok-suggest-listbox"
          role="listbox"
          className="absolute inset-x-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200/80 bg-white/98 shadow-[0_14px_40px_rgba(15,23,42,0.14)] backdrop-blur-md"
        >
          {/* Hiërarchie niveau-filter */}
          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-slate-100 px-2.5 py-2">
            {FILTER_TABS.map((tab) => {
              const active = levelFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setLevelFilter(tab.id);
                    setActiveIndex(0);
                  }}
                  className={cn(
                    "shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                    active
                      ? "bg-slate-900 text-white"
                      : "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Gegroepeerde resultaten per CBS/BAG hiërarchieniveau */}
          <div className="max-h-80 overflow-y-auto py-1">
            {searchError ? (
              <div className="px-3.5 py-4 text-xs text-red-600">
                Zoekdienst tijdelijk niet bereikbaar.
              </div>
            ) : debouncedQuery.length >= 2 && orderedResults.length === 0 ? (
              <div className="px-3.5 py-5 text-center text-xs text-slate-400">
                {isFetching
                  ? "Zoeken in CBS & Kadaster..."
                  : `Geen resultaten voor "${debouncedQuery}".`}
              </div>
            ) : (
              <>
                {debouncedQuery.length < 2 ? (
                  <>
                    {filteredRecent.length > 0 && (
                      <div className="border-b border-slate-100 pb-1.5">
                        <div className="flex items-center justify-between px-3.5 pt-1.5 pb-1">
                          <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Recent bekeken
                          </span>
                          <button
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              clearRecentSearches();
                            }}
                            className="text-[10px] font-medium text-slate-400 transition-colors hover:text-slate-700 cursor-pointer"
                          >
                            Wis
                          </button>
                        </div>
                        <ul>
                          {filteredRecent.map((item, flatIndex) => (
                            <SearchResultRow
                              key={`recent:${item.id}`}
                              item={item}
                              flatIndex={flatIndex}
                              isActive={flatIndex === clampedActiveIndex}
                              isRecent
                              onHover={setActiveIndex}
                              onPick={handleSelectItem}
                              onRemoveRecent={removeRecentSearch}
                            />
                          ))}
                        </ul>
                      </div>
                    )}

                    {filteredExamples.length > 0 && (
                      <div className="pt-1">
                        <div className="px-3.5 pt-1 pb-1 text-[10px] font-medium tracking-wider text-slate-400 uppercase">
                          Selecteer op gebiedsniveau
                        </div>
                        <ul>
                          {filteredExamples.map((item, idx) => {
                            const flatIndex = filteredRecent.length + idx;
                            return (
                              <SearchResultRow
                                key={item.id}
                                item={item}
                                flatIndex={flatIndex}
                                isActive={flatIndex === clampedActiveIndex}
                                onHover={setActiveIndex}
                                onPick={handleSelectItem}
                              />
                            );
                          })}
                        </ul>
                      </div>
                    )}
                  </>
                ) : (
                  groupedResults.map((group) => (
                    <div key={group.level} className="pb-1 last:pb-0">
                      <div className="px-3.5 pt-2 pb-1 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        {group.label}
                      </div>
                      <ul>
                        {group.items.map(({ item, flatIndex }) => (
                          <SearchResultRow
                            key={item.id}
                            item={item}
                            flatIndex={flatIndex}
                            isActive={flatIndex === clampedActiveIndex}
                            onHover={setActiveIndex}
                            onPick={handleSelectItem}
                          />
                        ))}
                      </ul>
                    </div>
                  ))
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface SearchResultRowProps {
  item: UnifiedSearchResult;
  flatIndex: number;
  isActive: boolean;
  isRecent?: boolean;
  onHover: (index: number) => void;
  onPick: (item: UnifiedSearchResult) => Promise<void> | void;
  onRemoveRecent?: (id: string) => void;
}

function SearchResultRow({
  item,
  flatIndex,
  isActive,
  isRecent = false,
  onHover,
  onPick,
  onRemoveRecent,
}: SearchResultRowProps) {
  return (
    <li
      id={`pdok-option-${flatIndex}`}
      role="option"
      aria-selected={isActive}
      onMouseEnter={() => onHover(flatIndex)}
      onMouseDown={(e) => {
        e.preventDefault();
        void onPick(item);
      }}
      className={cn(
        "group flex cursor-pointer items-center justify-between gap-2.5 px-3.5 py-2 text-left transition-colors",
        isActive ? "bg-slate-100/80" : "hover:bg-slate-50"
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {isRecent ? (
          <Clock
            className="h-3.5 w-3.5 shrink-0 text-slate-400"
            strokeWidth={1.75}
          />
        ) : (
          <LevelIcon level={item.level} active={isActive} />
        )}
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium text-slate-900">
            {item.title}
          </div>
          <div className="truncate text-[11px] text-slate-400">
            {item.subtitle}
          </div>
        </div>
      </div>

      {isRecent && onRemoveRecent ? (
        <button
          type="button"
          aria-label={`${item.title} verwijderen uit recent`}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onRemoveRecent(item.id);
          }}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-300 opacity-100 transition-colors hover:bg-slate-200/70 hover:text-slate-700 md:opacity-0 md:group-hover:opacity-100 cursor-pointer"
        >
          <X className="h-3 w-3" strokeWidth={1.75} />
        </button>
      ) : item.woningvoorraad ? (
        <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
          {item.woningvoorraad.toLocaleString("nl-NL")} won.
        </span>
      ) : null}
    </li>
  );
}
