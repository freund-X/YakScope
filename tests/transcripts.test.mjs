import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import esbuild from 'esbuild';

async function loadModule(relPath) {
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

const { scanAntigravityTranscripts, scanAntigravityTranscriptsWithStats } = await loadModule('server/transcripts.ts');

test('scanAntigravityTranscripts backfills only matching workspace conversations and excludes graph files', async () => {
  const brainDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-brain-'));
  const targetWs = path.join(os.tmpdir(), 'SampleWorkspace');
  const otherWs = path.join(os.tmpdir(), 'OtherRepo');

  const matchId = '11111111-1111-4111-8111-111111111111';
  const otherId = '22222222-2222-4222-8222-222222222222';

  try {
    const matchLogDir = path.join(brainDir, matchId, '.system_generated', 'logs');
    const otherLogDir = path.join(brainDir, otherId, '.system_generated', 'logs');
    mkdirSync(matchLogDir, { recursive: true });
    mkdirSync(otherLogDir, { recursive: true });

    const matchLines = [
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-12-24T10:00:00Z',
        content: '<USER_REQUEST>\nAdd live sync badge to header\n</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-24T10:05:00Z',
        tool_calls: [
          { name: 'edit_file', args: { Path: path.join(targetWs, 'src', 'ui.ts') } },
          { name: 'write_file', args: { Path: path.join(targetWs, '.yakscope', 'graph.json') } },
          { name: 'read_file', args: { Path: path.join(targetWs, 'src', 'styles.css') } },
        ],
      }),
    ];
    writeFileSync(path.join(matchLogDir, 'transcript.jsonl'), `${matchLines.join('\n')}\n`);

    const otherLines = [
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-12-24T09:00:00Z',
        content: '<USER_REQUEST>Unrelated repo task</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-24T09:02:00Z',
        tool_calls: [
          { name: 'edit_file', args: { Path: path.join(otherWs, 'app.py') } },
        ],
      }),
    ];
    writeFileSync(path.join(otherLogDir, 'transcript.jsonl'), `${otherLines.join('\n')}\n`);

    const found = await scanAntigravityTranscripts({
      workspacePath: targetWs,
      brainDir,
    });

    assert.equal(found.length, 1);
    assert.equal(found[0].id, matchId);
    assert.equal(found[0].title, 'Add live sync badge to header');
    assert.equal(found[0].createTime, '2026-12-24T10:00:00Z');
    assert.equal(found[0].updateTime, '2026-12-24T10:05:00Z');
    assert.deepEqual(found[0].filesTouched, ['src/ui.ts']);
    assert.equal(found[0].readFilesCount, 1);
  } finally {
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('scanAntigravityTranscripts unwraps double-JSON-encoded tool_calls args paths', async () => {
  const brainDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-brain-enc-'));
  const targetWs = path.join(os.tmpdir(), 'EncodedRepo');
  const convId = '33333333-3333-4333-8333-333333333333';

  try {
    const logDir = path.join(brainDir, convId, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });

    const lines = [
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-12-25T08:00:00Z',
        content: '<USER_REQUEST>Wire double-encoded args</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-25T08:04:00Z',
        tool_calls: [
          { name: 'write_file', args: { Path: JSON.stringify(path.join(targetWs, 'src', 'scene.ts')) } },
          { name: 'read_file', args: { Path: JSON.stringify(path.join(targetWs, 'README.md')) } },
        ],
      }),
    ];
    writeFileSync(path.join(logDir, 'transcript.jsonl'), `${lines.join('\n')}\n`);

    const found = await scanAntigravityTranscripts({ workspacePath: targetWs, brainDir });
    assert.equal(found.length, 1);
    assert.deepEqual(found[0].filesTouched, ['src/scene.ts']);
    assert.equal(found[0].readFilesCount, 1);
  } finally {
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('scanAntigravityTranscripts distills long prompts and never falls back to Session <hex>', async () => {
  const brainDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-brain-title-'));
  const targetWs = path.join(os.tmpdir(), 'TitleRepo');
  const editConvId = '44444444-4444-4444-8444-444444444444';
  const readOnlyConvId = '55555555-5555-4555-8555-555555555555';
  const longConvId = '66666666-6666-4666-8666-666666666666';

  try {
    for (const [id, lines] of [
      [
        editConvId,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            created_at: '2026-12-25T09:00:00Z',
            content: '<USER_REQUEST>/yakscope</USER_REQUEST>',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-25T09:01:00Z',
            tool_calls: [{ name: 'edit_file', args: { Path: path.join(targetWs, 'src', 'engine.ts') } }],
          }),
        ],
      ],
      [
        readOnlyConvId,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            created_at: '2026-12-25T09:10:00Z',
            content: '<USER_REQUEST>/yakscope</USER_REQUEST>',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-25T09:11:00Z',
            tool_calls: [{ name: 'read_file', args: { Path: path.join(targetWs, 'README.md') } }],
          }),
        ],
      ],
      [
        longConvId,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            created_at: '2026-12-25T09:20:00Z',
            content:
              '<USER_REQUEST>I am running antigravity from a new machine. This instance has no context yet.</USER_REQUEST>',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-25T09:21:00Z',
            tool_calls: [{ name: 'read_file', args: { Path: path.join(targetWs, 'package.json') } }],
          }),
        ],
      ],
    ]) {
      const logDir = path.join(brainDir, id, '.system_generated', 'logs');
      mkdirSync(logDir, { recursive: true });
      writeFileSync(path.join(logDir, 'transcript.jsonl'), `${lines.join('\n')}\n`);
    }

    const found = await scanAntigravityTranscripts({ workspacePath: targetWs, brainDir });
    const byId = new Map(found.map((c) => [c.id, c]));

    assert.equal(byId.get(editConvId)?.title, 'Edit engine.ts');
    assert.equal(byId.get(readOnlyConvId)?.title, 'Discussion');
    assert.equal(byId.get(longConvId)?.title, 'Antigravity from a new machine');
    for (const c of found) {
      assert.equal(/^Session\s+[0-9a-f]{6,}$/i.test(c.title), false);
    }
  } finally {
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('scanAntigravityTranscripts extracts up to 3 keyDecisions from implementation_plan.md and skips generic headings', async () => {
  const brainDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-brain-plan-'));
  const targetWs = path.join(os.tmpdir(), 'PlanRepo');
  const convId = '77777777-7777-4777-8777-777777777777';

  try {
    const convDir = path.join(brainDir, convId);
    const logDir = path.join(convDir, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });

    const lines = [
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-12-25T10:00:00Z',
        content: '<USER_REQUEST>/plan Plan the next enhancements</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-25T10:05:00Z',
        tool_calls: [{ name: 'edit_file', args: { Path: path.join(targetWs, 'src', 'reconcile.ts') } }],
      }),
    ];
    writeFileSync(path.join(logDir, 'transcript.jsonl'), `${lines.join('\n')}\n`);

    const plan = [
      '# Implementation Plan',
      '',
      '## Goal',
      'Improve grouping quality.',
      '',
      '## Overview',
      'Some overview text.',
      '',
      '## Context',
      'Background context.',
      '',
      '## Summary',
      'Generic summary.',
      '',
      '## Monorepo Prefix Detection',
      '- Strip shared wrapper directory before module voting',
      '  - Nested detail ignored',
      '- Deprioritize static asset subdirectories behind code',
      '',
      '## Verification',
      'Run tests.',
      '',
      '## Extra Heading Should Cap At 3',
    ].join('\n');
    writeFileSync(path.join(convDir, 'implementation_plan.md'), plan);

    const found = await scanAntigravityTranscripts({ workspacePath: targetWs, brainDir });
    assert.equal(found.length, 1);
    assert.equal(found[0].title, 'Plan the next enhancements');
    assert.deepEqual(found[0].keyDecisions, [
      'Monorepo Prefix Detection',
      'Strip shared wrapper directory before module voting',
      'Deprioritize static asset subdirectories behind code',
    ]);
  } finally {
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('scanAntigravityTranscripts filters out internal subagent transcripts', async () => {
  const brainDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-brain-sub-'));
  const targetWs = path.join(os.tmpdir(), 'SubagentRepo');
  const userId = '88888888-8888-4888-8888-888888888888';
  const subBySourceId = '99999999-9999-4999-8999-999999999999';
  const subByPromptId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  try {
    const entries = [
      [
        userId,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            created_at: '2026-12-25T10:00:00Z',
            content: '<USER_REQUEST>Build the public landing page</USER_REQUEST>',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-25T10:05:00Z',
            tool_calls: [{ name: 'edit_file', args: { Path: path.join(targetWs, 'src', 'landing.ts') } }],
          }),
        ],
      ],
      [
        subBySourceId,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'SUBAGENT',
            created_at: '2026-12-25T10:02:00Z',
            content: '<USER_REQUEST>Handle helper refactor</USER_REQUEST>',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-25T10:03:00Z',
            tool_calls: [{ name: 'edit_file', args: { Path: path.join(targetWs, 'src', 'helper.ts') } }],
          }),
        ],
      ],
      [
        subByPromptId,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            created_at: '2026-12-25T10:04:00Z',
            content: 'You are Subagent B ("Core Titles & Tests Engineer"). Do work.',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-25T10:06:00Z',
            tool_calls: [{ name: 'edit_file', args: { Path: path.join(targetWs, 'src', 'reconcile.ts') } }],
          }),
        ],
      ],
    ];

    for (const [id, lines] of entries) {
      const logDir = path.join(brainDir, id, '.system_generated', 'logs');
      mkdirSync(logDir, { recursive: true });
      writeFileSync(path.join(logDir, 'transcript.jsonl'), `${lines.join('\n')}\n`);
    }

    const found = await scanAntigravityTranscripts({
      workspacePath: targetWs,
      brainDir,
    });

    assert.equal(found.length, 1);
    assert.equal(found[0].id, userId);
    assert.equal(found[0].title, 'Build the public landing page');
  } finally {
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('scanAntigravityTranscripts creates and reuses transcript-index.json when dataDir is passed', async () => {
  const brainDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-brain-cache-'));
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-data-cache-'));
  const targetWs = path.join(os.tmpdir(), 'CacheRepo');
  const convId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  try {
    const logDir = path.join(brainDir, convId, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });

    const lines = [
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-12-25T11:00:00Z',
        content: '<USER_REQUEST>Add transcript cache index</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-25T11:03:00Z',
        tool_calls: [{ name: 'edit_file', args: { Path: path.join(targetWs, 'server', 'transcripts.ts') } }],
      }),
    ];
    writeFileSync(path.join(logDir, 'transcript.jsonl'), `${lines.join('\n')}\n`);

    const first = await scanAntigravityTranscripts({
      workspacePath: targetWs,
      brainDir,
      dataDir,
    });

    const cachePath = path.join(dataDir, 'transcript-index.json');
    assert.equal(existsSync(cachePath), true, 'Expected transcript-index.json to be created in dataDir');
    const cachedRaw = readFileSync(cachePath, 'utf8');
    const cachedJson = JSON.parse(cachedRaw);
    assert.ok(cachedJson && typeof cachedJson === 'object');

    const second = await scanAntigravityTranscripts({
      workspacePath: targetWs,
      brainDir,
      dataDir,
    });

    assert.deepEqual(second, first);
  } finally {
    rmSync(brainDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('scanAntigravityTranscriptsWithStats rolls up nested subagents, extracts Open Loops, excerpts, and testRuns', async () => {
  const brainDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-brain-v6-'));
  const targetWs = path.join(os.tmpdir(), 'RollupRepo');
  const parentId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const childId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const grandChildId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

  try {
    for (const [id, lines, extraFiles] of [
      [
        parentId,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            created_at: '2026-12-26T10:00:00Z',
            content: '<USER_REQUEST>Build Open Loops extractor</USER_REQUEST>',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-26T10:01:00Z',
            tool_calls: [
              { name: 'edit_file', args: { Path: path.join(targetWs, 'server', 'index.ts') } },
              { name: 'invoke_subagent', args: { Role: 'Child Helper', Prompt: 'Edit parser' } },
              { name: 'run_command', args: { CommandLine: 'npm test' } },
            ],
            tool_results: [{ conversationId: childId }],
            content: 'I have implemented the core hook.\n\n## Next steps\n- Add retry backoff for sync\n- [ ] Document diagnostics panel',
          }),
        ],
        {
          'task.md': '# Tasks\n- [x] Done item\n- [ ] Pending task from artifact\n',
        },
      ],
      [
        childId,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'SUBAGENT',
            created_at: '2026-12-26T10:02:00Z',
            content: 'You are Subagent A ("Parser Engineer"). Do parser work.',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-26T10:03:00Z',
            tool_calls: [
              { name: 'edit_file', args: { Path: path.join(targetWs, 'src', 'parser.ts') } },
            ],
            tool_results: [{ conversationId: grandChildId }],
          }),
        ],
        {},
      ],
      [
        grandChildId,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'SUBAGENT',
            created_at: '2026-12-26T10:04:00Z',
            content: 'You are Subagent B ("Test Engineer"). Add tests.',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-26T10:05:00Z',
            tool_calls: [
              { name: 'edit_file', args: { Path: path.join(targetWs, 'tests', 'parser.test.mjs') } },
            ],
          }),
        ],
        {},
      ],
    ]) {
      const convDir = path.join(brainDir, id);
      const logDir = path.join(convDir, '.system_generated', 'logs');
      mkdirSync(logDir, { recursive: true });
      writeFileSync(path.join(logDir, 'transcript.jsonl'), `${lines.join('\n')}\n`);
      for (const [name, content] of Object.entries(extraFiles)) {
        writeFileSync(path.join(convDir, name), content);
      }
    }

    const { conversations, stats } = await scanAntigravityTranscriptsWithStats({
      workspacePath: targetWs,
      brainDir,
    });

    assert.equal(conversations.length, 1);
    assert.equal(stats.subagentsRolledUp, 2);
    const parent = conversations[0];
    assert.deepEqual(
      new Set(parent.filesTouched),
      new Set(['server/index.ts', 'src/parser.ts', 'tests/parser.test.mjs']),
    );
    assert.equal(parent.subagents?.length, 2);
    assert.equal(parent.subagents?.find((s) => s.id === childId)?.depth, 1);
    assert.equal(parent.subagents?.find((s) => s.id === grandChildId)?.depth, 2);
    assert.equal(parent.reportedImplemented, true);
    assert.equal(parent.testRuns?.length, 1);
    assert.equal(parent.testRuns?.[0].command, 'npm test');
    assert.ok(parent.assistantExcerpts?.length > 0);
    assert.ok(parent.extractedOpenLoops?.some((l) => l.title.includes('Pending task from artifact')));
    assert.ok(parent.extractedOpenLoops?.some((l) => l.title.includes('Add retry backoff')));
    assert.ok(parent.extractedOpenLoops?.some((l) => l.title.includes('Document diagnostics panel')));
  } finally {
    rmSync(brainDir, { recursive: true, force: true });
  }
});
