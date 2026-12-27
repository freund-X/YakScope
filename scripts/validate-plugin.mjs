#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stagePluginDir } from './package-plugin.mjs';

const ALLOWED_MANIFEST_KEYS = new Set([
  '$schema',
  'name',
  'displayName',
  'description',
  'version',
  'disabled',
  'logo',
  'suggestedPrompts',
  'skills',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'extensions',
]);

const FORBIDDEN_DISPLAY_PREFIXES = ['antigravity', 'gemini', 'claude', 'cursor'];
const FORBIDDEN_DISPLAY_SUFFIXES = ['plugin', 'mcp'];
const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const ALLOWED_LOGO_EXTS = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp']);
const FLAT_HOOK_EVENTS = new Set(['SessionStart', 'PreInvocation', 'PostInvocation', 'Stop']);
const MATCHER_HOOK_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
const MAX_APP_HTML_BYTES = 10 * 1024 * 1024;

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const fields = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    let value = kv[2].trim();
    if (value === '>-' || value === '>' || value === '|- ' || value === '|-' || value === '|') {
      const parts = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
        parts.push(lines[++i].trim());
      }
      value = parts.join(' ').trim();
    } else if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
  }
  return fields;
}

function readJson(filePath, findings, relLabel) {
  if (!existsSync(filePath)) {
    findings.push({ severity: 'error', file: relLabel, message: `Missing required file: ${relLabel}` });
    return null;
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    findings.push({
      severity: 'error',
      file: relLabel,
      message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    });
    return null;
  }
}

function isNonEmptyFile(filePath) {
  return existsSync(filePath) && statSync(filePath).isFile() && statSync(filePath).size > 0;
}

function validateHookHandlers(handlers, pluginDir, findings, label) {
  if (!Array.isArray(handlers)) {
    findings.push({ severity: 'error', file: 'hooks.json', message: `${label} must be an array.` });
    return;
  }
  for (let i = 0; i < handlers.length; i++) {
    const h = handlers[i];
    if (!h || typeof h !== 'object') {
      findings.push({ severity: 'error', file: 'hooks.json', message: `${label}[${i}] must be an object.` });
      continue;
    }
    if (typeof h.command !== 'string' || !h.command.trim()) {
      findings.push({ severity: 'error', file: 'hooks.json', message: `${label}[${i}].command must be a non-empty string.` });
      continue;
    }
    if (h.command.includes('${PLUGIN_ROOT}')) {
      findings.push({
        severity: 'error',
        file: 'hooks.json',
        message: `${label}[${i}].command must use relative ./ paths rather than \${PLUGIN_ROOT}.`,
      });
    }
    const relMatches = h.command.match(/(?:^|\s)(\.\/[^\s"']+)/g) ?? [];
    for (const raw of relMatches) {
      const rel = raw.trim();
      const abs = path.resolve(pluginDir, rel);
      if (!existsSync(abs)) {
        findings.push({
          severity: 'error',
          file: 'hooks.json',
          message: `${label}[${i}].command references missing file: ${rel}`,
        });
      }
    }
  }
}

export function validateStagedPlugin(pluginDir) {
  const findings = [];
  const manifest = readJson(path.join(pluginDir, 'plugin.json'), findings, 'plugin.json');

  if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) {
    for (const key of Object.keys(manifest)) {
      if (!ALLOWED_MANIFEST_KEYS.has(key)) {
        findings.push({
          severity: 'error',
          file: 'plugin.json',
          message: `Unknown top-level manifest key: ${key}`,
        });
      }
    }

    if (manifest.$schema !== 'https://antigravity.google/schemas/v1/plugin.json') {
      findings.push({
        severity: 'error',
        file: 'plugin.json',
        message: '$schema must be "https://antigravity.google/schemas/v1/plugin.json".',
      });
    }

    if (typeof manifest.name !== 'string' || !KEBAB_RE.test(manifest.name)) {
      findings.push({
        severity: 'error',
        file: 'plugin.json',
        message: 'name must be lowercase kebab-case matching /^[a-z0-9]+(-[a-z0-9]+)*$/.',
      });
    }

    if (typeof manifest.displayName !== 'string' || !manifest.displayName.trim()) {
      findings.push({ severity: 'error', file: 'plugin.json', message: 'displayName is required.' });
    } else {
      const lower = manifest.displayName.trim().toLowerCase();
      for (const prefix of FORBIDDEN_DISPLAY_PREFIXES) {
        if (lower.startsWith(prefix)) {
          findings.push({
            severity: 'error',
            file: 'plugin.json',
            message: `displayName must not start with "${prefix}".`,
          });
        }
      }
      for (const suffix of FORBIDDEN_DISPLAY_SUFFIXES) {
        if (lower.endsWith(` ${suffix}`)) {
          findings.push({
            severity: 'error',
            file: 'plugin.json',
            message: `displayName must not end with "${suffix}".`,
          });
        }
      }
    }

    if (typeof manifest.description !== 'string' || manifest.description.trim().length < 20 || manifest.description.trim().length > 240) {
      findings.push({
        severity: 'error',
        file: 'plugin.json',
        message: 'description must be between 20 and 240 characters.',
      });
    }

    if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
      findings.push({
        severity: 'error',
        file: 'plugin.json',
        message: 'version must be a valid semantic version (e.g. 0.5.0).',
      });
    }

    if (typeof manifest.logo !== 'string' || !manifest.logo.trim()) {
      findings.push({ severity: 'error', file: 'plugin.json', message: 'logo is required.' });
    } else if (/^https?:\/\//i.test(manifest.logo) || path.isAbsolute(manifest.logo)) {
      findings.push({
        severity: 'error',
        file: 'plugin.json',
        message: 'logo must be a relative path inside the plugin directory.',
      });
    } else {
      const ext = path.extname(manifest.logo).toLowerCase();
      if (!ALLOWED_LOGO_EXTS.has(ext)) {
        findings.push({
          severity: 'error',
          file: 'plugin.json',
          message: `logo extension "${ext}" is not supported.`,
        });
      }
      const logoAbs = path.resolve(pluginDir, manifest.logo);
      if (!isNonEmptyFile(logoAbs)) {
        findings.push({
          severity: 'error',
          file: 'plugin.json',
          message: `logo file is missing or empty: ${manifest.logo}`,
        });
      }
    }

    if (!Array.isArray(manifest.suggestedPrompts) || manifest.suggestedPrompts.length < 1 || manifest.suggestedPrompts.length > 3) {
      findings.push({
        severity: 'error',
        file: 'plugin.json',
        message: 'suggestedPrompts must contain 1 to 3 non-empty strings.',
      });
    } else if (manifest.suggestedPrompts.some((p) => typeof p !== 'string' || !p.trim())) {
      findings.push({
        severity: 'error',
        file: 'plugin.json',
        message: 'Every suggestedPrompts entry must be a non-empty string.',
      });
    }

    if (!manifest.author || typeof manifest.author !== 'object' || Array.isArray(manifest.author)) {
      findings.push({ severity: 'error', file: 'plugin.json', message: 'author object is required.' });
    } else {
      if (typeof manifest.author.name !== 'string' || !manifest.author.name.trim()) {
        findings.push({ severity: 'error', file: 'plugin.json', message: 'author.name is required.' });
      }
      if (typeof manifest.author.url !== 'string' || !manifest.author.url.startsWith('https://')) {
        findings.push({ severity: 'error', file: 'plugin.json', message: 'author.url must use https://.' });
      }
    }

    for (const urlField of ['homepage', 'repository']) {
      if (typeof manifest[urlField] !== 'string' || !manifest[urlField].startsWith('https://')) {
        findings.push({
          severity: 'error',
          file: 'plugin.json',
          message: `${urlField} must be an https:// URL.`,
        });
      }
    }

    if (manifest.license !== 'Apache-2.0') {
      findings.push({
        severity: 'error',
        file: 'plugin.json',
        message: 'license must be "Apache-2.0".',
      });
    }

    if (!Array.isArray(manifest.keywords) || manifest.keywords.length === 0) {
      findings.push({ severity: 'error', file: 'plugin.json', message: 'keywords must be a non-empty array.' });
    } else if (manifest.keywords.some((k) => typeof k !== 'string' || !k.trim() || k !== k.toLowerCase())) {
      findings.push({
        severity: 'error',
        file: 'plugin.json',
        message: 'Every keyword must be a non-empty lowercase string.',
      });
    }
  } else if (manifest !== null) {
    findings.push({ severity: 'error', file: 'plugin.json', message: 'plugin.json must be a JSON object.' });
  }

  for (const requiredDoc of ['README.md', 'LICENSE']) {
    if (!isNonEmptyFile(path.join(pluginDir, requiredDoc))) {
      findings.push({
        severity: 'error',
        file: requiredDoc,
        message: `Required file missing or empty: ${requiredDoc}`,
      });
    }
  }

  const skillRel = 'skills/yakscope/SKILL.md';
  const skillPath = path.join(pluginDir, skillRel);
  if (!isNonEmptyFile(skillPath)) {
    findings.push({ severity: 'error', file: skillRel, message: 'Missing or empty SKILL.md.' });
  } else {
    const content = readFileSync(skillPath, 'utf8');
    const fm = parseFrontmatter(content);
    if (!fm) {
      findings.push({ severity: 'error', file: skillRel, message: 'Missing YAML frontmatter in SKILL.md.' });
    } else {
      if (fm.name !== 'yakscope') {
        findings.push({
          severity: 'error',
          file: skillRel,
          message: `SKILL.md frontmatter name must match directory "yakscope" (got "${fm.name ?? ''}").`,
        });
      }
      if (!fm.description || !fm.description.trim()) {
        findings.push({ severity: 'error', file: skillRel, message: 'SKILL.md frontmatter description is required.' });
      }
    }
    if (/~\/\.gemini\/config\/plugins\/yakscope|%USERPROFILE%\\\.gemini\\config\\plugins\\yakscope|\$env:USERPROFILE\\\.gemini\\config\\plugins\\yakscope|\$HOME\/\.gemini\/config\/plugins\/yakscope/i.test(content)) {
      findings.push({
        severity: 'error',
        file: skillRel,
        message: 'SKILL.md must not hardcode the plugin install directory path.',
      });
    }
  }

  const skillScriptRel = 'skills/yakscope/scripts/sync-conversations.mjs';
  if (!isNonEmptyFile(path.join(pluginDir, skillScriptRel))) {
    findings.push({ severity: 'error', file: skillScriptRel, message: 'Missing bundled skill helper script.' });
  }

  const mcpConfig = readJson(path.join(pluginDir, 'mcp_config.json'), findings, 'mcp_config.json');
  const yakServer = mcpConfig?.mcpServers?.yakscope;
  if (!yakServer || typeof yakServer !== 'object') {
    findings.push({ severity: 'error', file: 'mcp_config.json', message: 'Missing mcpServers.yakscope definition.' });
  } else {
    const args = Array.isArray(yakServer.args) ? yakServer.args : [];
    const argsJoined = args.join(' ');
    if (!argsJoined.includes('${PLUGIN_ROOT}')) {
      findings.push({
        severity: 'error',
        file: 'mcp_config.json',
        message: 'mcpServers.yakscope.args must reference ${PLUGIN_ROOT}.',
      });
    }
    if (!argsJoined.includes('${PLUGIN_DATA}')) {
      findings.push({
        severity: 'error',
        file: 'mcp_config.json',
        message: 'mcpServers.yakscope.args must reference ${PLUGIN_DATA}.',
      });
    }
    if (yakServer.env && typeof yakServer.env === 'object') {
      for (const dup of ['PLUGIN_ROOT', 'PLUGIN_DATA']) {
        if (dup in yakServer.env) {
          findings.push({
            severity: 'error',
            file: 'mcp_config.json',
            message: `Do not duplicate ${dup} inside mcpServers.yakscope.env.`,
          });
        }
      }
    }
    for (const arg of args) {
      if (typeof arg !== 'string') continue;
      const m = arg.match(/\$\{PLUGIN_ROOT\}\/(.+)$/);
      if (m) {
        const target = path.resolve(pluginDir, m[1]);
        if (!existsSync(target)) {
          findings.push({
            severity: 'error',
            file: 'mcp_config.json',
            message: `Resolved \${PLUGIN_ROOT} path does not exist: ${m[1]}`,
          });
        }
      }
    }
  }

  const hooksConfig = readJson(path.join(pluginDir, 'hooks.json'), findings, 'hooks.json');
  if (!hooksConfig || typeof hooksConfig !== 'object' || Array.isArray(hooksConfig)) {
    findings.push({ severity: 'error', file: 'hooks.json', message: 'hooks.json must be a named hook-group object.' });
  } else {
    const groups = Object.entries(hooksConfig);
    if (groups.length === 0) {
      findings.push({ severity: 'error', file: 'hooks.json', message: 'hooks.json must define at least one hook group.' });
    }
    for (const [groupName, groupDef] of groups) {
      if (!groupDef || typeof groupDef !== 'object' || Array.isArray(groupDef)) {
        findings.push({ severity: 'error', file: 'hooks.json', message: `Hook group "${groupName}" must be an object.` });
        continue;
      }
      for (const [eventName, eventDef] of Object.entries(groupDef)) {
        if (eventName === 'enabled') continue;
        if (FLAT_HOOK_EVENTS.has(eventName)) {
          validateHookHandlers(eventDef, pluginDir, findings, `${groupName}.${eventName}`);
        } else if (MATCHER_HOOK_EVENTS.has(eventName)) {
          if (!Array.isArray(eventDef)) {
            findings.push({
              severity: 'error',
              file: 'hooks.json',
              message: `${groupName}.${eventName} must be an array of { matcher, hooks } objects.`,
            });
            continue;
          }
          for (let i = 0; i < eventDef.length; i++) {
            const entry = eventDef[i];
            if (!entry || typeof entry !== 'object') {
              findings.push({
                severity: 'error',
                file: 'hooks.json',
                message: `${groupName}.${eventName}[${i}] must be an object.`,
              });
              continue;
            }
            if (typeof entry.matcher !== 'string' || !entry.matcher.trim()) {
              findings.push({
                severity: 'error',
                file: 'hooks.json',
                message: `${groupName}.${eventName}[${i}].matcher must be a non-empty string.`,
              });
            }
            validateHookHandlers(entry.hooks, pluginDir, findings, `${groupName}.${eventName}[${i}].hooks`);
          }
        }
      }
    }
  }

  const appHtmlPath = path.join(pluginDir, 'dist', 'app', 'app.html');
  if (!isNonEmptyFile(appHtmlPath)) {
    findings.push({ severity: 'error', file: 'dist/app/app.html', message: 'Missing or empty MCP App bundle.' });
  } else {
    const size = statSync(appHtmlPath).size;
    if (size >= MAX_APP_HTML_BYTES) {
      findings.push({
        severity: 'error',
        file: 'dist/app/app.html',
        message: `MCP App bundle exceeds 10 MiB limit (${size} bytes).`,
      });
    }
  }

  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warning');
  return { ok: errors.length === 0, errors, warnings, findings };
}

function findAgyBinary() {
  const probe = spawnSync('agy', ['--version'], {
    stdio: 'pipe',
    shell: process.platform === 'win32',
  });
  if (probe.status === 0) {
    return 'agy';
  }
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe'),
        ]
      : [
          path.join(os.homedir(), '.local', 'bin', 'agy'),
          '/usr/local/bin/agy',
        ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const argv = process.argv.slice(2);
  const requireAgy = argv.includes('--require-agy');
  const jsonOutput = argv.includes('--json');

  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const stagedDir = path.join(rootDir, 'dist', 'plugin');

  try {
    stagePluginDir(rootDir, stagedDir, { clean: true });
  } catch (err) {
    console.error(`[validate:plugin] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const localResult = validateStagedPlugin(stagedDir);
  if (!jsonOutput) {
    console.log(`[validate:plugin] Staged plugin at ${stagedDir}`);
    if (localResult.ok) {
      console.log('[validate:plugin] Local schema & bundle checks passed (0 errors).');
    } else {
      for (const f of localResult.findings) {
        console.error(`[validate:plugin] ${f.severity.toUpperCase()} (${f.file}): ${f.message}`);
      }
    }
  }

  if (!localResult.ok) {
    if (jsonOutput) console.log(JSON.stringify({ local: localResult, agy: null }, null, 2));
    process.exit(1);
  }

  const agyBin = findAgyBinary();
  if (!agyBin) {
    const msg =
      'Antigravity CLI (agy) not found. Install it from https://antigravity.google/docs/getting-started and re-run with --require-agy.';
    if (jsonOutput) {
      console.log(JSON.stringify({ local: localResult, agy: { found: false, message: msg } }, null, 2));
    } else if (requireAgy) {
      console.error(`[validate:plugin] ERROR: ${msg}`);
    } else {
      console.warn(`[validate:plugin] WARNING: ${msg}`);
    }
    process.exit(requireAgy ? 1 : 0);
  }

  const agyArgs = jsonOutput
    ? ['plugin', 'validate', '--json', stagedDir]
    : ['plugin', 'validate', '--strict', stagedDir];
  const agyRes = spawnSync(agyBin, agyArgs, {
    cwd: rootDir,
    encoding: 'utf8',
    shell: process.platform === 'win32' && agyBin === 'agy',
  });

  if (jsonOutput) {
    let parsedAgy = agyRes.stdout?.trim() || null;
    try {
      if (parsedAgy) parsedAgy = JSON.parse(parsedAgy);
    } catch {
      // Keep raw string if not JSON
    }
    console.log(
      JSON.stringify(
        {
          local: localResult,
          agy: {
            found: true,
            binary: agyBin,
            status: agyRes.status,
            output: parsedAgy,
            stderr: agyRes.stderr?.trim() || undefined,
          },
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`[validate:plugin] Running: ${agyBin} ${agyArgs.join(' ')}`);
    if (agyRes.stdout) process.stdout.write(agyRes.stdout);
    if (agyRes.stderr) process.stderr.write(agyRes.stderr);
  }

  process.exit(agyRes.status ?? 1);
}
