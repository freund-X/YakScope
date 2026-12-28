import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import sampleConfigJson from '../src/sample/daytrip.config.json' with { type: 'json' };
import sampleGraphJson from '../src/sample/daytrip.graph.json' with { type: 'json' };
import { computeAutoLayout } from '../src/core/layout.js';
import { reconcileGraph } from '../src/core/reconcile.js';
import {
  DEFAULT_MEMORY_CONFIG,
  type ConversationEntity,
  type DiagnosticsSnapshot,
  type GitHealthSnapshot,
  type ImplementationStage,
  type NodeRole,
  type OpenLoopItem,
  type ProductMemoryConfig,
  type ProductMemoryUsage,
  type ProjectMindConfig,
  type ProjectMindGraph,
  type ViewGranularity,
  type YakScopeMutation,
  type YakScopePayload,
} from '../src/types.js';
import { createLiveConversation, listLiveConversations } from './antigravity.js';
import { scanGitRepo } from './git.js';
import {
  atomicWriteJson,
  defaultDataDir,
  readCachedConversations,
  readJsonIfExists,
  readLastWorkspace,
  readStoredState,
  readTelemetryEvents,
  readWorkspaceProjectId,
  readWorkspaceStorageMode,
  resolveStorageLocation,
  saveStoredState,
  saveWorkspaceProjectId,
  saveWorkspaceStorageMode,
  writeLastWorkspace,
} from './storage.js';
import { scanAntigravityTranscriptsWithStats } from './transcripts.js';
import type {
  GitSnapshotInput,
  HookTelemetryEvent,
  LiveConversationRecord,
} from '../src/core/reconcile.js';

function slugifyId(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 28) || `item-${Date.now()}`
  );
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function computeMemorySourceHash(conv: ConversationEntity): string {
  const payload = JSON.stringify({
    title: conv.title,
    summary: conv.summary,
    files: [...conv.filesTouched].sort(),
    decisions: conv.keyDecisions,
    lastTouchedAt: conv.lastTouchedAt ?? '',
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

function resolveMemoryConfig(config: ProjectMindConfig | null | undefined): ProductMemoryConfig {
  return {
    ...DEFAULT_MEMORY_CONFIG,
    ...(config?.memory ?? {}),
  };
}

function resolveMemoryUsage(
  graph: ProjectMindGraph | null | undefined,
  pendingCount: number,
): ProductMemoryUsage {
  const today = todayUtc();
  const prev = graph?.memoryUsage;
  return {
    dateUtc: today,
    analyzedToday: prev?.dateUtc === today ? (prev.analyzedToday ?? 0) : 0,
    totalAnalyzed: prev?.totalAnalyzed ?? 0,
    pendingCount,
    ...(prev?.lastAnalyzedAt ? { lastAnalyzedAt: prev.lastAnalyzedAt } : {}),
    ...(prev?.lastError ? { lastError: prev.lastError } : {}),
  };
}

function isHistoricalConversation(conv: ConversationEntity, nowMs: number): boolean {
  const ms = conv.createdAt ? Date.parse(conv.createdAt) : NaN;
  if (!Number.isFinite(ms)) return false;
  return nowMs - ms > 24 * 60 * 60 * 1000 && !conv.memoryAnalyzedAt;
}

function countPendingAnalyses(
  graph: ProjectMindGraph,
  memory: ProductMemoryConfig,
  nowMs = Date.now(),
): { pendingCount: number; historicalBlockedCount: number } {
  let pendingCount = 0;
  let historicalBlockedCount = 0;
  for (const conv of graph.conversations) {
    if (conv.isSubagent) continue;
    const hash = computeMemorySourceHash(conv);
    if (conv.memorySourceHash === hash) continue;
    if (!memory.allowHistoricalAnalysis && isHistoricalConversation(conv, nowMs)) {
      historicalBlockedCount++;
      continue;
    }
    pendingCount++;
  }
  return { pendingCount, historicalBlockedCount };
}

function resolvePreferredStorageMode(
  workspacePath: string,
  gitInfo: GitSnapshotInput,
): { mode: 'repo' | 'local'; repoExisting: { config: ProjectMindConfig | null; graph: ProjectMindGraph | null } } {
  const rootPath = gitInfo.available && gitInfo.repoRoot ? gitInfo.repoRoot : workspacePath;
  const savedPref = readWorkspaceStorageMode(DATA_DIR, rootPath);
  const repoLoc = resolveStorageLocation({
    workspacePath,
    dataDir: DATA_DIR,
    isGitRepo: gitInfo.available,
    repoRoot: gitInfo.repoRoot,
    preferredMode: 'repo',
  });
  const repoExisting = readStoredState(repoLoc);

  if (savedPref) {
    return { mode: savedPref, repoExisting };
  }
  // Backwards-compatible: respect existing in-repo .yakscope/config.json if present
  if (gitInfo.available && repoExisting.config) {
    return { mode: repoExisting.config.storageMode ?? 'repo', repoExisting };
  }
  // Local-first default for all new workspaces (including git repos)
  return { mode: 'local', repoExisting };
}

const STAGE_ORDER: Record<ImplementationStage, number> = {
  discussed: 0,
  proposed: 1,
  'code-suggested': 2,
  reported: 3,
  edited: 4,
  verified: 5,
};

function loadTranscriptExcerpts(): Record<string, { firstPrompt?: string; assistantExcerpts?: string[] }> {
  const indexPath = path.join(DATA_DIR, 'transcript-index.json');
  const parsed = readJsonIfExists<{
    version?: number;
    entries?: Record<string, { firstPrompt?: string; assistantExcerpts?: string[] }>;
  }>(indexPath);
  return parsed?.entries ?? {};
}

function buildGitHealth(gitInfo: GitSnapshotInput): GitHealthSnapshot | undefined {
  if (!gitInfo.available) return undefined;
  return {
    currentBranch: gitInfo.currentBranch || 'main',
    dirtyFiles: gitInfo.dirtyFiles,
    unmergedBranchCount: gitInfo.branches.filter(
      (b) => !b.merged && b.name !== 'main' && b.name !== 'master',
    ).length,
    totalCommits: gitInfo.commits.length,
  };
}

const APP_URI = 'ui://yakscope/app.html';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseDataDirArg(argv: string[]): string {
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim();
      if (value) return path.resolve(value);
    }
  }
  return defaultDataDir();
}

const DATA_DIR = parseDataDirArg(process.argv.slice(2));

function loadAppHtml(): string {
  const candidates = [
    process.env.YAKSCOPE_APP_HTML,
    path.resolve(__dirname, '../app/app.html'),
    path.resolve(__dirname, '../dist/app/app.html'),
  ].filter((p): p is string => Boolean(p));

  for (const filePath of candidates) {
    try {
      return readFileSync(filePath, 'utf8');
    } catch {
      // Try next candidate
    }
  }
  return '<!doctype html><html><body style="background:#090C15;color:#FAF9FF;font-family:sans-serif;padding:24px"><h1>YakScope</h1><p>dist/app/app.html not found. Run <code>npm run build</code>.</p></body></html>';
}

function buildSamplePayload(options: {
  workspacePath?: string;
  activeConversationId?: string;
  focusId?: string;
  viewMode?: ViewGranularity;
  warnings?: string[];
  isGitRepo?: boolean;
}): YakScopePayload {
  const config = structuredClone(sampleConfigJson) as ProjectMindConfig;
  const graph = structuredClone(sampleGraphJson) as ProjectMindGraph;
  graph.source = 'sample';
  return {
    config,
    graph,
    meta: {
      mode: 'sample',
      workspacePath: options.workspacePath,
      storagePath: 'bundled sample · Daytrip',
      storageMode: config.storageMode,
      isGitRepo: Boolean(options.isGitRepo),
      activeConversationId: options.activeConversationId,
      focusId: options.focusId,
      viewMode: options.viewMode,
      lastSyncedAt: new Date().toISOString(),
      warnings: options.warnings ?? [],
    },
  };
}

function mergeLiveRecord(
  existing: LiveConversationRecord | undefined,
  incoming: LiveConversationRecord,
  inferOfficialFromTitle: boolean,
): LiveConversationRecord {
  const mergedDecisions = [
    ...new Set([
      ...(existing?.keyDecisions ?? []),
      ...(incoming.keyDecisions ?? []),
    ]),
  ];
  const incomingHasOfficial = inferOfficialFromTitle
    ? (incoming.hasOfficialTitle ?? Boolean(incoming.title))
    : Boolean(incoming.hasOfficialTitle);
  const existingHasOfficial = Boolean(existing?.hasOfficialTitle);
  const title = incomingHasOfficial
    ? incoming.title || existing?.title
    : existingHasOfficial
      ? existing?.title
      : incoming.title || existing?.title;
  return {
    ...existing,
    ...incoming,
    title,
    hasOfficialTitle: incomingHasOfficial || existingHasOfficial,
    summary: incoming.summary || existing?.summary,
    createTime: existing?.createTime || incoming.createTime,
    updateTime: incoming.updateTime || existing?.updateTime,
    keyDecisions: mergedDecisions.length > 0 ? mergedDecisions : undefined,
  };
}

function resolveWorkspacePath(explicitPath?: string): string {
  return (
    explicitPath ||
    readLastWorkspace(DATA_DIR) ||
    process.env.YAKSCOPE_WORKSPACE ||
    process.cwd()
  );
}

async function syncWorkspace(options: {
  workspacePath?: string;
  conversationId?: string;
  projectId?: string;
  focusId?: string;
  viewMode?: ViewGranularity;
  useSample?: boolean;
}): Promise<YakScopePayload> {
  const workspacePath = path.resolve(resolveWorkspacePath(options.workspacePath));
  writeLastWorkspace(DATA_DIR, workspacePath);

  const activeConversationId =
    options.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || undefined;

  const gitInfo = await scanGitRepo(workspacePath);
  if (options.useSample) {
    return buildSamplePayload({
      workspacePath: gitInfo.repoRoot ?? workspacePath,
      activeConversationId,
      focusId: options.focusId,
      viewMode: options.viewMode,
      isGitRepo: gitInfo.available,
    });
  }

  // Local-first storage resolution (respecting explicit preference or pre-existing in-repo config)
  const { mode: preferredMode, repoExisting } = resolvePreferredStorageMode(workspacePath, gitInfo);
  const loc = resolveStorageLocation({
    workspacePath,
    dataDir: DATA_DIR,
    isGitRepo: gitInfo.available,
    repoRoot: gitInfo.repoRoot,
    preferredMode,
  });
  const existing = preferredMode === 'repo' ? repoExisting : readStoredState(loc);
  const hookEvents = readTelemetryEvents(loc.telemetryPath);
  const memoryCfg = resolveMemoryConfig(existing.config);

  const projectId =
    options.projectId ||
    readWorkspaceProjectId(DATA_DIR, loc.workspacePath) ||
    process.env.ANTIGRAVITY_PROJECT_ID ||
    undefined;
  if (projectId) {
    saveWorkspaceProjectId(DATA_DIR, loc.workspacePath, projectId);
  }

  const cachedConvs = readCachedConversations(DATA_DIR);
  const knownConversationIds = projectId
    ? cachedConvs.filter((c) => c.projectId === projectId).map((c) => c.id)
    : [];

  const liveRes = await listLiveConversations({
    projectId,
    includeArchived: true,
    maxPages: 3,
  });

  // Build parentLinks from ConversationService records for nested subagent transcript rollup
  const parentLinks: Record<string, string> = {};
  for (const c of [...cachedConvs, ...liveRes.conversations]) {
    if (c.parentConversationId && c.parentConversationId !== c.id) {
      parentLinks[c.id] = c.parentConversationId;
    } else if (c.rootConversationId && c.rootConversationId !== c.id) {
      parentLinks[c.id] = c.rootConversationId;
    }
  }

  const { conversations: transcripts, stats: transcriptStats } =
    await scanAntigravityTranscriptsWithStats({
      workspacePath: loc.workspacePath,
      dataDir: DATA_DIR,
      maxConversations: 300,
      knownConversationIds,
      parentLinks,
    });

  // Merge live sources: prefer official ConversationService metadata, enrich with transcript files/timestamps
  const mergedLiveMap = new Map<string, LiveConversationRecord>();
  const syntheticHooks: HookTelemetryEvent[] = [];

  for (const tr of transcripts) {
    mergedLiveMap.set(tr.id, {
      id: tr.id,
      title: tr.title,
      hasOfficialTitle: false,
      summary: tr.summary,
      createTime: tr.createTime,
      updateTime: tr.updateTime,
      keyDecisions: tr.keyDecisions,
      subagents: tr.subagents,
      extractedOpenLoops: tr.extractedOpenLoops,
      assistantExcerpts: tr.assistantExcerpts,
      hasCodeBlocksInReply: tr.hasCodeBlocksInReply,
      hasPlanArtifact: tr.hasPlanArtifact,
      reportedImplemented: tr.reportedImplemented,
      testRuns: tr.testRuns,
    });
    for (const file of tr.filesTouched) {
      syntheticHooks.push({
        ts: tr.updateTime ?? new Date().toISOString(),
        event: 'file_touch',
        conversationId: tr.id,
        file,
      });
    }
  }

  for (const cached of cachedConvs) {
    const tr = mergedLiveMap.get(cached.id);
    // Keep cached record if it belongs to this workspace (matched transcript, hook, existing, or active projectId)
    const relevant =
      Boolean(tr) ||
      hookEvents.some((h) => h.conversationId === cached.id) ||
      Boolean(existing.graph?.conversations.some((c) => c.id === cached.id)) ||
      (projectId !== undefined && cached.projectId === projectId);
    if (!relevant) continue;
    mergedLiveMap.set(cached.id, mergeLiveRecord(tr, cached, false));
  }

  for (const live of liveRes.conversations) {
    const tr = mergedLiveMap.get(live.id);
    mergedLiveMap.set(live.id, mergeLiveRecord(tr, live, true));
  }

  const combinedLive = [...mergedLiveMap.values()];
  const combinedHooks = [...syntheticHooks, ...hookEvents];
  const warnings: string[] = [];

  // Count archived exclusions and unmatched records for diagnostics
  const archivedExcluded = memoryCfg.includeArchived
    ? 0
    : combinedLive.filter((c) => c.archived && c.id !== activeConversationId).length;
  const unmatchedConversationsCount = Math.max(
    0,
    liveRes.conversations.length - combinedLive.filter((c) => liveRes.conversations.some((l) => l.id === c.id)).length,
  );

  // If workspace has zero stored conversations, zero live/transcript conversations, and zero hook events,
  // show Daytrip sample so first-run UI is never empty (with an explicit warning).
  const hasRealData =
    combinedLive.length > 0 ||
    (existing.graph?.conversations.length ?? 0) > 0 ||
    hookEvents.length > 0;

  if (!hasRealData && liveRes.warning) warnings.push(liveRes.warning);

  if (!hasRealData && !gitInfo.available) {
    warnings.push('No conversations or git repo found here yet — previewing Daytrip sample map.');
    return buildSamplePayload({
      workspacePath: loc.workspacePath,
      activeConversationId,
      focusId: options.focusId,
      viewMode: options.viewMode,
      warnings,
      isGitRepo: false,
    });
  }

  if (!hasRealData && gitInfo.commits.length === 0) {
    warnings.push('No conversations or commits recorded yet — previewing Daytrip sample map.');
    return buildSamplePayload({
      workspacePath: loc.workspacePath,
      activeConversationId,
      focusId: options.focusId,
      viewMode: options.viewMode,
      warnings,
      isGitRepo: true,
    });
  }

  // Strictly ConversationService IDs (not transcript-only IDs)
  const knownTopLevelIds = [
    ...new Set([
      ...cachedConvs.map((c) => c.id),
      ...liveRes.conversations.map((c) => c.id),
    ]),
  ];

  const reconciled = reconcileGraph({
    existingConfig: existing.config,
    existingGraph: existing.graph,
    liveConversations: combinedLive,
    gitInfo,
    hookEvents: combinedHooks,
    workspacePath: loc.workspacePath,
    activeConversationId,
    knownTopLevelIds: knownTopLevelIds.length > 0 ? knownTopLevelIds : undefined,
    includeArchived: memoryCfg.includeArchived,
  });

  if (existing.graph?.source === 'sample') {
    reconciled.graph.source = 'live';
  }

  const effectiveMemory = resolveMemoryConfig(reconciled.config);
  const { pendingCount } = countPendingAnalyses(reconciled.graph, effectiveMemory);
  const memoryUsage = resolveMemoryUsage(reconciled.graph, pendingCount);
  reconciled.graph.memoryUsage = memoryUsage;

  const lastHookAt = hookEvents.length > 0
    ? [...hookEvents].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))[0]?.ts
    : undefined;
  const emptySessionsCount = reconciled.graph.conversations.filter(
    (c) => c.filesTouched.length === 0 && (c.title === 'Discussion' || !c.summary),
  ).length;
  const diagnostics: DiagnosticsSnapshot = {
    hookEventsCount: hookEvents.length,
    ...(lastHookAt ? { lastHookAt } : {}),
    conversationServiceAvailable: liveRes.available,
    cachedConversationsCount: cachedConvs.length,
    transcriptsScanned: transcriptStats.transcriptsScanned,
    transcriptsMatched: transcriptStats.transcriptsMatched,
    subagentsRolledUp: transcriptStats.subagentsRolledUp,
    archivedExcluded,
    emptySessionsCount,
    unmatchedConversationsCount,
    storageMode: loc.storageMode,
    storagePath: loc.displayPath,
    gitAvailable: gitInfo.available,
  };

  // Persist atomically when we have real live or stored nodes
  if (reconciled.graph.conversations.length > 0) {
    try {
      saveStoredState(loc, reconciled.config, reconciled.graph);
    } catch (err) {
      warnings.push(
        `Could not persist graph to ${loc.dir}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    warnings.push(
      'Git repo detected, but zero Antigravity conversations are linked yet. Showing Daytrip sample map.',
    );
    return buildSamplePayload({
      workspacePath: loc.workspacePath,
      activeConversationId,
      focusId: options.focusId,
      viewMode: options.viewMode,
      warnings,
      isGitRepo: true,
    });
  }

  return {
    config: reconciled.config,
    graph: reconciled.graph,
    meta: {
      mode: 'live',
      workspacePath: loc.workspacePath,
      storagePath: loc.displayPath,
      storageMode: loc.storageMode,
      isGitRepo: loc.isGitRepo,
      activeConversationId,
      focusId: options.focusId,
      viewMode: options.viewMode,
      lastSyncedAt: new Date().toISOString(),
      warnings,
      gitHealth: buildGitHealth(gitInfo),
      liveCounts: {
        conversations: reconciled.graph.conversations.length,
        gitCommits: gitInfo.commits.length,
        hookEvents: hookEvents.length,
      },
      diagnostics,
      memoryUsage,
      memoryConfig: effectiveMemory,
      pendingAnalysisCount: pendingCount,
    },
  };
}

function summarizePayload(payload: YakScopePayload): string {
  const { config, graph, meta } = payload;
  const label = meta.mode === 'live' ? `${config.projectName} (live)` : `${config.projectName} (sample)`;
  const warn = meta.warnings.length ? ` Notes: ${meta.warnings.join(' ')}` : '';
  return `Opened YakScope for ${label}: ${graph.features.length} features, ${graph.conversations.length} conversations, ${graph.edges.length} links.${warn}`;
}

async function applyMutation(
  workspacePathRaw: string | undefined,
  mutation: YakScopeMutation,
): Promise<YakScopePayload> {
  const workspacePath = path.resolve(resolveWorkspacePath(workspacePathRaw));
  const gitInfo = await scanGitRepo(workspacePath);

  const { mode: currentMode, repoExisting } = resolvePreferredStorageMode(workspacePath, gitInfo);
  const repoLoc = resolveStorageLocation({
    workspacePath,
    dataDir: DATA_DIR,
    isGitRepo: gitInfo.available,
    repoRoot: gitInfo.repoRoot,
    preferredMode: 'repo',
  });
  let loc = resolveStorageLocation({
    workspacePath,
    dataDir: DATA_DIR,
    isGitRepo: gitInfo.available,
    repoRoot: gitInfo.repoRoot,
    preferredMode: currentMode,
  });
  const stored = currentMode === 'repo' ? repoExisting : readStoredState(loc);

  if (!stored.config || !stored.graph) {
    return buildSamplePayload({
      workspacePath: loc.workspacePath,
      isGitRepo: gitInfo.available,
      warnings: ['No persisted live graph found yet; mutation was not written.'],
    });
  }

  const config = structuredClone(stored.config);
  let graph = structuredClone(stored.graph);
  const nowIso = new Date().toISOString();
  const maxDay = Math.max(1, graph.maxDay);

  switch (mutation.type) {
    case 'kill': {
      const c = graph.conversations.find((item) => item.id === mutation.id);
      if (c) {
        c.tombstone = mutation.tombstone.trim() || `Pruned manually on Day ${maxDay}.`;
        c.killedDay = maxDay;
        c.killedAt = nowIso;
        c.status = 'killed';
        c.revivedDay = undefined;
        c.wasMerged = c.merged;
        c.merged = false;
        c.lastTouchedDay = maxDay;
        c.lastTouchedAt = nowIso;
      }
      break;
    }
    case 'revive': {
      const c = graph.conversations.find((item) => item.id === mutation.id);
      if (c) {
        c.revivedDay = maxDay;
        c.lastTouchedDay = maxDay;
        c.lastTouchedAt = nowIso;
        c.merged = false;
        c.status = 'active';
        c.tombstone = null;
      }
      break;
    }
    case 'promote': {
      const c = graph.conversations.find((item) => item.id === mutation.id);
      if (c) {
        c.promotedDay = maxDay;
        c.promotedAt = nowIso;
        if (!c.merged) {
          c.lastTouchedDay = maxDay;
          c.lastTouchedAt = nowIso;
          c.status = 'active';
        }
      }
      break;
    }
    case 'set_decay': {
      const d = Math.max(1, Math.min(26, Math.round(mutation.dormantAfterDays)));
      const g = Math.max(d + 1, Math.min(28, Math.round(mutation.ghostAfterDays)));
      config.decay.dormantAfterDays = d;
      config.decay.ghostAfterDays = g;
      break;
    }
    case 'reset_decay': {
      config.decay.dormantAfterDays = 6;
      config.decay.ghostAfterDays = 14;
      break;
    }
    case 'assign_feature': {
      const c = graph.conversations.find((item) => item.id === mutation.id);
      if (c) {
        c.featureId = mutation.featureId;
        c.manualFeature = true;
      }
      break;
    }
    case 'create_feature': {
      const id =
        mutation.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 28) || `feat-${Date.now()}`;
      if (!graph.features.some((f) => f.id === id)) {
        graph.features.push({
          id,
          title: mutation.title.trim(),
          role: mutation.role,
          status: 'active',
          summary: mutation.summary?.trim() || 'User-created feature platform.',
          tombstone: null,
          anchor: [0, 0, 76],
          labelOffset: [0, 0],
        });
      }
      break;
    }
    case 'set_original_scope': {
      const f = graph.features.find((item) => item.id === mutation.id);
      if (f) {
        f.originalScope = mutation.originalScope;
      }
      break;
    }
    case 'set_storage_mode': {
      config.storageMode = mutation.storageMode;
      saveWorkspaceStorageMode(DATA_DIR, loc.workspacePath, mutation.storageMode);
      loc = resolveStorageLocation({
        workspacePath,
        dataDir: DATA_DIR,
        isGitRepo: gitInfo.available,
        repoRoot: gitInfo.repoRoot,
        preferredMode: mutation.storageMode,
      });
      if (
        repoExisting.config &&
        path.resolve(repoLoc.configPath) !== path.resolve(loc.configPath)
      ) {
        repoExisting.config.storageMode = mutation.storageMode;
        atomicWriteJson(repoLoc.configPath, repoExisting.config);
      }
      break;
    }
    case 'rename_conversation': {
      const c = graph.conversations.find((item) => item.id === mutation.id);
      const trimmed = mutation.title.trim().slice(0, 80);
      if (c && trimmed) {
        c.title = trimmed;
        c.manualTitle = true;
      }
      break;
    }
    case 'rename_feature': {
      const f = graph.features.find((item) => item.id === mutation.id);
      const trimmed = mutation.title.trim().slice(0, 60);
      if (f && trimmed) {
        f.title = trimmed;
        f.manualTitle = true;
      }
      break;
    }
    case 'set_work_category': {
      const c = graph.conversations.find((item) => item.id === mutation.id);
      if (c) {
        c.workCategory = mutation.workCategory;
      }
      break;
    }
    case 'set_secondary_features': {
      const c = graph.conversations.find((item) => item.id === mutation.id);
      if (c) {
        c.secondaryFeatureIds = [
          ...new Set(mutation.featureIds.filter((id) => id && id !== c.featureId)),
        ];
      }
      break;
    }
    case 'link_features': {
      const from = graph.features.find((f) => f.id === mutation.fromId);
      if (from && mutation.fromId !== mutation.toId) {
        const current = new Set(from.relatedFeatureIds ?? []);
        if (mutation.linked) current.add(mutation.toId);
        else current.delete(mutation.toId);
        from.relatedFeatureIds = [...current];
      }
      break;
    }
    case 'set_implementation_stage': {
      const c = graph.conversations.find((item) => item.id === mutation.id);
      if (c) {
        c.implementationStage = mutation.stage;
      }
      break;
    }
    case 'record_check': {
      const c = graph.conversations.find((item) => item.id === mutation.id);
      if (c) {
        const checks = [...(c.checks ?? [])];
        checks.unshift({
          id: `chk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: mutation.kind,
          status: mutation.status,
          recordedAt: nowIso,
          ...(mutation.note?.trim() ? { note: mutation.note.trim().slice(0, 200) } : {}),
          source: 'manual',
        });
        c.checks = checks.slice(0, 30);
        const hasPassed = c.checks.some((ch) => ch.status === 'passed');
        const hasFailed = c.checks.some((ch) => ch.status === 'failed');
        if (hasPassed && !hasFailed) {
          c.implementationStage = 'verified';
        } else if (hasFailed && c.implementationStage === 'verified') {
          c.implementationStage = c.filesTouched.length > 0 ? 'edited' : 'reported';
        }
      }
      break;
    }
    case 'add_open_loop': {
      const title = mutation.title.trim().slice(0, 140);
      if (title) {
        const loops: OpenLoopItem[] = [...(graph.openLoops ?? [])];
        loops.unshift({
          id: `loop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title,
          ...(mutation.detail?.trim() ? { detail: mutation.detail.trim().slice(0, 400) } : {}),
          status: 'open',
          sourceConversationId: mutation.sourceConversationId,
          featureId: mutation.featureId ?? null,
          implementedByConversationIds: [],
          ...(mutation.files?.length ? { files: mutation.files.slice(0, 8) } : {}),
          createdAt: nowIso,
          updatedAt: nowIso,
          source: 'manual',
        });
        graph.openLoops = loops;
      }
      break;
    }
    case 'update_open_loop': {
      const loop = graph.openLoops?.find((l) => l.id === mutation.id);
      if (loop) {
        if (mutation.status) loop.status = mutation.status;
        if (mutation.title?.trim()) loop.title = mutation.title.trim().slice(0, 140);
        if (mutation.progressNote !== undefined) {
          loop.progressNote = mutation.progressNote.trim().slice(0, 280) || undefined;
        }
        if (mutation.implementedByConversationId) {
          loop.implementedByConversationIds = [
            ...new Set([
              ...(loop.implementedByConversationIds ?? []),
              mutation.implementedByConversationId,
            ]),
          ];
        }
        loop.updatedAt = nowIso;
      }
      break;
    }
    case 'delete_open_loop': {
      if (graph.openLoops) {
        graph.openLoops = graph.openLoops.filter((l) => l.id !== mutation.id);
      }
      break;
    }
    case 'set_memory_config': {
      const merged = {
        ...resolveMemoryConfig(config),
        ...mutation.patch,
      };
      merged.dailyLimit = Math.max(1, Math.min(200, Math.round(merged.dailyLimit)));
      merged.maxExcerptChars = Math.max(300, Math.min(4000, Math.round(merged.maxExcerptChars)));
      config.memory = merged;
      break;
    }
    case 'clear_memory': {
      for (const c of graph.conversations) {
        delete c.intent;
        delete c.reportedImpact;
        delete c.memoryAnalyzedAt;
        delete c.memorySourceHash;
        delete c.workCategory;
        if (!c.manualFeature) {
          delete c.secondaryFeatureIds;
        }
      }
      if (graph.openLoops) {
        graph.openLoops = graph.openLoops.filter((l) => l.source !== 'ai');
      }
      graph.memoryUsage = {
        dateUtc: todayUtc(),
        analyzedToday: 0,
        totalAnalyzed: 0,
        pendingCount: graph.conversations.filter((c) => !c.isSubagent).length,
      };
      break;
    }
  }

  graph.generatedAt = nowIso;
  graph = computeAutoLayout(graph);
  const memoryCfg = resolveMemoryConfig(config);
  const { pendingCount } = countPendingAnalyses(graph, memoryCfg);
  const memoryUsage = resolveMemoryUsage(graph, pendingCount);
  graph.memoryUsage = memoryUsage;
  saveStoredState(loc, config, graph);

  return {
    config,
    graph,
    meta: {
      mode: 'live',
      workspacePath: loc.workspacePath,
      storagePath: loc.displayPath,
      storageMode: loc.storageMode,
      isGitRepo: loc.isGitRepo,
      lastSyncedAt: nowIso,
      warnings: [],
      gitHealth: buildGitHealth(gitInfo),
      memoryUsage,
      memoryConfig: memoryCfg,
      pendingAnalysisCount: pendingCount,
    },
  };
}

async function branchConversation(options: {
  workspacePath?: string;
  parentId: string;
  title: string;
  role: NodeRole;
  promptText?: string;
}): Promise<YakScopePayload> {
  const current = await syncWorkspace({ workspacePath: options.workspacePath });
  const gitInfo = await scanGitRepo(current.meta.workspacePath ?? resolveWorkspacePath(options.workspacePath));
  const loc = resolveStorageLocation({
    workspacePath: current.meta.workspacePath ?? resolveWorkspacePath(options.workspacePath),
    dataDir: DATA_DIR,
    isGitRepo: gitInfo.available,
    repoRoot: gitInfo.repoRoot,
    preferredMode: current.config.storageMode,
  });

  const parent = current.graph.conversations.find((c) => c.id === options.parentId);
  const cleanTitle = options.title.trim() || `Follow-up · ${parent?.title ?? 'branch'}`;
  const slug =
    cleanTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || `branch-${Date.now()}`;

  const promptSeed = options.promptText?.trim()
    ? options.promptText.trim()
    : parent
      ? `Branching from "${parent.title}" (${parent.gitBranch}). Summary: ${parent.summary}`
      : `Starting new thread "${cleanTitle}".`;

  const created = await createLiveConversation({
    title: cleanTitle,
    tags: ['yakscope'],
    promptText: promptSeed,
  });

  const newId = created.conversation?.id ?? `fork-${Date.now()}`;
  const nowIso = new Date().toISOString();
  const maxDay = Math.max(1, current.graph.maxDay);

  for (const c of current.graph.conversations) {
    c.isCurrent = false;
  }

  const branchNode: ConversationEntity = {
    id: newId,
    title: cleanTitle,
    featureId: parent?.featureId ?? null,
    role: options.role,
    status: 'active',
    sourceTool: 'antigravity',
    createdDay: maxDay,
    lastTouchedDay: maxDay,
    createdAt: nowIso,
    lastTouchedAt: nowIso,
    gitBranch: `${options.role === 'spike' ? 'spike' : 'work'}/${slug}`,
    merged: false,
    commitsCount: 0,
    filesTouched: parent ? parent.filesTouched.slice(0, 2) : [],
    summary: `Branched from "${parent?.title ?? options.parentId}". Context seeded for follow-up.`,
    keyDecisions: [],
    tombstone: null,
    isCurrent: true,
    position: [0, 0, 76],
  };

  current.graph.conversations.push(branchNode);
  if (parent) {
    current.graph.edges.push({
      from: parent.id,
      to: newId,
      type: 'lineage',
      weight: 0.82,
      files: branchNode.filesTouched.length ? branchNode.filesTouched : undefined,
    });
  }

  current.graph = computeAutoLayout(current.graph);
  if (created.warning) {
    current.meta.warnings.push(created.warning);
  }
  current.meta.activeConversationId = newId;
  current.meta.focusId = newId;
  current.meta.lastSyncedAt = nowIso;

  if (current.meta.mode === 'live') {
    saveStoredState(loc, current.config, current.graph);
  }

  return current;
}

const server = new McpServer({
  name: 'yakscope',
  version: '0.6.0',
});

server.registerResource(
  'YakScope Explorer App',
  APP_URI,
  {
    mimeType: 'text/html;profile=mcp-app',
    description: 'Interactive build map of your AI coding conversations, git branches, file collisions, and scope drift.',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: loadAppHtml(),
      },
    ],
  }),
);

server.registerTool(
  'open_yakscope',
  {
    title: 'YakScope',
    description:
      'Open YakScope to map the yaks you have shaved — inspect workspace conversations, git branches, file collisions, and scope drift.',
    inputSchema: {
      workspacePath: z.string().optional(),
      conversationId: z.string().optional(),
      projectId: z.string().optional(),
      focusId: z.string().optional(),
      viewMode: z.enum(['hybrid', 'conversations', 'features']).optional(),
      useSample: z.boolean().optional(),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'YakScope', hideFloatingComposer: true },
          { type: 'global', title: 'YakScope' },
        ],
      },
    },
  },
  async (args) => {
    const payload = await syncWorkspace(args ?? {});
    return {
      content: [{ type: 'text', text: summarizePayload(payload) }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'yakscope_sync',
  {
    title: 'Sync YakScope workspace',
    description: 'Refresh YakScope graph state from Antigravity, git, and hook telemetry.',
    inputSchema: {
      workspacePath: z.string().optional(),
      conversationId: z.string().optional(),
      projectId: z.string().optional(),
      useSample: z.boolean().optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args) => {
    const payload = await syncWorkspace(args ?? {});
    return {
      content: [{ type: 'text', text: summarizePayload(payload) }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

const MutationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('kill'), id: z.string(), tombstone: z.string() }),
  z.object({ type: z.literal('revive'), id: z.string() }),
  z.object({ type: z.literal('promote'), id: z.string() }),
  z.object({
    type: z.literal('set_decay'),
    dormantAfterDays: z.number(),
    ghostAfterDays: z.number(),
  }),
  z.object({ type: z.literal('reset_decay') }),
  z.object({
    type: z.literal('assign_feature'),
    id: z.string(),
    featureId: z.string().nullable(),
  }),
  z.object({
    type: z.literal('create_feature'),
    title: z.string(),
    role: z.enum(['pillar', 'feature', 'spike', 'decision', 'bugfix']),
    summary: z.string().optional(),
  }),
  z.object({
    type: z.literal('set_original_scope'),
    id: z.string(),
    originalScope: z.boolean(),
  }),
  z.object({
    type: z.literal('set_storage_mode'),
    storageMode: z.enum(['repo', 'local']),
  }),
  z.object({
    type: z.literal('rename_conversation'),
    id: z.string(),
    title: z.string(),
  }),
  z.object({
    type: z.literal('rename_feature'),
    id: z.string(),
    title: z.string(),
  }),
  z.object({
    type: z.literal('set_work_category'),
    id: z.string(),
    workCategory: z.enum(['feature', 'supporting', 'side', 'admin']),
  }),
  z.object({
    type: z.literal('set_secondary_features'),
    id: z.string(),
    featureIds: z.array(z.string()),
  }),
  z.object({
    type: z.literal('link_features'),
    fromId: z.string(),
    toId: z.string(),
    linked: z.boolean(),
  }),
  z.object({
    type: z.literal('set_implementation_stage'),
    id: z.string(),
    stage: z.enum(['discussed', 'proposed', 'code-suggested', 'reported', 'edited', 'verified']),
  }),
  z.object({
    type: z.literal('record_check'),
    id: z.string(),
    kind: z.enum(['review', 'tests', 'acceptance']),
    status: z.enum(['passed', 'failed']),
    note: z.string().optional(),
  }),
  z.object({
    type: z.literal('add_open_loop'),
    title: z.string(),
    detail: z.string().optional(),
    sourceConversationId: z.string(),
    featureId: z.string().nullable().optional(),
    files: z.array(z.string()).optional(),
  }),
  z.object({
    type: z.literal('update_open_loop'),
    id: z.string(),
    status: z.enum(['open', 'partial', 'implemented', 'verified', 'deferred', 'dismissed']).optional(),
    title: z.string().optional(),
    progressNote: z.string().optional(),
    implementedByConversationId: z.string().optional(),
  }),
  z.object({
    type: z.literal('delete_open_loop'),
    id: z.string(),
  }),
  z.object({
    type: z.literal('set_memory_config'),
    patch: z.object({
      enabled: z.boolean().optional(),
      paused: z.boolean().optional(),
      allowHistoricalAnalysis: z.boolean().optional(),
      dailyLimit: z.number().optional(),
      maxExcerptChars: z.number().optional(),
      includeArchived: z.boolean().optional(),
    }),
  }),
  z.object({
    type: z.literal('clear_memory'),
  }),
]);

server.registerTool(
  'yakscope_mutate',
  {
    title: 'Persist YakScope mutation',
    description: 'Apply and atomically persist a graph edit from the YakScope UI.',
    inputSchema: {
      workspacePath: z.string().optional(),
      mutation: MutationSchema,
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ workspacePath, mutation }) => {
    const payload = await applyMutation(workspacePath, mutation);
    return {
      content: [{ type: 'text', text: summarizePayload(payload) }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'yakscope_branch',
  {
    title: 'Branch conversation',
    description: 'Create a linked follow-up conversation and move the YakScope beacon to it.',
    inputSchema: {
      workspacePath: z.string().optional(),
      parentId: z.string(),
      title: z.string(),
      role: z.enum(['pillar', 'feature', 'spike', 'decision', 'bugfix']),
      promptText: z.string().optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args) => {
    const payload = await branchConversation(args);
    return {
      content: [{ type: 'text', text: summarizePayload(payload) }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

// --- Option A: Agent-assisted / Skill-driven Product Memory tools (model-visible) ---

server.registerTool(
  'yakscope_get_pending_analysis',
  {
    title: 'Get pending YakScope Product Memory analyses',
    description:
      'Returns bounded conversation excerpts awaiting Intelligent Product Memory grouping and Open Loop extraction. Respects opt-in, pause, historical consent, and daily limits.',
    inputSchema: {
      workspacePath: z.string().optional(),
      maxConversations: z.number().int().min(1).max(20).optional(),
      includeHistorical: z.boolean().optional(),
    },
  },
  async (args) => {
    const payload = await syncWorkspace({ workspacePath: args.workspacePath });
    const memory = resolveMemoryConfig(payload.config);
    const { pendingCount, historicalBlockedCount } = countPendingAnalyses(payload.graph, memory);
    const usage = resolveMemoryUsage(payload.graph, pendingCount);

    if (!memory.enabled) {
      return {
        content: [
          {
            type: 'text',
            text: `Product Memory is disabled. Enable it in YakScope Settings before running analysis (${pendingCount} conversations pending).`,
          },
        ],
        structuredContent: {
          allowed: false,
          reason: 'memory_disabled',
          message: 'Enable Product Memory in YakScope Settings first.',
          pendingCount,
          historicalBlockedCount,
          usage,
        },
      };
    }

    if (memory.paused) {
      return {
        content: [
          {
            type: 'text',
            text: `Product Memory is paused (${pendingCount} conversations pending).`,
          },
        ],
        structuredContent: {
          allowed: false,
          reason: 'memory_paused',
          message: 'Product Memory is paused.',
          pendingCount,
          historicalBlockedCount,
          usage,
        },
      };
    }

    const remainingDailyQuota = Math.max(0, memory.dailyLimit - usage.analyzedToday);
    if (remainingDailyQuota <= 0) {
      return {
        content: [
          {
            type: 'text',
            text: `Daily Product Memory limit reached (${usage.analyzedToday}/${memory.dailyLimit}).`,
          },
        ],
        structuredContent: {
          allowed: false,
          reason: 'daily_limit_reached',
          message: `Daily analysis limit (${memory.dailyLimit}) reached for today.`,
          pendingCount,
          historicalBlockedCount,
          remainingDailyQuota: 0,
          usage,
        },
      };
    }

    const allowHistorical =
      memory.allowHistoricalAnalysis && args.includeHistorical !== false;
    const cap = Math.min(args.maxConversations ?? 8, remainingDailyQuota);
    const excerpts = loadTranscriptExcerpts();
    const nowMs = Date.now();
    const items: Array<{
      conversationId: string;
      currentTitle: string;
      manualTitle: boolean;
      manualFeature: boolean;
      gitBranch: string;
      filesTouched: string[];
      createdAt?: string;
      updateTime?: string;
      excerpt: string;
      sourceHash: string;
    }> = [];

    for (const conv of payload.graph.conversations) {
      if (items.length >= cap) break;
      if (conv.isSubagent) continue;
      const sourceHash = computeMemorySourceHash(conv);
      if (conv.memorySourceHash === sourceHash) continue;
      if (!allowHistorical && isHistoricalConversation(conv, nowMs)) continue;

      const tr = excerpts[conv.id];
      const rawParts = [
        tr?.firstPrompt ? `Prompt: ${tr.firstPrompt}` : '',
        conv.summary ? `Summary: ${conv.summary}` : '',
        tr?.assistantExcerpts?.length
          ? `Assistant excerpts:\n${tr.assistantExcerpts.join('\n---\n')}`
          : '',
      ].filter(Boolean);
      const joined = rawParts.join('\n');
      const excerpt =
        joined.length > memory.maxExcerptChars
          ? `${joined.slice(0, memory.maxExcerptChars - 1)}…`
          : joined;

      items.push({
        conversationId: conv.id,
        currentTitle: conv.title,
        manualTitle: Boolean(conv.manualTitle),
        manualFeature: Boolean(conv.manualFeature),
        gitBranch: conv.gitBranch,
        filesTouched: conv.filesTouched.slice(0, 20),
        createdAt: conv.createdAt,
        updateTime: conv.lastTouchedAt,
        excerpt,
        sourceHash,
      });
    }

    const result = {
      allowed: true,
      workspacePath: payload.meta.workspacePath,
      remainingDailyQuota,
      pendingCount,
      historicalBlockedCount,
      usage,
      existingFeatures: payload.graph.features.map((f) => ({
        id: f.id,
        title: f.title,
        role: f.role,
        workCategory: f.workCategory,
      })),
      openLoops: (payload.graph.openLoops ?? [])
        .filter((l) => l.status === 'open' || l.status === 'partial')
        .map((l) => ({
          id: l.id,
          title: l.title,
          status: l.status,
          sourceConversationId: l.sourceConversationId,
          featureId: l.featureId,
        })),
      items,
      responseSchemaHint:
        'Call yakscope_save_memory_analysis with analyses[] containing conversationId, sourceHash, title, workCategory (feature|supporting|side|admin), intent, reportedImpact, featureId/featureTitle, secondaryFeatureTitles, implementationStage, newOpenLoops, and resolvedOpenLoops (use partial + remainingItems when only some recommendations were implemented).',
    };

    return {
      content: [
        {
          type: 'text',
          text: `Prepared ${items.length} bounded conversation excerpt(s) for Product Memory analysis (${remainingDailyQuota} remaining today, ${historicalBlockedCount} historical awaiting consent).`,
        },
      ],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

const SaveMemoryAnalysisSchema = z.object({
  workspacePath: z.string().optional(),
  analyses: z.array(
    z.object({
      conversationId: z.string(),
      sourceHash: z.string().optional(),
      title: z.string().optional(),
      workCategory: z.enum(['feature', 'supporting', 'side', 'admin']).optional(),
      intent: z.string().optional(),
      reportedImpact: z.string().optional(),
      featureId: z.string().optional(),
      featureTitle: z.string().optional(),
      secondaryFeatureTitles: z.array(z.string()).optional(),
      implementationStage: z
        .enum(['discussed', 'proposed', 'code-suggested', 'reported', 'edited', 'verified'])
        .optional(),
      newOpenLoops: z
        .array(
          z.object({
            title: z.string(),
            detail: z.string().optional(),
            files: z.array(z.string()).optional(),
          }),
        )
        .optional(),
      resolvedOpenLoops: z
        .array(
          z.object({
            loopId: z.string(),
            status: z.enum(['partial', 'implemented', 'verified']),
            progressNote: z.string().optional(),
            remainingItems: z.array(z.string()).optional(),
          }),
        )
        .optional(),
    }),
  ),
  featureLinks: z
    .array(
      z.object({
        fromFeatureId: z.string(),
        toFeatureId: z.string(),
      }),
    )
    .optional(),
});

server.registerTool(
  'yakscope_save_memory_analysis',
  {
    title: 'Save YakScope Product Memory analyses',
    description:
      'Persists structured Product Memory results (titles, semantic feature groups, work categories, intent/impact, Open Loops, partial completions, and feature links) without overwriting manual user edits.',
    inputSchema: SaveMemoryAnalysisSchema.shape,
  },
  async (rawArgs) => {
    const args = SaveMemoryAnalysisSchema.parse(rawArgs);
    const workspacePath = path.resolve(resolveWorkspacePath(args.workspacePath));
    const gitInfo = await scanGitRepo(workspacePath);
    const { mode: currentMode, repoExisting } = resolvePreferredStorageMode(workspacePath, gitInfo);
    const loc = resolveStorageLocation({
      workspacePath,
      dataDir: DATA_DIR,
      isGitRepo: gitInfo.available,
      repoRoot: gitInfo.repoRoot,
      preferredMode: currentMode,
    });
    const stored = currentMode === 'repo' ? repoExisting : readStoredState(loc);
    if (!stored.config || !stored.graph) {
      return {
        content: [{ type: 'text', text: 'No persisted YakScope graph found yet. Open YakScope first.' }],
        structuredContent: { ok: false, reason: 'no_graph' },
      };
    }

    const config = structuredClone(stored.config);
    let graph = structuredClone(stored.graph);
    const nowIso = new Date().toISOString();
    const memoryCfg = resolveMemoryConfig(config);

    const ensureProductFeature = (title: string): string => {
      const cleanTitle = title.trim().slice(0, 60);
      const lower = cleanTitle.toLowerCase();
      const existing = graph.features.find((f) => f.title.toLowerCase() === lower);
      if (existing) return existing.id;
      const id = `prod-${slugifyId(cleanTitle)}`;
      if (!graph.features.some((f) => f.id === id)) {
        graph.features.push({
          id,
          title: cleanTitle,
          role: 'feature',
          status: 'active',
          summary: `Product capability inferred from conversations.`,
          tombstone: null,
          anchor: [0, 0, 76],
          labelOffset: [0, 0],
          autoGenerated: true,
        });
      }
      return id;
    };

    graph.openLoops = [...(graph.openLoops ?? [])];
    let analyzedCount = 0;

    for (const item of args.analyses) {
      const conv = graph.conversations.find((c) => c.id === item.conversationId);
      if (!conv) continue;

      if (item.title?.trim() && !conv.manualTitle) {
        conv.title = item.title.trim().slice(0, 72);
      }
      if (item.workCategory) conv.workCategory = item.workCategory;
      if (item.intent?.trim()) conv.intent = item.intent.trim().slice(0, 260);
      if (item.reportedImpact?.trim()) {
        conv.reportedImpact = item.reportedImpact.trim().slice(0, 260);
      }

      if (!conv.manualFeature) {
        if (item.featureId && graph.features.some((f) => f.id === item.featureId)) {
          conv.featureId = item.featureId;
        } else if (item.featureTitle?.trim()) {
          conv.featureId = ensureProductFeature(item.featureTitle);
        }
      }

      if (item.secondaryFeatureTitles?.length) {
        const secIds = item.secondaryFeatureTitles
          .map((t) => t.trim())
          .filter(Boolean)
          .map((t) => ensureProductFeature(t))
          .filter((id) => id !== conv.featureId);
        conv.secondaryFeatureIds = [...new Set(secIds)];
      }

      if (item.implementationStage) {
        const curRank = STAGE_ORDER[conv.implementationStage ?? 'discussed'];
        const nextRank = STAGE_ORDER[item.implementationStage];
        if (nextRank > curRank) {
          conv.implementationStage = item.implementationStage;
        }
      }

      for (const nl of item.newOpenLoops ?? []) {
        const cleanTitle = nl.title.trim().slice(0, 140);
        if (!cleanTitle) continue;
        const dup = graph.openLoops.some(
          (l) =>
            l.sourceConversationId === conv.id &&
            l.title.toLowerCase() === cleanTitle.toLowerCase(),
        );
        if (!dup) {
          graph.openLoops.push({
            id: `loop-ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            title: cleanTitle,
            ...(nl.detail?.trim() ? { detail: nl.detail.trim().slice(0, 400) } : {}),
            status: 'open',
            sourceConversationId: conv.id,
            featureId: conv.featureId,
            implementedByConversationIds: [],
            ...(nl.files?.length ? { files: nl.files.slice(0, 8) } : {}),
            createdAt: nowIso,
            updatedAt: nowIso,
            source: 'ai',
          });
        }
      }

      for (const resLoop of item.resolvedOpenLoops ?? []) {
        const target = graph.openLoops.find((l) => l.id === resLoop.loopId);
        if (!target) continue;
        target.status = resLoop.status;
        target.updatedAt = nowIso;
        target.implementedByConversationIds = [
          ...new Set([...(target.implementedByConversationIds ?? []), conv.id]),
        ];
        if (resLoop.progressNote?.trim()) {
          target.progressNote = resLoop.progressNote.trim().slice(0, 280);
        }
        if (resLoop.status === 'partial' && resLoop.remainingItems?.length) {
          for (const rem of resLoop.remainingItems) {
            const remTitle = rem.trim().slice(0, 140);
            if (!remTitle) continue;
            const dup = graph.openLoops.some(
              (l) =>
                l.parentLoopId === target.id &&
                l.title.toLowerCase() === remTitle.toLowerCase(),
            );
            if (!dup) {
              graph.openLoops.push({
                id: `loop-rem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                title: remTitle,
                status: 'open',
                sourceConversationId: target.sourceConversationId,
                featureId: target.featureId,
                implementedByConversationIds: [],
                parentLoopId: target.id,
                createdAt: nowIso,
                updatedAt: nowIso,
                source: 'ai',
              });
            }
          }
        }
      }

      conv.memoryAnalyzedAt = nowIso;
      conv.memorySourceHash = item.sourceHash ?? computeMemorySourceHash(conv);
      analyzedCount++;
    }

    for (const link of args.featureLinks ?? []) {
      const from = graph.features.find((f) => f.id === link.fromFeatureId);
      if (from && link.fromFeatureId !== link.toFeatureId) {
        from.relatedFeatureIds = [
          ...new Set([...(from.relatedFeatureIds ?? []), link.toFeatureId]),
        ];
      }
    }

    // Remove empty auto-generated features after semantic reassignment
    const usedFeatureIds = new Set(
      graph.conversations.flatMap((c) => [c.featureId, ...(c.secondaryFeatureIds ?? [])]).filter(Boolean),
    );
    graph.features = graph.features.filter(
      (f) => !f.autoGenerated || usedFeatureIds.has(f.id),
    );

    const today = todayUtc();
    const prevUsage = graph.memoryUsage;
    const prevToday = prevUsage?.dateUtc === today ? prevUsage.analyzedToday : 0;
    const { pendingCount } = countPendingAnalyses(graph, memoryCfg);
    const updatedUsage: ProductMemoryUsage = {
      dateUtc: today,
      analyzedToday: prevToday + analyzedCount,
      totalAnalyzed: (prevUsage?.totalAnalyzed ?? 0) + analyzedCount,
      pendingCount,
      lastAnalyzedAt: nowIso,
    };
    graph.memoryUsage = updatedUsage;
    graph.generatedAt = nowIso;
    graph = computeAutoLayout(graph);
    saveStoredState(loc, config, graph);

    const payload: YakScopePayload = {
      config,
      graph,
      meta: {
        mode: 'live',
        workspacePath: loc.workspacePath,
        storagePath: loc.displayPath,
        storageMode: loc.storageMode,
        isGitRepo: loc.isGitRepo,
        lastSyncedAt: nowIso,
        warnings: [],
        gitHealth: buildGitHealth(gitInfo),
        memoryUsage: updatedUsage,
        memoryConfig: memoryCfg,
        pendingAnalysisCount: pendingCount,
      },
    };

    return {
      content: [
        {
          type: 'text',
          text: `Saved Product Memory analysis for ${analyzedCount} conversation(s). ${updatedUsage.analyzedToday}/${memoryCfg.dailyLimit} used today; ${pendingCount} remaining.`,
        },
      ],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[yakscope-mcp] Ready (dataDir=${DATA_DIR})`);
