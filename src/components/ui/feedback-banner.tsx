"use client";

import * as React from "react";
import { AlertTriangle, Check, RotateCcw, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface FeedbackBannerProps {
  type: "success" | "error";
  message: string;
  variant?: "inline" | "card" | "toast";
  actionLabel?: string;
  onAction?: () => void;
  onDismiss?: () => void;
  className?: string;
}

export function FeedbackBanner({
  type,
  message,
  variant = "card",
  actionLabel,
  onAction,
  onDismiss,
  className,
}: FeedbackBannerProps) {
  return (
    <div
      role={type === "error" ? "alert" : "status"}
      className={cn(
        "flex items-center justify-between gap-2.5 text-xs",
        variant === "inline" &&
          cn(
            "border-b px-4 py-2.5",
            type === "success"
              ? "border-emerald-100 bg-emerald-50/80 text-emerald-900"
              : "border-red-100 bg-red-50/80 text-red-800"
          ),
        variant === "card" &&
          cn(
            "rounded-xl border bg-white px-4 py-3 text-sm",
            type === "success"
              ? "border-emerald-200/80 text-emerald-900"
              : "border-red-200/80 text-red-700"
          ),
        variant === "toast" &&
          cn(
            "rounded-xl border bg-white/96 px-3.5 py-2.5 font-medium shadow-[0_8px_28px_rgba(15,23,42,0.12)] backdrop-blur-md",
            type === "success"
              ? "border-emerald-200/80 text-emerald-900"
              : "border-red-200/80 text-red-800"
          ),
        className
      )}
    >
      <div className="flex min-w-0 items-start gap-2 leading-snug">
        {type === "error" ? (
          <AlertTriangle
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500"
            strokeWidth={1.75}
          />
        ) : (
          <Check
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600"
            strokeWidth={2}
          />
        )}
        <span>{message}</span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 shadow-2xs transition-colors hover:bg-slate-50 hover:text-slate-950 cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
            {actionLabel}
          </button>
        )}

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Melding sluiten"
            className="shrink-0 rounded-md p-0.5 text-slate-400 transition-colors hover:text-slate-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        )}
      </div>
    </div>
  );
}
