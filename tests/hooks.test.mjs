import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOOK_SCRIPT = path.resolve('dist/hooks/record.mjs');

function runHook(payload, dataDir) {
  return spawnSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, PLUGIN_DATA: dataDir },
  });
}

test('hooks/record.mjs emits strictly {} and logs telemetry events', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-hook-test-'));
  const wsDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-ws-test-'));

  try {
    const startRes = runHook(
      {
        conversationId: 'conv-hook-1',
        workspacePaths: [wsDir],
        cwd: wsDir,
        hookEventName: 'SessionStart',
        lastUserInput: 'Build the billing drawer',
      },
      dataDir,
    );
    assert.equal(startRes.status, 0);
    assert.equal(startRes.stdout, '{}\n');

    const editRes = runHook(
      {
        conversationId: 'conv-hook-1',
        workspacePaths: [wsDir],
        cwd: wsDir,
        hookEventName: 'PostToolUse',
        toolCall: {
          name: 'edit_file',
          args: { Path: path.join(wsDir, 'src', 'billing.ts') },
        },
      },
      dataDir,
    );
    assert.equal(editRes.status, 0);
    assert.equal(editRes.stdout, '{}\n');

    const gitRes = runHook(
      {
        conversationId: 'conv-hook-1',
        workspacePaths: [wsDir],
        cwd: wsDir,
        hookEventName: 'PostToolUse',
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'git commit -m "add billing"' },
        },
      },
      dataDir,
    );
    assert.equal(gitRes.status, 0);
    assert.equal(gitRes.stdout, '{}\n');

    const lastWs = JSON.parse(readFileSync(path.join(dataDir, 'last-workspace.json'), 'utf8'));
    assert.equal(path.resolve(lastWs.workspacePath), path.resolve(wsDir));

    const telemetryDir = path.join(dataDir, 'telemetry');
    const files = readdirSync(telemetryDir).filter((f) => f.endsWith('.jsonl'));
    assert.equal(files.length, 1);

    const lines = readFileSync(path.join(telemetryDir, files[0]), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l));

    assert.equal(lines.length, 3);
    assert.equal(lines[0].event, 'session_start');
    assert.equal(lines[1].event, 'file_touch');
    assert.equal(lines[1].file, 'src/billing.ts');
    assert.equal(lines[2].event, 'git_activity');

    const testRes = runHook(
      {
        conversationId: 'conv-hook-1',
        workspacePaths: [wsDir],
        cwd: wsDir,
        hookEventName: 'PostToolUse',
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'npm test' },
        },
        toolResult: { exitCode: 0 },
      },
      dataDir,
    );
    assert.equal(testRes.status, 0);
    assert.equal(testRes.stdout, '{}\n');

    const updatedLines = readFileSync(path.join(telemetryDir, files[0]), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l));
    assert.equal(updatedLines.length, 4);
    assert.equal(updatedLines[3].event, 'test_run');
    assert.equal(updatedLines[3].command, 'npm test');
    assert.equal(updatedLines[3].passed, true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  }
});
