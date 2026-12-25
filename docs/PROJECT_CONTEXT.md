# YakScope — Project Context & Architecture Record

*Migrated from conversation [3D Project Mind Map Brainstorm](conversation://640bb201-b25b-42ce-9e6b-f9040fdaf415) (`640bb201-b25b-42ce-9e6b-f9040fdaf415`) on 2026-12-25. Original scratch backup remains untouched at `C:\Users\tarun\.gemini\antigravity\scratch\project-mind`.*

---

## 1. Naming History & Canonical Brand

| Stage | Name | Reason for Change |
| --- | --- | --- |
| Initial concept | **Project Mind** | Working codename during brainstorming and early Phase 0 prototype. |
| First rebrand | **Yakstack** | Paired with yak-shaving copy and landing page experiment. |
| **Canonical name** | **YakScope** | Renamed from Yakstack due to naming conflicts. Domain: `yakscope.com`. |

- **Casing rule:** Always keep capital `Y` and `S` in plain text (`YakScope`).
- **One-line pitch (from brand guide):** *"YakScope is a 3D map of your AI coding conversations. Follow a feature from its first prompt to the branch that shipped."*
- **Hero hook:** *"You came to ship. You stayed to shave 17 yaks."*

---

## 2. Core Problem Statement

When building with AI coding agents (Antigravity, Claude Code, Codex, etc.):
- **Git** tracks *what landed in code*, not the exploratory conversations behind it.
- **Chat sidebars** track *flat chronological transcripts*, not project topology.
- Neither shows **what started as the roadmap**, **what spawned as scope creep**, **which side threads were killed mid-way**, or **which separate conversations secretly edited the same files**.

YakScope provides an on-demand 3D visual topology you can summon mid-conversation — and talk back to your active chat from.

---

## 3. Locked Product & Architecture Decisions

All decisions below were confirmed with the user during the brainstorm and Phase 0 builds:

1. **Hybrid Node Model (User-Toggleable):**
   - `Hybrid` (default): Conversation stations clustered inside extruded, translucent Feature platforms.
   - `Conversations`: Individual session stations only.
   - `Features`: High-level feature-platform zoom.
2. **In-Repo Portable Schema (Collaboration First):**
   - Graph state and config live inside the repository (currently `.yakstack/graph.json` and `.yakstack/config.json`; planned rename to `.yakscope/`).
   - Schema already includes `storageMode: "repo" | "local"` so an onboarding choice can support private machine-local storage if requested later.
3. **Manual Prune + Automatic Decay (Both):**
   - **Manual:** *Kill & Prune* with a 1-line tombstone note (plus *Revive branch* support).
   - **Automatic:** Idle **unmerged** branches decay into `dormant` (default `6` days) and `auto-ghost` (default `14` days), adjustable live via sliders.
4. **Winning Visual Paradigm — 3D Architectural Isometric Transit Map:**
   - Replaced the initial WebGL sphere-cloud neural cortex after visual exploration.
   - Uses **Three.js math/camera primitives** (`OrthographicCamera`, `OrbitControls`, `CatmullRomCurve3`, `CubicBezierCurve3`, `QuadraticBezierCurve3`, `Quaternion`) paired with a **DPR-capped (≤ 1.5) Canvas 2D vector painter**.
   - **Dynamic elevation (`h`):** Shipped/promoted work rises higher; decaying/killed branches physically sink toward the `y = -75` survey datum grid with vertical dashed plumb-lines and sagging pruned tethers.
   - **Key visual elements:** Extruded beveled frosted-glass feature platforms, machined cylindrical stations, weighted lineage rails, arched dashed shared-code interchange arcs, clickable role legend, emerald file co-touch highlighting, and a cyan `YOU ARE HERE` light-beam beacon.
   - **Why this works for Antigravity:** Zero WebGL context loss issues inside iframes, crisp typography, and a compact single-file bundle.
5. **Zero-Cost Commercial Stack Only:**
   - `three` (MIT), `gsap` 3.13+ (free under Webflow's no-charge license, incl. `ScrollTrigger` / `SplitText` / `Flip`), `lenis` (MIT), `vite` + `vite-plugin-singlefile` (MIT), TypeScript.
   - Brand kit webfonts: self-hosted `DM Sans` and `Space Mono` (both **SIL Open Font License 1.1**).
6. **Honesty & Voice Guardrails (from `brand/START-HERE.html`):**
   - *Daytrip* (collaborative weekend trip planner, replacing the earlier fintech *PulsePay* example) must always be labeled as a **sample project**.
   - Production launch waits until YakScope ships for all three main coding agent environments (**Antigravity, Claude Code, Codex**), with **Grok Build** also tracked as a candidate target — do not show *"planned"* disclaimers in public UI copy.
   - Keep jokes aimed at the yak; use plain, specific labels for actions that change work (`Show shared files`, `Attach context to chat`, `Revive branch`).

---

## 4. Antigravity-First Integration Design

Planned packaging for **Phase 1**:
- **Plugin package:** Local Antigravity plugin with an **MCP App** (`ui://yakscope/app.html`) serving the self-contained single-file `dist/index.html`.
- **Two entrypoints:**
  - `aux_pane` (Side Pane): Summoned mid-conversation (e.g., *"open YakScope"*), centered on the active conversation's `YOU ARE HERE` beacon.
  - `global` (Sidebar): Full-screen bird's-eye view across the project.
- **Bidirectional loop:** Clicking stations in the map can call `updateModelContext` to inject concise node context pills directly into the user's next prompt.
- **Data ingestion:** Local `ConversationService` metadata + Git branch/merge/diff state mapped onto the portable `.yakscope/graph.json` schema.

---

## 5. Build Roadmap & Current Status

| Phase | Status | Scope |
| --- | --- | --- |
| **Phase 0** — Visual Prototype | **Complete** *(migrated verbatim)* | Standalone dual-view single-file bundle (`dist/index.html`, `488.58 kB` / `211.73 kB` gzipped): 4-section landing page + dark 3D Explorer modeling 28 days of sample project *PulsePay* (5 features, 18 conversations, 27 links). Verified in browser with 0 console errors across desktop (`1440×900`) and mobile (`390×844`). |
| **Admin / Migration** | **Complete** *(current state)* | Moved prototype & context to `c:\TasusBuilds\YakScope\`, unpacked `brand/`, completed brand assessment. Zero code edits made. |
| **Phase 0.5** — YakScope Brand & Code Pass | **Complete** *(current state)* | Renamed `.yakstack/` → `.yakscope/`, updated all `Yakstack` references to `YakScope`, integrated official `brand/` palette (`#171329`, `#662BDF`, `#BBA2FF`, `#ACD7FF`, `#090C15`, `#FAF9FF`), self-hosted OFL `DM Sans` + `Space Mono`, standalone dark/light yak marks, 3 optimized scenes, interactive yak-shaving hero + `LIVE SCOPE` telemetry card + ticker, and plain action labels. |
| **Phase 1** — Antigravity MCP App Plugin | **Next** | Wrap `dist/index.html` into an Antigravity MCP App with real `ConversationService` + Git ingestion and `updateModelContext` context pills. |
| **Phase 2** — Living Brain & Multi-Platform | Planned | Lifecycle `hooks.json` (`SessionStart` / `PostToolUse` / `Stop`), lazy semantic intent/edge classification, plus adapters for Claude Code and Codex. |

---

## 6. Pending Code Rebrand Checklist (Not Yet Executed)

When ready to begin code changes in **Phase 0.5**, update the following files:

- [ ] **Directory & Data Store:** Rename `.yakstack/` → `.yakscope/`.
  - [ ] `.yakscope/config.json` — set `"tool": "YakScope"`.
  - [ ] `.yakscope/graph.json` — verify schema metadata & sample-project flagging for *PulsePay*.
- [ ] **Build & Config:**
  - [ ] `package.json` — `"name": "yakscope"` (and update `package-lock.json` via `npm install`).
  - [ ] `tsconfig.json` — change `"include": ["src", ".yakstack"]` → `["src", ".yakscope"]`.
- [ ] **Application State & UI:**
  - [ ] `src/state.ts` — update imports from `../.yakstack/` → `../.yakscope/`; update MCP payload (`tool: 'YakScope'`, `schema: '.yakscope/graph.json'`).
  - [ ] `src/ui.ts` — update all `.yakstack/graph.json` strings and review action labels against brand guide (*plain, specific language*).
- [ ] **Brand Visuals, Typography & Assets:**
  - [ ] `index.html` — replace title, Google Fonts links (switch to self-hosted `brand/type/` `.woff2` fonts), navbar/footer copy, and SVG wordmarks/favicons.
  - [ ] `src/landing.ts` & `src/landing.css` — integrate `hero`, `night`, and `shaved` optimized scenes (replacing `src/assets/hero-yak.jpg`), apply `DM Sans` + `Space Mono`, apply `YakScope` palette (`#171329`, `#662BDF`, `#BBA2FF`, `#ACD7FF`, `#090C15`, `#FAF9FF`), update hover-inflate wordmark to `YakScope`, and add explicit *sample project* / *planned integrations* notes.
  - [ ] `src/styles.css` & `src/scene.ts` — align Explorer background `#090c13` → `#090C15` (`Midnight`), switch fonts to self-hosted `DM Sans` / `Space Mono`, and check contrast of brand violet vs. map `spike` node violet (see `docs/BRAND_ASSESSMENT.md`).
- [ ] **Cleanup:** Remove obsolete `src/assets/hero-yak.jpg` once replaced by the official brand scenes; run `npm install && npm run build` and repeat browser visual QA at `1440×900`, `540×820`, and `390×844`.
