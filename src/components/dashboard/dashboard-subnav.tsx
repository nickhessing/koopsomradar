"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, FileText, Layers, Settings } from "lucide-react";
import { cn } from "@/lib/utils";

const SUBNAV_ITEMS = [
  { href: "/dashboard", label: "Portefeuille", icon: Layers },
  { href: "/dashboard/meldingen", label: "Meldingen", icon: Bell },
  { href: "/dashboard/facturen", label: "Facturen", icon: FileText },
  { href: "/dashboard/instellingen", label: "Instellingen", icon: Settings },
] as const;

export function DashboardSubnav() {
  const pathname = usePathname();

  return (
    <div className="shrink-0 border-b border-slate-200/75 bg-white">
      <div className="no-scrollbar mx-auto flex max-w-5xl items-center gap-5 overflow-x-auto px-4 sm:gap-6 sm:px-6">
        {SUBNAV_ITEMS.map(({ href, label, icon: Icon }) => {
          const active = pathname === href;
          return (
            <Link
              key={href}
              href={href}
              className={cn(
                "relative inline-flex shrink-0 items-center gap-1.5 py-3 text-[13px] font-medium transition-colors",
                active
                  ? "text-slate-950"
                  : "text-slate-500 hover:text-slate-800"
              )}
            >
              <Icon
                className={cn(
                  "h-3.5 w-3.5",
                  active ? "text-slate-900" : "text-slate-400"
                )}
                strokeWidth={1.8}
              />
              {label}
              {active && (
                <span className="absolute right-0 bottom-0 left-0 h-[2px] rounded-full bg-slate-900" />
              )}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
