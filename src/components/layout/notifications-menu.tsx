"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck } from "lucide-react";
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
  const items = (data?.notifications ?? []).slice(0, 5);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        id="btn-notifications-bell"
        onClick={() => setOpen((v) => !v)}
        aria-label="Meldingen"
        className={cn(
          "relative flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer",
          open
            ? "bg-slate-100 text-slate-950"
            : "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
        )}
      >
        <Bell className="h-4 w-4" strokeWidth={1.8} />
        {unreadCount > 0 && (
          <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white" />
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[340px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_16px_48px_rgba(15,23,42,0.12)]">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <span className="text-xs font-semibold text-slate-900">
              Meldingen
            </span>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={() => markReadMutation.mutate({ markAll: true })}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Alles gelezen
              </button>
            )}
          </div>

          <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
            {items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-400">
                Geen recente meldingen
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
                    "cursor-pointer px-4 py-3 transition-colors hover:bg-slate-50/80",
                    !n.isRead && "bg-amber-50/35"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-900">
                      {n.title}
                    </span>
                    {!n.isRead && (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-500">
                    {n.message}
                  </p>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400">
                    <span>{formatDutchDate(n.createdAt)}</span>
                    <Link
                      href="/dashboard"
                      onClick={() => setOpen(false)}
                      className="font-medium text-slate-700 hover:text-blue-600"
                    >
                      Bekijk →
                    </Link>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="border-t border-slate-100 bg-slate-50/60 px-4 py-2.5 text-center">
            <Link
              href="/dashboard/meldingen"
              onClick={() => setOpen(false)}
              className="text-xs font-medium text-slate-600 hover:text-slate-950"
            >
              Alle meldingen bekijken
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
