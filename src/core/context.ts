export type StackLayer = 'frontend' | 'backend' | 'database' | '3d' | 'infra' | 'docs' | 'tests';

export interface LayerStat {
  layer: StackLayer;
  label: string;
  color: string;
  count: number;
  pct: number;
}

export interface AreaStat {
  name: string;
  count: number;
  files: string[];
}

export interface FolderFileEntry {
  fullPath: string;
  displayPath: string;
  basename: string;
  layer: StackLayer;
}

export interface FolderGroup {
  dir: string;
  files: FolderFileEntry[];
}

export interface SpatialContext {
  monorepoPrefix: string | null;
  totalFiles: number;
  layers: LayerStat[];
  areas: AreaStat[];
  folders: FolderGroup[];
  scopeTag: string;
  strategicSummary: string;
}

const LAYER_META: Record<StackLayer, { label: string; color: string }> = {
  frontend: { label: 'Frontend', color: '#63dff5' },
  backend: { label: 'Backend', color: '#bba2ff' },
  database: { label: 'Database', color: '#fb923c' },
  '3d': { label: '3D / Visuals', color: '#f6c56e' },
  infra: { label: 'Infra & Config', color: '#9aa7c0' },
  docs: { label: 'Docs & Plan', color: '#acd7ff' },
  tests: { label: 'Tests', color: '#55dfb4' },
};

const MONOREPO_ROOT_CHILDREN = new Set([
  'apps',
  'packages',
  'src',
  'lib',
  'backend',
  'frontend',
  'server',
  'client',
  'services',
  'libs',
  'web',
  'cmd',
]);

const AREA_WRAPPER_DIRS = new Set([
  'apps',
  'packages',
  'src',
  'lib',
  'libs',
  'pkg',
  'internal',
  'backend',
  'frontend',
  'client',
  'server',
  'services',
  'components',
  'modules',
  'features',
  'pages',
  'routes',
  'views',
  'assets',
  'public',
  'static',
  'cmd',
  'engineering',
]);

const AREA_NOISE_DIRS = new Set([
  'tests',
  'test',
  '__tests__',
  'spec',
  'docs',
  'scripts',
  '.github',
  'dist',
  'build',
]);

const GENERIC_STEMS = new Set([
  'index',
  'main',
  'app',
  'types',
  'styles',
  'style',
  'utils',
  'util',
  'helpers',
  'constants',
  'config',
  'vite-env',
]);

const ACRONYMS: Record<string, string> = {
  mcp: 'MCP',
  api: 'API',
  ui: 'UI',
  cli: 'CLI',
  db: 'DB',
  auth: 'Auth',
  '3d': '3D',
  css: 'CSS',
  svg: 'SVG',
  sdk: 'SDK',
  ws: 'WS',
  os: 'OS',
};

function normalizePath(p: string): string {
  return p.replaceAll('\\', '/').replace(/^\.\//, '').trim();
}

function formatAreaLabel(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_./]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const lower = word.toLowerCase();
      return ACRONYMS[lower] ?? lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function buildRepoTokens(projectName?: string): string[] {
  if (!projectName) return [];
  const clean = projectName.toLowerCase().trim();
  if (!clean) return [];
  const tokens = new Set<string>([clean]);
  const slug = clean.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (slug) tokens.add(slug);
  const compact = clean.replace(/[^a-z0-9]+/g, '');
  if (compact) tokens.add(compact);
  return [...tokens].filter((t) => t.length >= 2);
}

function stripRepoToken(segment: string, repoTokens: string[]): string {
  const lower = segment.toLowerCase();
  for (const token of repoTokens) {
    if (lower === token) return '';
    if (lower.startsWith(`${token}-`) || lower.startsWith(`${token}_`)) {
      return segment.slice(token.length + 1);
    }
  }
  return segment;
}

function isVersionDir(segment: string): boolean {
  return /^v\d+(?:\.\d+)*$/i.test(segment);
}

/**
 * Detects a single nested monorepo wrapper directory (e.g., `acme-handoff/`).
 * Returns the prefix including trailing slash, or null if paths span multiple roots.
 */
export function detectMonorepoRootPrefix(allFiles: string[]): string | null {
  const normalized = allFiles.map(normalizePath).filter((p) => p.includes('/'));
  if (normalized.length < 2) return null;

  const firstCounts = new Map<string, { count: number; original: string; hasMonorepoChild: boolean }>();
  for (const file of normalized) {
    const parts = file.split('/').filter(Boolean);
    if (parts.length < 2) continue;
    const first = parts[0];
    const key = first.toLowerCase();
    const second = parts[1].toLowerCase();
    const entry = firstCounts.get(key) ?? {
      count: 0,
      original: first,
      hasMonorepoChild: false,
    };
    entry.count++;
    if (MONOREPO_ROOT_CHILDREN.has(second)) {
      entry.hasMonorepoChild = true;
    }
    firstCounts.set(key, entry);
  }

  let best: { count: number; original: string; hasMonorepoChild: boolean } | null = null;
  for (const entry of firstCounts.values()) {
    if (!best || entry.count > best.count) best = entry;
  }

  if (!best || !best.hasMonorepoChild) return null;
  if (best.count / normalized.length < 0.85) return null;
  return `${best.original}/`;
}

export function stripMonorepoPrefix(filePath: string, prefix: string | null): string {
  const norm = normalizePath(filePath);
  if (!prefix) return norm;
  const pLower = prefix.toLowerCase();
  if (norm.toLowerCase().startsWith(pLower)) {
    return norm.slice(prefix.length);
  }
  return norm;
}

export function classifyFileLayer(filePath: string): StackLayer {
  const norm = normalizePath(filePath).toLowerCase();
  const parts = norm.split('/').filter(Boolean);
  const base = parts[parts.length - 1] ?? norm;
  const extMatch = base.match(/(\.[^.]+)$/);
  const ext = extMatch ? extMatch[1] : '';

  // 1. Tests
  if (
    parts.some((p) => p === 'tests' || p === 'test' || p === '__tests__' || p === 'spec') ||
    /\.(test|spec)\.[a-z0-9]+$/.test(base)
  ) {
    return 'tests';
  }

  // 2. Docs & Plan
  if (
    ext === '.md' ||
    ext === '.mdx' ||
    ext === '.txt' ||
    ext === '.rst' ||
    parts.some((p) => p === 'docs' || p === 'doc')
  ) {
    return 'docs';
  }

  // 3. 3D / Visuals / Shaders / Media
  if (
    ['.glsl', '.vert', '.frag', '.wgsl', '.obj', '.glb', '.gltf', '.fbx', '.blend', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff2'].includes(ext) ||
    parts.some((p) => p.includes('scene') || p === '3d' || p === 'shaders' || p === 'shader' || p === 'brand') ||
    /\b(scene|canvas|shader|webgl|three)\b/.test(base)
  ) {
    return '3d';
  }

  // 4. Infra & Config
  if (
    base.startsWith('.') ||
    base === 'dockerfile' ||
    base === 'makefile' ||
    base === 'procfile' ||
    ['.yml', '.yaml', '.toml', '.ini', '.env', '.lock', '.sh', '.ps1'].includes(ext) ||
    parts.some((p) => p === '.github' || p === 'infra' || p === 'deploy' || p === 'docker' || p === 'scripts' || p === 'plugin') ||
    /^((package|tsconfig|vite\.config|next\.config|tailwind\.config|eslint|prettier|vitest|jest|playwright)[^/]*)$/.test(base)
  ) {
    return 'infra';
  }

  // 5. Database / Schema / Migrations
  if (
    ['.sql', '.prisma', '.drizzle'].includes(ext) ||
    parts.some((p) => p === 'db' || p === 'database' || p === 'migrations' || p === 'prisma' || p === 'drizzle') ||
    /(schema|migration|seed)\.(ts|js|sql|prisma)$/i.test(base)
  ) {
    return 'database';
  }

  // 6. Backend / API
  if (
    ['.py', '.go', '.rs', '.java', '.cs', '.rb', '.php', '.proto', '.mjs'].includes(ext) ||
    parts.some((p) => p === 'server' || p === 'backend' || p === 'api' || p === 'hooks' || p === 'workers' || p === 'services')
  ) {
    return 'backend';
  }

  // 6. Frontend / UI
  if (
    ['.tsx', '.jsx', '.css', '.scss', '.sass', '.less', '.html', '.vue', '.svelte', '.astro'].includes(ext) ||
    parts.some((p) => p === 'web' || p === 'frontend' || p === 'client' || p === 'components' || p === 'pages' || p === 'views' || p === 'ui' || p === 'styles' || p === 'studio')
  ) {
    return 'frontend';
  }

  // Fallback for plain .ts / .js
  if (parts.some((p) => p === 'core' || p === 'lib' || p === 'internal')) {
    return 'backend';
  }
  return 'frontend';
}

export function extractAreaName(
  filePath: string,
  monorepoPrefix: string | null,
  projectName?: string,
): string {
  const stripped = stripMonorepoPrefix(filePath, monorepoPrefix);
  const parts = stripped.split('/').filter(Boolean);
  if (parts.length === 0) return 'Root';

  const repoTokens = buildRepoTokens(projectName);

  // Root-level file
  if (parts.length === 1) {
    const lower = parts[0].toLowerCase();
    if (lower.endsWith('.md') || lower.endsWith('.txt')) return 'Docs';
    if (lower.startsWith('.') || /\.(json|ya?ml|toml|ts|js)$/.test(lower)) return 'Config';
    return 'Root';
  }

  const dirs = parts.slice(0, -1);
  const meaningful: string[] = [];

  for (const rawDir of dirs) {
    if (isVersionDir(rawDir)) continue;
    const lower = rawDir.toLowerCase();
    if (AREA_NOISE_DIRS.has(lower)) {
      if (meaningful.length === 0) return formatAreaLabel(rawDir);
      continue;
    }
    const withoutRepo = stripRepoToken(rawDir, repoTokens);
    if (!withoutRepo) continue;
    const wLower = withoutRepo.toLowerCase();
    if (AREA_WRAPPER_DIRS.has(wLower)) continue;
    meaningful.push(withoutRepo);
  }

  if (meaningful.length > 0) {
    // Prefer the most specific package/module segment (e.g., apps/engineering/studio/src -> Studio,
    // packages/widget-scenes/src -> Widget Scenes, acme-engine/backend/benchmarks/v03 -> Benchmarks)
    const picked = meaningful[meaningful.length - 1];
    return formatAreaLabel(picked);
  }

  // Only wrapper dirs — check whether `web` / `backend` / `server` / `client` appeared explicitly
  for (const rawDir of dirs) {
    const withoutRepo = stripRepoToken(rawDir, repoTokens);
    if (!withoutRepo) continue;
    const wLower = withoutRepo.toLowerCase();
    if (wLower === 'web' || wLower === 'server' || wLower === 'backend' || wLower === 'frontend' || wLower === 'client') {
      return formatAreaLabel(withoutRepo);
    }
  }

  // Fallback to non-generic file stem
  const stem = parts[parts.length - 1].replace(/\.[^.]+$/, '');
  if (stem && !GENERIC_STEMS.has(stem.toLowerCase())) {
    return formatAreaLabel(stem);
  }
  return formatAreaLabel(dirs[0]);
}

function joinList(items: string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} & ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} & ${items[items.length - 1]}`;
}

export function analyzeSpatialContext(
  files: string[],
  options?: {
    projectName?: string;
    monorepoPrefix?: string | null;
    allWorkspaceFiles?: string[];
  },
): SpatialContext {
  const uniqueFiles = [...new Set(files.map(normalizePath).filter(Boolean))];
  const monorepoPrefix =
    options?.monorepoPrefix !== undefined
      ? options.monorepoPrefix
      : detectMonorepoRootPrefix(options?.allWorkspaceFiles ?? uniqueFiles);

  if (uniqueFiles.length === 0) {
    return {
      monorepoPrefix,
      totalFiles: 0,
      layers: [],
      areas: [],
      folders: [],
      scopeTag: 'No code edits',
      strategicSummary: 'Discussion thread with no direct file edits recorded.',
    };
  }

  const layerCounts = new Map<StackLayer, number>();
  const areaMap = new Map<string, string[]>();
  const folderMap = new Map<string, FolderFileEntry[]>();

  for (const fullPath of uniqueFiles) {
    const displayPath = stripMonorepoPrefix(fullPath, monorepoPrefix);
    const layer = classifyFileLayer(displayPath);
    layerCounts.set(layer, (layerCounts.get(layer) ?? 0) + 1);

    const area = extractAreaName(fullPath, monorepoPrefix, options?.projectName);
    const aList = areaMap.get(area) ?? [];
    aList.push(fullPath);
    areaMap.set(area, aList);

    const parts = displayPath.split('/').filter(Boolean);
    const basename = parts[parts.length - 1] ?? displayPath;
    const dir = parts.length > 1 ? parts.slice(0, -1).join('/') : 'Root';
    const fList = folderMap.get(dir) ?? [];
    fList.push({ fullPath, displayPath, basename, layer });
    folderMap.set(dir, fList);
  }

  const totalFiles = uniqueFiles.length;
  const layers: LayerStat[] = [...layerCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([layer, count]) => ({
      layer,
      label: LAYER_META[layer].label,
      color: LAYER_META[layer].color,
      count,
      pct: Math.max(1, Math.round((count / totalFiles) * 100)),
    }));

  const areas: AreaStat[] = [...areaMap.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([name, list]) => ({ name, count: list.length, files: list }));

  const folders: FolderGroup[] = [...folderMap.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([dir, entries]) => ({
      dir,
      files: entries.sort((a, b) => a.basename.localeCompare(b.basename)),
    }));

  const nonNoiseAreas = areas.filter(
    (a) => !['Config', 'Docs', 'Root', 'Tests'].includes(a.name),
  );
  const scopeAreaCount = nonNoiseAreas.length > 0 ? nonNoiseAreas.length : areas.length;

  let scopeTag: string;
  if (totalFiles <= 4) {
    scopeTag = `Focused · ${totalFiles} file${totalFiles === 1 ? '' : 's'}`;
  } else if (scopeAreaCount <= 1) {
    scopeTag = `Module · ${totalFiles} files`;
  } else {
    scopeTag = `Cross-cutting · ${totalFiles} files across ${scopeAreaCount} areas`;
  }

  const topLayers = layers.slice(0, 2).map((l) => l.label);
  const topAreas = (nonNoiseAreas.length > 0 ? nonNoiseAreas : areas)
    .slice(0, 3)
    .map((a) => `${a.name} (${a.count})`);
  const layerLead = topLayers.length > 0 ? `${joinList(topLayers)} work` : 'Code work';
  const strategicSummary =
    topAreas.length > 0
      ? `${layerLead} across ${joinList(topAreas)}.`
      : `${layerLead} across ${totalFiles} file${totalFiles === 1 ? '' : 's'}.`;

  return {
    monorepoPrefix,
    totalFiles,
    layers,
    areas,
    folders,
    scopeTag,
    strategicSummary,
  };
}

const BOILERPLATE_BASENAMES = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
  'dockerfile',
  'makefile',
  'procfile',
  'readme.md',
  'changelog.md',
  'contributing.md',
  'code_of_conduct.md',
]);

const BOILERPLATE_ASSET_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.svg',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.ico',
  '.gif',
  '.mp3',
  '.mp4',
  '.txt',
]);

const BOILERPLATE_ASSET_DIRS = new Set([
  'marks',
  'fonts',
  'scenes',
  'images',
  'icons',
  'brand',
]);

/**
 * Returns true for dotfiles, root config/lockfiles, static media/font/brand assets,
 * and plain docs/licenses that commonly create false "collision" noise.
 */
export function isBoilerplateOrAssetFile(filePath: string): boolean {
  const norm = normalizePath(filePath).toLowerCase();
  const parts = norm.split('/').filter(Boolean);
  const base = parts[parts.length - 1] ?? norm;
  const extMatch = base.match(/(\.[^.]+)$/);
  const ext = extMatch ? extMatch[1] : '';

  if (base.startsWith('.') || base.startsWith('license')) return true;
  if (BOILERPLATE_BASENAMES.has(base)) return true;
  if (/^(tsconfig|vite\.config|next\.config|tailwind\.config|postcss\.config|eslint|prettier|vitest\.config|jest\.config)[^/]*$/.test(base)) {
    return true;
  }
  if (BOILERPLATE_ASSET_EXTS.has(ext)) return true;
  if (parts.slice(0, -1).some((p) => BOILERPLATE_ASSET_DIRS.has(p))) return true;
  return false;
}

export function isSubstantiveCodeFile(filePath: string): boolean {
  return !isBoilerplateOrAssetFile(filePath);
}

const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

function startOfLocalDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function formatSingleDate(d: Date, nowMs: number): string {
  const diffDays = Math.round((startOfLocalDay(new Date(nowMs)) - startOfLocalDay(d)) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return MONTH_FMT.format(d);
}

export function formatDateRange(options: {
  createdAt?: string;
  lastTouchedAt?: string;
  minDay: number;
  maxDay: number;
  maxGraphDay: number;
  nowIso?: string;
}): string {
  const nowMs = options.nowIso ? Date.parse(options.nowIso) : Date.now();
  const cMs = options.createdAt ? Date.parse(options.createdAt) : NaN;
  const uMs = options.lastTouchedAt ? Date.parse(options.lastTouchedAt) : NaN;

  if (Number.isFinite(cMs) || Number.isFinite(uMs)) {
    const start = new Date(Number.isFinite(cMs) ? cMs : uMs);
    const end = new Date(Number.isFinite(uMs) ? uMs : cMs);
    const sLabel = formatSingleDate(start, nowMs);
    const eLabel = formatSingleDate(end, nowMs);
    if (sLabel === eLabel) return sLabel;
    return `${sLabel} – ${eLabel}`;
  }

  if (options.minDay === options.maxDay) {
    return `Day ${options.maxDay}`;
  }
  return `Day ${options.minDay} – ${options.maxDay}`;
}
