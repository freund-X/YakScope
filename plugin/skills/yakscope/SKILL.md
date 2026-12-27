---
name: yakscope
description: >-
  Map the yaks you've shaved — inspect workspace conversations, git branches,
  file collisions, and scope drift.
license: Apache-2.0
compatibility: Requires Node.js 20+ on PATH. Git is optional for branch/commit correlation.
---

# YakScope

When the user asks to open or view **YakScope**:

1. **Refresh the live conversation cache (fail-open).** Resolve `<skill-dir>` to the directory containing this `SKILL.md` file, then run the bundled helper script `scripts/sync-conversations.mjs` so official sidebar titles and 0-file project conversations are cached before the MCP server syncs (still proceed to step 2 even if it exits with `ok: false` or skips):
   ```text
   node "<skill-dir>/scripts/sync-conversations.mjs" --workspace "<workspacePath>"
   ```

2. **Open the map.** Call the MCP tool `yakscope_yakscope` `open_yakscope` (or `open_yakscope` in your tool list) with:
   - `workspacePath`: the absolute path of the active workspace directory.
   - `conversationId`: the current conversation ID (when available, e.g. from `$ANTIGRAVITY_CONVERSATION_ID`).
   - `projectId`: the current project ID (when available, e.g. from `$ANTIGRAVITY_PROJECT_ID`).
   - `useSample`: set to `true` only if the user explicitly asks to preview the *Daytrip* sample map.

The map opens in the side pane (`aux_pane`) with full conversation/file controls and is also reachable full-page from the left sidebar (`global` view). Users can:

- Click any station to inspect branch state, decisions, and shared files.
- Click **Attach context to chat** to inject that node as a context pill into their next prompt.
- Click `↗` on any file chip to open that file directly in a side-pane editor tab.
- Kill/prune, revive, promote, or branch conversations with eager persistence to `.yakscope/graph.json` (or local plugin data for non-git folders).
