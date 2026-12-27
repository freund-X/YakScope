# YakScope — Antigravity Marketplace Submission Packet (`v0.5.0`)

Use this packet to submit **YakScope** (`v0.5.0`) to the **Google Antigravity Plugin Marketplace**.

---

## 1. Official Intake Form

- **Form URL:** [https://forms.gle/2EX5RFYPoJe1UgxR9](https://forms.gle/2EX5RFYPoJe1UgxR9) *(Antigravity Plugin Interest Form)*
- **Manifest location:** [`plugin/plugin.json`](../plugin/plugin.json)
- **License:** `Apache-2.0` ([`LICENSE`](../LICENSE))
- **Bundled logo:** [`plugin/assets/logo.svg`](../plugin/assets/logo.svg)

---

## 2. Ready-to-Paste Form Responses

| Form Field | Value to Paste |
| --- | --- |
| **Email** | `[your submission email]` |
| **Company Name** | `YakScope` *(or your legal / personal name if submitting individually)* |
| **Company Primary Website (Domain)** | `https://yakscope.com` |
| **Primary Contact Name** | `[your name]` |
| **Primary Contact Email** | `[your email]` |
| **Public-facing support email or helpdesk URL** | `https://github.com/freund-X/YakScope/issues` |
| **Plugin Description** | `YakScope maps the yaks you've shaved — an interactive build map of your AI coding conversations, git branches, file collisions, and scope drift. It ships as an Antigravity MCP App with both side-pane (aux_pane) and full-page sidebar (global) entrypoints, plus a /yakscope skill and lightweight fail-open local lifecycle hooks. Everything runs 100% locally with zero external network requests or data egress, storing git repo graphs portably in .yakscope/ and falling back to ${PLUGIN_DATA} for non-git folders.` |
| **Documentation URL** | `https://github.com/freund-X/YakScope/blob/main/plugin/README.md` *(public landing & interactive Daytrip sample demo: `https://yakscope.com`)* |
| **Plugin Commitments Agreement** | **Yes** *(verified below)* |

> **Important before submitting:** Push the updated `plugin/` directory, `LICENSE`, `scripts/`, and `.github/workflows/release-plugin.yml` to `github.com/freund-X/YakScope` (`main` branch) and confirm `https://github.com/freund-X/YakScope/blob/main/plugin/README.md` loads cleanly so reviewers see the exact `v0.5.0` Marketplace package.

---

## 3. Plugin Commitments Audit

| Marketplace Commitment | YakScope Compliance Status |
| --- | --- |
| **No default-on, unscoped data egress** *(e.g., global hooks uploading unredacted prompts, reasoning, or tool outputs across all workspaces)* | **Compliant.** YakScope makes **zero** external network requests. Hooks (`hooks/record.ts`) and `scripts/sync-conversations.ts` only write local telemetry to `${PLUGIN_DATA}/telemetry/` and opportunistically query Antigravity's local loopback `ANTIGRAVITY_LS_ADDRESS` ConversationService to mirror sidebar titles and conversation IDs. |
| **No overriding local customizations with remote instructions** | **Compliant.** All instructions live in the bundled `skills/yakscope/SKILL.md`. No remote prompts, dynamic instruction fetches, or overrides exist. |
| **No silent host changes or hidden behavior** *(e.g., installing binaries without permission, silently auto-approving tool calls, or withholding tool details)* | **Compliant.** All hooks (`SessionStart`, `PostToolUse`, `Stop`) are strictly observational and fail-open (always exit `0` and emit `{}`). YakScope installs no binaries, does not auto-approve or block tool calls, and exposes all MCP tools with clear titles/descriptions (`open_yakscope` visible to model & app; `yakscope_sync`, `yakscope_mutate`, `yakscope_branch` app-only). |

---

## 4. Verified Strict Validation Result

Validated locally with the official Antigravity CLI:

- **CLI Version:** `agy 1.6.4`
- **Command:** `npm run validate:plugin -- --require-agy` *(runs local schema/bundle checks + `agy plugin validate --strict ./dist/plugin`)*
- **Staged Bundle Result (`dist/plugin/`):**
  - `skills 1 · agents 0 · rules 0 · hooks 1 · mcpServers 1 · sidecars 0 · themes 0`
  - `findings: []` — **0 errors, 0 warnings, 0 notes** (`✔ Validation passed`)
- **Installed Local Copy (`~/.gemini/config/plugins/yakscope`):**
  - `agy plugin validate --strict` — **0 errors, 0 warnings** (`✔ Validation passed`)

### Note on Multi-Tool & Build Packaging
- `plugin/plugin.json` conforms strictly to `https://antigravity.google/schemas/v1/plugin.json` (`additionalProperties: false`).
- `plugin/skills/yakscope/SKILL.md` references the skill-relative helper `scripts/sync-conversations.mjs` (staged with Unix mode `0o755` inside release archives) rather than hardcoding `~/.gemini/config/plugins/yakscope`.
- `LICENSE` (Apache-2.0) and `assets/logo.svg` are included in both the source `plugin/` directory and staged/packaged builds.
- `.github/workflows/release-plugin.yml` installs `agy` and runs `npm run validate:plugin -- --require-agy` before uploading or publishing release archives.

---

## 5. Post-Approval Checklist

Once Google approves and publishes `yakscope` to the **Antigravity Partner Marketplace** (`antigravity-plugins-partners`):

1. **Embed the Antigravity App deep link** in [`README.md`](../README.md), [`plugin/README.md`](../plugin/README.md), and `yakscope.com`:
   - **Detail page:** `antigravity://customizations/marketplaces/antigravity-plugins-partners/plugins/yakscope`
   - **Short link:** `antigravity://plugin/yakscope?marketplace=antigravity-plugins-partners`
   - **Web Marketplace card:** `https://antigravity.google/docs/marketplace/?plugin=yakscope#browse-marketplace-plugins`
2. **Add the CLI install command:**
   ```bash
   agy plugin install yakscope@antigravity-plugins-partners
   ```
3. **Pair with the Antigravity download link** (`https://antigravity.google/download`) for new users.
4. **Update `yakscope.com` CTA** so Antigravity users can install directly from the Marketplace alongside the standalone zip download fallback.
