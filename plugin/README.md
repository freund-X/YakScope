# YakScope

**Map the yaks you've shaved** — an interactive build map of your AI coding conversations, git branches, file collisions, and scope drift right inside Antigravity.

## What's Included

- **MCP App (`open_yakscope`)**: Interactive architectural transit map available in both the **side pane** (`aux_pane`, centered on the active conversation beacon) and the **left sidebar** (`global`, full-page project view).
- **Skill (`/yakscope`)**: Guides the agent to refresh local conversation metadata via `scripts/sync-conversations.mjs` and open YakScope for the active workspace or the bundled *Daytrip* sample map.
- **Lifecycle Hooks (`hooks.json`)**: Lightweight local hooks (`SessionStart`, `PostToolUse`, `Stop`) that log workspace session activity, edited file paths, and git commands locally as you work.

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
- **Graph storage**:
  - **Git repositories**: Stored portably in `.yakscope/graph.json` and `.yakscope/config.json` (raw hook telemetry stays local in `${PLUGIN_DATA}`).
  - **Non-git folders**: Stored locally in Antigravity's plugin data directory (`${PLUGIN_DATA}`).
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
