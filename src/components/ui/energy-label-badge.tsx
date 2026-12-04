"use client";

import * as React from "react";
import { cn, formatDutchDate } from "@/lib/utils";

export interface EnergyLabelBadgeProps {
  label?: string | null;
  validUntil?: string | null;
  size?: "xs" | "sm";
  className?: string;
}

function getEnergyLabelColorClasses(label: string): string {
  const normalized = label.trim().toUpperCase();
  if (normalized.startsWith("A+")) {
    return "bg-emerald-700 text-white ring-emerald-800/20";
  }
  if (normalized === "A") {
    return "bg-emerald-600 text-white ring-emerald-700/20";
  }
  if (normalized === "B") {
    return "bg-green-600 text-white ring-green-700/20";
  }
  if (normalized === "C") {
    return "bg-lime-600 text-white ring-lime-700/20";
  }
  if (normalized === "D") {
    return "bg-amber-400 text-slate-950 ring-amber-500/30";
  }
  if (normalized === "E") {
    return "bg-orange-500 text-white ring-orange-600/25";
  }
  if (normalized === "F") {
    return "bg-orange-600 text-white ring-orange-700/25";
  }
  return "bg-red-600 text-white ring-red-700/25";
}

/**
 * Compacte Nederlandse energielabel-badge (A++++ t/m G) volgens officiële
 * kleurcodering (RVO EP-Online).
 */
export function EnergyLabelBadge({
  label,
  validUntil,
  size = "xs",
  className,
}: EnergyLabelBadgeProps) {
  if (!label) return null;
  const normalized = label.trim().toUpperCase();
  if (!normalized) return null;

  const tooltip = validUntil
    ? `Energielabel ${normalized} (RVO EP-Online, geldig t/m ${formatDutchDate(validUntil)})`
    : `Energielabel ${normalized} (RVO EP-Online)`;

  return (
    <span
      title={tooltip}
      aria-label={tooltip}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded font-mono font-bold tracking-tight ring-1",
        size === "xs"
          ? "h-[18px] min-w-[20px] px-1 text-[10px] leading-none"
          : "h-5 min-w-[24px] px-1.5 text-[11px] leading-none",
        getEnergyLabelColorClasses(normalized),
        className
      )}
    >
      {normalized}
    </span>
  );
}
