import assert from 'node:assert/strict';
import test from 'node:test';
import worker, {
  classifyDownload,
  detectOsBucket,
  extractRefererHost,
  parseEventPayload,
} from '../worker/index.ts';

function createMockEnv(status = 200, throwOnWrite = false) {
  const points = [];
  let assetCalls = 0;
  const env = {
    ASSETS: {
      async fetch() {
        assetCalls += 1;
        return new Response(status === 404 ? 'Not found' : 'payload', { status });
      },
    },
    ANALYTICS: {
      writeDataPoint(dp) {
        if (throwOnWrite) throw new Error('Analytics engine unavailable');
        points.push(dp);
      },
    },
  };
  return { env, points, getAssetCalls: () => assetCalls };
}

test('helper classifiers handle referrers, OS buckets, downloads, and event payloads', () => {
  assert.equal(extractRefererHost('https://www.linkedin.com/feed/update/123'), 'www.linkedin.com');
  assert.equal(extractRefererHost(null), 'direct');
  assert.equal(extractRefererHost('not a valid url'), 'direct');

  assert.equal(detectOsBucket('curl/8.7.1'), 'cli');
  assert.equal(detectOsBucket('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'mobile');
  assert.equal(detectOsBucket('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7)'), 'macos');
  assert.equal(detectOsBucket('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows');
  assert.equal(detectOsBucket('Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
  assert.equal(detectOsBucket(null), 'other');

  assert.deepEqual(classifyDownload('/downloads/yakscope-antigravity-plugin-v0.5.0.zip'), {
    event: 'download_zip',
    filename: 'yakscope-antigravity-plugin-v0.5.0.zip',
    version: '0.5.0',
  });
  assert.deepEqual(classifyDownload('/downloads/yakscope-antigravity-plugin-v0.5.0.zip.sha256'), {
    event: 'download_sha256',
    filename: 'yakscope-antigravity-plugin-v0.5.0.zip.sha256',
    version: '0.5.0',
  });
  assert.deepEqual(classifyDownload('/downloads/yakscope-codex-v0.4.2.zip'), {
    event: 'download_zip',
    filename: 'yakscope-codex-v0.4.2.zip',
    version: '0.4.2',
  });
  assert.deepEqual(classifyDownload('/downloads/yakscope-codex-v0.4.2.zip.sha256'), {
    event: 'download_sha256',
    filename: 'yakscope-codex-v0.4.2.zip.sha256',
    version: '0.4.2',
  });

  assert.deepEqual(parseEventPayload('{"event":"explore_sample","label":" hero "}'), {
    event: 'explore_sample',
    label: 'hero',
  });
  assert.equal(parseEventPayload('{"event":"unknown_event"}'), null);
  assert.equal(parseEventPayload('not-json'), null);
  assert.equal(parseEventPayload('{"event":"click_kofi","label":"' + 'x'.repeat(600) + '"}'), null);
});

test('Worker logs zip and sha256 downloads while passing responses through', async () => {
  const { env, points, getAssetCalls } = createMockEnv(200);

  const zipReq = new Request('https://yakscope.com/downloads/yakscope-antigravity-plugin-v0.5.0.zip', {
    method: 'GET',
    headers: {
      referer: 'https://www.linkedin.com/posts/abc',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7)',
    },
  });
  zipReq.cf = { country: 'de' };

  const zipRes = await worker.fetch(zipReq, env);
  assert.equal(zipRes.status, 200);
  assert.equal(await zipRes.text(), 'payload');
  assert.equal(getAssetCalls(), 1);
  assert.equal(points.length, 1);
  assert.deepEqual(points[0], {
    indexes: ['download_zip'],
    blobs: [
      'download_zip',
      'yakscope-antigravity-plugin-v0.5.0.zip',
      '0.5.0',
      'www.linkedin.com',
      'DE',
      'macos',
    ],
    doubles: [1],
  });

  const shaReq = new Request('https://yakscope.com/downloads/yakscope-antigravity-plugin-v0.5.0.zip.sha256', {
    method: 'GET',
    headers: { 'user-agent': 'curl/8.6.0' },
  });
  const shaRes = await worker.fetch(shaReq, env);
  assert.equal(shaRes.status, 200);
  assert.equal(points.length, 2);
  assert.equal(points[1].blobs[0], 'download_sha256');
  assert.equal(points[1].blobs[2], '0.5.0');
  assert.equal(points[1].blobs[3], 'direct');
  assert.equal(points[1].blobs[4], 'XX');
  assert.equal(points[1].blobs[5], 'cli');
});

test('Worker skips logging for HEAD, 404, and non-tracked paths, and fails open on analytics error', async () => {
  const headEnv = createMockEnv(200);
  const headRes = await worker.fetch(
    new Request('https://yakscope.com/downloads/yakscope-antigravity-plugin-v0.5.0.zip', { method: 'HEAD' }),
    headEnv.env,
  );
  assert.equal(headRes.status, 200);
  assert.equal(headEnv.points.length, 0);

  const notFoundEnv = createMockEnv(404);
  const notFoundRes = await worker.fetch(
    new Request('https://yakscope.com/downloads/missing.zip', { method: 'GET' }),
    notFoundEnv.env,
  );
  assert.equal(notFoundRes.status, 404);
  assert.equal(notFoundEnv.points.length, 0);

  const rootEnv = createMockEnv(200);
  const rootRes = await worker.fetch(new Request('https://yakscope.com/', { method: 'GET' }), rootEnv.env);
  assert.equal(rootRes.status, 200);
  assert.equal(rootEnv.points.length, 0);

  const throwingEnv = createMockEnv(200, true);
  const resilientRes = await worker.fetch(
    new Request('https://yakscope.com/downloads/yakscope-antigravity-plugin-v0.5.0.zip', { method: 'GET' }),
    throwingEnv.env,
  );
  assert.equal(resilientRes.status, 200);
  assert.equal(await resilientRes.text(), 'payload');
});

test('Worker handles POST /api/event validation, allowlist, and method checks', async () => {
  const { env, points } = createMockEnv(200);

  const getRes = await worker.fetch(new Request('https://yakscope.com/api/event', { method: 'GET' }), env);
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get('allow'), 'POST');
  assert.equal(points.length, 0);

  const badEventRes = await worker.fetch(
    new Request('https://yakscope.com/api/event', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'not_allowed' }),
    }),
    env,
  );
  assert.equal(badEventRes.status, 400);
  assert.equal(points.length, 0);

  const tooLargeRes = await worker.fetch(
    new Request('https://yakscope.com/api/event', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'click_kofi', label: 'a'.repeat(600) }),
    }),
    env,
  );
  assert.equal(tooLargeRes.status, 400);
  assert.equal(points.length, 0);

  const okRes = await worker.fetch(
    new Request('https://yakscope.com/api/event', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        referer: 'https://yakscope.com/',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      },
      body: JSON.stringify({ event: 'copy_install_win' }),
    }),
    env,
  );
  assert.equal(okRes.status, 204);
  assert.equal(points.length, 1);
  assert.deepEqual(points[0], {
    indexes: ['copy_install_win'],
    blobs: ['copy_install_win', '', '', 'yakscope.com', 'XX', 'windows'],
    doubles: [1],
  });

  const codexRes = await worker.fetch(
    new Request('https://yakscope.com/api/event', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        referer: 'https://yakscope.com/',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      },
      body: JSON.stringify({ event: 'copy_install_codex', label: 'install' }),
    }),
    env,
  );
  assert.equal(codexRes.status, 204);
  assert.equal(points.length, 2);
  assert.deepEqual(points[1], {
    indexes: ['copy_install_codex'],
    blobs: ['copy_install_codex', 'install', '', 'yakscope.com', 'XX', 'windows'],
    doubles: [1],
  });
});
