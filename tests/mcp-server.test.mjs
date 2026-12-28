import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';

const SERVER_SCRIPT = path.resolve('dist/server/index.mjs');
const APP_HTML = path.resolve('dist/app/app.html');
const WEB_HTML = path.resolve('dist/index.html');

function createMcpClient(dataDir) {
  const cleanEnv = { ...process.env, YAKSCOPE_APP_HTML: APP_HTML };
  delete cleanEnv.ANTIGRAVITY_LS_ADDRESS;
  delete cleanEnv.ANTIGRAVITY_CSRF_TOKEN;
  delete cleanEnv.ANTIGRAVITY_CONVERSATION_ID;
  delete cleanEnv.ANTIGRAVITY_PROJECT_ID;

  const child = spawn(process.execPath, [SERVER_SCRIPT, `--data-dir=${dataDir}`], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: cleanEnv,
  });

  const pending = new Map();
  let nextId = 1;

  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  const notify = (method, params = {}) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  };

  const close = () => {
    rl.close();
    child.kill();
  };

  return { request, notify, close };
}

test('MCP server exposes ui:// resource, entrypoints, app-only tools, and persists .yakscope mutations', async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-mcp-data-'));
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-mcp-repo-'));

  try {
    // Prepare a real temp git repo with 1 commit
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Yak Test'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'yak@example.com'], { cwd: repoDir });
    writeFileSync(path.join(repoDir, 'index.ts'), 'export const hello = "yak";\n');
    execFileSync('git', ['add', 'index.ts'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init yak repo'], { cwd: repoDir });

    // Seed a real hook telemetry event so open_yakscope enters live mode even without ConversationService
    const hookRes = execFileSync(process.execPath, [path.resolve('dist/hooks/record.mjs')], {
      input: JSON.stringify({
        conversationId: 'conv-live-1',
        workspacePaths: [repoDir],
        cwd: repoDir,
        hookEventName: 'PostToolUse',
        toolCall: { name: 'write_file', args: { Path: path.join(repoDir, 'index.ts') } },
      }),
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf8',
    });
    assert.equal(hookRes, '{}\n');

    const client = createMcpClient(dataDir);
    try {
      const init = await client.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'yakscope-test', version: '1.0.0' },
      });
      assert.equal(init.serverInfo.name, 'yakscope');
      client.notify('notifications/initialized');

      // Check tool metadata
      const list = await client.request('tools/list');
      const openTool = list.tools.find((t) => t.name === 'open_yakscope');
      assert.ok(openTool, 'open_yakscope must be listed');
      assert.equal(openTool._meta?.ui?.resourceUri, 'ui://yakscope/app.html');
      const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints;
      assert.ok(Array.isArray(entrypoints));
      assert.ok(entrypoints.some((e) => e.type === 'aux_pane' && e.hideFloatingComposer === true));
      assert.ok(entrypoints.some((e) => e.type === 'global'));

      for (const appOnlyName of ['yakscope_sync', 'yakscope_mutate', 'yakscope_branch']) {
        const tool = list.tools.find((t) => t.name === appOnlyName);
        assert.ok(tool, `${appOnlyName} must be listed`);
        assert.deepEqual(tool._meta?.ui?.visibility, ['app']);
      }

      // Check ui:// resource returns lean single-file HTML with proper MIME type
      const resource = await client.request('resources/read', { uri: 'ui://yakscope/app.html' });
      const content = resource.contents[0];
      assert.equal(content.mimeType, 'text/html;profile=mcp-app');
      assert.ok(content.text.includes('id="explorer-view"'));
      assert.ok(!content.text.includes('id="landing-view"'));
      assert.ok(Buffer.byteLength(content.text, 'utf8') < 10 * 1024 * 1024);

      const appBytes = statSync(APP_HTML).size;
      const webBytes = statSync(WEB_HTML).size;
      assert.ok(appBytes < webBytes, `app.html (${appBytes}) should be smaller than index.html (${webBytes})`);

      // Fresh git repos default to LOCAL storage (outside the repository!)
      const openRes = await client.request('tools/call', {
        name: 'open_yakscope',
        arguments: { workspacePath: repoDir, conversationId: 'conv-live-1' },
      });
      assert.ok(openRes.structuredContent);
      assert.equal(openRes.structuredContent.meta.mode, 'live');
      assert.equal(openRes.structuredContent.meta.storageMode, 'local');
      assert.equal(existsSync(path.join(repoDir, '.yakscope', 'graph.json')), false, 'Local-first default must not write .yakscope/ into repo');
      assert.ok(openRes.structuredContent.meta.diagnostics, 'meta.diagnostics must be populated');
      assert.equal(openRes.structuredContent.meta.diagnostics.storageMode, 'local');
      assert.ok(openRes.structuredContent.meta.gitHealth, 'meta.gitHealth must be populated for git repos');
      assert.equal(typeof openRes.structuredContent.meta.gitHealth.currentBranch, 'string');
      assert.ok(Array.isArray(openRes.structuredContent.meta.gitHealth.dirtyFiles));
      assert.equal(typeof openRes.structuredContent.meta.gitHealth.unmergedBranchCount, 'number');
      assert.equal(typeof openRes.structuredContent.meta.gitHealth.totalCommits, 'number');
      assert.ok(openRes.structuredContent.graph.conversations.some((c) => c.id === 'conv-live-1'));

      // Explicitly switch to repo-tracked storage and verify migration writes .yakscope/graph.json
      const switchRes = await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'set_storage_mode', storageMode: 'repo' },
        },
      });
      assert.equal(switchRes.structuredContent.meta.storageMode, 'repo');
      assert.equal(existsSync(path.join(repoDir, '.yakscope', 'graph.json')), true, 'Opting into repo mode must persist .yakscope/graph.json');

      // Create & assign feature platform, verifying persistence
      const featRes = await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'create_feature', title: 'Core Engine', role: 'pillar' },
        },
      });
      assert.ok(featRes.structuredContent.graph.features.some((f) => f.id === 'core-engine'));

      const scopeRes = await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'set_original_scope', id: 'core-engine', originalScope: true },
        },
      });
      assert.equal(
        scopeRes.structuredContent.graph.features.find((f) => f.id === 'core-engine').originalScope,
        true,
      );
      const diskGraphAfterScope = JSON.parse(readFileSync(path.join(repoDir, '.yakscope', 'graph.json'), 'utf8'));
      assert.equal(
        diskGraphAfterScope.features.find((f) => f.id === 'core-engine').originalScope,
        true,
      );

      const assignRes = await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'assign_feature', id: 'conv-live-1', featureId: 'core-engine' },
        },
      });
      assert.equal(
        assignRes.structuredContent.graph.conversations.find((c) => c.id === 'conv-live-1').featureId,
        'core-engine',
      );

      // Branch a new conversation, then kill & verify tombstone persists across re-sync
      const branchRes = await client.request('tools/call', {
        name: 'yakscope_branch',
        arguments: {
          workspacePath: repoDir,
          parentId: 'conv-live-1',
          title: 'Try yak haircut',
          role: 'spike',
        },
      });
      const branched = branchRes.structuredContent.graph.conversations.find(
        (c) => c.title === 'Try yak haircut',
      );
      assert.ok(branched, 'Branch conversation should exist');

      const killRes = await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'kill', id: branched.id, tombstone: 'Out of scope for MVP' },
        },
      });
      const killedNode = killRes.structuredContent.graph.conversations.find((c) => c.id === branched.id);
      assert.equal(killedNode.status, 'killed');
      assert.equal(killedNode.tombstone, 'Out of scope for MVP');

      // Re-open (re-sync) and confirm tombstone survived on disk
      const diskGraph = JSON.parse(readFileSync(path.join(repoDir, '.yakscope', 'graph.json'), 'utf8'));
      const onDisk = diskGraph.conversations.find((c) => c.id === branched.id);
      assert.equal(onDisk.tombstone, 'Out of scope for MVP');

      // Revive
      const reviveRes = await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'revive', id: branched.id },
        },
      });
      const revived = reviveRes.structuredContent.graph.conversations.find((c) => c.id === branched.id);
      assert.equal(revived.status, 'active');
      assert.equal(revived.tombstone, null);

      // Rename, record verification check, add/update Open Loop
      await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'rename_conversation', id: 'conv-live-1', title: 'Manual Renamed Root' },
        },
      });
      const checkRes = await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'record_check', id: 'conv-live-1', kind: 'review', status: 'passed', note: 'LGTM' },
        },
      });
      const checkedNode = checkRes.structuredContent.graph.conversations.find((c) => c.id === 'conv-live-1');
      assert.equal(checkedNode.title, 'Manual Renamed Root');
      assert.equal(checkedNode.manualTitle, true);
      assert.equal(checkedNode.implementationStage, 'verified');

      const loopRes = await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'add_open_loop', title: 'Recommend caching layer', sourceConversationId: 'conv-live-1' },
        },
      });
      const createdLoop = loopRes.structuredContent.graph.openLoops.find((l) => l.title === 'Recommend caching layer');
      assert.ok(createdLoop);

      // Option A Product Memory: verify opt-in gate first
      const blocked = await client.request('tools/call', {
        name: 'yakscope_get_pending_analysis',
        arguments: { workspacePath: repoDir },
      });
      assert.equal(blocked.structuredContent.allowed, false);
      assert.equal(blocked.structuredContent.reason, 'memory_disabled');

      // Enable Product Memory + pause gate
      await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'set_memory_config', patch: { enabled: true, paused: true, dailyLimit: 5 } },
        },
      });
      const paused = await client.request('tools/call', {
        name: 'yakscope_get_pending_analysis',
        arguments: { workspacePath: repoDir },
      });
      assert.equal(paused.structuredContent.allowed, false);
      assert.equal(paused.structuredContent.reason, 'memory_paused');

      // Resume and fetch pending excerpts
      await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'set_memory_config', patch: { paused: false } },
        },
      });
      const pending = await client.request('tools/call', {
        name: 'yakscope_get_pending_analysis',
        arguments: { workspacePath: repoDir },
      });
      assert.equal(pending.structuredContent.allowed, true);
      assert.ok(pending.structuredContent.items.length >= 1);

      // Save analysis: respects manualTitle, creates product feature, handles partial Open Loop completion
      const saveRes = await client.request('tools/call', {
        name: 'yakscope_save_memory_analysis',
        arguments: {
          workspacePath: repoDir,
          analyses: [
            {
              conversationId: 'conv-live-1',
              title: 'AI Should Not Overwrite Manual Title',
              workCategory: 'feature',
              intent: 'Bootstrap core service',
              reportedImpact: 'Base repo ready',
              featureTitle: 'Memory Service',
              resolvedOpenLoops: [
                {
                  loopId: createdLoop.id,
                  status: 'partial',
                  progressNote: '1 of 3 done',
                  remainingItems: ['Add TTL eviction', 'Add hit-rate metric'],
                },
              ],
            },
          ],
        },
      });
      const afterMem = saveRes.structuredContent.graph;
      const savedRoot = afterMem.conversations.find((c) => c.id === 'conv-live-1');
      assert.equal(savedRoot.title, 'Manual Renamed Root', 'manualTitle must not be overwritten by AI');
      assert.equal(savedRoot.intent, 'Bootstrap core service');
      assert.equal(afterMem.memoryUsage.analyzedToday, 1);
      assert.equal(afterMem.openLoops.find((l) => l.id === createdLoop.id).status, 'partial');
      assert.ok(afterMem.openLoops.some((l) => l.title === 'Add TTL eviction' && l.parentLoopId === createdLoop.id));
      assert.ok(afterMem.openLoops.some((l) => l.title === 'Add hit-rate metric' && l.parentLoopId === createdLoop.id));

      // Clear AI memory preserves manualTitle and manual checks
      const cleared = await client.request('tools/call', {
        name: 'yakscope_mutate',
        arguments: {
          workspacePath: repoDir,
          mutation: { type: 'clear_memory' },
        },
      });
      const clearedRoot = cleared.structuredContent.graph.conversations.find((c) => c.id === 'conv-live-1');
      assert.equal(clearedRoot.title, 'Manual Renamed Root');
      assert.equal(clearedRoot.intent, undefined);
      assert.equal(cleared.structuredContent.graph.memoryUsage.analyzedToday, 0);
      assert.ok(!cleared.structuredContent.graph.openLoops.some((l) => l.source === 'ai'));
    } finally {
      client.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});
