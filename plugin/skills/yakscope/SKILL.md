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

- Click any station to inspect branch state, decisions, verification checks, Open Loops, subagent rollups, and shared files.
- Switch between **Product** (capabilities) and **Layers** (engineering stack layers) views.
- Click **Attach context to chat** to inject that node as a context pill into their next prompt.
- Click **Continue / Branch** to edit a continuation brief with files, decisions, Open Loops, and check status before spawning a new thread.
- Click `↗` on any file chip to open that file directly in a side-pane editor tab.
- Storage is **local-first** outside the repo by default (`${PLUGIN_DATA}`), with a Settings toggle to opt into repo-tracked `.yakscope/graph.json`.

## Intelligent Product Memory (Optional, Zero API Keys)

When the user asks to analyze product memory, group conversations by product capability, or extract/resolve Open Loops (or when Product Memory is enabled in YakScope Settings and conversations are pending):

1. Call `yakscope_get_pending_analysis` with the active `workspacePath` (optionally `maxConversations`).
2. If `allowed` is `false`, report the reason (`memory_disabled`, `memory_paused`, or `daily_limit_reached`) and stop without bypassing consent or limits.
3. Review the returned bounded conversation excerpts, `existingFeatures`, and active `openLoops` (for larger batches, prefer a lightweight `flash` pass).
4. Call `yakscope_save_memory_analysis` with concise titles (never overriding `manualTitle`), product feature assignments (never overriding `manualFeature`), `workCategory` (`feature | supporting | side | admin`), `intent`, `reportedImpact`, newly spotted `newOpenLoops`, and any `resolvedOpenLoops` (using `status: "partial"` + `remainingItems` when only some recommendations were completed).
