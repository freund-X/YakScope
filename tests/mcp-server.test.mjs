import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

      // Open workspace and confirm .yakscope/ persisted in LIVE mode even without ConversationService env vars
      const openRes = await client.request('tools/call', {
        name: 'open_yakscope',
        arguments: { workspacePath: repoDir, conversationId: 'conv-live-1' },
      });
      assert.ok(openRes.structuredContent);
      assert.equal(openRes.structuredContent.meta.mode, 'live');
      assert.ok(openRes.structuredContent.meta.gitHealth, 'meta.gitHealth must be populated for git repos');
      assert.equal(typeof openRes.structuredContent.meta.gitHealth.currentBranch, 'string');
      assert.ok(Array.isArray(openRes.structuredContent.meta.gitHealth.dirtyFiles));
      assert.equal(typeof openRes.structuredContent.meta.gitHealth.unmergedBranchCount, 'number');
      assert.equal(typeof openRes.structuredContent.meta.gitHealth.totalCommits, 'number');
      assert.ok(openRes.structuredContent.graph.conversations.some((c) => c.id === 'conv-live-1'));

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
    } finally {
      client.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});
