import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookTelemetryEvent, LiveConversationRecord } from '../src/core/reconcile.js';
import type { ProjectMindConfig, ProjectMindGraph } from '../src/types.js';
import {
  atomicWriteJson,
  defaultDataDir,
  normalizeWorkspaceKey,
  readJsonIfExists,
  workspaceHash,
} from './shared.js';

export { atomicWriteJson, defaultDataDir, readJsonIfExists, workspaceHash };

export interface StorageLocation {
  workspacePath: string;
  storageMode: 'repo' | 'local';
  isGitRepo: boolean;
  dir: string;
  configPath: string;
  graphPath: string;
  telemetryPath: string;
  displayPath: string;
}

export function getTempCacheDir(): string {
  return path.join(os.tmpdir(), 'yakscope-cache');
}

function parseTimestamp(iso?: string): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function resolveStorageLocation(options: {
  workspacePath: string;
  dataDir: string;
  isGitRepo: boolean;
  repoRoot?: string;
  preferredMode?: 'repo' | 'local';
}): StorageLocation {
  const rootPath = options.isGitRepo && options.repoRoot
    ? path.resolve(options.repoRoot)
    : path.resolve(options.workspacePath);
  const hash = workspaceHash(rootPath);
  const telemetryPath = path.join(options.dataDir, 'telemetry', `${hash}.jsonl`);

  const useRepo = options.isGitRepo && options.preferredMode === 'repo';
  if (useRepo) {
    const dir = path.join(rootPath, '.yakscope');
    return {
      workspacePath: rootPath,
      storageMode: 'repo',
      isGitRepo: true,
      dir,
      configPath: path.join(dir, 'config.json'),
      graphPath: path.join(dir, 'graph.json'),
      telemetryPath,
      displayPath: '.yakscope/graph.json · repo-tracked',
    };
  }

  const dir = path.join(options.dataDir, 'graphs', hash);
  return {
    workspacePath: rootPath,
    storageMode: 'local',
    isGitRepo: options.isGitRepo,
    dir,
    configPath: path.join(dir, 'config.json'),
    graphPath: path.join(dir, 'graph.json'),
    telemetryPath,
    displayPath: `local store (${hash}) · ${options.isGitRepo ? 'outside repo' : 'non-git folder'}`,
  };
}

export function readStoredState(loc: StorageLocation): {
  config: ProjectMindConfig | null;
  graph: ProjectMindGraph | null;
} {
  return {
    config: readJsonIfExists<ProjectMindConfig>(loc.configPath),
    graph: readJsonIfExists<ProjectMindGraph>(loc.graphPath),
  };
}

export function saveStoredState(
  loc: StorageLocation,
  config: ProjectMindConfig,
  graph: ProjectMindGraph,
): void {
  atomicWriteJson(loc.configPath, config);
  atomicWriteJson(loc.graphPath, graph);
}

export function readTelemetryEvents(telemetryPath: string): HookTelemetryEvent[] {
  if (!existsSync(telemetryPath)) return [];
  const raw = readFileSync(telemetryPath, 'utf8');
  const events: HookTelemetryEvent[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as HookTelemetryEvent;
      if (parsed && parsed.conversationId && parsed.event) {
        events.push(parsed);
      }
    } catch {
      // Skip malformed line without failing sync
    }
  }
  return events;
}

interface ConversationsCacheFile {
  updatedAt?: string;
  conversations?: LiveConversationRecord[];
}

interface WorkspaceProjectsFile {
  updatedAt?: string;
  map?: Record<string, string>;
}

interface WorkspaceSettingsFile {
  updatedAt?: string;
  map?: Record<string, { storageMode?: 'local' | 'repo' }>;
}

export function readWorkspaceStorageMode(
  dataDir: string,
  workspacePath: string,
): 'local' | 'repo' | undefined {
  const key = normalizeWorkspaceKey(workspacePath);
  const file = readJsonIfExists<WorkspaceSettingsFile>(
    path.join(dataDir, 'workspace-settings.json'),
  );
  const mode = file?.map?.[key]?.storageMode;
  return mode === 'local' || mode === 'repo' ? mode : undefined;
}

export function saveWorkspaceStorageMode(
  dataDir: string,
  workspacePath: string,
  mode: 'local' | 'repo',
): void {
  const key = normalizeWorkspaceKey(workspacePath);
  const filePath = path.join(dataDir, 'workspace-settings.json');
  const existing = readJsonIfExists<WorkspaceSettingsFile>(filePath);
  const map = { ...(existing?.map ?? {}) };
  map[key] = { ...map[key], storageMode: mode };
  atomicWriteJson(filePath, {
    updatedAt: new Date().toISOString(),
    map,
  });
}

export function readCachedConversations(dataDir: string): LiveConversationRecord[] {
  const primaryPath = path.join(dataDir, 'conversations-cache.json');
  const tempPath = path.join(getTempCacheDir(), 'conversations-cache.json');
  const samePath = path.resolve(primaryPath) === path.resolve(tempPath);

  const primary = readJsonIfExists<ConversationsCacheFile>(primaryPath);
  const temp = samePath ? null : readJsonIfExists<ConversationsCacheFile>(tempPath);

  if (!primary && !temp) return [];
  if (primary && !temp) {
    return Array.isArray(primary.conversations) ? primary.conversations : [];
  }
  if (!primary && temp) {
    try {
      atomicWriteJson(primaryPath, temp);
    } catch {
      // Ignore read-only dataDir when mirroring from temp cache
    }
    return Array.isArray(temp.conversations) ? temp.conversations : [];
  }

  const primaryTs = parseTimestamp(primary?.updatedAt);
  const tempTs = parseTimestamp(temp?.updatedAt);
  if (temp && tempTs > primaryTs) {
    try {
      atomicWriteJson(primaryPath, temp);
    } catch {
      // Ignore read-only dataDir when mirroring from temp cache
    }
    return Array.isArray(temp.conversations) ? temp.conversations : [];
  }
  return Array.isArray(primary?.conversations) ? primary.conversations : [];
}

function readMergedWorkspaceProjects(dataDir: string): Record<string, string> {
  const primaryPath = path.join(dataDir, 'workspace-projects.json');
  const tempPath = path.join(getTempCacheDir(), 'workspace-projects.json');
  const samePath = path.resolve(primaryPath) === path.resolve(tempPath);

  const primary = readJsonIfExists<WorkspaceProjectsFile>(primaryPath);
  const temp = samePath ? null : readJsonIfExists<WorkspaceProjectsFile>(tempPath);

  const merged: Record<string, string> = {};
  const primaryTs = parseTimestamp(primary?.updatedAt);
  const tempTs = parseTimestamp(temp?.updatedAt);

  if (tempTs > primaryTs) {
    Object.assign(merged, primary?.map ?? {}, temp?.map ?? {});
  } else {
    Object.assign(merged, temp?.map ?? {}, primary?.map ?? {});
  }
  return merged;
}

export function readWorkspaceProjectId(dataDir: string, workspacePath: string): string | undefined {
  const key = normalizeWorkspaceKey(workspacePath);
  const map = readMergedWorkspaceProjects(dataDir);
  const value = map[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function saveWorkspaceProjectId(
  dataDir: string,
  workspacePath: string,
  projectId: string,
): void {
  const trimmed = projectId.trim();
  if (!trimmed) return;

  const key = normalizeWorkspaceKey(workspacePath);
  const primaryPath = path.join(dataDir, 'workspace-projects.json');
  const tempPath = path.join(getTempCacheDir(), 'workspace-projects.json');
  const primary = readJsonIfExists<WorkspaceProjectsFile>(primaryPath);
  const merged = readMergedWorkspaceProjects(dataDir);

  if (merged[key] === trimmed && primary?.map?.[key] === trimmed) return;
  merged[key] = trimmed;

  const payload: WorkspaceProjectsFile = {
    updatedAt: new Date().toISOString(),
    map: merged,
  };

  try {
    atomicWriteJson(primaryPath, payload);
  } catch {
    try {
      atomicWriteJson(tempPath, payload);
    } catch {
      // Ignore read-only environments
    }
  }
}

export function readLastWorkspace(dataDir: string): string | null {
  const file = path.join(dataDir, 'last-workspace.json');
  const parsed = readJsonIfExists<{ workspacePath?: string }>(file);
  if (parsed?.workspacePath && existsSync(parsed.workspacePath)) {
    return parsed.workspacePath;
  }
  return null;
}

export function writeLastWorkspace(dataDir: string, workspacePath: string): void {
  const file = path.join(dataDir, 'last-workspace.json');
  atomicWriteJson(file, {
    workspacePath: path.resolve(workspacePath),
    updatedAt: new Date().toISOString(),
  });
}
