import assert from 'node:assert/strict';
import test from 'node:test';
import esbuild from 'esbuild';

async function loadCoreModule(relPath) {
  const result = await esbuild.build({
    entryPoints: [relPath],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  const code = result.outputFiles[0].text;
  const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  return import(url);
}

const { computeAutoLayout } = await loadCoreModule('src/core/layout.ts');
const { distillTitle, reconcileGraph, stripRepoPrefix, extractModuleBuckets } = await loadCoreModule('src/core/reconcile.ts');
const { detectMonorepoRootPrefix, analyzeSpatialContext, classifyFileLayer, isSubstantiveCodeFile } = await loadCoreModule('src/core/context.ts');
const { ProjectMindStore } = await loadCoreModule('src/state.ts');
const { evaluateGuardrails, computeScopeBalance } = await loadCoreModule('src/core/guardrails.ts');
const { mapRawConversation, mergeConversationRecord } = await loadCoreModule('server/shared.ts');

test('computeAutoLayout handles 0, 1, 5, and 20 conversations deterministically', () => {
  for (const count of [0, 1, 5, 20]) {
    const conversations = Array.from({ length: count }, (_, i) => ({
      id: `c-${i}`,
      title: `Conversation ${i}`,
      featureId: count > 0 ? `f-${i % 3}` : null,
      role: i % 5 === 0 ? 'pillar' : i % 3 === 0 ? 'spike' : 'feature',
      status: i % 7 === 0 ? 'killed' : 'active',
      sourceTool: 'antigravity',
      createdDay: i + 1,
      lastTouchedDay: i + 1,
      gitBranch: i % 2 === 0 ? 'main' : `feat/item-${i}`,
      merged: i % 4 === 0,
      commitsCount: i,
      filesTouched: [`src/mod-${i % 4}.ts`],
      summary: `Summary ${i}`,
      keyDecisions: [],
      tombstone: null,
      isCurrent: i === count - 1,
      position: [0, 0, 76],
    }));

    const featureIds = [...new Set(conversations.map((c) => c.featureId).filter(Boolean))];
    const features = featureIds.map((id) => ({
      id,
      title: `Feature ${id}`,
      role: 'feature',
      status: 'active',
      summary: '',
      tombstone: null,
      anchor: [0, 0, 76],
      labelOffset: [0, 0],
    }));

    const input = {
      schemaVersion: '0.5.0',
      projectName: 'TestProj',
      maxDay: Math.max(1, count),
      features,
      conversations,
      edges: [],
    };

    const run1 = computeAutoLayout(input);
    const run2 = computeAutoLayout(input);
    assert.deepEqual(run1, run2, `Layout must be deterministic for count=${count}`);

    for (const c of run1.conversations) {
      assert.ok(Number.isFinite(c.position[0]) && c.position[0] >= 50 && c.position[0] <= 1150);
      assert.ok(Number.isFinite(c.position[1]) && c.position[1] >= 50 && c.position[1] <= 515);
      assert.ok(c.portraitPosition && c.portraitPosition[0] >= 50 && c.portraitPosition[0] <= 550);
      assert.ok(c.portraitPosition && c.portraitPosition[1] >= 50 && c.portraitPosition[1] <= 800);
    }
  }
});

test('reconcileGraph preserves manual tombstones/promotions and infers shared-code edges', () => {
  const existingGraph = {
    schemaVersion: '0.5.0',
    projectName: 'YakTest',
    maxDay: 3,
    features: [
      {
        id: 'manual-feat',
        title: 'Custom Pillar',
        role: 'pillar',
        status: 'active',
        summary: 'Kept feature',
        tombstone: null,
        anchor: [250, 200, 102],
        labelOffset: [0, -100],
        manualAnchor: true,
      },
    ],
    conversations: [
      {
        id: 'conv-a',
        title: 'Old title',
        featureId: 'manual-feat',
        role: 'spike',
        status: 'killed',
        sourceTool: 'antigravity',
        createdDay: 1,
        lastTouchedDay: 2,
        createdAt: '2026-12-20T10:00:00.000Z',
        lastTouchedAt: '2026-12-21T10:00:00.000Z',
        killedDay: 2,
        killedAt: '2026-12-21T12:00:00.000Z',
        promotedDay: 1,
        gitBranch: 'spike/old',
        merged: false,
        commitsCount: 1,
        filesTouched: ['src/shared.ts'],
        summary: 'Keep me',
        keyDecisions: ['Important ADR'],
        tombstone: 'Replaced by v2 approach',
        isCurrent: false,
        position: [260, 210, 90],
        manualPosition: true,
        manualFeature: true,
      },
    ],
    edges: [],
  };

  const result = reconcileGraph({
    existingConfig: {
      version: '0.5.0',
      projectName: 'YakTest',
      projectTagline: 'Test',
      storageMode: 'repo',
      defaultViewMode: 'hybrid',
      decay: { dormantAfterDays: 6, ghostAfterDays: 14, requireUnmergedBranch: true },
    },
    existingGraph,
    workspacePath: 'C:/Repos/YakTest',
    activeConversationId: 'conv-b',
    nowIso: '2026-12-25T12:00:00.000Z',
    liveConversations: [
      {
        id: 'conv-a',
        title: 'Updated title A',
        createTime: '2026-12-20T10:00:00.000Z',
        updateTime: '2026-12-22T10:00:00.000Z',
        archived: false,
      },
      {
        id: 'conv-b',
        title: 'Child branch B',
        parentConversationId: 'conv-a',
        createTime: '2026-12-24T10:00:00.000Z',
        updateTime: '2026-12-25T11:00:00.000Z',
      },
      {
        id: 'conv-c',
        title: 'Parallel branch C',
        createTime: '2026-12-25T09:00:00.000Z',
        updateTime: '2026-12-25T11:30:00.000Z',
      },
    ],
    gitInfo: {
      available: true,
      repoRoot: 'C:/Repos/YakTest',
      currentBranch: 'feat/billing',
      branches: [{ name: 'feat/billing', merged: false, commitCount: 2 }],
      mergedBranches: [],
      commits: [
        {
          hash: 'abc123',
          dateIso: '2026-12-25T10:50:00.000Z',
          refs: 'HEAD -> feat/billing',
          subject: 'wire billing',
          files: ['src/shared.ts', 'src/billing.ts'],
        },
      ],
      dirtyFiles: [],
    },
    hookEvents: [
      {
        ts: '2026-12-25T10:55:00.000Z',
        event: 'file_touch',
        conversationId: 'conv-b',
        gitBranch: 'feat/billing',
        file: 'src/shared.ts',
      },
      {
        ts: '2026-12-25T11:10:00.000Z',
        event: 'file_touch',
        conversationId: 'conv-c',
        gitBranch: 'feat/reports',
        file: 'src/shared.ts',
      },
    ],
  });

  const a = result.graph.conversations.find((c) => c.id === 'conv-a');
  const b = result.graph.conversations.find((c) => c.id === 'conv-b');
  assert.ok(a && b);
  assert.equal(a.title, 'Updated title A');
  assert.equal(a.tombstone, 'Replaced by v2 approach');
  assert.equal(a.status, 'killed');
  assert.equal(a.promotedDay, 1);
  assert.deepEqual(a.position, [260, 210, 90]);
  assert.equal(a.featureId, 'manual-feat');
  assert.deepEqual(a.keyDecisions, ['Important ADR']);

  assert.equal(b.isCurrent, true);
  assert.equal(b.gitBranch, 'feat/billing');
  assert.ok(b.filesTouched.includes('src/shared.ts'));
  const lineageEdge = result.graph.edges.find(
    (e) => e.type === 'lineage' && e.from === 'conv-a' && e.to === 'conv-b',
  );
  assert.ok(lineageEdge, 'Lineage edge should connect conv-a -> conv-b');
  assert.ok(
    lineageEdge.files?.includes('src/shared.ts'),
    'Existing lineage edge should be annotated with overlapping shared files',
  );
  assert.ok(
    result.graph.edges.some(
      (e) =>
        e.type === 'shared-code' &&
        e.files?.includes('src/shared.ts') &&
        ((e.from === 'conv-a' && e.to === 'conv-c') || (e.from === 'conv-c' && e.to === 'conv-a')),
    ),
    'Non-lineage pair sharing files should get a shared-code interchange edge',
  );
  assert.equal(result.graph.maxDay, 6);
});

test('reconcileGraph synthesizes live stations from hook telemetry alone and strips USER_REQUEST tags', () => {
  const result = reconcileGraph({
    existingConfig: null,
    existingGraph: null,
    liveConversations: [],
    workspacePath: 'C:/Repos/SoloHooks',
    activeConversationId: 'hook-conv-1',
    nowIso: '2026-12-25T12:00:00.000Z',
    gitInfo: {
      available: true,
      repoRoot: 'C:/Repos/SoloHooks',
      currentBranch: 'main',
      branches: [{ name: 'main', merged: true, commitCount: 1 }],
      mergedBranches: ['main'],
      commits: [],
      dirtyFiles: [],
    },
    hookEvents: [
      {
        ts: '2026-12-25T11:00:00.000Z',
        event: 'session_start',
        conversationId: 'hook-conv-1',
        gitBranch: 'main',
        note: '<USER_REQUEST>Build the live telemetry bridge</USER_REQUEST>',
      },
      {
        ts: '2026-12-25T11:05:00.000Z',
        event: 'file_touch',
        conversationId: 'hook-conv-1',
        gitBranch: 'main',
        file: 'src/bridge.ts',
      },
      {
        ts: '2026-12-25T11:06:00.000Z',
        event: 'file_touch',
        conversationId: 'hook-conv-1',
        gitBranch: 'main',
        file: '.yakscope/graph.json',
      },
    ],
  });

  assert.equal(result.graph.conversations.length, 1);
  const c = result.graph.conversations[0];
  assert.equal(c.id, 'hook-conv-1');
  assert.equal(c.title, 'Build the live telemetry bridge');
  assert.equal(c.isCurrent, true);
  assert.deepEqual(c.filesTouched, ['src/bridge.ts']);
});

test('reconcileGraph groups repo-agnostically, upgrades stale autoGenerated platforms, handles zero-file current beacon, and votes across shared-file components', () => {
  const result = reconcileGraph({
    existingConfig: {
      version: '0.5.0',
      projectName: 'Acme',
      projectTagline: 'Test',
      storageMode: 'repo',
      defaultViewMode: 'hybrid',
      decay: { dormantAfterDays: 6, ghostAfterDays: 14, requireUnmergedBranch: true },
    },
    existingGraph: {
      schemaVersion: '0.5.0',
      projectName: 'Acme',
      maxDay: 1,
      features: [
        {
          id: 'dir-src',
          title: 'Src',
          role: 'feature',
          status: 'active',
          summary: 'Old auto group',
          tombstone: null,
          anchor: [200, 200, 76],
          labelOffset: [0, -100],
          autoGenerated: true,
        },
        {
          id: 'topic-mcp-plugin',
          title: 'MCP Plugin & Server',
          role: 'pillar',
          status: 'active',
          summary: 'Stale hardcoded YakScope group',
          tombstone: null,
          anchor: [350, 200, 102],
          labelOffset: [0, -100],
          autoGenerated: true,
        },
        {
          id: 'custom-team',
          title: 'Keep Me',
          role: 'pillar',
          status: 'active',
          summary: 'User-defined platform',
          tombstone: null,
          anchor: [500, 250, 102],
          labelOffset: [0, -100],
        },
      ],
      conversations: [
        {
          id: 'billing-conv',
          title: 'Add invoice tax calculation',
          featureId: 'dir-src',
          role: 'feature',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 1,
          gitBranch: 'main',
          merged: false,
          commitsCount: 0,
          filesTouched: ['src/billing/invoice.ts', 'src/billing/tax.ts'],
          summary: 'Billing work',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [200, 200, 76],
        },
        {
          id: 'stale-mcp-conv',
          title: 'Session deadbeef',
          featureId: 'topic-mcp-plugin',
          role: 'feature',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 1,
          gitBranch: 'main',
          merged: false,
          commitsCount: 0,
          filesTouched: ['acme-engine/backend/benchmarks/v03/core.py'],
          summary: '',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [350, 200, 76],
        },
        {
          id: 'manual-conv',
          title: 'Locked session',
          featureId: 'custom-team',
          role: 'pillar',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 1,
          gitBranch: 'main',
          merged: false,
          commitsCount: 0,
          filesTouched: ['src/billing/other.ts'],
          summary: 'Must stay in custom-team',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [500, 250, 102],
          manualFeature: true,
        },
      ],
      edges: [],
    },
    workspacePath: 'C:/Repos/Acme',
    activeConversationId: 'fresh-current',
    nowIso: '2026-12-25T12:00:00.000Z',
    liveConversations: [
      { id: 'fresh-current', title: '/yakscope', createTime: '2026-12-25T11:55:00Z', updateTime: '2026-12-25T11:59:00Z' },
      { id: 'setup-conv', title: 'We moved the Acme folder from an older machine to this new one', createTime: '2026-12-25T09:00:00Z', updateTime: '2026-12-25T09:10:00Z' },
      { id: 'writing-conv', title: 'Use the following and write an article that we can post on acme.example', createTime: '2026-12-25T09:30:00Z', updateTime: '2026-12-25T09:40:00Z' },
      { id: 'shared-a', title: 'Add billing refunds', createTime: '2026-12-25T10:00:00Z', updateTime: '2026-12-25T10:15:00Z' },
      { id: 'shared-b', title: 'Update shared billing helper', createTime: '2026-12-25T10:20:00Z', updateTime: '2026-12-25T10:35:00Z' },
    ],
    gitInfo: {
      available: true,
      repoRoot: 'C:/Repos/Acme',
      currentBranch: 'main',
      branches: [{ name: 'main', merged: true, commitCount: 1 }],
      mergedBranches: ['main'],
      commits: [],
      dirtyFiles: [],
    },
    hookEvents: [
      { ts: '2026-12-25T10:05:00Z', event: 'file_touch', conversationId: 'shared-a', file: 'src/billing/refund.ts' },
      { ts: '2026-12-25T10:06:00Z', event: 'file_touch', conversationId: 'shared-a', file: 'src/shared.ts' },
      { ts: '2026-12-25T10:25:00Z', event: 'file_touch', conversationId: 'shared-b', file: 'src/shared.ts' },
    ],
  });

  const featById = new Map(result.graph.features.map((f) => [f.id, f]));
  const convById = new Map(result.graph.conversations.map((c) => [c.id, c]));
  const featureTitles = [...featById.values()].map((f) => f.title);

  assert.equal(featById.has('dir-src'), false, 'Stale auto-generated Src platform should be replaced');
  assert.equal(featById.has('topic-mcp-plugin'), false, 'Stale hardcoded MCP Plugin & Server platform should be dropped');
  assert.equal(featureTitles.includes('MCP Plugin & Server'), false);
  assert.equal(featureTitles.includes('Acme'), false);
  assert.equal(featureTitles.includes('Src'), false);

  assert.equal(featById.get(convById.get('billing-conv').featureId)?.title, 'Billing');
  assert.equal(convById.get('shared-a').featureId, convById.get('shared-b').featureId, 'Shared-file component should share one feature');
  assert.equal(featById.get(convById.get('shared-a').featureId)?.title, 'Billing');

  const benchTitle = featById.get(convById.get('stale-mcp-conv').featureId)?.title;
  assert.ok(benchTitle === 'Benchmarks' || benchTitle === 'Engine', `Expected Benchmarks or Engine, got ${benchTitle}`);
  assert.equal(/^Session\s+[0-9a-f]{6,}$/i.test(convById.get('stale-mcp-conv').title), false, 'Stale Session <hex> title should be re-distilled');
  assert.equal(convById.get('stale-mcp-conv').title, 'Edit core.py');

  assert.equal(convById.get('fresh-current').featureId, null, 'Zero-file current conversation should be a standalone beacon');
  assert.equal(convById.get('fresh-current').title, 'Current thread');
  assert.equal(featById.get(convById.get('setup-conv').featureId)?.title, 'Setup & Environment');
  assert.equal(featById.get(convById.get('writing-conv').featureId)?.title, 'Writing & Docs');
  assert.equal(convById.get('manual-conv').featureId, 'custom-team');
});

test('stripRepoPrefix and extractModuleBuckets strip repo names, wrappers, and version dirs', () => {
  assert.equal(stripRepoPrefix('Acme', 'Acme'), '');
  assert.equal(stripRepoPrefix('acme-engine', 'Acme'), 'engine');
  assert.equal(stripRepoPrefix('acme_web', 'Acme'), 'web');
  assert.equal(stripRepoPrefix('acmes', 'Acme'), 'acmes');
  assert.deepEqual(
    extractModuleBuckets(['acme-engine/backend/benchmarks/v03/core.py'], 'Acme'),
    ['benchmarks'],
  );
  assert.deepEqual(
    extractModuleBuckets(['acme/src/billing/invoice.ts'], 'Acme'),
    ['billing'],
  );
  assert.deepEqual(
    extractModuleBuckets(['src/landing.ts'], 'AnyRepo'),
    ['landing'],
  );
});

test('distillTitle handles conversational Acme prompts and never emits Session <hex>', () => {
  assert.equal(
    distillTitle({
      rawTitle: 'I am running antigravity from a new machine. This instance/environment has no history yet.',
      filesTouched: [],
    }),
    'Antigravity from a new machine',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'Use the following and write an article that we can post on acme.example',
      filesTouched: [],
    }),
    'Write an article for acme.example',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'For the engine backend and the product roadmap in general, I want you to propose milestones.',
      filesTouched: [],
    }),
    'Engine backend and product roadmap',
  );
  const movedTitle = distillTitle({
    rawTitle: 'We moved the Acme folder from an older machine to this new one and want to check paths.',
    filesTouched: [],
  });
  assert.ok(movedTitle.length <= 42);
  assert.ok(movedTitle.startsWith('Acme folder'));
  assert.equal(/Session\s+[0-9a-f]{6,}/i.test(movedTitle), false);

  // Already concise non-filler title is kept cleanly
  assert.equal(
    distillTitle({ rawTitle: 'Add live sync badge to header', filesTouched: [] }),
    'Add live sync badge to header',
  );

  // Slash commands, empty strings, and Session <hex> fall back cleanly
  assert.equal(
    distillTitle({ rawTitle: '/yakscope', filesTouched: ['src/billing/invoice.ts'] }),
    'Edit invoice.ts',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'Session 8e19cd9e',
      filesTouched: ['src/billing/invoice.ts', 'src/billing/tax.ts'],
    }),
    'Edit invoice.ts +1',
  );
  assert.equal(
    distillTitle({ rawTitle: '', filesTouched: [], gitBranch: 'feat/billing-v2' }),
    'Branch · Feat Billing V2',
  );
  assert.equal(
    distillTitle({ rawTitle: '/yakscope', filesTouched: [], gitBranch: 'main', isCurrent: true }),
    'Current thread',
  );
  assert.equal(
    distillTitle({ rawTitle: 'Session deadbeef', filesTouched: [], gitBranch: 'main' }),
    'Discussion',
  );

  // Synthetic hook/server summaries are rejected
  assert.equal(
    distillTitle({
      rawTitle: 'Captured live via YakScope hooks.',
      filesTouched: [],
      gitBranch: 'main',
      isCurrent: true,
    }),
    'Current thread',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'Captured live via YakScope hooks (3 file edits).',
      filesTouched: ['src/core/reconcile.ts'],
    }),
    'Edit reconcile.ts',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'Tracked Antigravity session on branch main.',
      filesTouched: [],
      gitBranch: 'main',
    }),
    'Discussion',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'Edited 3 files in this workspace.',
      filesTouched: [],
      gitBranch: 'main',
    }),
    'Discussion',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'Read/analyzed files in this workspace.',
      filesTouched: [],
      gitBranch: 'main',
    }),
    'Discussion',
  );

  // Leading slash command with arguments is stripped cleanly while bare slash commands are still rejected
  assert.equal(
    distillTitle({
      rawTitle: '/plan Plan the next enhancements',
      filesTouched: [],
    }),
    'Plan the next enhancements',
  );
  assert.equal(
    distillTitle({
      rawTitle: '<USER_REQUEST>/plan Plan the next enhancements</USER_REQUEST>',
      filesTouched: [],
    }),
    'Plan the next enhancements',
  );
});

test('detectMonorepoRootPrefix, analyzeSpatialContext, and reconcileGraph handle Monolith monorepo paths without Handoff or Monolith platforms', () => {
  const webFiles = [
    'monolith-handoff/apps/web/src/components/Navbar.tsx',
    'monolith-handoff/apps/web/src/styles/theme.css',
    'monolith-handoff/apps/web/src/app/page.tsx',
  ];
  const studioFiles = [
    'monolith-handoff/apps/engineering/studio/src/main.tsx',
    'monolith-handoff/apps/engineering/studio/src/editor/Toolbar.tsx',
  ];
  const sceneFiles = [
    'monolith-handoff/packages/horizon-scenes/src/index.ts',
    'monolith-handoff/packages/horizon-scenes/src/hero/column.ts',
  ];
  const brandFiles = [
    'monolith-handoff/brand/marks/logo.svg',
    'monolith-handoff/brand/marks/monogram.svg',
  ];
  const allFiles = [...webFiles, ...studioFiles, ...sceneFiles, ...brandFiles];

  const prefix = detectMonorepoRootPrefix(allFiles);
  assert.equal(prefix, 'monolith-handoff/');

  const ctx = analyzeSpatialContext(allFiles, {
    projectName: 'Monolith',
    monorepoPrefix: prefix,
  });
  assert.equal(ctx.monorepoPrefix, 'monolith-handoff/');
  assert.equal(ctx.totalFiles, allFiles.length);
  assert.ok(ctx.layers.length >= 2, 'Expected multiple stack layers');
  assert.ok(ctx.areas.some((a) => a.name === 'Studio'), 'Expected Studio area');
  assert.ok(ctx.areas.some((a) => a.name === 'Horizon Scenes'), 'Expected Horizon Scenes area');
  assert.ok(ctx.folders.some((f) => f.dir.startsWith('apps/web/')), 'Folders should strip monorepo prefix');
  assert.ok(ctx.scopeTag.startsWith('Cross-cutting'), `Expected cross-cutting scopeTag, got ${ctx.scopeTag}`);
  assert.ok(ctx.strategicSummary.length > 0 && !ctx.strategicSummary.includes('Auto-grouped'));

  const result = reconcileGraph({
    existingConfig: {
      version: '0.5.0',
      projectName: 'Monolith',
      projectTagline: 'Test',
      storageMode: 'repo',
      defaultViewMode: 'hybrid',
      decay: { dormantAfterDays: 6, ghostAfterDays: 14, requireUnmergedBranch: true },
    },
    existingGraph: null,
    workspacePath: 'C:/Repos/Monolith',
    nowIso: '2026-12-25T12:00:00.000Z',
    liveConversations: [
      { id: 'c-web', title: 'Update navbar & brand mark', createTime: '2026-12-25T10:00:00Z', updateTime: '2026-12-25T10:30:00Z' },
      { id: 'c-studio', title: 'Studio toolbar polish', createTime: '2026-12-25T10:10:00Z', updateTime: '2026-12-25T10:40:00Z' },
      { id: 'c-scenes', title: 'Horizon column geometry', createTime: '2026-12-25T10:20:00Z', updateTime: '2026-12-25T10:50:00Z' },
    ],
    gitInfo: {
      available: true,
      repoRoot: 'C:/Repos/Monolith',
      currentBranch: 'main',
      branches: [{ name: 'main', merged: true, commitCount: 1 }],
      mergedBranches: ['main'],
      commits: [],
      dirtyFiles: [],
    },
    hookEvents: [
      ...webFiles.map((file) => ({ ts: '2026-12-25T10:15:00Z', event: 'file_touch', conversationId: 'c-web', file })),
      ...brandFiles.map((file) => ({ ts: '2026-12-25T10:16:00Z', event: 'file_touch', conversationId: 'c-web', file })),
      ...studioFiles.map((file) => ({ ts: '2026-12-25T10:25:00Z', event: 'file_touch', conversationId: 'c-studio', file })),
      ...sceneFiles.map((file) => ({ ts: '2026-12-25T10:35:00Z', event: 'file_touch', conversationId: 'c-scenes', file })),
    ],
  });

  const featById = new Map(result.graph.features.map((f) => [f.id, f]));
  const convById = new Map(result.graph.conversations.map((c) => [c.id, c]));
  const titles = [...featById.values()].map((f) => f.title);

  assert.equal(titles.includes('Handoff'), false, 'Must never group into Handoff');
  assert.equal(titles.includes('Monolith'), false, 'Must never group into Monolith');
  assert.equal(featById.get(convById.get('c-web').featureId)?.title, 'Web');
  assert.equal(featById.get(convById.get('c-studio').featureId)?.title, 'Studio');
  assert.equal(featById.get(convById.get('c-scenes').featureId)?.title, 'Horizon Scenes');

  for (const feat of featById.values()) {
    assert.equal(
      feat.summary.includes('Auto-grouped from'),
      false,
      `Expected strategic summary for ${feat.title}, got "${feat.summary}"`,
    );
  }
});

test('ASSET_DIRS are deprioritized behind real code modules and used only as fallback', () => {
  assert.deepEqual(
    extractModuleBuckets(
      [
        'brand/marks/logo-1.svg',
        'brand/marks/logo-2.svg',
        'src/assets/marks/icon.svg',
        'src/core/reconcile.ts',
      ],
      'YakScope',
    ),
    ['core'],
  );
  assert.deepEqual(
    extractModuleBuckets(
      [
        'public/fonts/inter.woff2',
        'public/images/hero.png',
        'server/index.ts',
      ],
      'YakScope',
    ),
    ['server'],
  );
  // Exclusively static assets still fall back cleanly
  const onlyAssets = extractModuleBuckets(
    ['brand/marks/logo.svg', 'brand/marks/wordmark.svg'],
    'YakScope',
  );
  assert.ok(onlyAssets.length > 0, 'Exclusive static asset touches should fall back to a bucket');
});

test('reconcileGraph merges live keyDecisions non-destructively, deduplicated, and capped at 6', () => {
  const result = reconcileGraph({
    existingConfig: null,
    existingGraph: {
      schemaVersion: '0.5.0',
      projectName: 'DecisionsTest',
      maxDay: 1,
      features: [],
      conversations: [
        {
          id: 'c-dec',
          title: 'Plan architecture',
          featureId: null,
          role: 'decision',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 1,
          gitBranch: 'main',
          merged: false,
          commitsCount: 0,
          filesTouched: [],
          summary: 'Existing',
          keyDecisions: ['Keep existing ADR', 'Decision Two'],
          tombstone: null,
          isCurrent: false,
          position: [100, 100, 76],
        },
      ],
      edges: [],
    },
    liveConversations: [
      {
        id: 'c-dec',
        title: 'Plan architecture',
        keyDecisions: [
          'decision two',
          'Decision Three',
          'Decision Four',
          'Decision Five',
          'Decision Six',
          'Decision Seven',
        ],
      },
    ],
    gitInfo: {
      available: false,
      branches: [],
      mergedBranches: [],
      commits: [],
      dirtyFiles: [],
    },
    hookEvents: [],
    workspacePath: 'C:/Repos/DecisionsTest',
    nowIso: '2026-12-25T12:00:00.000Z',
  });

  const c = result.graph.conversations.find((item) => item.id === 'c-dec');
  assert.deepEqual(c?.keyDecisions, [
    'Keep existing ADR',
    'Decision Two',
    'Decision Three',
    'Decision Four',
    'Decision Five',
    'Decision Six',
  ]);
});

test('hasOfficialTitle preserves official Antigravity titles verbatim and upgrades older rough stored titles', () => {
  assert.equal(
    distillTitle({
      rawTitle: 'Technical Build Review and Progress',
      filesTouched: [],
      hasOfficialTitle: true,
    }),
    'Technical Build Review and Progress',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'River Product Naming Ideas',
      filesTouched: [],
      hasOfficialTitle: true,
    }),
    'River Product Naming Ideas',
  );
  assert.equal(
    distillTitle({
      rawTitle: '<USER_REQUEST>  river   product naming ideas  </USER_REQUEST>',
      filesTouched: [],
      hasOfficialTitle: true,
    }),
    'River product naming ideas',
  );
  // Does not strip conversational leading words for official titles
  assert.equal(
    distillTitle({
      rawTitle: 'Please Review The Engine Architecture',
      filesTouched: [],
      hasOfficialTitle: true,
    }),
    'Please Review The Engine Architecture',
  );
  // Truncates with ellipsis only when > 52 chars
  const longOfficial = distillTitle({
    rawTitle: 'Comprehensive End To End Performance And Architecture Audit Report',
    filesTouched: [],
    hasOfficialTitle: true,
  });
  assert.ok(longOfficial.length <= 52, `Expected <= 52 chars, got ${longOfficial.length}: ${longOfficial}`);
  assert.ok(longOfficial.endsWith('…'));
  assert.ok(longOfficial.startsWith('Comprehensive End To End'));

  // Still rejects bare slash commands, Session <hex>, and synthetic hook summaries
  assert.equal(
    distillTitle({
      rawTitle: '/yakscope',
      filesTouched: ['src/app.ts'],
      hasOfficialTitle: true,
    }),
    'Edit app.ts',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'Session deadbeef',
      filesTouched: [],
      hasOfficialTitle: true,
    }),
    'Discussion',
  );
  assert.equal(
    distillTitle({
      rawTitle: 'Captured live via YakScope hooks.',
      filesTouched: [],
      isCurrent: true,
      hasOfficialTitle: true,
    }),
    'Current thread',
  );

  // reconcileGraph upgrades an older rough stored title when live.hasOfficialTitle is true
  const result = reconcileGraph({
    existingConfig: null,
    existingGraph: {
      schemaVersion: '0.5.0',
      projectName: 'OfficialTitleRepo',
      maxDay: 1,
      features: [],
      conversations: [
        {
          id: 'conv-rough',
          title: "We've builtteh landing...",
          featureId: null,
          role: 'feature',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 1,
          gitBranch: 'main',
          merged: false,
          commitsCount: 0,
          filesTouched: ['src/landing.tsx'],
          summary: 'Old rough prompt',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [100, 100, 76],
        },
        {
          id: 'conv-naming',
          title: 'Initial rough brainstorm',
          featureId: null,
          role: 'feature',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 1,
          gitBranch: 'main',
          merged: false,
          commitsCount: 0,
          filesTouched: [],
          summary: 'Naming notes',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [200, 100, 76],
        },
      ],
      edges: [],
    },
    liveConversations: [
      {
        id: 'conv-rough',
        title: 'Technical Build Review and Progress',
        hasOfficialTitle: true,
      },
      {
        id: 'conv-naming',
        title: 'River Product Naming Ideas',
        hasOfficialTitle: true,
      },
    ],
    gitInfo: {
      available: false,
      branches: [],
      mergedBranches: [],
      commits: [],
      dirtyFiles: [],
    },
    hookEvents: [],
    workspacePath: 'C:/Repos/OfficialTitleRepo',
    nowIso: '2026-12-25T12:00:00.000Z',
  });

  const byId = new Map(result.graph.conversations.map((c) => [c.id, c]));
  assert.equal(byId.get('conv-rough')?.title, 'Technical Build Review and Progress');
  assert.equal(byId.get('conv-naming')?.title, 'River Product Naming Ideas');
});

test('reconcileGraph builds 5 crisp Harbor-style stations from zero-file official conversations plus current thread', () => {
  const result = reconcileGraph({
    existingConfig: null,
    existingGraph: null,
    workspacePath: 'C:/Repos/Harbor',
    activeConversationId: 'harbor-current',
    nowIso: '2026-12-25T12:00:00.000Z',
    liveConversations: [
      {
        id: 'harbor-1',
        title: 'River Product Naming Ideas',
        hasOfficialTitle: true,
        createTime: '2026-12-21T10:00:00.000Z',
        updateTime: '2026-12-21T11:00:00.000Z',
      },
      {
        id: 'harbor-2',
        title: 'River Cleanup Campaign',
        hasOfficialTitle: true,
        createTime: '2026-12-22T10:00:00.000Z',
        updateTime: '2026-12-22T11:00:00.000Z',
      },
      {
        id: 'harbor-3',
        title: 'Review And Continue Existing Work',
        hasOfficialTitle: true,
        createTime: '2026-12-23T10:00:00.000Z',
        updateTime: '2026-12-23T11:00:00.000Z',
      },
      {
        id: 'harbor-4',
        title: 'Frictionless Private Messaging',
        hasOfficialTitle: true,
        createTime: '2026-12-24T10:00:00.000Z',
        updateTime: '2026-12-24T11:00:00.000Z',
      },
      {
        id: 'harbor-current',
        title: '/yakscope',
        createTime: '2026-12-25T11:30:00.000Z',
        updateTime: '2026-12-25T11:55:00.000Z',
      },
    ],
    gitInfo: {
      available: true,
      repoRoot: 'C:/Repos/Harbor',
      currentBranch: 'main',
      branches: [{ name: 'main', merged: true, commitCount: 3 }],
      mergedBranches: ['main'],
      commits: [],
      dirtyFiles: [],
    },
    hookEvents: [],
  });

  assert.equal(result.graph.conversations.length, 5);
  assert.ok(result.graph.features.length >= 1, 'Expected at least 1 clustered platform');

  const byId = new Map(result.graph.conversations.map((c) => [c.id, c]));
  assert.equal(byId.get('harbor-1')?.title, 'River Product Naming Ideas');
  assert.equal(byId.get('harbor-2')?.title, 'River Cleanup Campaign');
  assert.equal(byId.get('harbor-3')?.title, 'Review And Continue Existing Work');
  assert.equal(byId.get('harbor-4')?.title, 'Frictionless Private Messaging');
  assert.equal(byId.get('harbor-current')?.title, 'Current thread');
  assert.equal(byId.get('harbor-current')?.isCurrent, true);

  for (const c of result.graph.conversations) {
    assert.equal(/^Session\s+[0-9a-f]{6,}$/i.test(c.title), false, `Unexpected Session <hex> title: ${c.title}`);
    assert.ok(Number.isFinite(c.position[0]) && c.position[0] >= 50 && c.position[0] <= 1150);
    assert.ok(Number.isFinite(c.position[1]) && c.position[1] >= 50 && c.position[1] <= 515);
    assert.ok(c.portraitPosition && Number.isFinite(c.portraitPosition[0]) && Number.isFinite(c.portraitPosition[1]));
  }
});

test('reconcileGraph tags hook-only helper sessions as isSubagent when knownTopLevelIds is provided', () => {
  const result = reconcileGraph({
    existingConfig: null,
    existingGraph: {
      schemaVersion: '0.5.0',
      projectName: 'SubagentTest',
      maxDay: 1,
      features: [],
      conversations: [
        {
          id: 'd87f7db5-old-hook',
          title: 'Old hook helper',
          featureId: null,
          role: 'feature',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 1,
          gitBranch: 'main',
          merged: false,
          commitsCount: 0,
          filesTouched: ['src/helper.ts'],
          summary: 'From earlier hook-only sync',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [120, 120, 76],
        },
        {
          id: 'fork-1234',
          title: 'User fork thread',
          featureId: null,
          role: 'spike',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 1,
          gitBranch: 'spike/user-fork',
          merged: false,
          commitsCount: 0,
          filesTouched: [],
          summary: 'Manually branched',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [220, 120, 76],
        },
      ],
      edges: [],
    },
    workspacePath: 'C:/Repos/SubagentTest',
    activeConversationId: 'active-not-in-service',
    knownTopLevelIds: ['top-1', 'top-2'],
    nowIso: '2026-12-25T12:00:00.000Z',
    liveConversations: [
      {
        id: 'top-1',
        title: 'Primary conversation',
        hasOfficialTitle: true,
        createTime: '2026-12-25T09:00:00.000Z',
        updateTime: '2026-12-25T10:00:00.000Z',
      },
      {
        id: 'top-2',
        title: 'Secondary conversation',
        hasOfficialTitle: true,
        createTime: '2026-12-25T09:30:00.000Z',
        updateTime: '2026-12-25T10:30:00.000Z',
      },
      {
        id: 'active-not-in-service',
        title: 'Current session',
        createTime: '2026-12-25T11:00:00.000Z',
        updateTime: '2026-12-25T11:30:00.000Z',
      },
    ],
    gitInfo: {
      available: true,
      repoRoot: 'C:/Repos/SubagentTest',
      currentBranch: 'main',
      branches: [{ name: 'main', merged: true, commitCount: 1 }],
      mergedBranches: ['main'],
      commits: [],
      dirtyFiles: [],
    },
    hookEvents: [
      {
        ts: '2026-12-25T10:10:00.000Z',
        event: 'file_touch',
        conversationId: 'subagent-hook-only',
        file: 'src/sub.ts',
        note: 'Helper subagent edit',
      },
    ],
  });

  const byId = new Map(result.graph.conversations.map((c) => [c.id, c]));
  assert.equal(byId.get('top-1')?.isSubagent, false);
  assert.equal(byId.get('top-2')?.isSubagent, false);
  assert.equal(byId.get('active-not-in-service')?.isSubagent, false);
  assert.equal(byId.get('fork-1234')?.isSubagent, false);
  assert.equal(byId.get('subagent-hook-only')?.isSubagent, true);
  assert.equal(byId.get('d87f7db5-old-hook')?.isSubagent, true);
});

test('isSubstantiveCodeFile filters boilerplate and assets while keeping source code', () => {
  for (const noisy of [
    '.gitignore',
    'package.json',
    'tsconfig.json',
    'vite.config.ts',
    'brand/marks/yak.svg',
    'README.md',
  ]) {
    assert.equal(isSubstantiveCodeFile(noisy), false, `Expected ${noisy} to be filtered out`);
  }
  for (const substantive of [
    'src/trips/currency.ts',
    'src/core/reconcile.ts',
    'apps/web/lib/os-state.ts',
  ]) {
    assert.equal(isSubstantiveCodeFile(substantive), true, `Expected ${substantive} to be substantive`);
  }
});

test('ProjectMindStore computes attention summaries and manages activeLens toggling and grave visibility', () => {
  const store = new ProjectMindStore({
    config: {
      version: '0.5.0',
      projectName: 'LensTest',
      projectTagline: 'Test attention lens',
      storageMode: 'repo',
      defaultViewMode: 'hybrid',
      decay: { dormantAfterDays: 5, ghostAfterDays: 12, requireUnmergedBranch: true },
    },
    graph: {
      schemaVersion: '0.5.0',
      projectName: 'LensTest',
      maxDay: 20,
      features: [
        {
          id: 'feat-a',
          title: 'Feature A',
          role: 'feature',
          status: 'active',
          summary: '',
          tombstone: null,
          anchor: [200, 200, 76],
          labelOffset: [0, -80],
        },
        {
          id: 'feat-b',
          title: 'Feature B',
          role: 'feature',
          status: 'active',
          summary: '',
          tombstone: null,
          anchor: [500, 200, 76],
          labelOffset: [0, -80],
        },
      ],
      conversations: [
        {
          id: 'c-active-a',
          title: 'Active A',
          featureId: 'feat-a',
          role: 'feature',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 18,
          lastTouchedDay: 20,
          gitBranch: 'feat/a',
          merged: false,
          commitsCount: 1,
          filesTouched: ['src/trips/currency.ts', 'package.json', 'README.md'],
          summary: '',
          keyDecisions: [],
          tombstone: null,
          isCurrent: true,
          position: [200, 200, 76],
        },
        {
          id: 'c-shipped-b',
          title: 'Shipped B',
          featureId: 'feat-b',
          role: 'feature',
          status: 'shipped',
          sourceTool: 'antigravity',
          createdDay: 10,
          lastTouchedDay: 12,
          gitBranch: 'main',
          merged: true,
          commitsCount: 2,
          filesTouched: ['src/trips/currency.ts', 'src/core/reconcile.ts', 'package.json'],
          summary: '',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [500, 200, 76],
        },
        {
          id: 'c-merged-same-feat',
          title: 'Merged A2',
          featureId: 'feat-a',
          role: 'feature',
          status: 'shipped',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 3,
          gitBranch: 'main',
          merged: true,
          commitsCount: 1,
          filesTouched: ['src/core/only-merged.ts'],
          summary: '',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [240, 220, 76],
        },
        {
          id: 'c-merged-same-feat-2',
          title: 'Merged A3',
          featureId: 'feat-a',
          role: 'feature',
          status: 'shipped',
          sourceTool: 'antigravity',
          createdDay: 2,
          lastTouchedDay: 4,
          gitBranch: 'main',
          merged: true,
          commitsCount: 1,
          filesTouched: ['src/core/only-merged.ts'],
          summary: '',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [260, 240, 76],
        },
        {
          id: 'c-dormant',
          title: 'Dormant thread',
          featureId: 'feat-a',
          role: 'feature',
          status: 'dormant',
          sourceTool: 'antigravity',
          createdDay: 10,
          lastTouchedDay: 14,
          gitBranch: 'feat/stale',
          merged: false,
          commitsCount: 1,
          filesTouched: ['src/stale.ts'],
          summary: '',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [180, 260, 76],
        },
        {
          id: 'c-ghost',
          title: 'Ghost thread',
          featureId: 'feat-a',
          role: 'spike',
          status: 'ghost',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 5,
          gitBranch: 'spike/old',
          merged: false,
          commitsCount: 0,
          filesTouched: ['src/core/reconcile.ts'],
          summary: '',
          keyDecisions: [],
          tombstone: 'Abandoned',
          isCurrent: false,
          position: [520, 260, 76],
        },
        {
          id: 'c-killed',
          title: 'Killed detour',
          featureId: 'feat-b',
          role: 'bugfix',
          status: 'killed',
          sourceTool: 'antigravity',
          createdDay: 8,
          lastTouchedDay: 9,
          killedDay: 10,
          gitBranch: 'fix/dead-end',
          merged: false,
          commitsCount: 0,
          filesTouched: ['src/dead.ts'],
          summary: '',
          keyDecisions: [],
          tombstone: 'Pruned',
          isCurrent: false,
          position: [540, 220, 76],
        },
        {
          id: 'c-promoted-spike',
          title: 'Promoted spike',
          featureId: 'feat-a',
          role: 'spike',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 12,
          lastTouchedDay: 19,
          promotedDay: 15,
          gitBranch: 'feat/promoted',
          merged: false,
          commitsCount: 3,
          filesTouched: ['src/promoted.ts'],
          summary: '',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [220, 160, 76],
        },
      ],
      edges: [],
    },
  });

  const summary = store.getAttentionSummary();
  // Boilerplate package.json and README.md are excluded; only-merged.ts is excluded (all merged in same feature)
  assert.deepEqual(summary.collisionFiles, ['src/core/reconcile.ts', 'src/trips/currency.ts']);
  assert.deepEqual(
    [...summary.collisionConvIds].sort(),
    ['c-active-a', 'c-ghost', 'c-shipped-b'],
  );
  assert.deepEqual([...summary.stalledConvIds].sort(), ['c-dormant', 'c-ghost']);

  // Mutual exclusion between highlightedFile and activeLens
  store.setHighlightedFile('src/trips/currency.ts');
  assert.equal(store.highlightedFile, 'src/trips/currency.ts');
  store.setActiveLens('collisions');
  assert.equal(store.activeLens, 'collisions');
  assert.equal(store.highlightedFile, null);
  assert.equal(store.isEntityInActiveLens(store.getConversation('c-active-a')), true);
  assert.equal(store.isEntityInActiveLens(store.getConversation('c-dormant')), false);
  assert.equal(store.isEntityInActiveLens(store.getFeature('feat-a')), true);

  store.setHighlightedFile('src/stale.ts');
  assert.equal(store.activeLens, null);
  assert.equal(store.highlightedFile, 'src/stale.ts');

  // Activating 'stalled' automatically enables showGraves
  store.setShowGraves(false);
  assert.equal(store.showGraves, false);
  store.setActiveLens('stalled');
  assert.equal(store.activeLens, 'stalled');
  assert.equal(store.showGraves, true);

  // Toggling same lens turns it off
  store.setActiveLens('stalled');
  assert.equal(store.activeLens, null);
  assert.equal(store.isEntityInActiveLens(store.getConversation('c-dormant')), true);

  // Snoozing a guardrail removes it and restores on clearSnoozes()
  const initialGuardrails = store.getGuardrails();
  const stalledInsight = initialGuardrails.byLens.stalled;
  assert.ok(stalledInsight);
  store.setActiveLens('stalled');
  store.snoozeGuardrail(stalledInsight.snoozeKey);
  assert.equal(store.getGuardrails().byLens.stalled, undefined);
  assert.equal(store.activeLens, null);
  assert.equal(store.getSnoozedCount(), 1);
  store.clearSnoozes();
  assert.ok(store.getGuardrails().byLens.stalled);
  assert.equal(store.getSnoozedCount(), 0);

  // Master Guardrails toggle suppresses activeLens & inspector guardrail cards cleanly
  assert.equal(store.showGuardrails, true);
  store.setActiveLens('collisions');
  assert.equal(store.activeLens, 'collisions');
  assert.ok(store.getGuardrailForEntity(store.getConversation('c-active-a')));
  store.setShowGuardrails(false);
  assert.equal(store.showGuardrails, false);
  assert.equal(store.activeLens, null);
  assert.equal(store.getGuardrailForEntity(store.getConversation('c-active-a')), null);
  store.setActiveLens('collisions');
  assert.equal(store.activeLens, null);
  store.setShowGuardrails(true);
  assert.equal(store.showGuardrails, true);
  assert.ok(store.getGuardrailForEntity(store.getConversation('c-active-a')));
});

test('evaluateGuardrails enforces sketch-stage silence, branch/refactor/split-chat rules, and 3-pill cap', () => {
  const mkConv = (overrides) => ({
    id: 'c1',
    title: 'Thread',
    featureId: 'f1',
    role: 'feature',
    status: 'active',
    sourceTool: 'antigravity',
    createdDay: 1,
    lastTouchedDay: 10,
    gitBranch: 'main',
    merged: false,
    commitsCount: 1,
    filesTouched: [],
    summary: '',
    keyDecisions: [],
    tombstone: null,
    isCurrent: false,
    position: [0, 0, 0],
    ...overrides,
  });
  const mkFeat = (id, role = 'feature', originalScope = undefined) => ({
    id,
    title: id,
    role,
    status: 'active',
    summary: '',
    tombstone: null,
    anchor: [0, 0, 0],
    labelOffset: [0, 0],
    ...(originalScope !== undefined ? { originalScope } : {}),
  });
  const baseEval = (opts) =>
    evaluateGuardrails({
      conversations: opts.conversations,
      features: opts.features,
      meta: opts.meta,
      day: opts.day ?? 10,
      maxDay: opts.maxDay ?? 10,
      projectName: 'Demo',
      getEffectiveStatus: (c) => c.status,
      getEffectiveRole: (c) => c.role,
      isDead: (c) => c.status === 'killed' || c.status === 'ghost',
      snoozedKeys: opts.snoozedKeys,
    });

  // 1. Small prototype stays silent on branching/refactoring
  const tiny = baseEval({
    features: [mkFeat('f1'), mkFeat('f2')],
    conversations: [
      mkConv({
        id: 'c1',
        role: 'spike',
        isCurrent: true,
        filesTouched: ['src/a/one.ts', 'src/b/two.ts', 'src/c/three.ts'],
      }),
    ],
    meta: {
      mode: 'live',
      storageMode: 'repo',
      isGitRepo: true,
      warnings: [],
      gitHealth: {
        currentBranch: 'main',
        dirtyFiles: ['src/a/one.ts', 'src/b/two.ts', 'src/c/three.ts', 'src/d/four.ts'],
        unmergedBranchCount: 0,
        totalCommits: 5,
      },
    },
  });
  assert.equal(tiny.isPastSketchStage, false);
  assert.equal(tiny.byLens.branch, undefined);
  assert.equal(tiny.refactorHotspots.size, 0);

  // 2. No safety net triggers even in sketch stage at >=8 substantive files
  const eightFiles = Array.from({ length: 8 }, (_, i) => `src/mod${i}/f${i}.ts`);
  const noGit = baseEval({
    features: [mkFeat('f1')],
    conversations: [mkConv({ id: 'c1', isCurrent: true, filesTouched: eightFiles })],
    meta: { mode: 'live', storageMode: 'local', isGitRepo: false, warnings: [] },
  });
  assert.equal(noGit.byLens.branch?.pillLabel, 'No save point');

  // 3. Unsaved blast radius triggers at >=14 dirty files OR >=8 across >=3 areas
  const dirty8Across3 = [
    'src/auth/a.ts', 'src/auth/b.ts', 'src/auth/c.ts',
    'src/billing/a.ts', 'src/billing/b.ts', 'src/billing/c.ts',
    'src/trips/a.ts', 'src/trips/b.ts',
  ];
  const overdue = baseEval({
    features: [mkFeat('f1')],
    conversations: [mkConv({ id: 'c1', isCurrent: true, filesTouched: dirty8Across3 })],
    meta: {
      mode: 'live',
      storageMode: 'repo',
      isGitRepo: true,
      warnings: [],
      gitHealth: { currentBranch: 'feat/x', dirtyFiles: dirty8Across3, unmergedBranchCount: 1, totalCommits: 3 },
    },
  });
  assert.equal(overdue.byLens.branch?.pillLabel, 'Save point overdue');

  // 4. Risky edit on main past sketch stage + refactor magnet (5 threads, 3 features) + split-chat takes slot #3 over stalled
  const feats4 = [mkFeat('f1', 'pillar'), mkFeat('f2'), mkFeat('f3'), mkFeat('f4')];
  const hotspotConvs = [
    mkConv({ id: 'h1', featureId: 'f1', merged: true, status: 'shipped', filesTouched: ['src/hub/core.ts'] }),
    mkConv({ id: 'h2', featureId: 'f2', merged: true, status: 'shipped', filesTouched: ['src/hub/core.ts'] }),
    mkConv({ id: 'h3', featureId: 'f3', merged: true, status: 'shipped', filesTouched: ['src/hub/core.ts'] }),
    mkConv({ id: 'h4', featureId: 'f4', merged: true, status: 'shipped', filesTouched: ['src/hub/core.ts'] }),
    mkConv({
      id: 'h5',
      featureId: 'f1',
      role: 'spike',
      isCurrent: true,
      filesTouched: ['src/hub/core.ts', 'src/alpha/a.ts', 'src/beta/b.ts', 'src/gamma/c.ts', 'src/delta/d.ts'],
    }),
    mkConv({ id: 's1', featureId: 'f2', status: 'dormant', gitBranch: 'feat/old', filesTouched: ['src/old/x.ts'] }),
  ];
  const complex = baseEval({
    features: feats4,
    conversations: hotspotConvs,
    meta: {
      mode: 'live',
      storageMode: 'repo',
      isGitRepo: true,
      warnings: [],
      gitHealth: {
        currentBranch: 'main',
        dirtyFiles: ['src/alpha/a.ts', 'src/beta/b.ts', 'src/gamma/c.ts', 'src/delta/d.ts'],
        unmergedBranchCount: 1,
        totalCommits: 12,
      },
    },
  });
  assert.equal(complex.isPastSketchStage, true);
  assert.equal(complex.byLens.branch?.pillLabel, 'Branch suggested');
  assert.equal(complex.refactorHotspots.has('src/hub/core.ts'), true);
  assert.equal(complex.byLens['split-chat']?.pillLabel, 'Split chat');
  assert.equal(complex.byLens.stalled?.pillLabel, '1 stalled');
  assert.deepEqual(
    complex.stripInsights.map((i) => i.lens),
    ['branch', 'collisions', 'split-chat'],
  );

  // 5. Bugfix cluster (>=3 bugfix threads on same file) triggers refactor hotspot even across 1 feature
  const bugCluster = baseEval({
    features: feats4,
    conversations: [
      mkConv({ id: 'b1', featureId: 'f1', role: 'bugfix', merged: true, status: 'shipped', filesTouched: ['src/fragile/x.ts'] }),
      mkConv({ id: 'b2', featureId: 'f1', role: 'bugfix', merged: true, status: 'shipped', filesTouched: ['src/fragile/x.ts'] }),
      mkConv({ id: 'b3', featureId: 'f1', role: 'bugfix', merged: true, status: 'shipped', filesTouched: ['src/fragile/x.ts'] }),
    ],
    meta: { mode: 'live', storageMode: 'repo', isGitRepo: true, warnings: [], gitHealth: { currentBranch: 'feat/fix', dirtyFiles: [], unmergedBranchCount: 0, totalCommits: 10 } },
  });
  assert.equal(bugCluster.refactorHotspots.get('src/fragile/x.ts')?.bugfixCount, 3);
  assert.equal(bugCluster.byLens.collisions?.pillLabel, '1 refactor hotspot');

  // 6. Scope balance fallback vs explicit originalScope baseline
  const defaultBal = computeScopeBalance(
    [mkFeat('f1', 'pillar'), mkFeat('f2', 'feature'), mkFeat('f3', 'spike')],
    [mkConv({ role: 'spike' }), mkConv({ id: 'c2', role: 'feature' })],
    (c) => c.role,
  );
  assert.equal(defaultBal.hasExplicitBaseline, false);
  assert.equal(defaultBal.originalCount, 1);
  assert.equal(defaultBal.addedCount, 1);
  assert.equal(defaultBal.experimentCount, 1);
  assert.equal(defaultBal.experimentThreads, 1);

  const explicitBal = computeScopeBalance(
    [mkFeat('f1', 'pillar', true), mkFeat('f2', 'feature', true), mkFeat('f3', 'pillar', false)],
    [],
    (c) => c.role,
  );
  assert.equal(explicitBal.hasExplicitBaseline, true);
  assert.equal(explicitBal.originalCount, 2);
  assert.equal(explicitBal.addedCount, 1);
  assert.equal(explicitBal.experimentCount, 0);

  // Per-feature override preserves unset pillar features as original scope
  const partialOverrideBal = computeScopeBalance(
    [mkFeat('f1', 'pillar'), mkFeat('f2', 'pillar'), mkFeat('f3', 'feature', true)],
    [],
    (c) => c.role,
  );
  assert.equal(partialOverrideBal.originalCount, 3);
  assert.equal(partialOverrideBal.addedCount, 0);
  const partialUnsetBal = computeScopeBalance(
    [mkFeat('f1', 'pillar'), mkFeat('f2', 'pillar'), mkFeat('f3', 'feature', false)],
    [],
    (c) => c.role,
  );
  assert.equal(partialUnsetBal.originalCount, 2);
  assert.equal(partialUnsetBal.addedCount, 1);
});

test('mapRawConversation sets hasOfficialTitle and mergeConversationRecord preserves official metadata', () => {
  const missingId = mapRawConversation({ annotations: { title: 'No ID' } });
  assert.equal(missingId, null);

  const untitled = mapRawConversation({
    id: 'c-1',
    metadata: { createTime: '2026-12-20T10:00:00Z', tags: ['a'] },
    annotations: { title: '   ', tags: ['b'], pinned: true },
    state: { summary: 'Initial summary', updateTime: '2026-12-20T11:00:00Z' },
  });
  assert.ok(untitled);
  assert.equal(untitled.title, undefined);
  assert.equal(untitled.hasOfficialTitle, false);
  assert.deepEqual(untitled.tags, ['a', 'b']);

  const official = mapRawConversation({
    id: 'c-1',
    annotations: { title: '  Official Sidebar Title  ', starred: true },
    state: { updateTime: '2026-12-21T09:00:00Z' },
  });
  assert.ok(official);
  assert.equal(official.title, 'Official Sidebar Title');
  assert.equal(official.hasOfficialTitle, true);

  const mergedWithOfficial = mergeConversationRecord(untitled, official);
  assert.equal(mergedWithOfficial.title, 'Official Sidebar Title');
  assert.equal(mergedWithOfficial.hasOfficialTitle, true);
  assert.equal(mergedWithOfficial.summary, 'Initial summary');
  assert.equal(mergedWithOfficial.createTime, '2026-12-20T10:00:00Z');
  assert.equal(mergedWithOfficial.pinned, true);
  assert.equal(mergedWithOfficial.starred, true);
  assert.deepEqual(mergedWithOfficial.tags, ['a', 'b']);

  // Merging a later untitled record must not wipe the official title
  const mergedWithLaterUntitled = mergeConversationRecord(mergedWithOfficial, {
    id: 'c-1',
    title: 'Rough fallback title',
    hasOfficialTitle: false,
    updateTime: '2026-12-22T09:00:00Z',
    tags: ['c'],
  });
  assert.equal(mergedWithLaterUntitled.title, 'Official Sidebar Title');
  assert.equal(mergedWithLaterUntitled.hasOfficialTitle, true);
  assert.equal(mergedWithLaterUntitled.updateTime, '2026-12-22T09:00:00Z');
  assert.deepEqual(mergedWithLaterUntitled.tags, ['a', 'b', 'c']);
});

test('v0.6.0: classifyFileLayer distinguishes database layer and store projects product/layers lens', () => {
  assert.equal(classifyFileLayer('prisma/schema.prisma'), 'database');
  assert.equal(classifyFileLayer('migrations/001_init.sql'), 'database');
  assert.equal(classifyFileLayer('src/db/seed.ts'), 'database');
  assert.equal(classifyFileLayer('server/index.ts'), 'backend');

  const store = new ProjectMindStore({
    config: {
      version: '0.6.0',
      projectName: 'MemApp',
      projectTagline: 'Test',
      storageMode: 'local',
      defaultViewMode: 'hybrid',
      decay: { dormantAfterDays: 6, ghostAfterDays: 14, requireUnmergedBranch: true },
    },
    graph: {
      schemaVersion: '0.6.0',
      projectName: 'MemApp',
      maxDay: 3,
      features: [
        { id: 'auth', title: 'Auth', role: 'pillar', status: 'active', summary: 'Auth', tombstone: null, anchor: [200, 200, 90], labelOffset: [0, -60] },
      ],
      conversations: [
        {
          id: 'c-db',
          title: 'Add users table',
          featureId: 'auth',
          role: 'decision',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 2,
          gitBranch: 'feat/auth-db',
          merged: false,
          commitsCount: 1,
          filesTouched: ['prisma/schema.prisma', 'migrations/001.sql'],
          summary: 'Users schema migration.',
          keyDecisions: ['Use UUID primary keys'],
          tombstone: null,
          isCurrent: true,
          position: [200, 200, 90],
        },
        {
          id: 'c-ui',
          title: 'Login form',
          featureId: 'auth',
          role: 'feature',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 2,
          lastTouchedDay: 3,
          gitBranch: 'feat/auth-ui',
          merged: false,
          commitsCount: 2,
          filesTouched: ['src/components/Login.tsx'],
          summary: 'Login UI.',
          keyDecisions: [],
          tombstone: null,
          isCurrent: false,
          position: [320, 220, 80],
        },
      ],
      edges: [],
      openLoops: [
        {
          id: 'loop-1',
          title: 'Add password reset rate limit',
          status: 'open',
          sourceConversationId: 'c-db',
          featureId: 'auth',
          implementedByConversationIds: [],
          createdAt: '2026-12-27T10:00:00Z',
          updatedAt: '2026-12-27T10:00:00Z',
          source: 'manual',
        },
      ],
    },
  });

  assert.equal(store.graph.features[0].id, 'auth');
  store.setLensMode('layers');
  assert.ok(store.graph.features.some((f) => f.id === 'layer-database' && f.isLayerPlatform));
  assert.ok(store.graph.features.some((f) => f.id === 'layer-frontend' && f.isLayerPlatform));
  assert.equal(store.getConversation('c-db').featureId, 'layer-database');

  // Switch back to product lens cleanly
  store.setLensMode('product');
  assert.equal(store.graph.features[0].id, 'auth');
  assert.equal(store.getConversation('c-db').featureId, 'auth');

  // Continuation brief includes context, decisions, files, and Open Loops
  const brief = store.buildContinuationBrief(store.getConversation('c-db'));
  assert.ok(brief.includes('# Continue: Add users table'));
  assert.ok(brief.includes('Use UUID primary keys'));
  assert.ok(brief.includes('prisma/schema.prisma'));
  assert.ok(brief.includes('Add password reset rate limit'));
});

test('v0.6.0: reconcileGraph rolls up subagents, invalidates stale checks, preserves manualTitle, and merges Open Loops', () => {
  const res = reconcileGraph({
    existingConfig: {
      version: '0.6.0',
      projectName: 'AccDemo',
      projectTagline: 'Test',
      storageMode: 'local',
      defaultViewMode: 'hybrid',
      decay: { dormantAfterDays: 6, ghostAfterDays: 14, requireUnmergedBranch: true },
    },
    existingGraph: {
      schemaVersion: '0.6.0',
      projectName: 'AccDemo',
      maxDay: 2,
      features: [],
      conversations: [
        {
          id: 'parent-1',
          title: 'Custom Human Title',
          manualTitle: true,
          featureId: null,
          role: 'feature',
          status: 'active',
          sourceTool: 'antigravity',
          createdDay: 1,
          lastTouchedDay: 2,
          createdAt: '2026-12-27T10:00:00Z',
          lastTouchedAt: '2026-12-27T11:00:00Z',
          gitBranch: 'main',
          merged: false,
          commitsCount: 0,
          filesTouched: ['src/app.ts'],
          summary: 'Parent conversation',
          keyDecisions: [],
          tombstone: null,
          isCurrent: true,
          position: [200, 200, 76],
          checks: [
            {
              id: 'chk-old',
              kind: 'tests',
              status: 'passed',
              recordedAt: '2026-12-27T11:00:00Z',
              command: 'npm test',
              source: 'hook',
            },
          ],
        },
      ],
      edges: [],
    },
    liveConversations: [
      {
        id: 'parent-1',
        title: 'Overwritten auto title should be ignored',
        createTime: '2026-12-27T10:00:00Z',
        updateTime: '2026-12-27T12:00:00Z',
        extractedOpenLoops: [
          { title: 'Add edge case test for empty state', source: 'transcript' },
        ],
      },
      {
        id: 'sub-1',
        title: 'Helper subagent',
        parentConversationId: 'parent-1',
        isSubagent: true,
        createTime: '2026-12-27T10:30:00Z',
        updateTime: '2026-12-27T10:45:00Z',
      },
    ],
    gitInfo: { available: false, branches: [], mergedBranches: [], commits: [], dirtyFiles: [] },
    hookEvents: [
      {
        ts: '2026-12-27T10:40:00Z',
        event: 'file_touch',
        conversationId: 'sub-1',
        file: 'src/helper.ts',
      },
      {
        ts: '2026-12-27T12:05:00Z',
        event: 'file_touch',
        conversationId: 'parent-1',
        file: 'src/app.ts',
      },
    ],
    workspacePath: '/tmp/acc-demo',
    activeConversationId: 'parent-1',
    nowIso: '2026-12-28T10:00:00Z',
  });

  // Default storageMode is local-first
  assert.equal(res.config.storageMode, 'local');
  assert.equal(res.config.version, '0.6.0');
  // Subagent folded into parent rather than shown top-level
  assert.equal(res.graph.conversations.length, 1);
  const parent = res.graph.conversations[0];
  assert.equal(parent.title, 'Custom Human Title');
  assert.equal(parent.manualTitle, true);
  assert.ok(parent.filesTouched.includes('src/helper.ts'));
  assert.equal(parent.subagents?.length, 1);
  assert.equal(parent.subagents[0].id, 'sub-1');
  // Earlier passing check invalidated by newer file edit
  const oldCheck = parent.checks?.find((c) => c.id === 'chk-old');
  assert.equal(oldCheck?.status, 'stale');
  assert.equal(parent.implementationStage, 'edited');
  // Deterministic Open Loop merged
  assert.equal(res.graph.openLoops?.length, 1);
  assert.equal(res.graph.openLoops[0].title, 'Add edge case test for empty state');
});
