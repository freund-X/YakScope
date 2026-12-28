import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import type { LiveConversationRecord } from '../src/core/reconcile.js';
import {
  IGNORED_FILES,
  atomicWriteJson,
  defaultDataDir,
  fetchConversationPages,
  mergeConversationRecord,
  readJsonIfExists,
  workspaceHash,
} from '../server/shared.js';

interface HookInput {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  hookEventName?: string;
  lastUserInput?: string;
  toolCall?: {
    name?: string;
    args?: Record<string, unknown>;
  };
  toolResult?: {
    exitCode?: number;
    exit_code?: number;
    isError?: boolean;
  };
  exitCode?: number;
}

const TEST_CMD_RE =
  /\b(?:npm\s+(?:test|run\s+(?:test|build|check|typecheck|lint))|pnpm\s+(?:test|run\s+(?:test|build))|yarn\s+(?:test|build)|node\s+--test|vitest|jest|pytest|go\s+test|cargo\s+test|tsc\b)/i;

interface ConversationsCacheFile {
  updatedAt?: string;
  conversations?: LiveConversationRecord[];
}

const FILE_EDIT_TOOLS = new Set([
  'write_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_to_file',
]);

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function getDataDir(): string {
  const envDir = process.env.PLUGIN_DATA?.trim();
  if (envDir) return path.resolve(envDir);
  return defaultDataDir();
}

function tryGit(cwd: string, args: string[]): string | undefined {
  try {
    const out = execFileSync('git', args, {
      cwd,
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return out.toString('utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

function extractEditedFile(args: Record<string, unknown> | undefined): string | undefined {
  if (!args) return undefined;
  for (const key of ['Path', 'TargetFile', 'file_path', 'AbsolutePath', 'path']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function toRepoRelative(rootDir: string, filePath: string): string {
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(rootDir, filePath);
  const rel = path.relative(rootDir, abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replaceAll('\\', '/');
  }
  return filePath.replaceAll('\\', '/');
}

function cleanPrompt(raw: string | undefined, maxLen = 140): string | undefined {
  if (!raw) return undefined;
  const match = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const body = match ? match[1] : raw;
  const cleaned = body
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

async function refreshConversationCache(dataDir: string): Promise<void> {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) return;

  const cachePath = path.join(dataDir, 'conversations-cache.json');
  try {
    if (existsSync(cachePath)) {
      const ageMs = Date.now() - statSync(cachePath).mtimeMs;
      if (ageMs < 15_000) return;
    }
  } catch {
    // Proceed to refresh
  }

  try {
    const cleanAddr = addr.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    const incoming = await fetchConversationPages({
      baseUrl: `http://${cleanAddr}`,
      csrfToken: csrf,
      maxPages: 1,
      includeArchived: true,
      timeoutMs: 1200,
    });

    const existingCache = readJsonIfExists<ConversationsCacheFile>(cachePath);
    const byId = new Map<string, LiveConversationRecord>();
    for (const prev of existingCache?.conversations ?? []) {
      if (prev?.id) byId.set(prev.id, prev);
    }
    for (const conv of incoming) {
      byId.set(conv.id, mergeConversationRecord(byId.get(conv.id), conv));
    }

    atomicWriteJson(cachePath, {
      updatedAt: new Date().toISOString(),
      conversations: [...byId.values()],
    });
  } catch {
    // Fail open: cache refresh is opportunistic only
  }
}

async function main(): Promise<void> {
  const raw = readStdin().trim();
  if (!raw) return;

  const input = JSON.parse(raw) as HookInput;
  if (!input.conversationId) return;

  const workspaceCandidate =
    input.workspacePaths?.[0] || input.cwd || process.cwd();
  const gitRoot = tryGit(workspaceCandidate, ['rev-parse', '--show-toplevel']);
  const rootDir = gitRoot ? path.resolve(gitRoot) : path.resolve(workspaceCandidate);
  const gitBranch = gitRoot
    ? tryGit(rootDir, ['rev-parse', '--abbrev-ref', 'HEAD'])
    : undefined;

  const dataDir = getDataDir();
  const telemetryDir = path.join(dataDir, 'telemetry');
  mkdirSync(telemetryDir, { recursive: true });

  // Remember latest active workspace so global sidebar launches open the right repo
  atomicWriteJson(path.join(dataDir, 'last-workspace.json'), {
    workspacePath: rootDir,
    updatedAt: new Date().toISOString(),
  });

  const hash = workspaceHash(rootDir);
  const logFile = path.join(telemetryDir, `${hash}.jsonl`);
  const ts = new Date().toISOString();

  const writeEvent = (event: Record<string, unknown>) => {
    appendFileSync(
      logFile,
      `${JSON.stringify({
        ts,
        conversationId: input.conversationId,
        workspacePath: rootDir,
        gitBranch,
        ...event,
      })}\n`,
      'utf8',
    );
  };

  if (input.hookEventName === 'SessionStart') {
    writeEvent({
      event: 'session_start',
      note: cleanPrompt(input.lastUserInput, 140),
    });
    await refreshConversationCache(dataDir);
  } else if (input.hookEventName === 'Stop') {
    writeEvent({
      event: 'stop',
      note: cleanPrompt(input.lastUserInput, 140),
    });
    await refreshConversationCache(dataDir);
  } else if (input.hookEventName === 'PostToolUse' && input.toolCall?.name) {
    const toolName = input.toolCall.name;
    if (FILE_EDIT_TOOLS.has(toolName)) {
      const edited = extractEditedFile(input.toolCall.args);
      if (edited) {
        const rel = toRepoRelative(rootDir, edited);
        if (!IGNORED_FILES.has(rel.toLowerCase())) {
          writeEvent({
            event: 'file_touch',
            file: rel,
          });
        }
      }
    } else if (toolName === 'run_command') {
      const cmd =
        typeof input.toolCall.args?.CommandLine === 'string'
          ? input.toolCall.args.CommandLine
          : '';
      if (/\bgit\s+(commit|checkout|switch|merge|rebase|branch|cherry-pick)\b/i.test(cmd)) {
        writeEvent({
          event: 'git_activity',
          command: cmd.slice(0, 140),
        });
      }
      if (TEST_CMD_RE.test(cmd)) {
        const rawExit =
          typeof input.toolResult?.exitCode === 'number'
            ? input.toolResult.exitCode
            : typeof input.toolResult?.exit_code === 'number'
              ? input.toolResult.exit_code
              : typeof input.exitCode === 'number'
                ? input.exitCode
                : undefined;
        const passed =
          typeof rawExit === 'number'
            ? rawExit === 0
            : typeof input.toolResult?.isError === 'boolean'
              ? !input.toolResult.isError
              : undefined;
        writeEvent({
          event: 'test_run',
          command: cmd.slice(0, 140),
          ...(passed !== undefined ? { passed } : {}),
        });
      }
    }
  }
}

try {
  await main();
} catch {
  // Always fail open for lifecycle hooks
} finally {
  process.stdout.write('{}\n');
}
