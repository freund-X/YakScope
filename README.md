# YakScope

**YakScope** is a 3D map of your AI coding conversations. Follow a feature from its first prompt to the branch that shipped — and spot every detour, shared-file collision, and abandoned experiment along the way.

> **Status:** **Phase 0.5 complete.** Rebranded from *Yakstack* to **YakScope** (`.yakscope/`), wired with the official brand kit palette, self-hosted OFL fonts (`DM Sans` + `Space Mono`), dark/light yak marks, optimized 3-act scenes, and an interactive yak-shaving hero stage.

---

## Workspace Map

| Path | Contents |
| --- | --- |
| [`brand/`](file:///c:/TasusBuilds/YakScope/brand) | Official YakScope brand kit masters (`START-HERE.html`, `palette.json`, `marks/`, `scenes/`, `type/`). |
| [`docs/PROJECT_CONTEXT.md`](file:///c:/TasusBuilds/YakScope/docs/PROJECT_CONTEXT.md) | Full product context, architecture decisions, roadmap, and Phase 0.5 completion status. |
| [`docs/BRAND_ASSESSMENT.md`](file:///c:/TasusBuilds/YakScope/docs/BRAND_ASSESSMENT.md) | Visual, strategic, and technical evaluation of the YakScope brand kit. |
| [`.yakscope/`](file:///c:/TasusBuilds/YakScope/.yakscope) | Portable repo-tracked graph schema & sample project data (*Daytrip* — collaborative weekend trip planner). |
| [`src/`](file:///c:/TasusBuilds/YakScope/src) | TypeScript/CSS source (interactive YakScope landing page + dark `#090C15` 3D Explorer). |
| [`dist/index.html`](file:///c:/TasusBuilds/YakScope/dist/index.html) | Self-contained single-file bundle ready for preview and Phase 1 MCP App packaging. |
| `YakScope-Brand.zip` | Original uploaded brand archive (kept intact as backup). |

---

## Quick Links

- **Brand field guide:** Open [`brand/START-HERE.html`](file:///c:/TasusBuilds/YakScope/brand/START-HERE.html) in a browser for the official overview.
- **Project context & roadmap:** [`docs/PROJECT_CONTEXT.md`](file:///c:/TasusBuilds/YakScope/docs/PROJECT_CONTEXT.md)
- **Brand assessment:** [`docs/BRAND_ASSESSMENT.md`](file:///c:/TasusBuilds/YakScope/docs/BRAND_ASSESSMENT.md)

---

## Running Locally (When Code Work Resumes)

`node_modules/` was intentionally skipped during migration to keep the copy clean and lightweight. When ready to run or modify the app:

```powershell
npm install
npm run dev      # starts local Vite dev server on http://localhost:5173
npm run build    # typechecks (tsc --noEmit) and builds single-file dist/index.html
```

*Note: **Daytrip** is a sample project bundled for the prototype. Live agent connections (Antigravity, Claude Code, Codex) are planned for Phases 1–2.*
