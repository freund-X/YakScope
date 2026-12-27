import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanBuildOutputDir,
  getWorkerBundleDir,
  readBuildOutput,
  writeAssets,
  writeRootConfig,
  writeWorkerConfig,
} from '@cloudflare/build-output-utils';
import { loadAndParseConfig } from '@cloudflare/config';
import esbuild from 'esbuild';
import { buildReleasePackage, syncWebDownloadArtifacts } from './package-plugin.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const IGNORED_ASSET_PREFIX_RE = /^(app|server|hooks|scripts|release|plugin)(\/|$)/;

function runStep(label, command, args, envOverrides = {}) {
  console.log(`\n[build] ${label}...`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...envOverrides },
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

runStep('Typecheck web & core (tsconfig.json)', npxBin, ['tsc', '--noEmit']);
runStep('Typecheck server & hooks (tsconfig.node.json)', npxBin, ['tsc', '-p', 'tsconfig.node.json', '--noEmit']);
runStep('Typecheck Cloudflare Worker (tsconfig.worker.json)', npxBin, ['tsc', '-p', 'tsconfig.worker.json', '--noEmit']);
runStep('Build lean MCP App (dist/app/app.html)', npxBin, ['vite', 'build'], {
  BUILD_TARGET: 'app',
});

console.log('\n[build] Bundle MCP server (dist/server/index.mjs)...');
await esbuild.build({
  entryPoints: [path.join(root, 'server/index.ts')],
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: path.join(root, 'dist/server/index.mjs'),
  banner: {
    js: "import { createRequire as __ykCreateRequire } from 'node:module'; const require = __ykCreateRequire(import.meta.url);",
  },
  legalComments: 'none',
});

console.log('[build] Bundle lifecycle hook (dist/hooks/record.mjs)...');
await esbuild.build({
  entryPoints: [path.join(root, 'hooks/record.ts')],
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: path.join(root, 'dist/hooks/record.mjs'),
  legalComments: 'none',
});

console.log('[build] Bundle conversation sync script (dist/scripts/sync-conversations.mjs)...');
await esbuild.build({
  entryPoints: [path.join(root, 'scripts/sync-conversations.ts')],
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: path.join(root, 'dist/scripts/sync-conversations.mjs'),
  legalComments: 'none',
});

console.log('\n[build] Package Antigravity plugin & sync web downloads...');
const pkg = buildReleasePackage({ rootDir: root });
const webDownloads = syncWebDownloadArtifacts(root, pkg);
console.log(`[build] Synced ${webDownloads.archivePath} and SHA-256 checksum.`);

runStep('Build public landing + sample map (dist/index.html)', npxBin, ['vite', 'build'], {
  BUILD_TARGET: 'web',
});

console.log('\n[build] Build Cloudflare Worker & Build Output v1 (.cloudflare/output/v1)...');
const buildContext = { isPreview: false, mode: 'production' };
const { config: cfParsed } = await loadAndParseConfig(path.join(root, 'cloudflare.config.ts'), buildContext);
if (!cfParsed.worker) {
  throw new Error('cloudflare.config.ts must define a worker configuration.');
}

await cleanBuildOutputDir(root);
await writeRootConfig({
  root,
  settings: cfParsed.settings,
  buildContext,
  producer: { name: 'yakscope-build', version: pkg.version },
});

const workerBundleDir = getWorkerBundleDir(root);
mkdirSync(workerBundleDir, { recursive: true });
const workerOutFile = path.join(workerBundleDir, 'index.mjs');
await esbuild.build({
  entryPoints: [path.join(root, 'worker/index.ts')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  outfile: workerOutFile,
  legalComments: 'none',
});

await writeWorkerConfig({
  root,
  config: cfParsed.worker,
  manifest: {
    type: 'complete',
    mainModule: 'index.mjs',
    modules: {
      'index.mjs': { type: 'esm' },
    },
  },
});

await writeAssets({
  root,
  sourceDirectory: path.join(root, 'dist'),
  filter: (rel) => !IGNORED_ASSET_PREFIX_RE.test(rel),
});

await readBuildOutput(root);
console.log('[build] Verified .cloudflare/output/v1/ Build Output Specification.');

console.log('\n[build] Bundle sizes:');
for (const rel of [
  'dist/index.html',
  'dist/app/app.html',
  'dist/server/index.mjs',
  'dist/hooks/record.mjs',
  'dist/scripts/sync-conversations.mjs',
  '.cloudflare/output/v1/workers/default/bundle/index.mjs',
  `dist/downloads/${pkg.archiveName}`,
]) {
  const full = path.join(root, rel);
  if (existsSync(full)) {
    const kb = (statSync(full).size / 1024).toFixed(1);
    console.log(`  ${rel.padEnd(56)} ${kb} kB`);
  }
}
