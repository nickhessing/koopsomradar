import * as React from "react";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 16px op mobiel voorkomt automatische iOS Safari zoom bij focus op invoervelden,
 * en schaalt naar strakke 14px op desktop.
 */
export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  mono?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, mono = false, ...props }, ref) => {
    return (
      <input
        ref={ref}
        className={cn(
          "h-11 w-full rounded-xl border border-slate-200/90 bg-white px-3.5 text-[16px] text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-400 focus:outline-none md:h-10 md:text-sm",
          mono && "font-mono",
          className
        )}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export function FieldLabel({
  htmlFor,
  children,
  className,
}: {
  htmlFor?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className={cn("mb-1.5 block text-xs font-medium text-slate-600", className)}
    >
      {children}
    </label>
  );
}

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  shortcutHint?: string;
}

export function SearchInput({
  value,
  onChange,
  placeholder = "Zoeken...",
  ariaLabel,
  className,
  inputRef,
  shortcutHint,
}: SearchInputProps) {
  return (
    <div className={cn("relative", className)}>
      <Search
        className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400 md:h-3.5 md:w-3.5"
        strokeWidth={1.75}
      />
      <input
        ref={inputRef}
        type="text"
        value={value}
        aria-label={ariaLabel ?? placeholder}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-10 w-full rounded-xl border border-slate-200/80 bg-slate-50/70 pr-10 pl-9 text-[16px] text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-300 focus:bg-white focus:outline-none md:h-9 md:pl-8.5 md:text-xs"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Zoekfilter wissen"
          className="absolute top-1/2 right-2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:text-slate-700 cursor-pointer"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
      ) : shortcutHint ? (
        <kbd className="pointer-events-none absolute top-1/2 right-2.5 hidden -translate-y-1/2 rounded-md border border-slate-200/80 bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-400 md:inline-flex">
          {shortcutHint}
        </kbd>
      ) : null}
    </div>
  );
}
