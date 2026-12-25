import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';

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
runStep('Build public landing + sample map (dist/index.html)', npxBin, ['vite', 'build'], {
  BUILD_TARGET: 'web',
});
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

console.log('\n[build] Bundle sizes:');
for (const rel of [
  'dist/index.html',
  'dist/app/app.html',
  'dist/server/index.mjs',
  'dist/hooks/record.mjs',
  'dist/scripts/sync-conversations.mjs',
]) {
  const full = path.join(root, rel);
  if (existsSync(full)) {
    const kb = (statSync(full).size / 1024).toFixed(1);
    console.log(`  ${rel.padEnd(36)} ${kb} kB`);
  }
}
