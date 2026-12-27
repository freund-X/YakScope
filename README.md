# YakScope

**YakScope** is a visual map of your AI coding conversations. Follow a feature from its first prompt to the branch that shipped — and spot every detour, shared-file collision, and abandoned experiment along the way.

---

## Architecture Overview

| Path | Contents |
| --- | --- |
| [`plugin/`](plugin/) | Antigravity plugin manifest (`plugin.json`), MCP config (`mcp_config.json`), lifecycle hooks (`hooks.json`), skill (`skills/yakscope/SKILL.md`), and user README. |
| [`server/`](server/) | TypeScript MCP server (`index.ts`), Antigravity client (`antigravity.ts`), git scanner (`git.ts`), transcript indexer (`transcripts.ts`), storage (`storage.ts`), and shared helpers (`shared.ts`). |
| [`hooks/`](hooks/) | Fail-open lifecycle hook (`record.ts`) tracking session starts, edited files, and git activity. |
| [`src/`](src/) | Shared TypeScript core (`src/core/`), themes (`src/themes.ts`), 3D/2D map renderer (`src/scene.ts`), MCP App bridge (`src/mcp-bridge.ts`), UI (`src/ui.ts`), landing page (`src/landing.ts`), and bundled *Daytrip* sample data (`src/sample/`). |
| [`scripts/`](scripts/) | Dual Vite + esbuild build script (`build.mjs`), local plugin installer (`install-plugin.mjs`), and conversation sync helper (`sync-conversations.ts`). |
| [`tests/`](tests/) | Unit and integration tests covering layout, reconciliation, guardrails, hooks, transcript scanning, and the MCP server. |
| [`brand/`](brand/) | Official YakScope brand marks, palette, scenes, and self-hosted OFL fonts (`DM Sans`, `Space Mono`). |
| [`docs/`](docs/) | Architecture notes ([`PROJECT_CONTEXT.md`](docs/PROJECT_CONTEXT.md)) and brand assessment ([`BRAND_ASSESSMENT.md`](docs/BRAND_ASSESSMENT.md)). |

---

## Prerequisites

- **Node.js 20+**
- **npm**
- **Git** (optional, enables branch/commit/diff correlation and repo-tracked `.yakscope/` storage)

---

## Development

```bash
npm install
npm run dev            # start local Vite dev server on http://localhost:5173
npm run build          # typecheck + build web landing, MCP App, and minified Node bundles
npm test               # run unit and integration test suite
npm run install:plugin # install built plugin into ~/.gemini/config/plugins/yakscope
npm run package:plugin # build dist/release/yakscope-antigravity-plugin-v<version>.zip + .sha256
npm run release:plugin # run build, test, and package:plugin
```

## Direct-Download Plugin Install

Download and extract `yakscope-antigravity-plugin-v<version>.zip` from a GitHub Release (or [yakscope.com](https://yakscope.com)), then run:

- **macOS / Linux:** `chmod +x install.sh && ./install.sh` *(or `node install.mjs`)*
- **Windows (PowerShell):** `.\install.ps1` *(or `node install.mjs`)*
- **Manual copy:** place the extracted `yakscope/` folder at `~/.gemini/config/plugins/yakscope/` (`%USERPROFILE%\.gemini\config\plugins\yakscope\` on Windows).

Tagging a commit `v*` triggers [`.github/workflows/release-plugin.yml`](.github/workflows/release-plugin.yml) to build, test, package, and publish the zip + SHA-256 checksum to the GitHub Release.

`npm run build` produces:

- `dist/index.html` — standalone landing page, early-access plugin download section, & interactive *Daytrip* sample map
- `dist/downloads/yakscope-antigravity-plugin-v<version>.zip` (+ `.sha256`) — direct website download synced automatically from `dist/release/`
- `dist/app/app.html` — lean self-contained MCP App HTML served at `ui://yakscope/app.html`
- `dist/server/index.mjs` — bundled MCP server
- `dist/hooks/record.mjs` — bundled lifecycle hook
- `dist/scripts/sync-conversations.mjs` — bundled conversation cache sync script

*Note: **Daytrip** is a bundled sample project used for previews and first-run fallbacks.*
