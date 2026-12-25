import { analyzeSpatialContext, isSubstantiveCodeFile } from './context.js';
import type {
  ConversationEntity,
  EffectiveStatus,
  FeatureEntity,
  NodeRole,
  YakScopeMeta,
} from '../types.js';

export type GuardrailLens = 'branch' | 'collisions' | 'split-chat' | 'stalled';
export type GuardrailActionKind = 'prompt' | 'branch-chat';

export interface GuardrailInsight {
  id: string;
  lens: GuardrailLens;
  pillLabel: string;
  headline: string;
  detail: string;
  actionLabel: string;
  actionKind: GuardrailActionKind;
  promptText: string;
  affectedConvIds: string[];
  affectedFiles: string[];
  snoozeKey: string;
}

export interface RefactorHotspot {
  file: string;
  threadCount: number;
  featureCount: number;
  bugfixCount: number;
  reason: string;
}

export interface GuardrailEvaluation {
  isPastSketchStage: boolean;
  insights: GuardrailInsight[];
  stripInsights: GuardrailInsight[];
  byLens: Partial<Record<GuardrailLens, GuardrailInsight>>;
  collisionFiles: string[];
  parallelCollisionFiles: string[];
  refactorHotspots: Map<string, RefactorHotspot>;
  stalledConvIds: Set<string>;
}

export interface ScopeBalance {
  hasExplicitBaseline: boolean;
  originalCount: number;
  addedCount: number;
  experimentCount: number;
  experimentThreads: number;
  totalFeatures: number;
}

export interface EvaluateGuardrailsInput {
  conversations: ConversationEntity[];
  features: FeatureEntity[];
  meta: YakScopeMeta;
  day: number;
  maxDay: number;
  projectName: string;
  getEffectiveStatus: (entity: ConversationEntity) => EffectiveStatus;
  getEffectiveRole: (entity: ConversationEntity) => NodeRole;
  isDead: (entity: ConversationEntity) => boolean;
  snoozedKeys?: Set<string>;
}

const NOISE_AREAS = new Set(['Config', 'Docs', 'Root', 'Tests']);
const SNOOZE_STORAGE_KEY = 'yakscope.snoozedGuardrails';
const GUARDRAILS_ENABLED_KEY = 'yakscope.guardrailsEnabled';
const SNOOZE_TTL_MS = 7 * 86_400_000;

function fileBasename(filePath: string): string {
  const norm = filePath.replaceAll('\\', '/').trim();
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function countNonNoiseAreas(
  files: string[],
  projectName: string,
  allWorkspaceFiles: string[],
): number {
  if (files.length === 0) return 0;
  const ctx = analyzeSpatialContext(files, { projectName, allWorkspaceFiles });
  return ctx.areas.filter((a) => !NOISE_AREAS.has(a.name)).length;
}

export function evaluateGuardrails(input: EvaluateGuardrailsInput): GuardrailEvaluation {
  const {
    conversations,
    features,
    meta,
    day,
    maxDay,
    projectName,
    getEffectiveStatus,
    getEffectiveRole,
    isDead,
    snoozedKeys,
  } = input;

  const isSnoozed = (key: string): boolean => Boolean(snoozedKeys?.has(key));
  const isLatestDay = day === maxDay;

  const allWorkspaceFiles = conversations.flatMap((c) => c.filesTouched);
  const uniqueSubstantiveFiles = new Set<string>();
  const fileMap = new Map<string, ConversationEntity[]>();

  for (const c of conversations) {
    const seen = new Set<string>();
    for (const file of c.filesTouched) {
      if (seen.has(file) || !isSubstantiveCodeFile(file)) continue;
      seen.add(file);
      uniqueSubstantiveFiles.add(file);
      const list = fileMap.get(file);
      if (list) list.push(c);
      else fileMap.set(file, [c]);
    }
  }

  const isPastSketchStage = features.length >= 4 || uniqueSubstantiveFiles.size >= 20;
  const activeConv = isLatestDay
    ? conversations.find((c) => c.isCurrent && !isDead(c))
    : undefined;

  const insights: GuardrailInsight[] = [];
  const byLens: Partial<Record<GuardrailLens, GuardrailInsight>> = {};

  // 1. Save / branch guardrail (live mode, latest day only)
  if (isLatestDay && meta.mode === 'live') {
    const dirtySubstantive = (meta.gitHealth?.dirtyFiles ?? []).filter(isSubstantiveCodeFile);
    const dirtyAreas = countNonNoiseAreas(dirtySubstantive, projectName, allWorkspaceFiles);
    const activeUnmergedIds = activeConv
      ? [activeConv.id]
      : conversations.filter((c) => !c.merged && !isDead(c)).map((c) => c.id);

    let branchInsight: GuardrailInsight | null = null;

    if (
      (!meta.isGitRepo || (meta.gitHealth?.totalCommits ?? 0) === 0) &&
      uniqueSubstantiveFiles.size >= 8
    ) {
      const key = 'branch:no-safety-net';
      if (!isSnoozed(key)) {
        branchInsight = {
          id: key,
          lens: 'branch',
          pillLabel: 'No save point',
          headline: `No version history yet (${uniqueSubstantiveFiles.size} files edited)`,
          detail:
            'Save your first checkpoint so you can safely undo if a future AI edit breaks something.',
          actionLabel: 'Ask agent to save checkpoint',
          actionKind: 'prompt',
          promptText:
            'Please check my workspace status, initialize git if needed, and create a clean initial checkpoint commit of my working files (excluding secrets/build artifacts) so I have a safe rollback point.',
          affectedConvIds: activeUnmergedIds,
          affectedFiles: [...uniqueSubstantiveFiles].slice(0, 8),
          snoozeKey: key,
        };
      }
    } else if (
      meta.gitHealth &&
      (dirtySubstantive.length >= 14 ||
        (dirtySubstantive.length >= 8 && dirtyAreas >= 3))
    ) {
      const key = 'branch:dirty-diff';
      if (!isSnoozed(key)) {
        branchInsight = {
          id: key,
          lens: 'branch',
          pillLabel: 'Save point overdue',
          headline: `${dirtySubstantive.length} unsaved files${dirtyAreas >= 2 ? ` across ${dirtyAreas} areas` : ''}`,
          detail:
            'Commit what currently works before starting your next big prompt so you can roll back cleanly.',
          actionLabel: 'Ask agent to save checkpoint',
          actionKind: 'prompt',
          promptText:
            'Please review my current uncommitted changes, verify nothing is obviously broken, and save a clean checkpoint commit with a clear message before we make further edits.',
          affectedConvIds: activeUnmergedIds,
          affectedFiles: dirtySubstantive.slice(0, 8),
          snoozeKey: key,
        };
      }
    } else if (meta.gitHealth && isPastSketchStage && activeConv) {
      const currentBranch = meta.gitHealth.currentBranch || 'main';
      const onDefaultBranch = currentBranch === 'main' || currentBranch === 'master';
      const activeSubFiles = activeConv.filesTouched.filter(isSubstantiveCodeFile);
      const activeAreas = countNonNoiseAreas(activeSubFiles, projectName, allWorkspaceFiles);
      const isRiskyActive = getEffectiveRole(activeConv) === 'spike' || activeAreas >= 2;

      if (onDefaultBranch && dirtySubstantive.length >= 4 && isRiskyActive) {
        const key = 'branch:on-main';
        if (!isSnoozed(key)) {
          branchInsight = {
            id: key,
            lens: 'branch',
            pillLabel: 'Branch suggested',
            headline: `Editing directly on ${currentBranch} with ${dirtySubstantive.length} unsaved files`,
            detail:
              'Your main version is growing. Cut a side branch for this work so main stays safe and clean.',
            actionLabel: 'Ask agent to cut a branch',
            actionKind: 'prompt',
            promptText:
              'I am working directly on main with several changes. Please help me safely move this work onto a new descriptive feature branch without losing my edits.',
            affectedConvIds: [activeConv.id],
            affectedFiles: dirtySubstantive.slice(0, 8),
            snoozeKey: key,
          };
        }
      }
    }

    if (branchInsight) {
      insights.push(branchInsight);
      byLens.branch = branchInsight;
    }
  }

  // 2. Collisions + Pure-Graph Refactor Magnets
  const parallelQualifying: Array<{ file: string; convs: ConversationEntity[] }> = [];
  const refactorHotspots = new Map<string, RefactorHotspot>();

  for (const [file, convs] of fileMap.entries()) {
    const distinctFeatures = new Set(
      convs.map((c) => c.featureId).filter((id): id is string => id !== null),
    );
    const hasUnmergedAlive = convs.some((c) => !c.merged && !isDead(c));

    if (convs.length >= 2 && (hasUnmergedAlive || distinctFeatures.size >= 2)) {
      parallelQualifying.push({ file, convs });
    }

    if (isPastSketchStage) {
      const threadCount = convs.length;
      const featureCount = distinctFeatures.size;
      const bugfixCount = convs.filter((c) => getEffectiveRole(c) === 'bugfix').length;

      if ((threadCount >= 5 && featureCount >= 3) || bugfixCount >= 3) {
        const reason =
          bugfixCount >= 3 && !(threadCount >= 5 && featureCount >= 3)
            ? `Hit by ${bugfixCount} bugfix threads`
            : bugfixCount >= 3
              ? `Touched by ${threadCount} threads across ${featureCount} features (${bugfixCount} bugfixes)`
              : `Touched by ${threadCount} threads across ${featureCount} features`;

        refactorHotspots.set(file, {
          file,
          threadCount,
          featureCount,
          bugfixCount,
          reason,
        });
      }
    }
  }

  parallelQualifying.sort(
    (a, b) => b.convs.length - a.convs.length || a.file.localeCompare(b.file),
  );

  const parallelCollisionFiles = parallelQualifying.map((q) => q.file);
  const hotspotFiles = [...refactorHotspots.keys()].sort((a, b) => {
    const ha = refactorHotspots.get(a)!;
    const hb = refactorHotspots.get(b)!;
    return hb.threadCount - ha.threadCount || hb.bugfixCount - ha.bugfixCount || a.localeCompare(b);
  });
  const collisionFiles = [...new Set([...parallelCollisionFiles, ...hotspotFiles])];

  const collisionConvIds = new Set<string>();
  for (const q of parallelQualifying) {
    for (const c of q.convs) collisionConvIds.add(c.id);
  }
  for (const hf of hotspotFiles) {
    for (const c of fileMap.get(hf) ?? []) collisionConvIds.add(c.id);
  }

  if (parallelCollisionFiles.length > 0 || refactorHotspots.size > 0) {
    const topFile = parallelCollisionFiles[0] ?? hotspotFiles[0];
    const key = `collisions:${topFile}`;
    if (!isSnoozed(key)) {
      let colInsight: GuardrailInsight;
      if (parallelCollisionFiles.length > 0) {
        const n = parallelCollisionFiles.length;
        const topNames = parallelCollisionFiles.slice(0, 2).map(fileBasename).join(', ');
        const extraHotspotNote =
          refactorHotspots.size > 0
            ? ` · ${refactorHotspots.size} refactor hotspot${refactorHotspots.size === 1 ? '' : 's'}`
            : '';
        colInsight = {
          id: key,
          lens: 'collisions',
          pillLabel: `${n} code collision${n === 1 ? '' : 's'}`,
          headline: `Overlap on ${topNames}${extraHotspotNote}`,
          detail:
            'Two open threads edited the same source files. Finish or merge one before letting the agent edit the other.',
          actionLabel: 'Ask agent to reconcile',
          actionKind: 'prompt',
          promptText: `Multiple conversations have touched ${parallelCollisionFiles.slice(0, 4).join(', ')}. Please review the overlapping changes and help me wrap up or merge one track cleanly before making further edits.`,
          affectedConvIds: [...collisionConvIds],
          affectedFiles: collisionFiles.slice(0, 8),
          snoozeKey: key,
        };
      } else {
        const r = refactorHotspots.size;
        const topHotspot = refactorHotspots.get(hotspotFiles[0])!;
        const topBase = fileBasename(topHotspot.file);
        colInsight = {
          id: key,
          lens: 'collisions',
          pillLabel: `${r} refactor hotspot${r === 1 ? '' : 's'}`,
          headline: `${topBase} is a repeat change magnet (${topHotspot.reason.toLowerCase()})`,
          detail:
            'Files edited by almost every thread tend to cause whack-a-mole bugs. A small cleanup split makes future AI edits safer.',
          actionLabel: 'Ask agent for split plan',
          actionKind: 'prompt',
          promptText: `Please inspect ${hotspotFiles.slice(0, 3).join(', ')} which keep colliding across multiple features/bugfixes, and propose a safe plan to split them into smaller focused modules without changing behavior. Show me the plan before making edits.`,
          affectedConvIds: [...collisionConvIds],
          affectedFiles: hotspotFiles.slice(0, 8),
          snoozeKey: key,
        };
      }
      insights.push(colInsight);
      byLens.collisions = colInsight;
    }
  }

  // 3. Split chat guardrail (latest day, active conversation only)
  if (isLatestDay && activeConv) {
    const activeSubFiles = activeConv.filesTouched.filter(isSubstantiveCodeFile);
    const activeAreas = countNonNoiseAreas(activeSubFiles, projectName, allWorkspaceFiles);
    const ageDays = day - activeConv.createdDay;
    const dirtySubstantiveCount = (meta.gitHealth?.dirtyFiles ?? []).filter(
      isSubstantiveCodeFile,
    ).length;

    let splitHeadline: string | null = null;
    if (activeAreas >= 4) {
      splitHeadline = `Active chat spans ${activeAreas} areas (${activeSubFiles.length} files)`;
    } else if (activeSubFiles.length >= 16 && ageDays >= 2) {
      splitHeadline = `Long thread across ${activeSubFiles.length} files (${ageDays} days)`;
    } else if (activeConv.merged && meta.mode === 'live' && dirtySubstantiveCount >= 4) {
      splitHeadline = 'Already shipped — new edits still in this chat';
    }

    if (splitHeadline) {
      const key = `split-chat:${activeConv.id}`;
      if (!isSnoozed(key)) {
        const splitInsight: GuardrailInsight = {
          id: key,
          lens: 'split-chat',
          pillLabel: 'Split chat',
          headline: splitHeadline,
          detail:
            'Starting a fresh chat with a short summary keeps AI edits sharper and history cleaner.',
          actionLabel: 'Start fresh chat',
          actionKind: 'branch-chat',
          promptText: `Continue from "${activeConv.title}" in a clean chat. Focus on the next task without carrying over unrelated history.`,
          affectedConvIds: [activeConv.id],
          affectedFiles: activeSubFiles.slice(0, 8),
          snoozeKey: key,
        };
        insights.push(splitInsight);
        byLens['split-chat'] = splitInsight;
      }
    }
  }

  // 4. Stalled unmerged branches
  const stalledConvs = conversations.filter((c) => {
    const st = getEffectiveStatus(c);
    return st === 'dormant' || st === 'ghost';
  });
  const stalledConvIds = new Set(stalledConvs.map((c) => c.id));

  if (stalledConvIds.size > 0) {
    const n = stalledConvIds.size;
    const key = `stalled:${n}`;
    if (!isSnoozed(key)) {
      const branchNames = stalledConvs
        .slice(0, 4)
        .map((c) => c.gitBranch)
        .filter(Boolean);
      const stalledInsight: GuardrailInsight = {
        id: key,
        lens: 'stalled',
        pillLabel: `${n} stalled`,
        headline: `${n} unmerged branch${n === 1 ? '' : 'es'} sitting idle`,
        detail:
          'Merge what you want to keep or prune dead ends before they drift too far behind main.',
        actionLabel: 'Ask agent to review stalled',
        actionKind: 'prompt',
        promptText: `These unmerged branches have been idle: ${branchNames.join(', ') || '(see map)'}. Please help me review what is worth keeping or merging into main versus what can be safely pruned.`,
        affectedConvIds: [...stalledConvIds],
        affectedFiles: [...new Set(stalledConvs.flatMap((c) => c.filesTouched))].slice(0, 8),
        snoozeKey: key,
      };
      insights.push(stalledInsight);
      byLens.stalled = stalledInsight;
    }
  }

  // Cap top strip at max 3 pills: branch, collisions, and split-chat OR stalled
  const stripInsights: GuardrailInsight[] = [];
  if (byLens.branch) stripInsights.push(byLens.branch);
  if (byLens.collisions) stripInsights.push(byLens.collisions);
  if (byLens['split-chat']) stripInsights.push(byLens['split-chat']);
  else if (byLens.stalled) stripInsights.push(byLens.stalled);

  return {
    isPastSketchStage,
    insights,
    stripInsights: stripInsights.slice(0, 3),
    byLens,
    collisionFiles,
    parallelCollisionFiles,
    refactorHotspots,
    stalledConvIds,
  };
}

export function computeScopeBalance(
  features: FeatureEntity[],
  conversations: ConversationEntity[],
  getEffectiveRole: (entity: ConversationEntity) => NodeRole,
): ScopeBalance {
  const hasExplicitBaseline = features.some((f) => f.originalScope !== undefined);
  let originalCount = 0;
  let addedCount = 0;
  let experimentCount = 0;

  for (const f of features) {
    const isOriginal =
      f.originalScope !== undefined ? f.originalScope : f.role === 'pillar';
    if (isOriginal) originalCount++;
    else if (f.role === 'spike') experimentCount++;
    else addedCount++;
  }

  const experimentThreads = conversations.filter(
    (c) => getEffectiveRole(c) === 'spike',
  ).length;

  return {
    hasExplicitBaseline,
    originalCount,
    addedCount,
    experimentCount,
    experimentThreads,
    totalFeatures: features.length,
  };
}

// --- Workspace-scoped snooze persistence (safe in Node & sandboxed iframes) ---

type SnoozeMap = Record<string, Record<string, number>>;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getSafeStorage(): StorageLike | null {
  try {
    const win = (globalThis as { window?: { localStorage?: StorageLike } }).window;
    if (!win) return null;
    return win.localStorage ?? null;
  } catch {
    return null;
  }
}

function readAllSnoozes(): SnoozeMap {
  try {
    const storage = getSafeStorage();
    if (!storage) return {};
    const raw = storage.getItem(SNOOZE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as SnoozeMap) : {};
  } catch {
    return {};
  }
}

function writeAllSnoozes(data: SnoozeMap): void {
  try {
    const storage = getSafeStorage();
    if (!storage) return;
    storage.setItem(SNOOZE_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage errors inside sandboxed iframes
  }
}

export function readSnoozedKeys(workspaceId: string, nowMs = Date.now()): Set<string> {
  const all = readAllSnoozes();
  const bucket = all[workspaceId];
  if (!bucket || typeof bucket !== 'object') return new Set();
  const active = new Set<string>();
  for (const [key, expiresAt] of Object.entries(bucket)) {
    if (typeof expiresAt === 'number' && expiresAt > nowMs) {
      active.add(key);
    }
  }
  return active;
}

export function snoozeGuardrailKey(
  workspaceId: string,
  key: string,
  nowMs = Date.now(),
): void {
  const all = readAllSnoozes();
  const bucket = { ...(all[workspaceId] ?? {}) };
  // Prune expired entries opportunistically
  for (const [k, exp] of Object.entries(bucket)) {
    if (typeof exp !== 'number' || exp <= nowMs) delete bucket[k];
  }
  bucket[key] = nowMs + SNOOZE_TTL_MS;
  all[workspaceId] = bucket;
  writeAllSnoozes(all);
}

export function clearSnoozedKeys(workspaceId: string): void {
  const all = readAllSnoozes();
  if (!(workspaceId in all)) return;
  delete all[workspaceId];
  writeAllSnoozes(all);
}

export function readGuardrailsEnabled(): boolean {
  try {
    const storage = getSafeStorage();
    if (!storage) return true;
    return storage.getItem(GUARDRAILS_ENABLED_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeGuardrailsEnabled(enabled: boolean): void {
  try {
    const storage = getSafeStorage();
    if (!storage) return;
    storage.setItem(GUARDRAILS_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors inside sandboxed iframes
  }
}
