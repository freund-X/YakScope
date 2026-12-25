import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildReleasePackage } from '../scripts/package-plugin.mjs';

function parseCentralDirectory(zipBuf) {
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'ZIP End of Central Directory record not found');

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    assert.equal(zipBuf.readUInt32LE(cursor), 0x02014b50, 'Invalid Central Directory signature');
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const externalAttrs = zipBuf.readUInt32LE(cursor + 38);
    const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    const unixMode = (externalAttrs >>> 16) & 0o777;
    entries.push({ name, unixMode });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

test('buildReleasePackage creates valid POSIX zip, checksum, and working installer', () => {
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-pkg-out-'));
  const extractDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-pkg-extract-'));
  const installDir = mkdtempSync(path.join(os.tmpdir(), 'yakscope-pkg-install-'));

  try {
    const pkg = buildReleasePackage({ outDir });
    assert.equal(existsSync(pkg.archivePath), true);
    assert.equal(existsSync(pkg.shaPath), true);
    assert.equal(existsSync(path.join(outDir, 'staging')), false, 'Staging dir must be cleaned up');

    const zipBuf = readFileSync(pkg.archivePath);
    const actualSha = createHash('sha256').update(zipBuf).digest('hex');
    assert.equal(pkg.sha256, actualSha);
    assert.equal(
      readFileSync(pkg.shaPath, 'utf8'),
      `${actualSha}  ${pkg.archiveName}\n`,
    );

    const entries = parseCentralDirectory(zipBuf);
    const names = new Set(entries.map((e) => e.name));
    for (const entry of entries) {
      assert.equal(entry.name.includes('\\'), false, `ZIP entry must use forward slashes: ${entry.name}`);
    }

    const shEntry = entries.find((e) => e.name === 'install.sh');
    assert.ok(shEntry, 'install.sh must be present');
    assert.equal(shEntry.unixMode, 0o755, 'install.sh must have Unix executable mode 0o755');

    for (const expected of [
      'yakscope/plugin.json',
      'yakscope/mcp_config.json',
      'yakscope/hooks.json',
      'yakscope/README.md',
      'yakscope/assets/logo.svg',
      'yakscope/skills/yakscope/SKILL.md',
      'yakscope/dist/app/app.html',
      'yakscope/dist/server/index.mjs',
      'yakscope/dist/hooks/record.mjs',
      'yakscope/dist/scripts/sync-conversations.mjs',
      'install.mjs',
      'install.sh',
      'install.ps1',
      'INSTALL.txt',
    ]) {
      assert.equal(names.has(expected), true, `Missing ZIP entry: ${expected}`);
    }

    // Extract with bsdtar on Windows, unzip on Linux/macOS (GNU tar cannot extract .zip)
    if (process.platform === 'win32') {
      execFileSync('tar', ['-xf', pkg.archivePath, '-C', extractDir], { stdio: 'pipe' });
    } else {
      execFileSync('unzip', ['-q', pkg.archivePath, '-d', extractDir], { stdio: 'pipe' });
    }
    const installerPath = path.join(extractDir, 'install.mjs');
    assert.equal(existsSync(installerPath), true);

    // Install into temp plugin directory
    const targetPluginDir = path.join(installDir, 'yakscope');
    execFileSync(process.execPath, [installerPath, '--dir', targetPluginDir], { stdio: 'pipe' });
    const installedManifest = JSON.parse(
      readFileSync(path.join(targetPluginDir, 'plugin.json'), 'utf8'),
    );
    assert.equal(installedManifest.repository, 'https://github.com/freund-X/YakScope');
    assert.equal(existsSync(path.join(targetPluginDir, 'dist', 'server', 'index.mjs')), true);
    assert.equal(existsSync(path.join(targetPluginDir, 'dist', 'app', 'app.html')), true);

    // Uninstall cleanly removes the plugin directory
    execFileSync(process.execPath, [installerPath, '--dir', targetPluginDir, '--uninstall'], {
      stdio: 'pipe',
    });
    assert.equal(existsSync(targetPluginDir), false, 'Uninstall must remove target plugin directory');
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(extractDir, { recursive: true, force: true });
    rmSync(installDir, { recursive: true, force: true });
  }
});
