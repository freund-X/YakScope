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
import type {
  ConversationEntity,
  GitHealthSnapshot,
  NodeRole,
  ProjectMindConfig,
  ProjectMindGraph,
  ViewGranularity,
  YakScopeMutation,
  YakScopePayload,
} from '../src/types.js';
import { createLiveConversation, listLiveConversations } from './antigravity.js';
import { scanGitRepo } from './git.js';
import {
  atomicWriteJson,
  defaultDataDir,
  readCachedConversations,
  readLastWorkspace,
  readStoredState,
  readTelemetryEvents,
  readWorkspaceProjectId,
  resolveStorageLocation,
  saveStoredState,
  saveWorkspaceProjectId,
  writeLastWorkspace,
} from './storage.js';
import { scanAntigravityTranscripts } from './transcripts.js';
import type {
  GitSnapshotInput,
  HookTelemetryEvent,
  LiveConversationRecord,
} from '../src/core/reconcile.js';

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

  // Peek at preferred storage mode from repo config first, then fallback local
  const repoLoc = resolveStorageLocation({
    workspacePath,
    dataDir: DATA_DIR,
    isGitRepo: gitInfo.available,
    repoRoot: gitInfo.repoRoot,
    preferredMode: 'repo',
  });
  const repoExisting = readStoredState(repoLoc);
  const preferredMode = repoExisting.config?.storageMode ?? 'repo';

  const loc = resolveStorageLocation({
    workspacePath,
    dataDir: DATA_DIR,
    isGitRepo: gitInfo.available,
    repoRoot: gitInfo.repoRoot,
    preferredMode,
  });
  const existing = preferredMode === 'repo' ? repoExisting : readStoredState(loc);
  const hookEvents = readTelemetryEvents(loc.telemetryPath);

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

  const [liveRes, transcripts] = await Promise.all([
    listLiveConversations({
      projectId,
      includeArchived: true,
      maxPages: 3,
    }),
    scanAntigravityTranscripts({
      workspacePath: loc.workspacePath,
      dataDir: DATA_DIR,
      maxConversations: 300,
      knownConversationIds,
    }),
  ]);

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
  });

  if (existing.graph?.source === 'sample') {
    reconciled.graph.source = 'live';
  }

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

  const repoLoc = resolveStorageLocation({
    workspacePath,
    dataDir: DATA_DIR,
    isGitRepo: gitInfo.available,
    repoRoot: gitInfo.repoRoot,
    preferredMode: 'repo',
  });
  const repoExisting = readStoredState(repoLoc);
  const currentMode = repoExisting.config?.storageMode ?? 'repo';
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
  }

  graph.generatedAt = nowIso;
  graph = computeAutoLayout(graph);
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
    },
  };
}

async function branchConversation(options: {
  workspacePath?: string;
  parentId: string;
  title: string;
  role: NodeRole;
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

  const promptSeed = parent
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
  version: '0.5.0',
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

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[yakscope-mcp] Ready (dataDir=${DATA_DIR})`);
