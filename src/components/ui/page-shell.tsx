import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Standaard paginacontainer voor alle niet-kaartpagina's.
 * Zorgt voor consistente marges en voldoende onderruimte boven de mobiele tabbalk.
 */
export function PageShell({
  subnav,
  children,
  className,
}: {
  subnav?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="min-h-[calc(100dvh-3.5rem)] bg-[#fafafa] pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-12">
      {subnav}
      <main
        className={cn(
          "mx-auto max-w-5xl px-4 py-6 sm:px-6 md:py-10",
          className
        )}
      >
        {children}
      </main>
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end md:mb-8",
        className
      )}
    >
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-slate-950 sm:text-2xl">
          {title}
        </h1>
        {description && (
          <p className="mt-1 text-sm leading-relaxed text-slate-500">
            {description}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center px-6 py-12 text-center",
        className
      )}
    >
      {icon && <div className="mb-2.5 text-slate-300">{icon}</div>}
      <p className="text-sm font-medium text-slate-800">{title}</p>
      {description && (
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-500">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/**
 * Verplichte juridische Kadaster-onafhankelijkheidsverklaring & AVG-disclaimer.
 * Centraal beheerd zodat elke pagina exact dezelfde juridisch conforme tekst toont.
 */
export function LegalFooter({
  variant = "page",
  extraNote,
  className,
}: {
  variant?: "bar" | "page";
  extraNote?: string;
  className?: string;
}) {
  if (variant === "bar") {
    return (
      <footer
        className={cn(
          "flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 bg-white px-3 py-1 text-[10px] text-slate-400 sm:px-6 sm:py-1.5 sm:text-[11px]",
          className
        )}
      >
        <span className="truncate">
          KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
          onderdeel uit van het Kadaster.
        </span>
        <span className="hidden shrink-0 md:inline">
          AVG-compliant · Geen weergave van eigenaarsnamen
        </span>
      </footer>
    );
  }

  return (
    <footer
      className={cn(
        "mt-10 border-t border-slate-200/60 pt-5 text-xs leading-relaxed text-slate-400",
        className
      )}
    >
      <p>
        KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen
        onderdeel uit van het Kadaster.
        {extraNote ? ` ${extraNote}` : ""}
      </p>
    </footer>
  );
}
