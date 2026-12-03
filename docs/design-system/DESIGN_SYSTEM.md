# KoopsomRadar Design System & Mobile-First Architecture

Dit document is de centrale bron van waarheid voor het responsieve ontwerp, de mobiele UX-patronen, design tokens en de gedeelde UX Component Library van KoopsomRadar.

---

## 1. Architectuur & Governance

- **Tokens & Schermcontracten:** [`src/design-system/tokens.ts`](../../src/design-system/tokens.ts)
- **Centrale UX Component Library:** [`src/components/ui/index.ts`](../../src/components/ui/index.ts)
- **Interactieve Component Catalogus:** `/design-system` ([`src/app/design-system/page.tsx`](../../src/app/design-system/page.tsx))
- **Responsieve Visuele Referenties:** [`docs/design-system/snapshots/`](./snapshots/) (gegenereerd met `npm run design:snapshots`)

> **Regel:** Alle pagina's (`/` , `/dashboard`, `/dashboard/meldingen`, `/dashboard/facturen`, `/dashboard/instellingen`, `/prijzen`) importeren gedeelde UI-primitieven via `@/components/ui`. Wijzigingen in knoppen, invoervelden, sheets, banners of disclaimers worden centraal op één plek beheerd en werken direct door op elke pagina.

---

## 2. Schermprofielen & Breakpoint Matrix

| Profiel | Apparaatvoorbeeld | Viewport | Navigatie | Kaartpaneel | Portefeuille |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `mobile-compact` | iPhone SE / 13 mini | `375 × 812` | `MobileBottomNav` (duimzone) | `ResponsiveSheet` (Bottom Sheet) | `Lijst \| Kaart` toggle |
| `mobile-standard` | iPhone 15 / 16 / Pixel | `390 × 844` | `MobileBottomNav` (duimzone) | `ResponsiveSheet` (Bottom Sheet) | `Lijst \| Kaart` toggle |
| `mobile-large` | iPhone 16 Pro Max | `430 × 932` | `MobileBottomNav` (duimzone) | `ResponsiveSheet` (Bottom Sheet) | `Lijst \| Kaart` toggle |
| `tablet-portrait` | iPad / iPad Air | `768 × 1024` | `Navbar` (top bar) | `ResponsiveSheet` (Floating Card) | `Lijst \| Kaart` toggle |
| `laptop` | MacBook Air 13" | `1280 × 800` | `Navbar` (top bar) | `ResponsiveSheet` (Floating Card) | Split-screen (`396px` + kaart) |
| `desktop` | Standard Monitor | `1440 × 900` | `Navbar` (top bar) | `ResponsiveSheet` (Floating Card) | Split-screen (`396px` + kaart) |

---

## 3. Mobiele UX-Principes (Senior Mobile Standards)

1. **`100dvh` + `viewport-fit=cover` + `env(safe-area-inset-bottom)`**
   - Voorkomt dat iOS Safari of Android Chrome adresbalken of de home-indicator kaarten en knoppen afsnijden.
2. **Duimzone-navigatie (`MobileBottomNav`) op `< 768px`**
   - De 4 primaire bestemmingen (`Kaart`, `Portefeuille`, `Meldingen`, `Prijzen`) zitten onderaan binnen duimbereik (`h-16` + safe-area). De bovenbalk blijft op mobiel ultrarustig met alleen logo, meldingenbel en credits-saldo.
3. **Apple Maps Bottom Sheet (`ResponsiveSheet`)**
   - Zowel `AreaPanel` (stad, wijk, buurt, PC4, PC6) als `SelectionPanel` (geselecteerde percelen) gebruiken dezelfde `ResponsiveSheet`. Op mobiel schuift deze als bottom-sheet omhoog met een tikbare drag-handle (`48dvh` ↔ `76dvh`), terwijl `CadastralMap.fitBounds` automatisch extra onderpadding toepast zodat het gekozen gebied in het zichtbare bovenste kaartdeel blijft.
4. **Airbnb Lijst/Kaart-wissel op `/dashboard` (`< 1024px`)**
   - In plaats van een krappe 50/50 verticale splitsing op telefoons wisselen gebruikers soepel tussen 100% lijst en 100% kaart. Tikken op een gebied of perceel in de lijst vliegt direct naar de locatie op de kaart met een `← Lijst` knop linksboven.
5. **Geen horizontale tabellen & geen iOS auto-zoom**
   - Alle invoervelden (`Input`, `SearchInput`, `AddressSearch`) gebruiken `16px` op mobiel (zodat iOS Safari niet inzoomt bij focus) en schalen naar `13–14px` op desktop.
   - Facturen (`/dashboard/facturen`) tonen een compacte kaartenlijst op `< 768px` en een hairline-tabel op `>= 768px`.
   - Primaire interactie-elementen voldoen op mobiel aan ruime touch-targets (`h-10` / `h-11`).

---

## 4. Centrale UX Component Library (`src/components/ui/`)

| Component | Bestand | Verantwoordelijkheid |
| :--- | :--- | :--- |
| `Button`, `IconButton` | `src/components/ui/button.tsx` | Consistente varianten (`primary`, `emerald`, `amber`, `outline`, `secondary`, `ghost`, `destructive`) met mobiele touch-hoogtes. |
| `Badge`, `StatusDot` | `src/components/ui/badge.tsx` | Compacte labels en semantische kaart-statusstippen (`followed`, `unlocked`, `mutation`, `neutral`). |
| `Surface`, `SurfaceHeader` | `src/components/ui/surface.tsx` | Uniforme kaartcontainers (`card`, `floating`, `dark`, `subtle`) en sectiekoppen. |
| `Input`, `FieldLabel`, `SearchInput` | `src/components/ui/input.tsx` | 16px iOS no-zoom invoervelden met consistente focus- en wisknoppen. |
| `SegmentedControl`, `FilterPills` | `src/components/ui/segmented-control.tsx` | Lijst/Kaart switcher en horizontaal scrollbare filtertabs met `tabular-nums` tellers. |
| `FeedbackBanner` | `src/components/ui/feedback-banner.tsx` | Eén meldingencomponent voor `inline`, `card` en zwevende `toast` feedback. |
| `ResponsiveSheet` | `src/components/ui/responsive-sheet.tsx` | Expandable bottom-sheet op mobiel, zwevend zijpaneel (348px) op tablet/desktop. |
| `PageShell`, `PageHeader`, `EmptyState`, `LegalFooter` | `src/components/ui/page-shell.tsx` | Consistente paginastructuur, veilige mobiele ondermarge en uniforme juridische Kadaster/AVG-vermelding. |

---

## 5. Visuele Design Snapshots Vernieuwen

Start de app op poort `3000` en draai:

```bash
npm run design:snapshots
```

Dit script ([`scripts/capture-design-snapshots.py`](../../scripts/capture-design-snapshots.py)) genereert actuele screenshots van alle kernpagina's voor **Mobile (`390×844`)**, **Tablet (`768×1024`)** en **Desktop (`1440×900`)** in `docs/design-system/snapshots/`.
