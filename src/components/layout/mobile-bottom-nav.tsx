"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, Coins, Layers, Map as MapIcon } from "lucide-react";
import {
  prefetchPortfolioData,
  useAccountQuery,
} from "@/hooks/use-portfolio";
import { prefetchFollowedAreas } from "@/hooks/use-areas";
import { prefetchBasemapStyle } from "@/lib/pdok/map-config";
import { cn } from "@/lib/utils";

const MOBILE_TABS = [
  { href: "/", label: "Kaart", icon: MapIcon },
  { href: "/dashboard", label: "Portefeuille", icon: Layers },
  { href: "/dashboard/meldingen", label: "Meldingen", icon: Bell },
  { href: "/prijzen", label: "Prijzen", icon: Coins },
] as const;

/**
 * Mobiele duim-navigatiebalk (< md).
 * Gebruikt Apple HIG 48px touch-targets en `env(safe-area-inset-bottom)`.
 */
export function MobileBottomNav() {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data: account } = useAccountQuery();
  const unreadCount = account?.unreadMutationsCount ?? 0;

  const warmSharedResources = React.useCallback(() => {
    prefetchPortfolioData(queryClient);
    prefetchFollowedAreas(queryClient);
    prefetchBasemapStyle("brt");
  }, [queryClient]);

  return (
    <nav
      aria-label="Mobiele hoofdnavigatie"
      className="fixed inset-x-0 bottom-0 z-45 border-t border-slate-200/80 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden"
    >
      <div className="grid h-16 grid-cols-4">
        {MOBILE_TABS.map(({ href, label, icon: Icon }) => {
          const active =
            href === "/dashboard"
              ? pathname === "/dashboard" ||
                pathname === "/dashboard/facturen" ||
                pathname === "/dashboard/instellingen"
              : pathname === href;
          const shouldWarm = href === "/" || href === "/dashboard";

          return (
            <Link
              key={href}
              href={href}
              onTouchStart={shouldWarm ? warmSharedResources : undefined}
              onFocus={shouldWarm ? warmSharedResources : undefined}
              className={cn(
                "relative flex flex-col items-center justify-center gap-1 transition-colors active:scale-[0.97]",
                active ? "text-slate-950" : "text-slate-400"
              )}
            >
              <span className="relative flex h-6 w-6 items-center justify-center">
                <Icon
                  className="h-5 w-5"
                  strokeWidth={active ? 2 : 1.7}
                />
                {href === "/dashboard/meldingen" && unreadCount > 0 && (
                  <span
                    aria-label={`${unreadCount} ongelezen meldingen`}
                    className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white"
                  />
                )}
              </span>
              <span
                className={cn(
                  "text-[11px] leading-none",
                  active ? "font-semibold" : "font-medium"
                )}
              >
                {label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
