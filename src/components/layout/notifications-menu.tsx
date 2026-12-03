"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellRing, CheckCheck, ExternalLink } from "lucide-react";
import type { NotificationItem } from "@/lib/monitoring/types";
import { cn, formatDutchDate } from "@/lib/utils";

export function NotificationsMenu() {
  const queryClient = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const { data } = useQuery<{
    notifications: NotificationItem[];
    unreadCount: number;
  }>({
    queryKey: ["notifications"],
    queryFn: async () => {
      const res = await fetch("/api/notifications");
      if (!res.ok) throw new Error("Kon meldingen niet laden");
      return res.json();
    },
    staleTime: 20_000,
  });

  const markReadMutation = useMutation({
    mutationFn: async (payload: { notificationId?: string; markAll?: boolean }) => {
      const res = await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("Kon status niet bijwerken");
      return res.json();
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
  });

  const unreadCount = data?.unreadCount ?? 0;
  const items = (data?.notifications ?? []).slice(0, 6);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        id="btn-notifications-bell"
        onClick={() => setOpen((v) => !v)}
        aria-label="Meldingen openen"
        className={cn(
          "relative flex h-8 w-8 items-center justify-center rounded-lg border transition-colors cursor-pointer",
          open
            ? "border-blue-300 bg-blue-50 text-blue-700"
            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
        )}
      >
        {unreadCount > 0 ? (
          <BellRing className="h-4 w-4 text-amber-600" />
        ) : (
          <Bell className="h-4 w-4" />
        )}
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 font-mono text-[10px] font-bold text-white shadow-xs">
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[340px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-2xl border border-slate-200/95 bg-white shadow-[0_14px_40px_rgba(15,23,42,0.16)]">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
            <span className="text-xs font-semibold text-slate-900">
              Mutatie-meldingen ({unreadCount} ongelezen)
            </span>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={() => markReadMutation.mutate({ markAll: true })}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline cursor-pointer"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Alles gelezen
              </button>
            )}
          </div>

          <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
            {items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                Geen recente kadastrale mutatie-meldingen.
              </div>
            ) : (
              items.map((n) => (
                <div
                  key={n.id}
                  onClick={() => {
                    if (!n.isRead) {
                      markReadMutation.mutate({ notificationId: n.id });
                    }
                  }}
                  className={cn(
                    "cursor-pointer px-4 py-3 transition-colors hover:bg-slate-50",
                    !n.isRead && "bg-amber-50/45"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-900">
                      {n.title}
                    </span>
                    {!n.isRead && (
                      <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-slate-600">
                    {n.message}
                  </p>
                  <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-400">
                    <span>{formatDutchDate(n.createdAt)}</span>
                    <Link
                      href="/dashboard"
                      onClick={() => setOpen(false)}
                      className="font-medium text-blue-600 hover:underline"
                    >
                      Open portefeuille →
                    </Link>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="border-t border-slate-100 bg-slate-50/80 px-4 py-2 text-center">
            <Link
              href="/dashboard/meldingen"
              onClick={() => setOpen(false)}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-blue-700"
            >
              Alle meldingen & Fan-Out Queue status
              <ExternalLink className="h-3 w-3" />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
