"use client";

import * as React from "react";
import { Bell, Download, Layers, List, Map as MapIcon, Plus, Trash2 } from "lucide-react";
import {
  COMMON_SCREEN_PROFILES,
  LAYOUT_METRICS,
  SCREEN_DESIGN_CONTRACTS,
} from "@/design-system/tokens";
import {
  Badge,
  Button,
  EmptyState,
  FeedbackBanner,
  FieldLabel,
  FilterPills,
  IconButton,
  Input,
  LegalFooter,
  PageHeader,
  PageShell,
  SearchInput,
  SegmentedControl,
  StatusDot,
  Surface,
  SurfaceHeader,
} from "@/components/ui";

export default function DesignSystemPage() {
  const [segment, setSegment] = React.useState<"list" | "map">("list");
  const [filter, setFilter] = React.useState<"all" | "areas" | "mutations">("all");
  const [search, setSearch] = React.useState("");

  return (
    <PageShell>
      <PageHeader
        title="KoopsomRadar UX Library"
        description="Centrale componentbibliotheek, responsive breakpoints en ontwerpcontracten voor mobiel, tablet en desktop."
      />

      {/* 1. Schermgroottes & Breakpoints */}
      <Surface className="overflow-hidden">
        <SurfaceHeader
          title="Schermprofielen"
          count={COMMON_SCREEN_PROFILES.length}
          description={`Min. touch target: ${LAYOUT_METRICS.minTouchTargetPx}px · Mobiele balk: ${LAYOUT_METRICS.mobileBottomNavHeightPx}px · Topbar: ${LAYOUT_METRICS.topNavHeightPx}px`}
        />
        <div className="grid divide-y divide-slate-100 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-3">
          {COMMON_SCREEN_PROFILES.map((p) => (
            <div
              key={p.id}
              className="border-slate-100 p-4 sm:border-r sm:border-b"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-slate-900">
                  {p.label}
                </span>
                <Badge
                  variant={
                    p.category === "mobile"
                      ? "blue"
                      : p.category === "tablet"
                        ? "amber"
                        : "default"
                  }
                >
                  {p.width}×{p.height}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-slate-500">{p.device}</p>
              <div className="mt-2.5 flex flex-wrap gap-1.5 font-mono text-[10px] text-slate-400">
                <span>{p.navigationPattern}</span>
                <span>·</span>
                <span>{p.mapPanelPattern}</span>
                <span>·</span>
                <span>{p.dashboardPattern}</span>
              </div>
            </div>
          ))}
        </div>
      </Surface>

      {/* 2. Knoppen & IconButtons */}
      <Surface className="mt-6 overflow-hidden">
        <SurfaceHeader
          title="Buttons & Touch Targets"
          description="Alle knoppen gebruiken h-11 / h-10 op mobiel voor optimale duim-ergonomie en schalen naar compacte h-9 / h-8 op desktop."
        />
        <div className="space-y-4 p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <Button variant="primary">Primair</Button>
            <Button variant="emerald">Koopsom (1 cr)</Button>
            <Button variant="amber">Mutatie</Button>
            <Button variant="outline">
              <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
              Outline
            </Button>
            <Button variant="secondary">Gevolgd</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">Verwijderen</Button>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-4">
            <Button size="sm">Small</Button>
            <Button size="default">Default</Button>
            <Button size="lg">
              <Plus className="h-4 w-4" strokeWidth={1.75} />
              Large CTA
            </Button>
            <IconButton aria-label="Melding">
              <Bell className="h-4 w-4" strokeWidth={1.75} />
            </IconButton>
            <IconButton tone="active" aria-label="Actief">
              <Layers className="h-4 w-4" strokeWidth={1.75} />
            </IconButton>
            <IconButton tone="danger" aria-label="Verwijder">
              <Trash2 className="h-4 w-4" strokeWidth={1.75} />
            </IconButton>
          </div>
        </div>
      </Surface>

      {/* 3. Navigatie-controls, Badges & StatusDots */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Surface className="overflow-hidden">
          <SurfaceHeader title="SegmentedControl & FilterPills" />
          <div className="space-y-4 p-5 sm:p-6">
            <SegmentedControl
              ariaLabel="Voorbeeld weergave"
              value={segment}
              onChange={setSegment}
              options={[
                {
                  id: "list",
                  label: "Lijst",
                  count: 7,
                  icon: <List className="h-3.5 w-3.5" strokeWidth={1.75} />,
                },
                {
                  id: "map",
                  label: "Kaart",
                  icon: <MapIcon className="h-3.5 w-3.5" strokeWidth={1.75} />,
                },
              ]}
            />
            <FilterPills
              ariaLabel="Voorbeeld filters"
              value={filter}
              onChange={setFilter}
              options={[
                { id: "all", label: "Alle", count: 7 },
                { id: "areas", label: "Gebieden", count: 2 },
                { id: "mutations", label: "Mutaties", count: 1, accent: "amber" },
              ]}
            />
          </div>
        </Surface>

        <Surface className="overflow-hidden">
          <SurfaceHeader title="Badges & Semantische StatusDots" />
          <div className="space-y-4 p-5 sm:p-6">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>Standaard</Badge>
              <Badge variant="blue">Stad / Gevolgd</Badge>
              <Badge variant="emerald">Pro / Ontgrendeld</Badge>
              <Badge variant="amber">Mutatie</Badge>
              <Badge variant="dark">Actief</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-5 border-t border-slate-100 pt-4 text-xs text-slate-600">
              <span className="inline-flex items-center gap-2">
                <StatusDot tone="followed" /> Gevolgd
              </span>
              <span className="inline-flex items-center gap-2">
                <StatusDot tone="unlocked" /> Koopsom ontgrendeld
              </span>
              <span className="inline-flex items-center gap-2">
                <StatusDot tone="mutation" pulse /> Nieuwe mutatie
              </span>
              <span className="inline-flex items-center gap-2">
                <StatusDot tone="neutral" /> Neutraal
              </span>
            </div>
          </div>
        </Surface>
      </div>

      {/* 4. Inputs & Feedback */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Surface className="overflow-hidden">
          <SurfaceHeader
            title="Inputs (16px iOS no-zoom)"
            description="Automatisch 16px op mobiel om Safari viewport-zoom te voorkomen."
          />
          <div className="space-y-4 p-5 sm:p-6">
            <div>
              <FieldLabel htmlFor="ds-input">Bedrijfsnaam</FieldLabel>
              <Input
                id="ds-input"
                placeholder="Bijv. Hessing Vastgoed Advies B.V."
              />
            </div>
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Zoek stad, wijk, postcode of adres..."
            />
          </div>
        </Surface>

        <Surface className="overflow-hidden">
          <SurfaceHeader title="FeedbackBanner & EmptyState" />
          <div className="space-y-3 p-5 sm:p-6">
            <FeedbackBanner
              type="success"
              variant="card"
              message="Amsterdam opgeslagen in Mijn Omgeving."
            />
            <FeedbackBanner
              type="error"
              variant="card"
              message="Saldo te laag voor deze selectie."
            />
            <EmptyState
              title="Geen resultaten"
              description="Consistente lege status over alle schermen."
              className="rounded-xl border border-dashed border-slate-200 py-6"
            />
          </div>
        </Surface>
      </div>

      {/* 5. Ontwerpcontracten per Scherm */}
      <Surface className="mt-6 overflow-hidden">
        <SurfaceHeader
          title="Schermcontracten (Mobile · Tablet · Desktop)"
          count={SCREEN_DESIGN_CONTRACTS.length}
        />
        <ul className="divide-y divide-slate-100">
          {SCREEN_DESIGN_CONTRACTS.map((spec) => (
            <li key={spec.route} className="space-y-2 p-5 sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900">
                  {spec.name}
                </span>
                <code className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
                  {spec.route}
                </code>
              </div>
              <div className="grid gap-3 pt-1 text-xs leading-relaxed text-slate-600 md:grid-cols-3">
                <div>
                  <span className="font-semibold text-slate-800">Mobiel: </span>
                  {spec.mobileLayout}
                </div>
                <div>
                  <span className="font-semibold text-slate-800">Tablet: </span>
                  {spec.tabletLayout}
                </div>
                <div>
                  <span className="font-semibold text-slate-800">Desktop: </span>
                  {spec.desktopLayout}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </Surface>

      <LegalFooter />
    </PageShell>
  );
}
