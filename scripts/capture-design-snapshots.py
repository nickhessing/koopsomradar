#!/usr/bin/env python3
"""
KoopsomRadar — Multi-Screen Design Snapshot Generator
Legt responsieve visuele referenties vast voor Mobile (390x844), Tablet (768x1024)
en Desktop (1440x900) in docs/design-system/snapshots/.
"""

import os
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("DESIGN_SNAPSHOT_URL", "http://localhost:3000")
OUT_DIR = Path(__file__).resolve().parent.parent / "docs" / "design-system" / "snapshots"

VIEWPORTS = {
    "mobile": {"width": 390, "height": 844},
    "tablet": {"width": 768, "height": 1024},
    "desktop": {"width": 1440, "height": 900},
}

ROUTES = [
    ("kaart", "/", 3000),
    ("dashboard", "/dashboard", 2500),
    ("prijzen", "/prijzen", 800),
    ("facturen", "/dashboard/facturen", 800),
    ("instellingen", "/dashboard/instellingen", 800),
    ("meldingen", "/dashboard/meldingen", 800),
    ("design-system", "/design-system", 800),
]


def main() -> int:
    errors: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=[
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--enable-webgl",
                "--ignore-gpu-blocklist",
            ],
        )

        for vp_name, vp_size in VIEWPORTS.items():
            vp_dir = OUT_DIR / vp_name
            vp_dir.mkdir(parents=True, exist_ok=True)
            page = browser.new_page(viewport=vp_size)
            page.on("pageerror", lambda e, v=vp_name: errors.append(f"[{v}] PAGEERROR: {e}"))
            page.on(
                "console",
                lambda m, v=vp_name: errors.append(f"[{v}] CONSOLE: {m.text}")
                if m.type == "error"
                else None,
            )
            page.on(
                "response",
                lambda r, v=vp_name: errors.append(f"[{v}] HTTP {r.status}: {r.url}")
                if r.status >= 400 and r.url.startswith(BASE_URL)
                else None,
            )

            for slug, route, wait_ms in ROUTES:
                page.goto(f"{BASE_URL}{route}", wait_until="networkidle")
                page.wait_for_timeout(wait_ms)
                target = vp_dir / f"{slug}.jpg"
                page.screenshot(path=str(target), type="jpeg", quality=82)
                print(f"Saved {vp_name}/{slug}.jpg")

            # Extra mobiel & desktop referentie: open AreaPanel (Jordaan wijk bottom-sheet vs card)
            if vp_name in ("mobile", "desktop"):
                page.goto(f"{BASE_URL}/", wait_until="networkidle")
                page.wait_for_timeout(2500)
                search = page.locator("#pdok-address-search")
                search.click()
                page.wait_for_timeout(400)
                page.locator("#pdok-option-1").click()  # Jordaan wijk
                page.wait_for_timeout(2200)
                page.screenshot(
                    path=str(vp_dir / "kaart-gebied-sheet.jpg"),
                    type="jpeg",
                    quality=82,
                )
                print(f"Saved {vp_name}/kaart-gebied-sheet.jpg")

            page.close()

        browser.close()

    if errors:
        print("ERRORS:", errors, file=sys.stderr)
        return 1

    print("All responsive design snapshots captured cleanly with 0 errors.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
