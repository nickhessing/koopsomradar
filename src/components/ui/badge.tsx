import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "bg-slate-100 text-slate-600",
        blue: "bg-blue-50 text-blue-700",
        violet: "bg-violet-50 text-violet-700",
        emerald: "bg-emerald-50 text-emerald-700",
        amber: "bg-amber-50 text-amber-800",
        red: "bg-red-50 text-red-700",
        dark: "bg-slate-900 text-white",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export type StatusDotTone =
  | "selected"
  | "followed"
  | "unlocked"
  | "mutation"
  | "neutral";

export function StatusDot({
  tone = "neutral",
  pulse = false,
  className,
}: {
  tone?: StatusDotTone;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block h-2 w-2 shrink-0 rounded-full",
        tone === "mutation" && "bg-amber-500",
        tone === "unlocked" && "bg-emerald-600",
        tone === "followed" && "bg-blue-600",
        tone === "selected" && "bg-violet-600 ring-2 ring-violet-200",
        tone === "neutral" && "bg-slate-300",
        pulse && "animate-pulse",
        className
      )}
    />
  );
}
