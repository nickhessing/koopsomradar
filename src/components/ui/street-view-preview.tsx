"use client";

import * as React from "react";
import { Camera, ExternalLink, Loader2, Satellite } from "lucide-react";
import { cn } from "@/lib/utils";

type PreviewMode = "streetview" | "satellite";

export interface StreetViewPreviewProps {
  /** WGS84 coördinaten [lng, lat] */
  centroidLngLat: [number, number];
  /** Optioneel BAG-adres voor scherpere satelliet-pin en iframe-titel */
  address?: string | null;
  /** Kadastrale aanduiding als fallback-label */
  kadastraleAanduiding: string;
  /** Optionele hoogteklasse (standaard h-[176px]) */
  heightClass?: string;
  className?: string;
}

/**
 * Interactieve Google Maps Vooraanzicht (Street View) iframe met 1-klik wissel naar
 * Satellietweergave en directe link naar Google Maps (zonder API-key vereist).
 */
export function StreetViewPreview({
  centroidLngLat,
  address,
  kadastraleAanduiding,
  heightClass = "h-[176px]",
  className,
}: StreetViewPreviewProps) {
  const [mode, setMode] = React.useState<PreviewMode>("streetview");
  const [loadedSrc, setLoadedSrc] = React.useState<string | null>(null);

  const [lng, lat] = centroidLngLat;
  const hasValidCoords =
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) > 0.1 &&
    Math.abs(lng) > 0.1;

  const latFixed = lat.toFixed(6);
  const lngFixed = lng.toFixed(6);
  const label = address?.trim() || kadastraleAanduiding;

  const iframeSrc = React.useMemo(() => {
    if (!hasValidCoords) return "";
    if (mode === "streetview") {
      return `https://maps.google.com/maps?layer=c&cbll=${latFixed},${lngFixed}&cbp=12,0,0,0,0&output=svembed`;
    }
    const query = encodeURIComponent(address?.trim() || `${latFixed},${lngFixed}`);
    return `https://maps.google.com/maps?q=${query}&t=k&z=19&ie=UTF8&iwloc=&output=embed`;
  }, [hasValidCoords, mode, latFixed, lngFixed, address]);

  const externalUrl = React.useMemo(() => {
    if (!hasValidCoords) return "https://www.google.com/maps";
    if (mode === "streetview") {
      return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${latFixed},${lngFixed}`;
    }
    return `https://www.google.com/maps/search/?api=1&query=${latFixed},${lngFixed}`;
  }, [hasValidCoords, mode, latFixed, lngFixed]);

  if (!hasValidCoords) {
    return null;
  }

  const isLoaded = loadedSrc === iframeSrc;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-slate-200/80 bg-slate-100/70 shadow-[0_1px_2px_rgba(15,23,42,0.04)]",
        className
      )}
    >
      {/* Compacte header met Vooraanzicht / Satelliet toggle en externe link */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 bg-white/95 px-2.5 py-1.5">
        <div
          role="tablist"
          aria-label="Google Maps beeldweergave"
          className="inline-flex items-center rounded-lg bg-slate-100 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "streetview"}
            onClick={(e) => {
              e.stopPropagation();
              setMode("streetview");
            }}
            className={cn(
              "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-all cursor-pointer",
              mode === "streetview"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-500 hover:text-slate-800"
            )}
          >
            <Camera className="h-3 w-3" strokeWidth={1.85} />
            Vooraanzicht
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "satellite"}
            onClick={(e) => {
              e.stopPropagation();
              setMode("satellite");
            }}
            className={cn(
              "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-all cursor-pointer",
              mode === "satellite"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-500 hover:text-slate-800"
            )}
          >
            <Satellite className="h-3 w-3" strokeWidth={1.85} />
            Satelliet
          </button>
        </div>

        <a
          href={externalUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title="Open in Google Maps"
          className="inline-flex items-center gap-1 text-[10.5px] font-medium text-slate-500 transition-colors hover:text-violet-700"
        >
          <span>Google Maps</span>
          <ExternalLink className="h-3 w-3" strokeWidth={1.75} />
        </a>
      </div>

      {/* Interactief iframe */}
      <div className={cn("relative w-full bg-slate-100", heightClass)}>
        {!isLoaded && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-1.5 bg-slate-100/90 text-[11px] text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-500" />
            <span>
              {mode === "streetview"
                ? "Vooraanzicht laden..."
                : "Satellietbeeld laden..."}
            </span>
          </div>
        )}
        <iframe
          key={iframeSrc}
          src={iframeSrc}
          title={`${mode === "streetview" ? "Google Street View vooraanzicht" : "Google Maps satellietbeeld"} van ${label}`}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          allowFullScreen
          onLoad={() => setLoadedSrc(iframeSrc)}
          className={cn(
            "h-full w-full border-0 transition-opacity duration-300",
            isLoaded ? "opacity-100" : "opacity-0"
          )}
        />
      </div>
    </div>
  );
}
