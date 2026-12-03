import * as React from "react";
import { cn } from "@/lib/utils";

export interface SurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "card" | "floating" | "dark" | "subtle";
  padding?: "none" | "sm" | "md" | "lg";
}

export function Surface({
  variant = "card",
  padding = "none",
  className,
  ...props
}: SurfaceProps) {
  return (
    <div
      className={cn(
        "rounded-2xl transition-colors",
        variant === "card" && "border border-slate-200/80 bg-white",
        variant === "floating" &&
          "border border-slate-200/80 bg-white/96 shadow-[0_8px_32px_rgba(15,23,42,0.1)] backdrop-blur-md",
        variant === "dark" && "bg-slate-950 text-white",
        variant === "subtle" && "border border-slate-200/60 bg-slate-50/70",
        padding === "sm" && "p-4",
        padding === "md" && "p-5 sm:p-6",
        padding === "lg" && "p-6 sm:p-8",
        className
      )}
      {...props}
    />
  );
}

export function SurfaceHeader({
  title,
  count,
  description,
  right,
  className,
}: {
  title: string;
  count?: number | string;
  description?: string;
  right?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4 sm:px-6",
        className
      )}
    >
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-slate-900">
          {title}
          {count !== undefined && (
            <span className="ml-2 font-mono text-xs font-normal text-slate-400 tabular-nums">
              {count}
            </span>
          )}
        </h2>
        {description && (
          <p className="mt-0.5 text-xs text-slate-500">{description}</p>
        )}
      </div>
      {right && <div className="shrink-0">{right}</div>}
    </div>
  );
}
