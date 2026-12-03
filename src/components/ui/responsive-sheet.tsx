"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface ResponsiveSheetProps {
  ariaLabel: string;
  children: React.ReactNode;
  className?: string;
}

/**
 * Centraal responsief kaartpaneel:
 * - Mobiel (< md): Apple Maps bottom-sheet boven de duim-tabbalk met tikbare
 *   drag-handle om te schakelen tussen compact (50dvh) en uitgebreid (78dvh).
 * - Tablet & Desktop (>= md): Zwevend rechterpaneel (348px) met vrije ruimte
 *   boven de zoomknoppen en verplichte Kadaster-bronvermelding.
 */
export function ResponsiveSheet({
  ariaLabel,
  children,
  className,
}: ResponsiveSheetProps) {
  const [expanded, setExpanded] = React.useState(false);

  return (
    <aside
      aria-label={ariaLabel}
      className={cn(
        "pointer-events-auto flex flex-col overflow-hidden border border-slate-200/80 bg-white/98 backdrop-blur-md transition-[max-height] duration-200 ease-out",
        // Mobiel: Bottom Sheet boven MobileBottomNav (4rem + safe-area)
        "fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-35 w-full rounded-t-2xl border-x-0 border-b-0 shadow-[0_-10px_36px_rgba(15,23,42,0.14)]",
        expanded ? "max-h-[76dvh]" : "max-h-[48dvh]",
        // Tablet & Desktop: Floating card rechts
        "md:static md:inset-auto md:z-auto md:max-h-[calc(100dvh-15.5rem)] md:w-[348px] md:max-w-[calc(100vw-1.5rem)] md:rounded-2xl md:border md:bg-white/96 md:shadow-[0_12px_40px_rgba(15,23,42,0.12)]",
        className
      )}
    >
      {/* Mobiele drag-handle om sheet uit te klappen / in te klappen */}
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        aria-label={expanded ? "Paneel verkleinen" : "Paneel vergroten"}
        aria-expanded={expanded}
        className="flex w-full shrink-0 items-center justify-center pt-2.5 pb-1 cursor-pointer md:hidden"
      >
        <span className="h-1 w-10 rounded-full bg-slate-300" />
      </button>

      {children}
    </aside>
  );
}
