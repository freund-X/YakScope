# YakScope — Brand Kit Assessment

*Assessed on 2026-12-25 from the unpacked [`brand/`](file:///c:/TasusBuilds/YakScope/brand) kit (`YakScope-Brand.zip`). Includes visual inspection of all three scene PNGs at high resolution, SVG source inspection, palette audit, font license verification, and fit analysis against the Phase 0 codebase.*

---

## Executive Verdict

**Strong, cohesive, product-ready brand direction — a clear upgrade over `Yakstack`.**
The name, mascot, three-act visual story, palette polarity, and self-hosted OFL typography all reinforce the exact product problem (AI coding detours) with rare restraint and humor. Before wiring it into code (**Phase 0.5**), there are **4 concrete technical/asset catches** worth fixing so the brand scales crisply across web, GitHub, and sandboxed Antigravity MCP App iframes.

| Dimension | Rating | Summary |
| --- | --- | --- |
| Name & Positioning | **Excellent** | Double meaning (*scope creep* + *optical scope/lens*) ties directly to the glasses mascot. |
| Visual Story & Scenes | **Excellent** | Remarkable cross-scene consistency across all 3 acts; natural alternation and copy zones. |
| Color Palette | **Strong** | Exact bridge to the `#090C15` dark 3D Explorer; minor violet overlap with `spike` nodes. |
| Typography & Licensing | **Excellent** | Self-hosted SIL OFL 1.1 `DM Sans` (variable) + `Space Mono` (400) — zero CDN/CSP headaches. |
| SVG Marks & Assets | **Needs Prep** | Embedded 50 KB base64 font inside `<text>` SVGs, missing dark-mode standalone yak, 6.8 MB PNGs. |
| Voice & Product Honesty | **Excellent** | Smart split between mascot humor and plain product labels; clear *sample* / *planned* rules. |

---

## 1. Name & Strategic Positioning

- **`YakScope` beats `YakStack`:**
  - *YakStack* nodded to "tech stack," which felt generic in developer tooling and carried naming conflicts.
  - **`YakScope`** nails both halves of the product: **scope creep** (the problem) and **an optical lens/scope** (seeing hidden topology across coding threads). The violet glasses make that metaphor effortless without explaining it.
- **Canonical casing:** Keep **`YakScope`** (capital `Y` and `S`) everywhere in plain text, UI headers, package descriptions, and docs (note: avoid drifting into `Yakscope` or `yakscope` in prose).

---

## 2. Color System & Explorer Compatibility

Tokens from [`brand/palette.json`](file:///c:/TasusBuilds/YakScope/brand/palette.json):

| Token | Hex | Brand Role | Phase 0 Compatibility |
| --- | --- | --- | --- |
| **Ink** | `#171329` | Headlines & body on light surfaces | Replaces warm espresso `#181512` cleanly with crisp high contrast on `#FAF9FF`. |
| **Scope violet** | `#662BDF` | Punchlines, primary CTAs on light surfaces | Distinct, energetic brand anchor; verify WCAG AA (`>= 4.5:1`) for small white text on violet buttons (it passes easily at ~7.2:1). |
| **Lens lilac** | `#BBA2FF` | Story highlights & accents on dark surfaces | Strong contrast on `#090C15` (~8.5:1). |
| **Alpine sky** | `#ACD7FF` | Daylight atmosphere / light accents | Pairs naturally with `hero.png` and `shaved.png`. |
| **Midnight** | `#090C15` | Dark sections & product UI shell | **Near-exact match** to the existing Explorer background (`#090c13` — just 2 blue channels apart). |
| **Snow** | `#FAF9FF` | Light editorial background | Cool crisp white-violet tint replacing warm raw-wool `#f2ede2`. |

**Watch-out — Semantic color overlap inside the 3D map:**
The brand guide rightly says: *"On the map, reserve gold, cyan, violet, emerald, coral and slate for work types."* Right now the 3D Explorer uses `#b295ff` for `spike` (experiment) nodes, which is visually close to brand **Lens lilac** (`#BBA2FF`). Inside the dark Explorer UI:
- Keep **brand chrome** restrained (Ink/Snow/Midnight + subtle `Scope violet` or neutral glass borders), and
- Avoid putting bright `#BBA2FF` chrome badges near `spike` stations so users don't confuse brand UI highlights with the `Spike` node role.

---

## 3. Logo Marks & Technical SVG Inspection

Inspected files in [`brand/marks/`](file:///c:/TasusBuilds/YakScope/brand/marks):

- **`yak.svg`** (`835 B`, `viewBox="0 0 84 70"`): Crisp, geometric, instantly readable silhouette down to favicon scale.
- **`YakScope-ink.svg`** (`50,476 B`, `424×88`): Wordmark + yak head for light backgrounds.
- **`YakScope-light.svg`** (`50,551 B`, `424×88`): Reversed white wordmark + yak head inside a `#ffffff` rounded-square badge (`rx="26"`) for dark backgrounds.

### Concrete Technical Catches
1. **50 KB font-embedded `<text>` SVGs (P0):**
   Both `YakScope-ink.svg` and `YakScope-light.svg` embed a full base64-encoded `DM Sans` `.woff2` inside `<style>` and render `"YakScope"` as live `<text font-weight="930" letter-spacing="-4">`.
   - **Risk:** Some strict SVG renderers (GitHub README proxies, social scrapers, Safari `<img src>` edge cases, and restrictive MCP App CSP policies) strip or ignore `<style>@font-face` inside external SVGs — falling back to `Arial` and breaking kerning/weight. Plus, each logo is **50 KB** instead of **~2–3 KB**.
   - **Fix:** Convert the `"YakScope"` text to outlined vector `<path>` curves in Figma/Illustrator/FontForge. Keep the original live-text SVGs as masters if desired, and ship outlined versions for production.
2. **Missing standalone dark-mode yak mark & icon kit (P1):**
   - `YakScope-light.svg` wraps the dark `#171329` yak head inside a white rounded-square tile so it reads on `#090C15` — that looks good, though a subtle border/glow check at small sizes is worthwhile.
   - However, standalone **`yak.svg`** (meant for `< 120 px` per the guide) only has a `#171329` fill — it will **vanish on dark Midnight (`#090C15`) headers, dark browser tabs, and Antigravity dark-mode sidebars**.
   - **Fix:** Add `yak-light.svg` (or `yak-tile.svg` matching the white rounded-square badge used in `YakScope-light.svg`), plus `favicon.svg` / `apple-touch-icon.png` (`180×180`) and an OG social share card (`1200×630`).
3. **Minor hex drift on glasses stroke (P2):**
   All three SVGs stroke the glasses with `#b09bff`, which is slightly darker/bluer than `palette.json`'s **Lens lilac** (`#BBA2FF`). Intentional or not, harmonize it (or document `#B09BFF` as the icon-only stroke token so small marks stay crisp on light surfaces).

---

## 4. Typography & Licensing

Files in [`brand/type/`](file:///c:/TasusBuilds/YakScope/brand/type):

- **`dmsans.woff2`** (`36,932 B`): Variable weight `100–1000`, **SIL Open Font License 1.1** (`dmsans-LICENSE.txt`).
- **`mono.woff2`** (`16,520 B`): Space Mono Regular `400`, **SIL Open Font License 1.1** (`mono-LICENSE.txt`).

**Assessment:** Huge practical win. Both fonts are **self-hosted and OFL-licensed**, which completely eliminates the current Phase 0 dependency on external Google Fonts CDN links (`Instrument Serif`, `DM Sans`, `IBM Plex Mono`, `Bricolage Grotesque`, etc.). That guarantees crisp, zero-FOUT rendering inside offline/sandboxed Antigravity MCP App iframes with strict CSP.

- **Small limitation to note:** `mono.woff2` includes weight `400` only (matching the guide's *"Space Mono 400"* direction). Avoid `font-weight: 600/700` on monospace tokens so browsers don't synthesize faux-bold glyphs.

---

## 5. Three-Act Scene Artwork Review

All three scenes in [`brand/scenes/`](file:///c:/TasusBuilds/YakScope/brand/scenes) are `1672×941` (`16:9` aspect), totaling **~6.78 MB** uncompressed PNGs.

| Scene | Size | Composition & Mood | Visual Inspection Notes |
| --- | --- | --- | --- |
| [`hero.png`](file:///c:/TasusBuilds/YakScope/brand/scenes/hero.png) | `2.32 MB` | **Daylight Meadow** — yak on right ~58%, open Alpine sky on left ~42% | Shaggy brown yak, translucent violet glasses, deadpan tired expression, purple enamel mug, open laptop with **4 crisp stickers** (purple pixel invader, smiley, `>_` terminal, flame). Left sky gives clean, high-contrast copy space for `#171329` Ink headlines. **Minor:** right horn tip sits close (~2%) to the top frame edge. |
| [`night.png`](file:///c:/TasusBuilds/YakScope/brand/scenes/night.png) | `2.30 MB` | **Midnight Tangle** — mirrored! Yak on left ~48%, deep starry sky on right ~52% | Remarkable character & sticker continuity! Horns and coat wrapped in violet yarn, yellow sticky notes stuck to fur, glowing brass lantern, **towering stack of 6 stained mugs** (+2 on ground), cool violet screen glow. Right starry sky bridges seamlessly into `#090C15` Midnight UI and the 3D Explorer. **Minor:** left horn tip sits ~2% from the top edge; yarn ball touches bottom-left edge. |
| [`shaved.png`](file:///c:/TasusBuilds/YakScope/brand/scenes/shaved.png) | `2.15 MB` | **After the Haircut** — yak back on right ~58%, open Alpine sky on left ~42% | Exact same meadow, ridge, purple mug, laptop, and stickers as `hero.png`, now cleanly shaved with piles of shorn fur around its hooves, tiny head tuft, wide startled eyes, and blushing cheeks. Instant visual punchline that works even at small sizes. **Minor:** top tip of the right horn clips right at the top frame edge (`y = 0`). |

### Craft & Responsive Notes
- **Strongest asset in the kit:** The character, lighting, glasses, mug, and 4 laptop stickers stay **uncannily consistent** across all three renders — it feels like a genuine animated film sequence rather than three disconnected AI images.
- **Asset weight catch (P0):** Keeping `2.15–2.32 MB` PNGs directly inside the web app or inlining them into the single-file `dist/index.html` MCP App bundle (which currently targets `< 1 MB` for snappy iframe loads) would bloat the bundle dramatically. **Keep the PNGs in `brand/scenes/` as archival masters**, and export **WebP/AVIF (or quality-82 JPEG) derivatives** at `1600px` wide (~120–250 KB each) for production use. Even better: keep the landing page scenes separate from the lean Explorer MCP App bundle so the side-pane tool stays ultra-fast!
- **Mobile (`390×844`) crop guidance:** Because each scene places the yak cleanly to one side (`hero`/`shaved` right; `night` left), naive `background-position: center` crops on portrait phones will slice either the mascot or the laptop. Use explicit focal positioning (`object-position: 72% 20%` for `hero`/`shaved`, `24% 20%` for `night`) or stack the artwork cleanly below the headline on narrow screens.

---

## 6. Voice, Copy & Product-Honesty Guardrails

From [`brand/START-HERE.html`](file:///c:/TasusBuilds/YakScope/brand/START-HERE.html):
- **Two-tier voice rule:** *"Let the yak take the joke. Use plain, specific language for every action that changes work."*
  - Playful / landing layer: *Shave the yak*, *Undo haircut*, *Frequently shaved questions*, *"You came to ship. You stayed to shave 17 yaks."*
  - Product / action layer: *Show shared files*, *Attach context to chat*, *Revive branch* (never cute labels on destructive or state-changing buttons).
- **Truthfulness guardrails:**
  1. Explicitly label **PulsePay** as a **sample project**.
  2. Explicitly label agent connections (**Antigravity, Claude Code, Codex**) as **planned** until real workspace ingestion is live.
- **Tension to resolve in Phase 0.5:** The current Phase 0 landing page (`index.html`) uses a dark moody alpine photograph + `Instrument Serif` italic + espresso footer. The official YakScope brand kit moves to a **bright daylight meadow → midnight tangle → bright shaved punchline** arc using **`DM Sans` 850 + `Space Mono` 400**, which is funnier, more ownable, and far better aligned with the mascot.

---

## 7. Prioritized Action Items (For Phase 0.5)

- **P0 (Before shipping brand assets in code):**
  1. Export **outlined-path** versions of `YakScope-ink.svg` and `YakScope-light.svg` (dropping each from `~50 KB` → `~2–3 KB` and removing `<style>@font-face` risk).
  2. Generate **compressed web derivatives** (WebP/AVIF/JPEG, ~120–250 KB each) from `brand/scenes/{hero,night,shaved}.png` while keeping the PNGs untouched as masters.
  3. Keep the heavy landing imagery **out** of the Antigravity MCP App side-pane bundle (`dist/index.html` for Phase 1) if we split entrypoints later.
- **P1 (Polish & completeness):**
  4. Add a standalone **dark-mode yak mark** (`yak-light.svg` or rounded-tile `yak-tile.svg`), plus `favicon.svg`, `apple-touch-icon.png` (`180×180`), and an OG share card (`1200×630`).
  5. Audit Explorer UI chrome so brand `Scope violet` / `Lens lilac` never visually collides with `spike` nodes (`#b295ff`) on the 3D map.
  6. Add explicit **sample project** (*PulsePay*) and **planned agent connections** copy during the Phase 0.5 landing update.
- **P2 (Nice-to-have consistency):**
  7. Harmonize glasses stroke `#b09bff` vs. `Lens lilac` `#BBA2FF` (or document `#B09BFF` explicitly as the mark stroke token).
  8. Add a `10px–20px` top bleed buffer when exporting framed card crops of `hero.png`, `night.png`, and `shaved.png` so the horn tips have breathing room.
