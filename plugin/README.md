# YakScope Plugin for Antigravity

Map the yaks you've shaved — an interactive build map of your AI coding conversations, git branches, file collisions, and scope drift right inside Antigravity.

## What's Included

- **MCP App (`open_yakscope`)**: Interactive map in both the side pane (`aux_pane`) and full-page sidebar (`global`) views.
- **Lifecycle Hooks (`hooks.json`)**: Captures session starts, edited files, and git activity locally as you work.
- **Conversation Sync (`dist/scripts/sync-conversations.mjs`)**: Refreshes official sidebar titles and project conversation metadata before syncing.
- **Skill (`skills/yakscope/SKILL.md`)**: Guides the agent when you ask to open or inspect YakScope.

## Requirements

- **Node.js 20+** available on `PATH`
- **Antigravity** desktop app or IDE

## Installation (Direct Download)

Extract the release zip (`yakscope-antigravity-plugin-v*.zip`) and run the bundled installer:

- **macOS / Linux:** `chmod +x install.sh && ./install.sh` *(or `node install.mjs`)*
- **Windows (PowerShell):** `.\install.ps1` *(or `node install.mjs`)*
- **Custom / workspace directory:** `node install.mjs --dir /path/to/plugins/yakscope`
- **Uninstall:** `node install.mjs --uninstall` *(preserves local data in `plugin_data/yakscope`)*

### Manual Installation

Alternatively, copy the `yakscope/` folder so that `plugin.json` sits directly at:

- **macOS / Linux:** `~/.gemini/config/plugins/yakscope/plugin.json`
- **Windows (PowerShell):** `%USERPROFILE%\.gemini\config\plugins\yakscope\plugin.json`

Restart or refresh Antigravity if the plugin does not appear immediately under **Customizations / Plugins**.

## Usage

Ask your agent:

- *"Open YakScope to map this repository's conversations and branches"*
- *"Show which active threads touched the same files in YakScope"*
- *"Open the YakScope sample map (Daytrip) to preview the workflow"*

Or launch **YakScope** from the side pane **+** menu or left sidebar.

## Data Storage

- **Git repositories:** Stored portably in `.yakscope/graph.json` and `.yakscope/config.json` (telemetry stays local in `${PLUGIN_DATA}`).
- **Non-git folders:** Stored locally in Antigravity's plugin data directory (`~/.gemini/antigravity/plugin_data/yakscope/`).

For more information, visit [yakscope.com](https://yakscope.com) or [github.com/freund-X/YakScope](https://github.com/freund-X/YakScope).
