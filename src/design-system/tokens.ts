/**
 * =============================================================================
 * KoopsomRadar — Central Design System Tokens & Responsive Screen Contracts
 * =============================================================================
 * Single source of truth voor breakpoints, schermprofielen, spacing, touch
 * targets, typografie en z-index lagen over alle viewports (Mobile -> Wide).
 */

export const BREAKPOINTS = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  "2xl": 1536,
} as const;

export interface ScreenViewportProfile {
  id: string;
  label: string;
  device: string;
  width: number;
  height: number;
  category: "mobile" | "tablet" | "desktop";
  navigationPattern: "bottom-tabs" | "top-bar";
  mapPanelPattern: "bottom-sheet" | "floating-card";
  dashboardPattern: "list-map-toggle" | "split-screen";
}

export const COMMON_SCREEN_PROFILES: readonly ScreenViewportProfile[] = [
  {
    id: "mobile-compact",
    label: "Compact Mobile",
    device: "iPhone SE / 13 mini",
    width: 375,
    height: 812,
    category: "mobile",
    navigationPattern: "bottom-tabs",
    mapPanelPattern: "bottom-sheet",
    dashboardPattern: "list-map-toggle",
  },
  {
    id: "mobile-standard",
    label: "Standard Mobile",
    device: "iPhone 15 / 16 / Pixel",
    width: 390,
    height: 844,
    category: "mobile",
    navigationPattern: "bottom-tabs",
    mapPanelPattern: "bottom-sheet",
    dashboardPattern: "list-map-toggle",
  },
  {
    id: "mobile-large",
    label: "Large Mobile",
    device: "iPhone 16 Pro Max",
    width: 430,
    height: 932,
    category: "mobile",
    navigationPattern: "bottom-tabs",
    mapPanelPattern: "bottom-sheet",
    dashboardPattern: "list-map-toggle",
  },
  {
    id: "tablet-portrait",
    label: "Tablet Portrait",
    device: "iPad / iPad Air",
    width: 768,
    height: 1024,
    category: "tablet",
    navigationPattern: "top-bar",
    mapPanelPattern: "floating-card",
    dashboardPattern: "list-map-toggle",
  },
  {
    id: "laptop",
    label: "Laptop",
    device: "MacBook Air 13\"",
    width: 1280,
    height: 800,
    category: "desktop",
    navigationPattern: "top-bar",
    mapPanelPattern: "floating-card",
    dashboardPattern: "split-screen",
  },
  {
    id: "desktop",
    label: "Desktop",
    device: "Standard Desktop Monitor",
    width: 1440,
    height: 900,
    category: "desktop",
    navigationPattern: "top-bar",
    mapPanelPattern: "floating-card",
    dashboardPattern: "split-screen",
  },
] as const;

export const LAYOUT_METRICS = {
  topNavHeightPx: 56,
  mobileBottomNavHeightPx: 64,
  subnavHeightPx: 44,
  minTouchTargetPx: 44,
  sidebarWidthDesktopPx: 396,
  floatingPanelWidthPx: 348,
  pageMaxWidthPx: 1024,
} as const;

export const Z_INDEX = {
  mapCanvas: 0,
  mapControls: 20,
  mapSearchAndToasts: 30,
  responsiveSheet: 35,
  topNav: 40,
  mobileBottomNav: 45,
  dropdown: 50,
} as const;

export const SEMANTIC_COLORS = {
  canvas: "#ffffff",
  canvasSubtle: "#fafafa",
  inkPrimary: "#0f172a",
  inkSecondary: "#475569",
  inkMuted: "#94a3b8",
  borderHairline: "rgba(226, 232, 240, 0.8)",
  signalFollowed: "#2563eb",
  signalUnlocked: "#15803d",
  signalMutation: "#f59e0b",
  signalDanger: "#dc2626",
} as const;

export interface ScreenDesignContract {
  route: string;
  name: string;
  mobileLayout: string;
  tabletLayout: string;
  desktopLayout: string;
  uxComponentsUsed: readonly string[];
}

export const SCREEN_DESIGN_CONTRACTS: readonly ScreenDesignContract[] = [
  {
    route: "/",
    name: "Kadastrale Kaart & Gebiedszoeker",
    mobileLayout:
      "Full-bleed 100dvh kaart, full-width zoekbalk bovenaan, compacte bedieningspil, Apple Maps ResponsiveSheet bottom-sheet bij selectie en duim-navigatie onderaan.",
    tabletLayout:
      "Full-bleed kaart met zwevende zoekbalk links, bedieningspil + zwevend paneel rechtsboven en top-bar navigatie.",
    desktopLayout:
      "Full-bleed kaart (100% viewport zonder open paneel), progressive disclosure zijpaneel rechts (348px) en ruime whitespace.",
    uxComponentsUsed: [
      "AddressSearch",
      "ResponsiveSheet",
      "Button",
      "StatusDot",
      "FeedbackBanner",
      "LegalFooter",
    ],
  },
  {
    route: "/dashboard",
    name: "Mijn Omgeving — Portefeuille",
    mobileLayout:
      "Airbnb-patroon met Lijst | Kaart SegmentedControl: 100% scrollbare portefeuillelijst OF 100% interactieve kaart met zwevende terug-naar-lijst knop.",
    tabletLayout:
      "Ruime Lijst | Kaart wisselweergave met horizontale subnavigatie en volledige touch-ergonomie.",
    desktopLayout:
      "Split-screen: 396px redactionele portefeuillelijst links + live PostGIS/GPU kaart met gebiedsgrenzen rechts.",
    uxComponentsUsed: [
      "DashboardSubnav",
      "SegmentedControl",
      "FilterPills",
      "SearchInput",
      "StatusDot",
      "FeedbackBanner",
      "EmptyState",
      "LegalFooter",
    ],
  },
  {
    route: "/dashboard/meldingen",
    name: "Mutatie-meldingen & E-mailupdate",
    mobileLayout:
      "Enkelkoloms gestapelde Surface-kaarten met 44px actieknoppen en veilige ondermarge boven de mobiele tabbalk.",
    tabletLayout:
      "Enkelkoloms met ruime padding en volledige voorbeeldweergave van de dagelijkse overzichtsmail.",
    desktopLayout:
      "2-koloms grid: in-app meldingen links, dagelijkse e-mailupdate voorbeeld rechts.",
    uxComponentsUsed: [
      "PageShell",
      "PageHeader",
      "Surface",
      "SurfaceHeader",
      "Button",
      "FeedbackBanner",
      "LegalFooter",
    ],
  },
  {
    route: "/dashboard/facturen",
    name: "Facturen & Credit-historie",
    mobileLayout:
      "Mobiele factuurkaarten zonder horizontaal scrollen + directe PDF-downloadknoppen (44px) en compacte credit-tijdlijn.",
    tabletLayout:
      "Responsieve hairline-tabel met tabular-nums bedragen en directe PDF-acties.",
    desktopLayout:
      "Volledige B2B facturentabel met snapshot-details en credit-historie kaart.",
    uxComponentsUsed: [
      "PageShell",
      "PageHeader",
      "Surface",
      "SurfaceHeader",
      "Button",
      "EmptyState",
      "LegalFooter",
    ],
  },
  {
    route: "/dashboard/instellingen",
    name: "Facturatieprofiel & Abonnement",
    mobileLayout:
      "Enkelkoloms formulier met 16px invoervelden (voorkomt iOS Safari auto-zoom) en abonnementskaart eronder.",
    tabletLayout:
      "2-koloms formuliervelden boven abonnementskaart met ruime witruimte.",
    desktopLayout:
      "3-koloms grid: 2 kolommen zakelijke factuurgegevens + 1 kolom abonnementsbeheer.",
    uxComponentsUsed: [
      "PageShell",
      "PageHeader",
      "Surface",
      "SurfaceHeader",
      "Input",
      "FieldLabel",
      "Button",
      "FeedbackBanner",
      "LegalFooter",
    ],
  },
  {
    route: "/prijzen",
    name: "Prijzen & Credits",
    mobileLayout:
      "Volledig gestapelde donkere Pro-kaart + losse bundelkaarten met 44px primaire knoppen.",
    tabletLayout:
      "Pro-banner + 3-koloms bundelgrid met gelijke kaarthoogte.",
    desktopLayout:
      "Ruime editorial prijspagina (max-w-5xl) met Pro-highlight en 3 losse creditbundels.",
    uxComponentsUsed: [
      "PageShell",
      "PageHeader",
      "Surface",
      "Button",
      "FeedbackBanner",
      "LegalFooter",
    ],
  },
] as const;
