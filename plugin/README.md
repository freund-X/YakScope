# YakScope

**Map the yaks you've shaved** — a local-first project memory and visual build map of your AI coding conversations, git branches, Open Loops, verification checks, file collisions, and scope drift right inside Antigravity.

## What's Included

- **MCP App (`open_yakscope`)**: Interactive 3D/2D build map available in both the **side pane** (`aux_pane`, centered on the active conversation beacon) and the **left sidebar** (`global`, full-page project view). Includes:
  - **Product & Layers views**: Switch between product capabilities and engineering stack layers (`Frontend`, `Backend`, `Database`, `3D / Visuals`, `Tests`, `Infra & Config`, `Docs & Plan`).
  - **Open Loops**: Track buried AI recommendations, checklists, and partial completions across sessions (`open`, `partial`, `implemented`, `verified`, `deferred`, `dismissed`).
  - **Implementation & Verification tracking**: Separate `Review`, `Tests`, and `Acceptance` checks with automatic **Stale** invalidation when newer edits or commits occur.
  - **Continue in Antigravity**: Editable handoff briefs pre-filled with conversations, decisions, affected files, Open Loops, and check status.
  - **Nested subagent rollups & Diagnostics**: Deduplicated subagent file contributions rolled into their originating conversation with expandable inspection, plus coverage and hook diagnostics.
- **Optional Product Memory Tools (`yakscope_get_pending_analysis`, `yakscope_save_memory_analysis`)**: Opt-in, model-visible MCP tools that let your signed-in Antigravity session group conversations by product capability, infer work categories (`feature`, `supporting`, `side`, `admin`), summarize intent/impact, and extract or partially resolve Open Loops — with zero external API keys. Both tools enforce server-side opt-in, pause, UTC daily limit, bounded excerpt, and separate historical-backfill consent checks.
- **Skill (`/yakscope`)**: Guides the agent to refresh local conversation metadata via `scripts/sync-conversations.mjs`, open YakScope for the active workspace or the bundled *Daytrip* sample map, and run optional Product Memory passes when enabled.
- **Lifecycle Hooks (`hooks.json`)**: Lightweight local hooks (`SessionStart`, `PostToolUse`, `Stop`) that log workspace session activity, edited file paths, git commands, and local test/build command runs (`test_run`) locally as you work.

## Requirements

- **Node.js 20+** available on `PATH`
- **Antigravity** desktop app or IDE
- **Git** *(optional)* — enables branch/commit/merge correlation and repo-tracked `.yakscope/` storage

## Usage

Ask your agent or click a starter prompt chip:

- *"Open YakScope to map this repository's conversations and branches"*
- *"Show which active threads touched the same files in YakScope"*
- *"Open the YakScope sample map (Daytrip) to preview the workflow"*

You can also invoke `/yakscope` in chat, or launch **YakScope** directly from the side pane **+** menu or the left sidebar.

## Privacy & Local-Only Data Storage

- **100% local execution**: YakScope makes zero external network requests and performs zero telemetry or source-code egress.
- **Loopback metadata only**: Lifecycle hooks and the sync script record events locally under `${PLUGIN_DATA}/telemetry/` and opportunistically query Antigravity's local loopback `ANTIGRAVITY_LS_ADDRESS` ConversationService to mirror sidebar titles and conversation IDs.
- **Local-first graph storage**:
  - **Default (all workspaces, including git repos)**: Stored locally outside your repository under Antigravity's plugin data directory (`${PLUGIN_DATA}/graphs/<hash>/`).
  - **Opt-in repo-tracked mode**: Toggle **Repo (`.yakscope/`)** in Settings to persist `.yakscope/graph.json` and `.yakscope/config.json` inside a git repository for team sharing (raw hook telemetry always stays local in `${PLUGIN_DATA}`).
- **Optional AI Product Memory (off by default)**: Requires no YakScope backend or separate API key. When explicitly enabled in Settings, bounded conversation excerpts are analyzed only through your signed-in Antigravity session — with configurable daily caps, pause/resume, one-click clear-memory controls, and separate consent for historical conversations.
- **Fail-open behavior**: Hooks always exit `0` and emit `{}` without blocking tool calls or modifying permissions.

## Support & License

- **Issues & Support**: [github.com/freund-X/YakScope/issues](https://github.com/freund-X/YakScope/issues)
- **Website & Sample Demo**: [yakscope.com](https://yakscope.com)
- **Source Code**: [github.com/freund-X/YakScope](https://github.com/freund-X/YakScope)
- **License**: Apache-2.0 (`LICENSE`)

## Manual / Direct-Download Installation

If you installed from the standalone release archive (`yakscope-antigravity-plugin-v*.zip`) instead of the Marketplace:

- **macOS / Linux:** `chmod +x install.sh && ./install.sh` *(or `node install.mjs`)*
- **Windows (PowerShell):** `.\install.ps1` *(or `node install.mjs`)*
- **Custom / workspace directory:** `node install.mjs --dir /path/to/plugins/yakscope`
- **Uninstall:** `node install.mjs --uninstall` *(preserves local data in `plugin_data/yakscope`)*
