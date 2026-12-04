"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Coins, Layers, Map as MapIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  prefetchPortfolioData,
  useAccountQuery,
} from "@/hooks/use-portfolio";
import { prefetchFollowedAreas } from "@/hooks/use-areas";
import { prefetchBasemapStyle } from "@/lib/pdok/map-config";
import { NotificationsMenu } from "./notifications-menu";

const NAV_ITEMS = [
  { href: "/", label: "Kaart", icon: MapIcon },
  { href: "/dashboard", label: "Mijn Omgeving", icon: Layers },
  { href: "/prijzen", label: "Prijzen", icon: Coins },
] as const;

export function Navbar() {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data: account } = useAccountQuery();

  const warmSharedResources = React.useCallback(() => {
    prefetchPortfolioData(queryClient);
    prefetchFollowedAreas(queryClient);
    prefetchBasemapStyle("brt");
  }, [queryClient]);

  // Warm cache in de achtergrond zodra de browser even rust heeft
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      warmSharedResources();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [warmSharedResources]);

  const creditsBalance = account?.creditsBalance;
  const unreadCount = account?.unreadMutationsCount ?? 0;

  return (
    <header className="sticky top-0 z-40 h-14 w-full border-b border-slate-200/70 bg-white/90 backdrop-blur-xl">
      <div className="mx-auto flex h-full max-w-[1920px] items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-8">
          <Link
            href="/"
            onMouseEnter={warmSharedResources}
            onFocus={warmSharedResources}
            className="group flex items-center gap-2.5 focus:outline-none"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white transition-transform duration-150 group-hover:scale-[1.03]">
              <svg
                viewBox="0 0 20 20"
                fill="none"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <rect
                  x="3"
                  y="3"
                  width="6"
                  height="6"
                  rx="1.5"
                  fill="#60A5FA"
                />
                <rect
                  x="11"
                  y="3"
                  width="6"
                  height="6"
                  rx="1.5"
                  fill="white"
                  fillOpacity="0.9"
                />
                <rect
                  x="3"
                  y="11"
                  width="6"
                  height="6"
                  rx="1.5"
                  fill="white"
                  fillOpacity="0.45"
                />
                <rect
                  x="11"
                  y="11"
                  width="6"
                  height="6"
                  rx="1.5"
                  fill="#4ADE80"
                />
              </svg>
            </span>
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-slate-900">
              KoopsomRadar
            </span>
          </Link>

          <nav
            aria-label="Hoofdnavigatie"
            className="hidden items-center gap-1 md:flex"
          >
            {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
              const active =
                href === "/dashboard"
                  ? pathname.startsWith("/dashboard")
                  : pathname === href;
              const shouldWarm = href === "/" || href === "/dashboard";
              return (
                <Link
                  key={href}
                  href={href}
                  onMouseEnter={shouldWarm ? warmSharedResources : undefined}
                  onFocus={shouldWarm ? warmSharedResources : undefined}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors",
                    active
                      ? "bg-slate-100/90 text-slate-950"
                      : "text-slate-500 hover:bg-slate-50 hover:text-slate-900"
                  )}
                >
                  <Icon
                    className={cn(
                      "h-3.5 w-3.5",
                      active ? "text-slate-900" : "text-slate-400"
                    )}
                    strokeWidth={1.8}
                  />
                  <span>{label}</span>
                  {href === "/dashboard" && unreadCount > 0 && (
                    <span
                      title={`${unreadCount} nieuwe kadastrale mutatie(s)`}
                      className="h-1.5 w-1.5 rounded-full bg-amber-500"
                    />
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <NotificationsMenu />

          <Link
            href="/prijzen"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 sm:px-3"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            <span className="font-semibold text-slate-900 tabular-nums">
              {creditsBalance != null ? creditsBalance : "—"}
            </span>
            <span className="text-slate-500">
              <span className="sm:hidden">cr</span>
              <span className="hidden sm:inline">credits</span>
            </span>
          </Link>
        </div>
      </div>
    </header>
  );
}
