import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

export const REQUIRED_BUILD_FILES = [
  'dist/app/app.html',
  'dist/server/index.mjs',
  'dist/hooks/record.mjs',
  'dist/scripts/sync-conversations.mjs',
];

export function stagePluginDir(rootDir, targetDir, options = {}) {
  const { clean = false } = options;
  const pluginSrc = path.join(rootDir, 'plugin');

  for (const rel of REQUIRED_BUILD_FILES) {
    if (!existsSync(path.join(rootDir, rel))) {
      throw new Error(`Missing ${rel}. Run "npm run build" first.`);
    }
  }

  if (clean && existsSync(targetDir)) {
    rmSync(targetDir, { recursive: true, force: true });
  }

  mkdirSync(path.join(targetDir, 'assets'), { recursive: true });
  mkdirSync(path.join(targetDir, 'skills', 'yakscope', 'scripts'), { recursive: true });
  mkdirSync(path.join(targetDir, 'dist', 'app'), { recursive: true });
  mkdirSync(path.join(targetDir, 'dist', 'server'), { recursive: true });
  mkdirSync(path.join(targetDir, 'dist', 'hooks'), { recursive: true });
  mkdirSync(path.join(targetDir, 'dist', 'scripts'), { recursive: true });

  cpSync(pluginSrc, targetDir, { recursive: true, force: true });
  cpSync(
    path.join(rootDir, 'brand', 'marks', 'yak-tile.svg'),
    path.join(targetDir, 'assets', 'logo.svg'),
    { force: true },
  );
  const licensePath = path.join(rootDir, 'LICENSE');
  if (existsSync(licensePath)) {
    cpSync(licensePath, path.join(targetDir, 'LICENSE'), { force: true });
  }
  cpSync(
    path.join(rootDir, 'dist', 'scripts', 'sync-conversations.mjs'),
    path.join(targetDir, 'skills', 'yakscope', 'scripts', 'sync-conversations.mjs'),
    { force: true },
  );
  for (const rel of REQUIRED_BUILD_FILES) {
    cpSync(path.join(rootDir, rel), path.join(targetDir, rel), { force: true });
  }
}

const INSTALL_MJS = `#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
if (major < 20) {
  console.warn(
    \`[yakscope] Warning: Node.js \${process.versions.node} detected. Node.js 20+ is recommended.\`,
  );
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginSrc = path.join(scriptDir, 'yakscope');

function parseArgs(argv) {
  let targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'yakscope');
  let uninstall = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--uninstall') {
      uninstall = true;
    } else if (arg.startsWith('--dir=')) {
      const value = arg.slice('--dir='.length).trim();
      if (!value) {
        console.error('[yakscope] --dir requires a non-empty path.');
        process.exit(1);
      }
      targetDir = path.resolve(value);
    } else if (arg === '--dir') {
      const value = argv[i + 1]?.trim();
      if (!value) {
        console.error('[yakscope] --dir requires a path argument.');
        process.exit(1);
      }
      targetDir = path.resolve(value);
      i++;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node install.mjs [--dir <path>] [--uninstall]');
      process.exit(0);
    } else {
      console.error(\`[yakscope] Unknown argument: \${arg}\`);
      process.exit(1);
    }
  }

  return { targetDir, uninstall };
}

const { targetDir, uninstall } = parseArgs(process.argv.slice(2));

if (uninstall) {
  if (existsSync(targetDir)) {
    rmSync(targetDir, { recursive: true, force: true });
    console.log(\`[yakscope] Uninstalled plugin from \${targetDir}\`);
  } else {
    console.log(\`[yakscope] No plugin directory found at \${targetDir}\`);
  }
  console.log('[yakscope] User data in plugin_data/yakscope was preserved.');
  process.exit(0);
}

if (!existsSync(path.join(pluginSrc, 'plugin.json'))) {
  console.error(\`[yakscope] Could not find bundled plugin at \${pluginSrc}\`);
  process.exit(1);
}

mkdirSync(path.dirname(targetDir), { recursive: true });
if (existsSync(targetDir)) {
  rmSync(targetDir, { recursive: true, force: true });
}
cpSync(pluginSrc, targetDir, { recursive: true, force: true });

for (const rel of ['plugin.json', 'dist/server/index.mjs']) {
  if (!existsSync(path.join(targetDir, rel))) {
    console.error(\`[yakscope] Install verification failed: missing \${rel} in \${targetDir}\`);
    process.exit(1);
  }
}

console.log(\`[yakscope] Installed YakScope plugin to \${targetDir}\`);
console.log('[yakscope] Next steps:');
console.log('  1. Refresh or restart Antigravity if YakScope does not appear under Customizations / Plugins.');
console.log('  2. Open YakScope from the side pane "+" menu, left sidebar, or ask: "Open YakScope".');
console.log('  3. To uninstall later: node install.mjs --uninstall' + (targetDir !== path.join(os.homedir(), '.gemini', 'config', 'plugins', 'yakscope') ? \` --dir "\${targetDir}"\` : ''));
`;

const INSTALL_SH = `#!/usr/bin/env sh
set -eu

if ! command -v node >/dev/null 2>&1; then
  echo "[yakscope] Error: Node.js 20+ is required but 'node' was not found on PATH." >&2
  exit 1
fi

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
exec node "$SCRIPT_DIR/install.mjs" "$@"
`;

const INSTALL_PS1 = `$ErrorActionPreference = 'Stop'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "[yakscope] Node.js 20+ is required but 'node' was not found on PATH."
  exit 1
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
& node (Join-Path $scriptDir 'install.mjs') @args
exit $LASTEXITCODE
`;

function buildInstallTxt(version) {
  return `YakScope Plugin for Antigravity (v${version})
=========================================

Requirements
------------
- Node.js 20+ available on PATH
- Antigravity desktop app or IDE

Quick Install (Recommended)
---------------------------
Extract this zip archive, open a terminal in the extracted folder, and run:

- macOS / Linux:
    chmod +x install.sh && ./install.sh
    (or simply: node install.mjs)

- Windows (PowerShell):
    .\\install.ps1
    (or simply: node install.mjs)

Custom / Workspace Install
--------------------------
Pass --dir to install into a custom folder (for example, a project's .agents/plugins/yakscope):

    node install.mjs --dir /path/to/plugins/yakscope

Uninstall
---------
    node install.mjs --uninstall
(Preserves your local plugin data in ~/.gemini/antigravity/plugin_data/yakscope.)

Manual Install
--------------
Copy the yakscope/ folder so that plugin.json sits at:

- macOS / Linux:  ~/.gemini/config/plugins/yakscope/plugin.json
- Windows:        %USERPROFILE%\\.gemini\\config\\plugins\\yakscope\\plugin.json

Then refresh or restart Antigravity if YakScope does not appear under
Customizations / Plugins.

Links
-----
- Website: https://yakscope.com
- Source:  https://github.com/freund-X/YakScope
`;
}

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function collectFiles(rootDir, currentDir = rootDir, entries = []) {
  const items = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const item of items) {
    const fullPath = path.join(currentDir, item.name);
    if (item.isDirectory()) {
      collectFiles(rootDir, fullPath, entries);
    } else if (item.isFile()) {
      const relPosix = path.relative(rootDir, fullPath).split(path.sep).join('/');
      entries.push({ fullPath, relPosix });
    }
  }
  return entries;
}

function createZipBuffer(sourceDir) {
  const files = collectFiles(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { fullPath, relPosix } of files) {
    const raw = readFileSync(fullPath);
    const stat = statSync(fullPath);
    const nameBuf = Buffer.from(relPosix, 'utf8');
    const fileCrc = crc32(raw);
    const deflated = raw.length > 0 ? deflateRawSync(raw, { level: 9 }) : raw;
    const useDeflate = raw.length > 0 && deflated.length < raw.length;
    const dataBuf = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const { dosTime, dosDate } = dosDateTime(stat.mtime);

    // Local file header (30 bytes + filename)
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed: 2.0
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(fileCrc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    localParts.push(local, nameBuf, dataBuf);

    // Central directory header (46 bytes + filename)
    const isExecutable = relPosix === 'install.sh' || /\/scripts\/[^/]+$/.test(relPosix);
    const mode = isExecutable ? 0o755 : 0o644;
    const externalAttrs = (((0o100000 | mode) << 16) >>> 0);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // version made by: Unix (3), 2.0
    central.writeUInt16LE(20, 6); // version needed: 2.0
    central.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(fileCrc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal file attributes
    central.writeUInt32LE(externalAttrs, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir start disk
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export function buildReleasePackage(options = {}) {
  const rootDir =
    options.rootDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const outDir = options.outDir ?? path.join(rootDir, 'dist', 'release');
  const pluginManifest = JSON.parse(
    readFileSync(path.join(rootDir, 'plugin', 'plugin.json'), 'utf8'),
  );
  const version = String(pluginManifest.version ?? '0.0.0').trim();
  const archiveName = `yakscope-antigravity-plugin-v${version}.zip`;
  const archivePath = path.join(outDir, archiveName);
  const shaPath = `${archivePath}.sha256`;
  const stagingDir = path.join(outDir, 'staging');

  if (existsSync(stagingDir)) {
    rmSync(stagingDir, { recursive: true, force: true });
  }
  mkdirSync(stagingDir, { recursive: true });

  try {
    stagePluginDir(rootDir, path.join(stagingDir, 'yakscope'), { clean: true });
    writeFileSync(path.join(stagingDir, 'install.mjs'), INSTALL_MJS, 'utf8');
    writeFileSync(path.join(stagingDir, 'install.sh'), INSTALL_SH, { encoding: 'utf8', mode: 0o755 });
    writeFileSync(path.join(stagingDir, 'install.ps1'), INSTALL_PS1, 'utf8');
    writeFileSync(path.join(stagingDir, 'INSTALL.txt'), buildInstallTxt(version), 'utf8');

    const zipBuf = createZipBuffer(stagingDir);
    const sha256 = createHash('sha256').update(zipBuf).digest('hex');

    mkdirSync(outDir, { recursive: true });
    writeFileSync(archivePath, zipBuf);
    writeFileSync(shaPath, `${sha256}  ${archiveName}\n`, 'utf8');

    return {
      version,
      archiveName,
      archivePath,
      shaPath,
      sha256,
      sizeBytes: zipBuf.length,
    };
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function syncWebDownloadArtifacts(rootDir, pkg) {
  const downloadsDir = path.join(rootDir, 'dist', 'downloads');
  mkdirSync(downloadsDir, { recursive: true });
  for (const name of readdirSync(downloadsDir)) {
    if (/^yakscope-antigravity-plugin-.*\.(zip|sha256)$/i.test(name)) {
      rmSync(path.join(downloadsDir, name), { force: true });
    }
  }

  const archivePath = path.join(downloadsDir, pkg.archiveName);
  const shaPath = path.join(downloadsDir, `${pkg.archiveName}.sha256`);

  cpSync(pkg.archivePath, archivePath, { force: true });
  cpSync(pkg.shaPath, shaPath, { force: true });

  return { downloadsDir, archivePath, shaPath };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = buildReleasePackage({ rootDir });
    const web = syncWebDownloadArtifacts(rootDir, result);
    const kb = (result.sizeBytes / 1024).toFixed(1);
    console.log(`[package:plugin] Built ${result.archivePath} (${kb} kB)`);
    console.log(`[package:plugin] Synced web download to ${web.archivePath}`);
    console.log(`[package:plugin] SHA-256: ${result.sha256}`);
  } catch (err) {
    console.error(
      `[package:plugin] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
