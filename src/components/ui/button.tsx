import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50 cursor-pointer select-none",
  {
    variants: {
      variant: {
        default:
          "bg-slate-900 text-white hover:bg-slate-800 active:scale-[0.99]",
        primary:
          "bg-slate-900 text-white hover:bg-slate-800 active:scale-[0.99]",
        emerald:
          "bg-emerald-700 text-white hover:bg-emerald-800 active:scale-[0.99]",
        amber:
          "bg-amber-600 text-white hover:bg-amber-700 active:scale-[0.99]",
        outline:
          "border border-slate-200/90 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300 hover:text-slate-950",
        secondary:
          "bg-slate-100 text-slate-900 hover:bg-slate-200/80",
        ghost:
          "text-slate-600 hover:bg-slate-100 hover:text-slate-950",
        destructive:
          "bg-red-600 text-white hover:bg-red-700",
      },
      size: {
        default: "h-11 px-4 text-sm md:h-9 md:px-3.5",
        sm: "h-10 px-3 text-xs md:h-8 md:px-2.5",
        lg: "h-12 px-5 text-sm md:h-10",
        icon: "h-10 w-10 md:h-8 md:w-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => {
    return (
      <button
        ref={ref}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export interface IconButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: "neutral" | "danger" | "active";
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ className, tone = "neutral", type = "button", ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors cursor-pointer md:h-7 md:w-7 md:rounded-lg",
          tone === "danger"
            ? "text-slate-400 hover:bg-red-50 hover:text-red-600"
            : tone === "active"
              ? "text-blue-600 hover:bg-blue-50"
              : "text-slate-400 hover:bg-slate-100 hover:text-slate-700",
          className
        )}
        {...props}
      />
    );
  }
);
IconButton.displayName = "IconButton";

export { buttonVariants };
