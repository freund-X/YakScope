import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LiveConversationRecord } from '../src/core/reconcile.js';
import {
  atomicWriteJson,
  defaultDataDir,
  fetchConversationPages,
  mergeConversationRecord,
  normalizeWorkspaceKey,
  readJsonIfExists,
} from '../server/shared.js';

interface WorkspaceProjectsFile {
  updatedAt?: string;
  map?: Record<string, string>;
}

function parseArgs(argv: string[]): { workspace?: string; dataDir?: string } {
  let workspace: string | undefined;
  let dataDir: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--workspace=')) {
      const value = arg.slice('--workspace='.length).trim();
      if (value) workspace = value;
    } else if (arg === '--workspace' && i + 1 < argv.length) {
      const value = argv[++i].trim();
      if (value) workspace = value;
    } else if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim();
      if (value) dataDir = value;
    } else if (arg === '--data-dir' && i + 1 < argv.length) {
      const value = argv[++i].trim();
      if (value) dataDir = value;
    }
  }

  return { workspace, dataDir };
}

function isDirWritable(dir: string): boolean {
  const probe = path.join(dir, `.yakscope-write-test-${process.pid}-${Date.now()}`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(probe, 'ok', 'utf8');
    unlinkSync(probe);
    return true;
  } catch {
    try {
      unlinkSync(probe);
    } catch {
      // Ignore cleanup error
    }
    return false;
  }
}

function chooseWritableCacheDir(explicitDataDir?: string): string {
  const candidates: string[] = [];
  if (explicitDataDir) {
    candidates.push(path.resolve(explicitDataDir));
  }
  const envPluginData = process.env.PLUGIN_DATA?.trim();
  if (envPluginData) {
    candidates.push(path.resolve(envPluginData));
  }
  candidates.push(defaultDataDir());
  candidates.push(path.join(os.tmpdir(), 'yakscope-cache'));

  for (const candidate of candidates) {
    if (isDirWritable(candidate)) {
      return candidate;
    }
  }
  throw new Error('No writable cache directory available.');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS?.trim();
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim();
  const projectId = process.env.ANTIGRAVITY_PROJECT_ID?.trim() || undefined;

  if (!addr || !csrfToken) {
    console.log(JSON.stringify({ ok: false, reason: 'missing_env' }));
    process.exit(0);
  }

  const cleanAddr = addr.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const baseUrl = `http://${cleanAddr}`;

  const byId = new Map<string, LiveConversationRecord>();
  const allConvs = await fetchConversationPages({
    baseUrl,
    csrfToken,
    maxPages: 4,
    includeArchived: true,
    timeoutMs: 5000,
  });
  for (const conv of allConvs) {
    byId.set(conv.id, mergeConversationRecord(byId.get(conv.id), conv));
  }

  if (projectId) {
    try {
      const projectConvs = await fetchConversationPages({
        baseUrl,
        csrfToken,
        maxPages: 2,
        projectId,
        includeArchived: true,
        timeoutMs: 5000,
      });
      for (const conv of projectConvs) {
        byId.set(conv.id, mergeConversationRecord(byId.get(conv.id), conv));
      }
    } catch {
      // Keep unfiltered results if the project-scoped pass fails
    }
  }

  const conversations = [...byId.values()];
  const cacheDir = chooseWritableCacheDir(args.dataDir);
  const updatedAt = new Date().toISOString();

  atomicWriteJson(path.join(cacheDir, 'conversations-cache.json'), {
    updatedAt,
    conversations,
  });

  if (args.workspace && projectId) {
    const wpPath = path.join(cacheDir, 'workspace-projects.json');
    const existing = readJsonIfExists<WorkspaceProjectsFile>(wpPath);
    const map: Record<string, string> = { ...(existing?.map ?? {}) };
    map[normalizeWorkspaceKey(args.workspace)] = projectId;
    atomicWriteJson(wpPath, {
      updatedAt,
      map,
    });
  }

  console.log(
    JSON.stringify({
      ok: true,
      count: conversations.length,
      projectId: projectId ?? '',
      cacheDir,
    }),
  );
}

main().catch((err: unknown) => {
  const reason = err instanceof Error ? err.message : String(err);
  console.log(JSON.stringify({ ok: false, reason }));
  process.exit(0);
});
