"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Compass, Coins, LayoutGrid, Map as MapIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

const NAV_ITEMS = [
  { href: "/", label: "Kaart", icon: MapIcon },
  { href: "/dashboard", label: "Mijn Omgeving", icon: LayoutGrid },
  { href: "/prijzen", label: "Prijzen", icon: Coins },
] as const;

export function Navbar() {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-40 h-14 w-full border-b border-slate-200/90 bg-white/95 backdrop-blur-md">
      <div className="mx-auto flex h-full max-w-[1920px] items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="group flex items-center gap-2.5 focus:outline-none"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white shadow-xs transition-transform duration-150 group-hover:scale-[1.03]">
              <Compass className="h-4 w-4 text-blue-400" strokeWidth={2.2} />
            </span>
            <div className="flex flex-col leading-none">
              <span className="text-[15px] font-semibold tracking-tight text-slate-900">
                Koopsom<span className="text-blue-600">Radar</span>
              </span>
              <span className="mt-0.5 text-[10px] font-medium tracking-wide text-slate-500 uppercase">
                Kadastrale Koopsommen
              </span>
            </div>
          </Link>

          <nav aria-label="Hoofdnavigatie" className="hidden items-center gap-1 md:flex">
            {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
              const active = pathname === href;
              return (
                <Link
                  key={href}
                  href={href}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
                    active
                      ? "bg-slate-100 text-slate-950"
                      : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                  )}
                >
                  <Icon
                    className={cn(
                      "h-4 w-4",
                      active ? "text-blue-600" : "text-slate-400"
                    )}
                  />
                  {label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="hidden items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-1 text-xs text-slate-600 sm:flex">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <span className="font-medium text-slate-800">PDOK Live</span>
            <span className="text-slate-300">|</span>
            <span className="font-mono text-[11px] text-slate-500">EPSG:3857</span>
          </div>

          <Link href="/prijzen">
            <Badge
              variant="blue"
              className="h-7 cursor-pointer px-2.5 text-xs font-medium hover:bg-blue-100/80"
            >
              Gratis · 0 credits
            </Badge>
          </Link>
        </div>
      </div>
    </header>
  );
}
