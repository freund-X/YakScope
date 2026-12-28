import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const isApp = process.env.BUILD_TARGET === 'app';
const rootDir = process.cwd();
const DOWNLOAD_FILE_RE = /^yakscope-(?:antigravity-plugin|codex)-v[0-9A-Za-z._-]+\.zip(\.sha256)?$/;

function resolvePluginRelease() {
  let version = '0.5.0';
  const manifestPath = path.join(rootDir, 'plugin', 'plugin.json');
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (typeof manifest.version === 'string' && manifest.version.trim()) {
      version = manifest.version.trim();
    }
  }

  const archiveName = `yakscope-antigravity-plugin-v${version}.zip`;
  const shaName = `${archiveName}.sha256`;
  const searchDirs = [
    path.join(rootDir, 'dist', 'downloads'),
    path.join(rootDir, 'dist', 'release'),
  ];

  let sizeBytes: number | null = null;
  let sha256: string | null = null;

  for (const dir of searchDirs) {
    const zipPath = path.join(dir, archiveName);
    if (sizeBytes === null && existsSync(zipPath)) {
      sizeBytes = statSync(zipPath).size;
    }
    const shaPath = path.join(dir, shaName);
    if (sha256 === null && existsSync(shaPath)) {
      const token = readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
      if (token) sha256 = token;
    }
  }

  return {
    version,
    archiveName,
    downloadHref: `./downloads/${archiveName}`,
    shaHref: `./downloads/${shaName}`,
    sizeBytes,
    sha256,
  };
}

function resolveCodexRelease() {
  let version = '0.4.2';
  let archiveName = `yakscope-codex-v${version}.zip`;
  const searchDirs = [
    path.join(rootDir, 'public', 'downloads'),
    path.join(rootDir, 'dist', 'downloads'),
  ];

  for (const dir of searchDirs) {
    if (!existsSync(dir)) continue;
    const match = readdirSync(dir)
      .filter((name) => /^yakscope-codex-v[0-9A-Za-z._-]+\.zip$/i.test(name))
      .sort()
      .pop();
    if (match) {
      archiveName = match;
      const verMatch = match.match(/-v([0-9A-Za-z._-]+)\.zip$/i);
      if (verMatch?.[1]) version = verMatch[1];
      break;
    }
  }

  const shaName = `${archiveName}.sha256`;
  let sizeBytes: number | null = null;
  let sha256: string | null = null;

  for (const dir of searchDirs) {
    const zipPath = path.join(dir, archiveName);
    if (sizeBytes === null && existsSync(zipPath)) {
      sizeBytes = statSync(zipPath).size;
    }
    const shaPath = path.join(dir, shaName);
    if (sha256 === null && existsSync(shaPath)) {
      const token = readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
      if (token) sha256 = token;
    }
  }

  return {
    version,
    archiveName,
    downloadHref: `./downloads/${archiveName}`,
    shaHref: `./downloads/${shaName}`,
    sizeBytes,
    sha256,
  };
}

function servePluginDownloads(): Plugin {
  return {
    name: 'yakscope-serve-plugin-downloads',
    configureServer(server) {
      server.middlewares.use('/downloads/', (req, res, next) => {
        const rawUrl = req.url?.split('?')[0] ?? '';
        const filename = path.basename(decodeURIComponent(rawUrl));
        if (!DOWNLOAD_FILE_RE.test(filename)) {
          next();
          return;
        }

        const candidates = [
          path.join(rootDir, 'public', 'downloads', filename),
          path.join(rootDir, 'dist', 'downloads', filename),
          path.join(rootDir, 'dist', 'release', filename),
        ];
        const found = candidates.find((p) => existsSync(p));
        if (!found) {
          next();
          return;
        }

        const isSha = filename.endsWith('.sha256');
        res.statusCode = 200;
        res.setHeader('Content-Type', isSha ? 'text/plain; charset=utf-8' : 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', String(statSync(found).size));
        createReadStream(found).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [viteSingleFile(), servePluginDownloads()],
  publicDir: isApp ? false : 'public',
  define: {
    __YAKSCOPE_PLUGIN_RELEASE__: JSON.stringify(resolvePluginRelease()),
    __YAKSCOPE_CODEX_RELEASE__: JSON.stringify(resolveCodexRelease()),
  },
  server: {
    port: 5173,
    strictPort: true,
    fs: {
      allow: ['.'],
    },
  },
  build: {
    target: 'es2022',
    outDir: isApp ? 'dist/app' : 'dist',
    emptyOutDir: isApp,
    assetsInlineLimit: 100000000,
    chunkSizeWarningLimit: 1200,
    ...(isApp
      ? {
          rollupOptions: {
            input: 'app.html',
          },
        }
      : {}),
  },
});
