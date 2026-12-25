import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stagePluginDir } from './package-plugin.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'yakscope');

try {
  stagePluginDir(root, targetDir);
  console.log(`[install:plugin] Installed YakScope plugin to ${targetDir}`);
} catch (err) {
  console.error(
    `[install:plugin] ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}
