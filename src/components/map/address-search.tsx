"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Building2,
  Loader2,
  MapPin,
  Navigation,
  Search,
  X,
} from "lucide-react";
import {
  fetchPdokLookup,
  fetchPdokSuggestions,
  parseWktPoint,
} from "@/lib/pdok/locatieserver";
import type { PdokLookupDoc, PdokSuggestDoc } from "@/lib/pdok/types";
import { cn } from "@/lib/utils";

interface AddressSearchProps {
  onSelectLocation: (payload: {
    lngLat: [number, number];
    lookup: PdokLookupDoc;
  }) => void;
}

const TYPE_LABELS: Record<string, { label: string; className: string }> = {
  adres: { label: "Adres", className: "bg-blue-50 text-blue-700 border-blue-200/80" },
  perceel: { label: "Perceel", className: "bg-emerald-50 text-emerald-700 border-emerald-200/80" },
  postcode: { label: "Postcode", className: "bg-slate-100 text-slate-700 border-slate-200" },
  weg: { label: "Straat", className: "bg-amber-50 text-amber-700 border-amber-200/80" },
  woonplaats: { label: "Plaats", className: "bg-slate-100 text-slate-600 border-slate-200" },
};

export function AddressSearch({ onSelectLocation }: AddressSearchProps) {
  const [inputValue, setInputValue] = React.useState("");
  const [debouncedQuery, setDebouncedQuery] = React.useState("");
  const [isOpen, setIsOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const [isLookingUp, setIsLookingUp] = React.useState(false);
  const [lookupError, setLookupError] = React.useState<string | null>(null);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const lookupAbortRef = React.useRef<AbortController | null>(null);

  // 120ms debounce voor razendsnelle type-ahead zonder overbodige calls
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(inputValue.trim());
    }, 120);
    return () => window.clearTimeout(timer);
  }, [inputValue]);

  // Globale sneltoets (Cmd/Ctrl + K of '/') om direct te focussen op het zoekveld
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Klik buiten dropdown sluit resultatenlijst
  React.useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // TanStack Query geeft automatisch een AbortSignal mee bij nieuwe keystrokes
  const {
    data: suggestions = [],
    isFetching,
    error: suggestError,
  } = useQuery({
    queryKey: ["pdok-suggest", debouncedQuery],
    queryFn: ({ signal }) => fetchPdokSuggestions(debouncedQuery, signal),
    enabled: debouncedQuery.length >= 2,
    staleTime: 5 * 60 * 1000,
    gcTime: 15 * 60 * 1000,
    placeholderData: (prev) => prev,
  });

  const clampedActiveIndex =
    suggestions.length === 0
      ? -1
      : activeIndex >= 0 && activeIndex < suggestions.length
        ? activeIndex
        : 0;

  const handleSelectSuggestion = React.useCallback(
    async (doc: PdokSuggestDoc) => {
      // Annuleer eventuele eerdere lopende lookup
      lookupAbortRef.current?.abort();
      const controller = new AbortController();
      lookupAbortRef.current = controller;

      setInputValue(doc.weergavenaam);
      setIsOpen(false);
      setLookupError(null);
      setIsLookingUp(true);

      try {
        const lookup = await fetchPdokLookup(doc.id, controller.signal);
        if (!lookup) {
          setLookupError("Geen kadastrale locatie gevonden voor dit adres.");
          return;
        }
        const lngLat = parseWktPoint(lookup.centroide_ll);
        if (!lngLat) {
          setLookupError("Coördinaten ontbreken in PDOK-resultaat.");
          return;
        }
        onSelectLocation({ lngLat, lookup });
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
    [onSelectLocation]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      if (suggestions.length > 0) setIsOpen(true);
      return;
    }

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActiveIndex(
          suggestions.length === 0
            ? -1
            : (clampedActiveIndex + 1) % suggestions.length
        );
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIndex(
          suggestions.length === 0
            ? -1
            : (clampedActiveIndex - 1 + suggestions.length) % suggestions.length
        );
        break;
      case "Enter":
        if (isOpen && clampedActiveIndex >= 0 && suggestions[clampedActiveIndex]) {
          e.preventDefault();
          void handleSelectSuggestion(suggestions[clampedActiveIndex]);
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
    setIsOpen(false);
    inputRef.current?.focus();
  };

  const showDropdown =
    isOpen &&
    debouncedQuery.length >= 2 &&
    (suggestions.length > 0 || isFetching || Boolean(suggestError));

  return (
    <div ref={containerRef} className="relative w-full max-w-[420px]">
      <div
        className={cn(
          "flex h-11 items-center gap-2 rounded-xl border bg-white/95 px-3.5 shadow-[0_8px_30px_rgba(15,23,42,0.1)] backdrop-blur-md transition-all",
          isOpen
            ? "border-blue-500/70 ring-4 ring-blue-600/10"
            : "border-slate-200/90 hover:border-slate-300"
        )}
      >
        {isFetching || isLookingUp ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-600" />
        ) : (
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
        )}

        <input
          ref={inputRef}
          id="pdok-address-search"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showDropdown}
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
          onFocus={() => {
            if (inputValue.trim().length >= 2) setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Zoek adres, postcode of perceel (bijv. Dam 1)..."
          className="h-full w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
        />

        {inputValue ? (
          <button
            type="button"
            onClick={handleClear}
            aria-label="Zoekveld wissen"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : (
          <kbd className="hidden shrink-0 items-center gap-0.5 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-400 sm:inline-flex">
            ⌘K
          </kbd>
        )}
      </div>

      {lookupError && (
        <div className="mt-1.5 rounded-lg border border-red-200 bg-red-50/95 px-3 py-1.5 text-xs text-red-700 shadow-xs backdrop-blur-sm">
          {lookupError}
        </div>
      )}

      {showDropdown && (
        <div
          id="pdok-suggest-listbox"
          role="listbox"
          className="absolute inset-x-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200/90 bg-white/98 shadow-[0_14px_40px_rgba(15,23,42,0.16)] backdrop-blur-md"
        >
          {suggestError ? (
            <div className="px-3.5 py-3 text-xs text-red-600">
              PDOK Locatieserver tijdelijk niet bereikbaar.
            </div>
          ) : suggestions.length === 0 ? (
            <div className="px-3.5 py-3 text-xs text-slate-500">
              {isFetching
                ? "Zoeken in BAG & Kadaster..."
                : `Geen resultaten gevonden voor "${debouncedQuery}".`}
            </div>
          ) : (
            <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto py-1">
              {suggestions.map((doc, idx) => {
                const isActive = idx === clampedActiveIndex;
                const badge = TYPE_LABELS[doc.type] ?? {
                  label: doc.type,
                  className: "bg-slate-100 text-slate-600 border-slate-200",
                };
                return (
                  <li
                    key={doc.id}
                    id={`pdok-option-${idx}`}
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      void handleSelectSuggestion(doc);
                    }}
                    className={cn(
                      "flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors",
                      isActive ? "bg-blue-50/80" : "hover:bg-slate-50"
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {doc.type === "perceel" ? (
                        <Building2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      ) : doc.type === "weg" ? (
                        <Navigation className="h-4 w-4 shrink-0 text-amber-600" />
                      ) : (
                        <MapPin
                          className={cn(
                            "h-4 w-4 shrink-0",
                            isActive ? "text-blue-600" : "text-slate-400"
                          )}
                        />
                      )}
                      <span className="truncate text-sm font-medium text-slate-800">
                        {doc.weergavenaam}
                      </span>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase",
                        badge.className
                      )}
                    >
                      {badge.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/80 px-3.5 py-1.5 text-[11px] text-slate-400">
            <span>↑↓ navigeren · Enter selecteren</span>
            <span>PDOK Locatieserver</span>
          </div>
        </div>
      )}
    </div>
  );
}
