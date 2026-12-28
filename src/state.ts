import {
  analyzeSpatialContext,
  type StackLayer,
} from './core/context';
import {
  clearSnoozedKeys,
  computeScopeBalance,
  evaluateGuardrails,
  readGuardrailsEnabled,
  readSnoozedKeys,
  snoozeGuardrailKey,
  writeGuardrailsEnabled,
  type GuardrailEvaluation,
  type GuardrailInsight,
  type GuardrailLens,
  type ScopeBalance,
} from './core/guardrails';
import { computeAutoLayout } from './core/layout';
import rawConfig from './sample/daytrip.config.json';
import rawGraph from './sample/daytrip.graph.json';
import {
  detectInitialTheme,
  getRoleColors,
  readStoredTheme,
  writeStoredTheme,
  type MapTheme,
} from './themes';
import {
  OPEN_LOOP_STATUS_LABELS,
  STAGE_LABELS,
  VERIFICATION_KIND_LABELS,
  isConversationEntity,
  isFeatureEntity,
  type ConversationEntity,
  type EffectiveStatus,
  type FeatureEntity,
  type ImplementationStage,
  type LegendRole,
  type MapEntity,
  type MapLensMode,
  type NodeRole,
  type OpenLoopItem,
  type OpenLoopStatus,
  type ProjectMindConfig,
  type ProjectMindGraph,
  type TransitEdge,
  type Vec3Tuple,
  type VerificationKind,
  type ViewGranularity,
  type WorkCategory,
  type YakScopeMeta,
} from './types';

const LAYER_PLATFORM_META: Record<
  StackLayer | 'discussions',
  { title: string; role: NodeRole; summary: string }
> = {
  frontend: {
    title: 'Frontend',
    role: 'feature',
    summary: 'UI views, components, styles, and client-side interactions.',
  },
  backend: {
    title: 'Backend',
    role: 'pillar',
    summary: 'Server endpoints, hooks, workers, and core logic.',
  },
  database: {
    title: 'Database',
    role: 'decision',
    summary: 'Schemas, migrations, queries, and persistent data models.',
  },
  '3d': {
    title: '3D / Visuals',
    role: 'spike',
    summary: 'Scenes, shaders, canvases, media, and brand assets.',
  },
  infra: {
    title: 'Infra & Config',
    role: 'decision',
    summary: 'Build configs, packaging, CI workflows, and scripts.',
  },
  docs: {
    title: 'Docs & Plan',
    role: 'pillar',
    summary: 'Specifications, READMEs, architecture notes, and plans.',
  },
  tests: {
    title: 'Tests',
    role: 'bugfix',
    summary: 'Unit, integration, and verification suites.',
  },
  discussions: {
    title: 'Discussions',
    role: 'feature',
    summary: 'Threads without direct file edits yet.',
  },
};

export interface StoreInit {
  config?: ProjectMindConfig;
  graph?: ProjectMindGraph;
  meta?: YakScopeMeta;
  theme?: MapTheme;
}

export type ChangeReason =
  | 'data'
  | 'mode'
  | 'selection'
  | 'hover'
  | 'timeline'
  | 'decay'
  | 'filter'
  | 'theme';

export type AttentionLens = GuardrailLens;

export interface AttentionSummary {
  collisionFiles: string[];
  collisionConvIds: Set<string>;
  stalledConvIds: Set<string>;
}

export class ProjectMindStore {
  public config: ProjectMindConfig;
  public graph: ProjectMindGraph;
  public meta: YakScopeMeta;

  public day: number;
  public mode: ViewGranularity;
  public lensMode: MapLensMode = 'product';
  public theme: MapTheme;
  public hasExplicitTheme: boolean;
  public showGraves = true;
  public showSubagents = false;
  public showGuardrails: boolean;
  public dormantDays: number;
  public ghostDays: number;
  public selectedId: string | null = null;
  public hoveredId: string | null = null;
  public highlightedFile: string | null = null;
  public activeLens: AttentionLens | null = null;
  public playing = false;
  public playbackRate = 1;

  public roleFilters: Record<NodeRole, boolean> = {
    pillar: true,
    feature: true,
    spike: true,
    decision: true,
    bugfix: true,
  };

  private productGraph: ProjectMindGraph;
  private historyBeforeEdits = new Map<string, ConversationEntity>();
  private listeners = new Set<(reason: ChangeReason) => void>();
  private branchSerial = 0;
  private memorySnoozes = new Set<string>();

  constructor(init?: StoreInit) {
    this.config = structuredClone(init?.config ?? rawConfig) as ProjectMindConfig;
    this.productGraph = structuredClone(init?.graph ?? rawGraph) as ProjectMindGraph;
    this.lensMode = this.config.defaultLens ?? 'product';
    this.graph = this.productGraph;
    this.meta = init?.meta
      ? structuredClone(init.meta)
      : {
          mode: 'sample',
          storageMode: this.config.storageMode,
          isGitRepo: false,
          warnings: [],
        };
    this.day = Math.max(1, this.productGraph.maxDay);
    this.mode = init?.meta?.viewMode ?? this.config.defaultViewMode;
    if (init?.theme) {
      this.theme = init.theme;
      this.hasExplicitTheme = true;
    } else {
      const storedTheme = readStoredTheme();
      this.hasExplicitTheme = storedTheme !== null;
      this.theme = storedTheme ?? detectInitialTheme();
    }
    this.dormantDays = this.config.decay.dormantAfterDays;
    this.ghostDays = this.config.decay.ghostAfterDays;
    this.showGuardrails = readGuardrailsEnabled();

    // Infer file-level interchange edges & attach exact overlapping filenames
    this.inferSharedCodeEdges(this.productGraph);
    this.rebuildProjection();

    // Preserve baseline historical snapshots so live edits on latest day stay sandboxed
    this.captureSnapshots();
  }

  private buildLayerProjection(source: ProjectMindGraph): ProjectMindGraph {
    const layerBuckets = new Map<StackLayer | 'discussions', ConversationEntity[]>();
    const convs: ConversationEntity[] = source.conversations.map((c) => {
      const clone = structuredClone(c);
      const layers =
        clone.layers && clone.layers.length > 0
          ? clone.layers
          : analyzeSpatialContext(clone.filesTouched, {
              projectName: this.config.projectName,
            }).layers.map((l) => l.layer);
      clone.layers = layers;
      const primary: StackLayer | 'discussions' = layers[0] ?? 'discussions';
      clone.featureId = `layer-${primary}`;
      // Clear manual coordinates so layer platforms arrange cleanly
      delete clone.manualPosition;
      clone.position = [0, 0, 76];
      delete clone.portraitPosition;
      const list = layerBuckets.get(primary) ?? [];
      list.push(clone);
      layerBuckets.set(primary, list);
      return clone;
    });

    const layerOrder: Array<StackLayer | 'discussions'> = [
      'frontend',
      'backend',
      'database',
      '3d',
      'tests',
      'infra',
      'docs',
      'discussions',
    ];
    const features: FeatureEntity[] = [];
    for (const key of layerOrder) {
      const members = layerBuckets.get(key);
      if (!members || members.length === 0) continue;
      const meta = LAYER_PLATFORM_META[key];
      features.push({
        id: `layer-${key}`,
        title: meta.title,
        role: meta.role,
        status: 'active',
        summary: meta.summary,
        tombstone: null,
        anchor: [0, 0, 76],
        labelOffset: [0, 0],
        autoGenerated: true,
        isLayerPlatform: true,
      });
    }

    const projected: ProjectMindGraph = {
      ...structuredClone(source),
      features,
      conversations: convs,
      edges: structuredClone(source.edges),
    };
    return computeAutoLayout(projected);
  }

  private rebuildProjection(): void {
    this.graph =
      this.lensMode === 'layers'
        ? this.buildLayerProjection(this.productGraph)
        : this.productGraph;
  }

  public getProductFeature(id: string | null | undefined): FeatureEntity | undefined {
    if (!id) return undefined;
    return this.productGraph.features.find((f) => f.id === id);
  }

  public getProductFeatures(): FeatureEntity[] {
    return this.productGraph.features;
  }

  public setLensMode(lens: MapLensMode): void {
    if (this.lensMode === lens) return;
    this.lensMode = lens;
    this.hoveredId = null;
    const prevSel = this.selectedId;
    this.rebuildProjection();
    this.captureSnapshots();
    if (prevSel && !this.getEntity(prevSel)) {
      this.selectedId = null;
    }
    this.emit('mode');
  }

  private captureSnapshots(): void {
    this.historyBeforeEdits.clear();
    for (const c of this.graph.conversations) {
      this.historyBeforeEdits.set(c.id, structuredClone(c));
    }
  }

  public replaceData(
    config: ProjectMindConfig,
    graph: ProjectMindGraph,
    meta: YakScopeMeta,
    options?: { keepDay?: boolean; focusId?: string },
  ): void {
    const wasAtMax = this.day >= this.productGraph.maxDay;
    this.config = structuredClone(config);
    this.productGraph = structuredClone(graph);
    this.meta = structuredClone(meta);
    this.dormantDays = this.config.decay.dormantAfterDays;
    this.ghostDays = this.config.decay.ghostAfterDays;
    this.showGuardrails = readGuardrailsEnabled();

    if (meta.viewMode) {
      this.mode = meta.viewMode;
    }

    this.day =
      options?.keepDay && !wasAtMax
        ? Math.max(1, Math.min(this.productGraph.maxDay, this.day))
        : Math.max(1, this.productGraph.maxDay);

    this.inferSharedCodeEdges(this.productGraph);
    this.rebuildProjection();
    this.captureSnapshots();

    if (options?.focusId && this.getEntity(options.focusId)) {
      this.selectedId = options.focusId;
    } else if (this.selectedId && !this.getEntity(this.selectedId)) {
      this.selectedId = null;
    }
    this.hoveredId = null;
    this.emit('data');
  }

  private inferSharedCodeEdges(target: ProjectMindGraph = this.productGraph): void {
    const convs = target.conversations;
    for (let i = 0; i < convs.length; i++) {
      for (let j = i + 1; j < convs.length; j++) {
        const a = convs[i];
        const b = convs[j];
        const files = a.filesTouched.filter((f) => b.filesTouched.includes(f));
        if (files.length === 0) continue;

        const existing = target.edges.find(
          (e) =>
            (e.from === a.id && e.to === b.id) ||
            (e.to === a.id && e.from === b.id),
        );
        if (existing) {
          existing.files = files;
        } else {
          target.edges.push({
            from: a.id,
            to: b.id,
            type: 'shared-code',
            weight: Math.min(0.95, 0.38 + 0.18 * files.length),
            files,
          });
        }
      }
    }
  }

  public subscribe(listener: (reason: ChangeReason) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(reason: ChangeReason): void {
    for (const listener of this.listeners) {
      listener(reason);
    }
  }

  public getFeature(id: string | null | undefined): FeatureEntity | undefined {
    if (!id) return undefined;
    return this.graph.features.find((f) => f.id === id);
  }

  public getConversation(
    id: string | null | undefined,
  ): ConversationEntity | undefined {
    if (!id) return undefined;
    return this.graph.conversations.find((c) => c.id === id);
  }

  public getEntity(id: string | null | undefined): MapEntity | undefined {
    if (!id) return undefined;
    return this.getConversation(id) ?? this.getFeature(id);
  }

  public getSnapshot(entity: MapEntity): MapEntity {
    if (isConversationEntity(entity) && this.day < this.graph.maxDay) {
      return this.historyBeforeEdits.get(entity.id) ?? entity;
    }
    return entity;
  }

  public getConversationSnapshot(c: ConversationEntity): ConversationEntity {
    if (this.day < this.graph.maxDay) {
      return this.historyBeforeEdits.get(c.id) ?? c;
    }
    return c;
  }

  public getMembers(featureId: string, onlyVisible = true): ConversationEntity[] {
    return this.graph.conversations.filter(
      (c) =>
        c.featureId === featureId &&
        (onlyVisible ? this.isVisible(c) : this.day >= c.createdDay),
    );
  }

  public getEffectiveStatus(entity: MapEntity): EffectiveStatus {
    const snap = this.getSnapshot(entity);

    if (isFeatureEntity(snap)) {
      const members = this.getMembers(snap.id, false);
      if (members.length === 0) return 'hidden';
      const states = members.map((m) => this.getEffectiveStatus(m));
      if (states.every((s) => s === 'killed' || s === 'ghost')) {
        return states.every((s) => s === 'ghost') ? 'ghost' : 'killed';
      }
      if (snap.promotedDay !== undefined && this.day < snap.promotedDay) {
        return 'active';
      }
      if (states.includes('active')) return 'active';
      if (states.includes('dormant')) return 'dormant';
      return 'shipped';
    }

    if (this.day < snap.createdDay) return 'hidden';
    if (
      snap.killedDay !== undefined &&
      this.day >= snap.killedDay &&
      !(snap.revivedDay !== undefined && this.day >= snap.revivedDay)
    ) {
      return 'killed';
    }
    if (snap.merged && this.day >= snap.lastTouchedDay) return 'shipped';
    if (!snap.merged && this.day - snap.lastTouchedDay >= this.ghostDays) {
      return 'ghost';
    }
    if (!snap.merged && this.day - snap.lastTouchedDay >= this.dormantDays) {
      return 'dormant';
    }
    return 'active';
  }

  public isDead(entity: MapEntity): boolean {
    const st = this.getEffectiveStatus(entity);
    return st === 'ghost' || st === 'killed';
  }

  public getEffectiveRole(entity: MapEntity): NodeRole {
    const snap = this.getSnapshot(entity);
    if (
      isConversationEntity(snap) &&
      snap.promotedDay !== undefined &&
      snap.promotedDay <= this.day
    ) {
      return 'feature';
    }
    return snap.role;
  }

  public getColor(entity: MapEntity): string {
    return getRoleColors(this.theme)[
      this.isDead(entity) ? 'ghost' : this.getEffectiveRole(entity)
    ];
  }

  /** Dynamic 3D elevation delta: promoting lifts up, decay/killing sinks down toward the datum */
  public getElevationOffset(entity: MapEntity): number {
    const st = this.getEffectiveStatus(entity);
    if (isConversationEntity(entity)) {
      if (st === 'killed') return -34;
      if (st === 'ghost') return -22;
      if (st === 'dormant') return -10;
      if (entity.promotedDay !== undefined && entity.promotedDay <= this.day) {
        return 22;
      }
    } else {
      if (st === 'killed') return -28;
      if (st === 'ghost') return -16;
    }
    return 0;
  }

  public isVisible(entity: MapEntity): boolean {
    const st = this.getEffectiveStatus(entity);
    if (st === 'hidden') return false;
    if (!this.showGraves && (st === 'ghost' || st === 'killed')) return false;
    if (isConversationEntity(entity)) {
      if (!this.showSubagents && entity.isSubagent) return false;
      const role = this.getEffectiveRole(entity);
      if (!this.roleFilters[role]) return false;
    } else {
      // Feature stays visible if at least one member passes role filter (or if no role filter hides it)
      const members = this.getMembers(entity.id, false);
      const anyMemberAllowed = members.some((m) => {
        if (!this.showSubagents && m.isSubagent) return false;
        const ms = this.getEffectiveStatus(m);
        if (!this.showGraves && (ms === 'ghost' || ms === 'killed')) return false;
        return this.roleFilters[this.getEffectiveRole(m)];
      });
      if (!anyMemberAllowed) return false;
    }
    return true;
  }

  public isEntityTouchingFile(entity: MapEntity, filePath: string | null): boolean {
    if (!filePath) return false;
    if (isConversationEntity(entity)) {
      return entity.filesTouched.includes(filePath);
    }
    return this.getMembers(entity.id, false).some((m) =>
      m.filesTouched.includes(filePath),
    );
  }

  public getFileCoTouchCount(filePath: string): number {
    return this.graph.conversations.filter(
      (c) => this.isVisible(c) && c.filesTouched.includes(filePath),
    ).length;
  }

  private getWorkspaceSnoozeId(): string {
    return this.meta.workspacePath || `project:${this.config.projectName}`;
  }

  private getSnoozedKeys(): Set<string> {
    const stored = readSnoozedKeys(this.getWorkspaceSnoozeId());
    for (const k of this.memorySnoozes) stored.add(k);
    return stored;
  }

  public getSnoozedCount(): number {
    return this.getSnoozedKeys().size;
  }

  public snoozeGuardrail(key: string): void {
    this.memorySnoozes.add(key);
    snoozeGuardrailKey(this.getWorkspaceSnoozeId(), key);
    if (this.activeLens && !this.getGuardrails().byLens[this.activeLens]) {
      this.activeLens = null;
    }
    this.emit('filter');
  }

  public clearSnoozes(): void {
    this.memorySnoozes.clear();
    clearSnoozedKeys(this.getWorkspaceSnoozeId());
    this.emit('filter');
  }

  public getGuardrails(): GuardrailEvaluation {
    const visibleConvs = this.graph.conversations.filter((c) => this.isVisible(c));
    const visibleFeats = this.graph.features.filter((f) => this.isVisible(f));
    return evaluateGuardrails({
      conversations: visibleConvs,
      features: visibleFeats,
      meta: this.meta,
      day: this.day,
      maxDay: Math.max(1, this.graph.maxDay),
      projectName: this.config.projectName,
      getEffectiveStatus: (c) => this.getEffectiveStatus(c),
      getEffectiveRole: (c) => this.getEffectiveRole(c),
      isDead: (c) => this.isDead(c),
      snoozedKeys: this.getSnoozedKeys(),
    });
  }

  public getGuardrailForEntity(entity: MapEntity): GuardrailInsight | null {
    if (!this.showGuardrails) return null;
    const evalRes = this.getGuardrails();
    if (evalRes.insights.length === 0) return null;

    if (isConversationEntity(entity)) {
      for (const insight of evalRes.insights) {
        if (insight.affectedConvIds.includes(entity.id)) {
          return insight;
        }
      }
      return null;
    }

    const memberIds = new Set(this.getMembers(entity.id).map((m) => m.id));
    const memberFiles = new Set(
      this.getMembers(entity.id).flatMap((m) => m.filesTouched),
    );
    for (const insight of evalRes.insights) {
      if (insight.affectedConvIds.some((id) => memberIds.has(id))) {
        return insight;
      }
      if (
        insight.lens === 'collisions' &&
        [...evalRes.refactorHotspots.keys()].some((f) => memberFiles.has(f))
      ) {
        return insight;
      }
    }
    return null;
  }

  public getScopeBalance(): ScopeBalance {
    const visibleFeats = this.graph.features.filter((f) => this.isVisible(f));
    const visibleConvs = this.graph.conversations.filter((c) => this.isVisible(c));
    return computeScopeBalance(visibleFeats, visibleConvs, (c) =>
      this.getEffectiveRole(c),
    );
  }

  public setFeatureOriginalScope(featureId: string, originalScope: boolean): FeatureEntity | null {
    const f = this.productGraph.features.find((item) => item.id === featureId);
    if (!f) return null;
    f.originalScope = originalScope;
    this.rebuildProjection();
    this.emit('data');
    return f;
  }

  public getOpenLoops(filter: OpenLoopStatus | 'active' | 'all' = 'all'): OpenLoopItem[] {
    const loops = this.productGraph.openLoops ?? [];
    if (filter === 'all') return loops;
    if (filter === 'active') return loops.filter((l) => l.status === 'open' || l.status === 'partial');
    return loops.filter((l) => l.status === filter);
  }

  public getOpenLoopsForEntity(entity: MapEntity): OpenLoopItem[] {
    const loops = this.productGraph.openLoops ?? [];
    if (isFeatureEntity(entity)) {
      const memberIds = new Set(this.getMembers(entity.id, false).map((m) => m.id));
      return loops.filter(
        (l) =>
          (!entity.isLayerPlatform && l.featureId === entity.id) ||
          memberIds.has(l.sourceConversationId) ||
          l.implementedByConversationIds.some((id) => memberIds.has(id)),
      );
    }
    return loops.filter(
      (l) =>
        l.sourceConversationId === entity.id ||
        l.implementedByConversationIds.includes(entity.id),
    );
  }

  public renameConversation(id: string, title: string): ConversationEntity | null {
    const trimmed = title.trim().slice(0, 80);
    if (!trimmed) return null;
    const c = this.productGraph.conversations.find((item) => item.id === id);
    if (!c) return null;
    c.title = trimmed;
    c.manualTitle = true;
    this.rebuildProjection();
    this.emit('data');
    return c;
  }

  public renameFeature(id: string, title: string): FeatureEntity | null {
    const trimmed = title.trim().slice(0, 60);
    if (!trimmed) return null;
    const f = this.productGraph.features.find((item) => item.id === id);
    if (!f) return null;
    f.title = trimmed;
    f.manualTitle = true;
    this.rebuildProjection();
    this.emit('data');
    return f;
  }

  public setWorkCategory(id: string, workCategory: WorkCategory): void {
    const c = this.productGraph.conversations.find((item) => item.id === id);
    if (!c) return;
    c.workCategory = workCategory;
    this.rebuildProjection();
    this.emit('data');
  }

  public setImplementationStage(id: string, stage: ImplementationStage): void {
    const c = this.productGraph.conversations.find((item) => item.id === id);
    if (!c) return;
    c.implementationStage = stage;
    this.rebuildProjection();
    this.emit('data');
  }

  public recordCheck(
    id: string,
    kind: VerificationKind,
    status: 'passed' | 'failed',
    note?: string,
  ): void {
    const c = this.productGraph.conversations.find((item) => item.id === id);
    if (!c) return;
    const checks = [...(c.checks ?? [])];
    checks.unshift({
      id: `chk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind,
      status,
      recordedAt: new Date().toISOString(),
      ...(note?.trim() ? { note: note.trim() } : {}),
      source: 'manual',
    });
    c.checks = checks.slice(0, 30);
    if (status === 'passed' && !c.checks.some((ch) => ch.status === 'failed')) {
      c.implementationStage = 'verified';
    } else if (status === 'failed' && c.implementationStage === 'verified') {
      c.implementationStage = c.filesTouched.length > 0 ? 'edited' : 'reported';
    }
    this.rebuildProjection();
    this.emit('data');
  }

  public addOpenLoop(input: {
    title: string;
    detail?: string;
    sourceConversationId: string;
    featureId?: string | null;
    files?: string[];
  }): OpenLoopItem | null {
    const title = input.title.trim().slice(0, 140);
    if (!title) return null;
    const nowIso = new Date().toISOString();
    const item: OpenLoopItem = {
      id: `loop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      ...(input.detail?.trim() ? { detail: input.detail.trim() } : {}),
      status: 'open',
      sourceConversationId: input.sourceConversationId,
      featureId: input.featureId ?? null,
      implementedByConversationIds: [],
      ...(input.files?.length ? { files: input.files.slice(0, 8) } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
      source: 'manual',
    };
    this.productGraph.openLoops = [item, ...(this.productGraph.openLoops ?? [])];
    this.rebuildProjection();
    this.emit('data');
    return item;
  }

  public updateOpenLoop(
    id: string,
    patch: { status?: OpenLoopStatus; title?: string; progressNote?: string },
  ): void {
    const loop = this.productGraph.openLoops?.find((l) => l.id === id);
    if (!loop) return;
    if (patch.status) loop.status = patch.status;
    if (patch.title?.trim()) loop.title = patch.title.trim().slice(0, 140);
    if (patch.progressNote !== undefined) loop.progressNote = patch.progressNote.trim() || undefined;
    loop.updatedAt = new Date().toISOString();
    this.rebuildProjection();
    this.emit('data');
  }

  public deleteOpenLoop(id: string): void {
    if (!this.productGraph.openLoops) return;
    this.productGraph.openLoops = this.productGraph.openLoops.filter((l) => l.id !== id);
    this.rebuildProjection();
    this.emit('data');
  }

  public getAttentionSummary(): AttentionSummary {
    const evalRes = this.getGuardrails();
    const collisionConvIds = new Set(evalRes.byLens.collisions?.affectedConvIds ?? []);
    return {
      collisionFiles: evalRes.collisionFiles,
      collisionConvIds,
      stalledConvIds: evalRes.stalledConvIds,
    };
  }

  public isEntityInActiveLens(entity: MapEntity): boolean {
    if (!this.activeLens) return true;
    const insight = this.getGuardrails().byLens[this.activeLens];
    if (!insight) return true;
    const targetSet = new Set(insight.affectedConvIds);
    if (isConversationEntity(entity)) {
      return targetSet.has(entity.id);
    }
    return this.getMembers(entity.id).some((m) => targetSet.has(m.id));
  }

  public getCurrentConversation(): ConversationEntity | undefined {
    if (this.day !== this.graph.maxDay) return undefined;
    return this.graph.conversations.find(
      (c) => c.isCurrent && this.isVisible(c) && !this.isDead(c),
    );
  }

  public getSummary(entity: MapEntity): string {
    const snap = this.getSnapshot(entity);
    if (isFeatureEntity(snap)) {
      if (
        snap.earlySummary &&
        snap.promotedDay !== undefined &&
        this.day < snap.promotedDay
      ) {
        return snap.earlySummary;
      }
      return snap.summary;
    }
    if (
      snap.earlySummary &&
      snap.promotedDay !== undefined &&
      this.day < snap.promotedDay
    ) {
      return snap.earlySummary;
    }
    return snap.summary;
  }

  public getRelated(id: string): Map<string, TransitEdge> {
    const group = this.getFeature(id);
    const own = new Set(group ? this.getMembers(id).map((n) => n.id) : [id]);
    const out = new Map<string, TransitEdge>();

    for (const edge of this.graph.edges) {
      let targetId: string | null = own.has(edge.from)
        ? edge.to
        : own.has(edge.to)
          ? edge.from
          : null;
      if (!targetId || own.has(targetId)) continue;

      const targetConv = this.getConversation(targetId);
      if (!targetConv || !this.isVisible(targetConv)) continue;

      if (group && this.mode === 'features') {
        if (!targetConv.featureId) continue;
        targetId = targetConv.featureId;
      }

      const prev = out.get(targetId);
      if (!prev || prev.weight < edge.weight) {
        const fromConv = this.getConversation(edge.from);
        const toConv = this.getConversation(edge.to);
        const bothAlive =
          fromConv !== undefined &&
          toConv !== undefined &&
          !this.isDead(fromConv) &&
          !this.isDead(toConv);
        out.set(
          targetId,
          edge.type === 'pruned-tether' && bothAlive
            ? { ...edge, type: 'tangent' }
            : edge,
        );
      }
    }
    return out;
  }

  public getCounts(): {
    features: number;
    conversations: number;
    links: number;
    dormant: number;
    ghost: number;
    killed: number;
    subagents: number;
  } {
    const fs = this.graph.features.filter((f) => this.isVisible(f));
    const ns = this.graph.conversations.filter((c) => this.isVisible(c));
    const links = this.graph.edges.filter((e) => {
      const a = this.getConversation(e.from);
      const b = this.getConversation(e.to);
      return a !== undefined && b !== undefined && this.isVisible(a) && this.isVisible(b);
    });
    const countState = (s: EffectiveStatus) =>
      this.graph.conversations.filter((c) => this.getEffectiveStatus(c) === s).length;
    const subagents = this.graph.conversations.filter(
      (c) => c.isSubagent === true && this.getEffectiveStatus(c) !== 'hidden',
    ).length;

    return {
      features: fs.length,
      conversations: ns.length,
      links: links.length,
      dormant: countState('dormant'),
      ghost: countState('ghost'),
      killed: countState('killed'),
      subagents,
    };
  }

  // --- Mutations ---

  public setMode(mode: ViewGranularity): void {
    if (this.mode === mode) return;
    this.hoveredId = null;
    if (this.selectedId) {
      const selConv = this.getConversation(this.selectedId);
      const selFeat = this.getFeature(this.selectedId);
      if (mode === 'features' && selConv) {
        this.selectedId = selConv.featureId ?? null;
      } else if (mode === 'conversations' && selFeat) {
        this.selectedId = this.getMembers(selFeat.id)[0]?.id ?? null;
      }
    }
    this.mode = mode;
    this.emit('mode');
  }

  public setTheme(theme: MapTheme, explicit = true): void {
    if (explicit) {
      this.hasExplicitTheme = true;
      writeStoredTheme(theme);
    }
    if (this.theme === theme) return;
    this.theme = theme;
    this.hoveredId = null;
    this.emit('theme');
  }

  public applyHostTheme(hostTheme: 'light' | 'dark'): void {
    if (this.hasExplicitTheme) return;
    this.setTheme(hostTheme === 'light' ? 'alpine' : 'midnight', false);
  }

  public setDay(day: number): void {
    const clamped = Math.max(1, Math.min(this.graph.maxDay, Math.round(day)));
    if (this.day === clamped) return;
    this.day = clamped;
    this.hoveredId = null;
    if (this.selectedId) {
      const ent = this.getEntity(this.selectedId);
      if (!ent || !this.isVisible(ent)) {
        this.selectedId = null;
      }
    }
    this.emit('timeline');
  }

  public setPlaying(playing: boolean): void {
    if (this.playing === playing) return;
    this.playing = playing;
    this.emit('timeline');
  }

  public setPlaybackRate(rate: number): void {
    this.playbackRate = rate;
    this.emit('timeline');
  }

  public setShowGraves(show: boolean): void {
    if (this.showGraves === show) return;
    this.showGraves = show;
    this.hoveredId = null;
    if (this.selectedId) {
      const ent = this.getEntity(this.selectedId);
      if (!ent || !this.isVisible(ent)) this.selectedId = null;
    }
    this.emit('filter');
  }

  public setShowSubagents(show: boolean): void {
    if (this.showSubagents === show) return;
    this.showSubagents = show;
    this.hoveredId = null;
    if (this.selectedId) {
      const ent = this.getEntity(this.selectedId);
      if (!ent || !this.isVisible(ent)) this.selectedId = null;
    }
    this.emit('filter');
  }

  public setShowGuardrails(show: boolean): void {
    writeGuardrailsEnabled(show);
    if (this.showGuardrails === show) return;
    this.showGuardrails = show;
    if (!show && this.activeLens !== null) {
      this.activeLens = null;
    }
    this.emit('filter');
  }

  public toggleLegendRole(role: LegendRole): void {
    if (role === 'ghost') {
      this.setShowGraves(!this.showGraves);
      return;
    }
    this.roleFilters[role] = !this.roleFilters[role];
    // Prevent disabling every single active role unintentionally? Allow toggling, keep UI clear.
    if (this.selectedId) {
      const ent = this.getEntity(this.selectedId);
      if (!ent || !this.isVisible(ent)) this.selectedId = null;
    }
    this.emit('filter');
  }

  public setDecay(dormant: number, ghost: number): void {
    this.dormantDays = Math.max(1, Math.min(26, dormant));
    this.ghostDays = Math.max(this.dormantDays + 1, Math.min(28, ghost));
    this.config.decay.dormantAfterDays = this.dormantDays;
    this.config.decay.ghostAfterDays = this.ghostDays;
    this.emit('decay');
  }

  public resetDecay(): void {
    this.setDecay(
      rawConfig.decay.dormantAfterDays,
      rawConfig.decay.ghostAfterDays,
    );
  }

  public setSelected(id: string | null): void {
    if (id) {
      const ent = this.getEntity(id);
      if (!ent || !this.isVisible(ent)) return;
      if (isFeatureEntity(ent) && this.mode === 'conversations') {
        this.mode = 'hybrid';
      } else if (isConversationEntity(ent) && this.mode === 'features') {
        this.mode = 'hybrid';
      }
    }
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.hoveredId = null;
    this.emit('selection');
  }

  public setHovered(id: string | null): void {
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    this.emit('hover');
  }

  public setHighlightedFile(filePath: string | null): void {
    const next = this.highlightedFile === filePath ? null : filePath;
    if (this.highlightedFile === next) return;
    this.highlightedFile = next;
    if (next !== null) {
      this.activeLens = null;
    }
    this.emit('filter');
  }

  public setActiveLens(lens: AttentionLens | null): void {
    if (lens !== null && !this.showGuardrails) return;
    const next = lens !== null && this.activeLens === lens ? null : lens;
    if (this.activeLens === next && (next === null || this.highlightedFile === null)) {
      return;
    }
    this.activeLens = next;
    if (next !== null) {
      this.highlightedFile = null;
      if (next === 'stalled' && !this.showGraves) {
        this.showGraves = true;
      }
    }
    this.hoveredId = null;
    this.emit('filter');
  }

  public promoteConversation(id: string): ConversationEntity | null {
    const c = this.productGraph.conversations.find((item) => item.id === id);
    if (!c) return null;
    c.promotedDay = this.day;
    if (!c.merged) {
      c.lastTouchedDay = this.day;
      c.status = 'active';
    }
    this.rebuildProjection();
    this.emit('data');
    return c;
  }

  public reviveConversation(id: string): ConversationEntity | null {
    const c = this.productGraph.conversations.find((item) => item.id === id);
    if (!c) return null;
    c.revivedDay = this.day;
    c.lastTouchedDay = this.day;
    c.merged = false;
    c.status = 'active';
    c.tombstone = null;
    this.rebuildProjection();
    this.emit('data');
    return c;
  }

  public killConversation(id: string, tombstone: string): ConversationEntity | null {
    const c = this.productGraph.conversations.find((item) => item.id === id);
    if (!c) return null;
    c.tombstone =
      tombstone.trim() || `Pruned manually on Day ${this.day}.`;
    c.killedDay = this.day;
    c.status = 'killed';
    c.revivedDay = undefined;
    c.wasMerged = c.merged;
    c.merged = false;
    c.lastTouchedDay = this.day;
    this.rebuildProjection();
    this.emit('data');
    return c;
  }

  public branchConversation(
    parentId: string,
    title: string,
    role: NodeRole,
  ): ConversationEntity | null {
    const parent = this.productGraph.conversations.find((item) => item.id === parentId);
    if (!parent) return null;

    this.branchSerial++;
    const pos = parent.position;
    let bestScore = -1;
    let bestPoint: Vec3Tuple = [pos[0] + 95, pos[1] + 24, pos[2] + 14];

    const existingOthers = this.productGraph.conversations;
    for (const r of [92, 130, 175, 235]) {
      for (let i = 0; i < 16; i++) {
        const theta = (i * Math.PI) / 8;
        const x = pos[0] + r * Math.cos(theta);
        const y = pos[1] + 0.67 * r * Math.sin(theta);
        if (x < 55 || x > 1130 || y < 55 || y > 505) continue;
        const nearest =
          existingOthers.length > 0
            ? Math.min(
                ...existingOthers.map((c) =>
                  Math.hypot(x - c.position[0], (y - c.position[1]) * 1.5),
                ),
              )
            : 100;
        const score = Math.min(100, nearest) - 0.21 * r;
        if (score > bestScore) {
          bestScore = score;
          bestPoint = [x, y, pos[2] + 14];
        }
      }
    }

    // Move "You Are Here" beacon to the newly branched conversation
    for (const c of this.productGraph.conversations) {
      c.isCurrent = false;
    }

    const cleanTitle =
      title.trim() || `Follow-up ${this.branchSerial} · ${parent.title}`;
    const slug = cleanTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32)
      .replace(/-$/, '');
    const id = `fork-${this.branchSerial}`;

    const created: ConversationEntity = {
      id,
      title: cleanTitle,
      featureId: parent.featureId,
      role,
      status: 'active',
      sourceTool: 'antigravity',
      createdDay: this.day,
      lastTouchedDay: this.day,
      gitBranch: `${role === 'spike' ? 'spike' : 'work'}/${slug || id}`,
      merged: false,
      commitsCount: 0,
      filesTouched: parent.filesTouched.slice(0, 2),
      summary: `Branched from "${parent.title}". Parent context is ready for the next discussion.`,
      keyDecisions: [],
      tombstone: null,
      isCurrent: true,
      position: bestPoint,
    };

    this.productGraph.conversations.push(created);
    this.productGraph.edges.push({
      from: parent.id,
      to: id,
      type: 'lineage',
      weight: 0.78,
      files: created.filesTouched.length ? created.filesTouched : undefined,
    });
    this.inferSharedCodeEdges(this.productGraph);
    this.rebuildProjection();

    this.selectedId = id;
    this.emit('data');
    return created;
  }

  public buildContinuationBrief(entity: MapEntity): string {
    const snap = this.getSnapshot(entity);
    const isFeat = isFeatureEntity(snap);
    const members = isFeat
      ? this.getMembers(snap.id).map((m) => this.getConversationSnapshot(m))
      : [snap];
    const files = [...new Set(members.flatMap((m) => m.filesTouched))];
    const decisions = [...new Set(members.flatMap((m) => m.keyDecisions))];
    const loops = this.getOpenLoopsForEntity(snap).filter(
      (l) => l.status === 'open' || l.status === 'partial',
    );
    const checks = members.flatMap((m) => m.checks ?? []);
    const latestCheckByKind = new Map<VerificationKind, { status: string; note?: string; command?: string }>();
    for (const chk of checks) {
      if (!latestCheckByKind.has(chk.kind)) {
        latestCheckByKind.set(chk.kind, { status: chk.status, note: chk.note, command: chk.command });
      }
    }

    const lines: string[] = [
      `# Continue: ${snap.title}`,
      `Project: ${this.config.projectName}`,
    ];
    if (!isFeat) {
      lines.push(`Branch: ${snap.gitBranch}`);
      if (snap.implementationStage) {
        lines.push(`Stage: ${STAGE_LABELS[snap.implementationStage]}`);
      }
    } else {
      lines.push(`Conversations: ${members.map((m) => m.title).join(', ')}`);
    }

    lines.push('', '## Context');
    if (!isFeat && snap.intent) {
      lines.push(`Intent: ${snap.intent}`);
    }
    lines.push(this.getSummary(snap));
    if (!isFeat && snap.reportedImpact) {
      lines.push(`Reported impact: ${snap.reportedImpact}`);
    }

    if (decisions.length > 0) {
      lines.push('', '## Key decisions');
      for (const d of decisions.slice(0, 6)) lines.push(`- ${d}`);
    }

    if (files.length > 0) {
      lines.push('', '## Affected files');
      for (const f of files.slice(0, 14)) {
        const co = this.getFileCoTouchCount(f);
        lines.push(`- \`${f}\`${co > 1 ? ` (shared across ${co} threads)` : ''}`);
      }
      if (files.length > 14) lines.push(`- …and ${files.length - 14} more`);
    }

    if (loops.length > 0) {
      lines.push('', '## Outstanding Open Loops');
      for (const l of loops.slice(0, 8)) {
        const note = l.progressNote ? ` — ${l.progressNote}` : '';
        lines.push(`- [${OPEN_LOOP_STATUS_LABELS[l.status]}] ${l.title}${note}`);
      }
    }

    if (latestCheckByKind.size > 0) {
      lines.push('', '## Verification status');
      for (const [kind, info] of latestCheckByKind.entries()) {
        const extra = info.note || info.command || '';
        const flag = info.status === 'stale' ? ' (STALE — re-run after edits)' : '';
        lines.push(`- ${VERIFICATION_KIND_LABELS[kind]}: ${info.status}${flag}${extra ? ` · ${extra}` : ''}`);
      }
    }

    lines.push('', '## Next step', 'Please continue from this context and focus on the highest-priority open loop.');
    return lines.join('\n');
  }

  public buildContextPayload(entity: MapEntity): string {
    const snap = this.getSnapshot(entity);
    const isFeat = isFeatureEntity(snap);
    const list = isFeat ? this.getMembers(snap.id).map((m) => this.getConversationSnapshot(m)) : [snap];
    const files = [...new Set(list.flatMap((a) => a.filesTouched))];
    const neigh = this.getRelated(snap.id);

    return JSON.stringify(
      {
        tool: 'YakScope',
        project: this.config.projectName,
        schema: '.yakscope/graph.json',
        day: this.day,
        title: snap.title,
        role: this.getEffectiveRole(snap),
        status: this.getEffectiveStatus(snap),
        branch: isFeat ? undefined : snap.gitBranch,
        summary: this.getSummary(snap),
        decisions: list.flatMap((a) => a.keyDecisions),
        files,
        connected: [...neigh.keys()],
        tombstone: this.isDead(snap) ? snap.tombstone : null,
      },
      null,
      2,
    );
  }
}
