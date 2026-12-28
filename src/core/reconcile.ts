import {
  DEFAULT_MEMORY_CONFIG,
  type ConversationEntity,
  type FeatureEntity,
  type ImplementationStage,
  type NodeRole,
  type OpenLoopItem,
  type ProjectMindConfig,
  type ProjectMindGraph,
  type StoredStatus,
  type SubagentContribution,
  type TransitEdge,
  type VerificationCheck,
} from '../types.js';
import {
  analyzeSpatialContext,
  detectMonorepoRootPrefix,
  stripMonorepoPrefix,
} from './context.js';
import { computeAutoLayout } from './layout.js';

export interface LiveConversationRecord {
  id: string;
  title?: string;
  hasOfficialTitle?: boolean;
  summary?: string;
  createTime?: string;
  updateTime?: string;
  parentConversationId?: string;
  rootConversationId?: string;
  projectId?: string;
  tags?: string[];
  archived?: boolean;
  pinned?: boolean;
  starred?: boolean;
  conversationGroupId?: string;
  runState?: string;
  keyDecisions?: string[];
  isSubagent?: boolean;
  subagents?: SubagentContribution[];
  extractedOpenLoops?: Array<{
    title: string;
    detail?: string;
    source: 'artifact' | 'transcript';
  }>;
  hasCodeBlocksInReply?: boolean;
  hasPlanArtifact?: boolean;
  reportedImplemented?: boolean;
  testRuns?: Array<{ ts: string; command: string; passed?: boolean }>;
  assistantExcerpts?: string[];
}

export interface GitCommitRecord {
  hash: string;
  dateIso: string;
  refs: string;
  subject: string;
  files: string[];
}

export interface GitBranchRecord {
  name: string;
  merged: boolean;
  commitCount: number;
  lastCommitIso?: string;
}

export interface GitSnapshotInput {
  available: boolean;
  repoRoot?: string;
  currentBranch?: string;
  branches: GitBranchRecord[];
  mergedBranches: string[];
  commits: GitCommitRecord[];
  dirtyFiles: string[];
}

export interface HookTelemetryEvent {
  ts: string;
  event: 'session_start' | 'file_touch' | 'git_activity' | 'test_run' | 'stop';
  conversationId: string;
  workspacePath?: string;
  gitBranch?: string;
  file?: string;
  command?: string;
  passed?: boolean;
  note?: string;
}

export interface ReconcileInput {
  existingConfig: ProjectMindConfig | null;
  existingGraph: ProjectMindGraph | null;
  liveConversations: LiveConversationRecord[];
  gitInfo: GitSnapshotInput;
  hookEvents: HookTelemetryEvent[];
  workspacePath: string;
  activeConversationId?: string;
  knownTopLevelIds?: string[];
  includeArchived?: boolean;
  nowIso?: string;
  projectNameFallback?: string;
}

const MS_PER_DAY = 86_400_000;

function normalizeRepoPath(p: string): string {
  return p.replaceAll('\\', '/').replace(/^\.\//, '').trim();
}

const IGNORED_GRAPH_FILES = new Set([
  '.yakscope/graph.json',
  '.yakscope/config.json',
  '.yakscope/telemetry.jsonl',
]);

function isIgnoredGraphFile(p: string): boolean {
  const norm = normalizeRepoPath(p).toLowerCase();
  return IGNORED_GRAPH_FILES.has(norm);
}

const SLASH_COMMAND_RE = /^\/[a-z0-9_-]+$/i;
const SLASH_COMMAND_PREFIX_RE = /^\/[a-z0-9_-]+\s+/i;
const SYNTHETIC_SESSION_RE = /^Session\s+[0-9a-f]{6,}$/i;
const VERSION_DIR_RE = /^v\d+(?:[._-]?\d+)*$/i;

const SYNTHETIC_SUMMARY_PATTERNS: RegExp[] = [
  /^Captured live via YakScope hooks/i,
  /^Tracked Antigravity session/i,
  /^Edited \d+ files? in this workspace/i,
  /^Read\/analyzed files in this workspace/i,
];

function isRejectedTitleText(text: string): boolean {
  return (
    SLASH_COMMAND_RE.test(text) ||
    SYNTHETIC_SESSION_RE.test(text) ||
    SYNTHETIC_SUMMARY_PATTERNS.some((re) => re.test(text))
  );
}

const LEADING_FILLER_PATTERNS: RegExp[] = [
  /^(?:hey|hi|hello|ok|okay|so|great|thanks)[,!\s]+/i,
  /^(?:use the following(?:\s+and)?|please|can you|could you|help me|i want you to|let's|for the)\s+/i,
  /^(?:we've|we have|we are|we|i've|i have|i'm|i am)\s+(?:running|working on|trying to|want to|need to|moved|updated|created|built|set up)\s+/i,
];

const TRAILING_STOPWORDS = new Set([
  'to',
  'from',
  'for',
  'of',
  'in',
  'on',
  'at',
  'by',
  'with',
  'about',
  'and',
  'or',
  'the',
  'a',
  'an',
  'this',
  'that',
  'is',
  'are',
  'be',
  'we',
  'i',
]);

function sanitizePromptCandidate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const reqMatch = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const extracted = reqMatch ? reqMatch[1] : raw;
  let cleaned = extracted
    .replace(/@\[[^\]]*\]/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  if (isRejectedTitleText(cleaned)) return undefined;
  // Strip leading slash command with arguments (e.g. "/plan Plan the next enhancements")
  const stripped = cleaned.replace(SLASH_COMMAND_PREFIX_RE, '').trim();
  if (stripped !== cleaned) {
    cleaned = stripped;
    if (!cleaned || isRejectedTitleText(cleaned)) return undefined;
  }
  return cleaned;
}

function cleanTitleText(raw: string | undefined, maxLen = 72): string | undefined {
  const cleaned = sanitizePromptCandidate(raw);
  if (!cleaned) return undefined;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

function startsWithConversationalFiller(text: string): boolean {
  return LEADING_FILLER_PATTERNS.some((re) => re.test(text));
}

function capitalizeFirst(text: string): string {
  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function truncateWordBoundary(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const limit = Math.max(1, maxLen - 1);
  let slice = text.slice(0, limit);
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace >= Math.floor(limit * 0.45)) {
    slice = slice.slice(0, lastSpace);
  }
  const words = slice.replace(/[,;:.\-–—\s]+$/, '').split(/\s+/).filter(Boolean);
  while (words.length > 2 && TRAILING_STOPWORDS.has(words[words.length - 1].toLowerCase())) {
    words.pop();
  }
  const trimmed = words.join(' ').replace(/[,;:.\-–—\s]+$/, '');
  return `${trimmed || text.slice(0, limit).trimEnd()}…`;
}

function distillSingleText(raw: string | undefined): string | undefined {
  const sanitized = sanitizePromptCandidate(raw);
  if (!sanitized) return undefined;

  if (sanitized.length <= 44 && !startsWithConversationalFiller(sanitized)) {
    return capitalizeFirst(sanitized.replace(/[.]+$/, '').trim());
  }

  let text = sanitized;

  // Iteratively strip leading conversational openers
  for (let i = 0; i < 6; i++) {
    let changed = false;
    for (const re of LEADING_FILLER_PATTERNS) {
      const next = text.replace(re, '').trim();
      if (next !== text) {
        text = next;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Drop a lone leading article left behind after stripping an opener
  const withoutLeadingArticle = text.replace(/^(?:the|a|an)\s+/i, '').trim();
  if (withoutLeadingArticle.split(/\s+/).filter(Boolean).length >= 2) {
    text = withoutLeadingArticle;
  }

  // Split at first sentence boundary (avoiding dots inside domain names like acme.example)
  const sentenceParts = text.split(/(?:\.\s+|[!?]+(?:\s+|$)|\n+)/);
  if (sentenceParts.length > 1) {
    const firstClause = sentenceParts[0].trim();
    if (firstClause.split(/\s+/).filter(Boolean).length >= 3) {
      text = firstClause;
    }
  }

  // Tighten common conversational phrasing and trim trailing filler
  text = text
    .replace(/,\s*(?:i\s+want\s+you\s+to|could\s+you|can\s+you|please)\b.*$/i, '')
    .replace(/\s+that\s+we\s+can\s+(?:post|publish|share|put)\s+(?:on|to)\s+/gi, ' for ')
    .replace(/\s+that\s+we\s+can\b/gi, '')
    .replace(/\s+and\s+the\s+/gi, ' and ')
    .replace(/\s+(?:in\s+general|right\s+now|on\s+this|please)(?=\s*[,;:.\-–—]|$)/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/^[,;:.\-–—\s]+|[,;:.\-–—\s]+$/g, '')
    .trim();

  if (!text || isRejectedTitleText(text)) {
    return undefined;
  }

  return capitalizeFirst(truncateWordBoundary(text, 42));
}

function cleanOfficialTitle(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const reqMatch = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const extracted = reqMatch ? reqMatch[1] : raw;
  const cleaned = extracted
    .replace(/<\/?USER_REQUEST>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || isRejectedTitleText(cleaned)) return undefined;
  const capitalized = capitalizeFirst(cleaned);
  return capitalized.length > 52
    ? truncateWordBoundary(capitalized, 52)
    : capitalized;
}

export function distillTitle(options: {
  rawTitle?: string;
  summary?: string;
  filesTouched: string[];
  gitBranch?: string;
  isCurrent?: boolean;
  hasOfficialTitle?: boolean;
}): string {
  if (options.hasOfficialTitle) {
    const official = cleanOfficialTitle(options.rawTitle);
    if (official) return official;
  }

  const fromTitle = distillSingleText(options.rawTitle);
  if (fromTitle) return fromTitle;

  const fromSummary = distillSingleText(options.summary);
  if (fromSummary) return fromSummary;

  if (options.filesTouched.length > 0) {
    const norm = normalizeRepoPath(options.filesTouched[0]);
    const base = norm.split('/').pop() || norm;
    return options.filesTouched.length > 1
      ? `Edit ${base} +${options.filesTouched.length - 1}`
      : `Edit ${base}`;
  }

  const branch = options.gitBranch?.trim();
  if (branch && branch !== 'main' && branch !== 'master' && branch !== 'HEAD') {
    return `Branch · ${formatTitleCase(branch)}`;
  }

  if (options.isCurrent) {
    return 'Current thread';
  }

  return 'Discussion';
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'workspace'
  );
}

function parseIsoMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function startOfUtcDay(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function toDayIndex(ms: number, originDayMs: number): number {
  const diff = Math.floor((startOfUtcDay(ms) - originDayMs) / MS_PER_DAY);
  return Math.max(1, diff + 1);
}

function inferRole(title: string, branch: string, files: string[]): NodeRole {
  const hay = `${title} ${branch}`.toLowerCase();
  if (/\b(fix|bug|hotfix|crash|patch|regress|typo|broken)\b/.test(hay)) return 'bugfix';
  if (/\b(spike|experiment|proto|poc|explore|draft|try)\b/.test(hay)) return 'spike';
  if (/\b(arch|adr|decision|schema|design|rfc|plan|migrate)\b/.test(hay)) return 'decision';
  if (
    /\b(core|foundation|roadmap|launch|mvp|v1|init|setup|bootstrap)\b/.test(hay) ||
    files.some((f) => f === 'README.md' || f === 'package.json')
  ) {
    return 'pillar';
  }
  return 'feature';
}

const WRAPPER_DIRS = new Set([
  'src',
  'lib',
  'app',
  'apps',
  'packages',
  'pkg',
  'internal',
  'client',
  'web',
  'frontend',
  'backend',
  'public',
  'static',
  'assets',
  'components',
  'modules',
  'features',
  'pages',
  'routes',
  'views',
  'engineering',
]);

const PACKAGE_ROLE_DIRS = new Set([
  'web',
  'server',
  'backend',
  'frontend',
  'client',
]);

const ASSET_DIRS = new Set([
  'marks',
  'fonts',
  'scenes',
  'images',
  'icons',
  'media',
  'sounds',
]);

const NOISE_TOP_DIRS = new Set([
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

const GENERIC_FILE_STEMS = new Set([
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
};

function formatTitleCase(raw: string): string {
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

function branchPrefixFeatureName(branch: string): string | null {
  const clean = branch.trim();
  if (!clean || clean === 'HEAD' || clean === 'main' || clean === 'master') return null;
  const stripped = clean
    .replace(/^(?:feat|feature|fix|bugfix|spike|chore|refactor|design|docs|work)\//i, '')
    .split('/')[0]
    .trim();
  if (!stripped) return null;
  return formatTitleCase(stripped);
}

function getRepoTokens(projectName: string): string[] {
  const trimmed = projectName.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  const slug = lower.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const under = slug.replaceAll('-', '_');
  const compact = slug.replaceAll('-', '');
  return [...new Set([lower, slug, under, compact].filter((t) => t.length >= 2))];
}

export function stripRepoPrefix(segment: string, projectName: string): string {
  const seg = segment.trim();
  if (!seg) return '';
  const lower = seg.toLowerCase();
  const tokens = getRepoTokens(projectName);
  for (const token of tokens) {
    if (lower === token) return '';
    if (lower.startsWith(`${token}-`) || lower.startsWith(`${token}_`)) {
      return seg.slice(token.length + 1);
    }
  }
  return seg;
}

interface WeightedBucket {
  bucket: string;
  isDir: boolean;
}

function mergeSubagents(
  existing: SubagentContribution[] | undefined,
  incoming: SubagentContribution[] | undefined,
): SubagentContribution[] {
  const byId = new Map<string, SubagentContribution>();
  for (const list of [existing, incoming]) {
    if (!list) continue;
    for (const item of list) {
      if (!item?.id) continue;
      const prev = byId.get(item.id);
      if (!prev) {
        byId.set(item.id, {
          ...item,
          filesTouched: [...new Set(item.filesTouched.map(normalizeRepoPath).filter((f) => f && !isIgnoredGraphFile(f)))],
        });
      } else {
        byId.set(item.id, {
          ...prev,
          ...item,
          title: item.title || prev.title,
          role: item.role || prev.role,
          parentId: item.parentId || prev.parentId,
          summary: item.summary || prev.summary,
          depth: Math.min(prev.depth, item.depth),
          filesTouched: [
            ...new Set([
              ...prev.filesTouched,
              ...item.filesTouched.map(normalizeRepoPath).filter((f) => f && !isIgnoredGraphFile(f)),
            ]),
          ],
          createdAt: prev.createdAt || item.createdAt,
          lastTouchedAt: item.lastTouchedAt || prev.lastTouchedAt,
        });
      }
    }
  }
  return [...byId.values()].sort((a, b) => a.depth - b.depth || a.title.localeCompare(b.title));
}

function stableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function mergeVerificationChecks(options: {
  existing?: VerificationCheck[];
  hookRuns: HookTelemetryEvent[];
  transcriptRuns?: Array<{ ts: string; command: string; passed?: boolean }>;
  latestEditMs: number | null;
}): { checks: VerificationCheck[]; anyBecameStale: boolean } {
  const checks: VerificationCheck[] = (options.existing ?? []).map((c) => ({ ...c }));
  const seenKey = new Set<string>(
    checks.map((c) => `${c.kind}:${c.command ?? ''}:${c.recordedAt.slice(0, 16)}`),
  );

  const pushAutoCheck = (
    ts: string,
    command: string,
    passed: boolean | undefined,
    source: 'hook' | 'transcript',
  ): void => {
    const cleanCmd = command.trim().slice(0, 140);
    const minuteBucket = ts.slice(0, 16);
    const key = `tests:${cleanCmd}:${minuteBucket}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    checks.push({
      id: `chk-${stableHash(`${source}:${key}`)}`,
      kind: 'tests',
      status: passed === false ? 'failed' : 'passed',
      recordedAt: ts,
      command: cleanCmd,
      source,
    });
  };

  for (const h of options.hookRuns) {
    if (h.command) pushAutoCheck(h.ts, h.command, h.passed, 'hook');
  }
  for (const tr of options.transcriptRuns ?? []) {
    if (tr.command) pushAutoCheck(tr.ts, tr.command, tr.passed, 'transcript');
  }

  let anyBecameStale = false;
  if (options.latestEditMs !== null) {
    for (const chk of checks) {
      if (chk.status !== 'passed') continue;
      const chkMs = parseIsoMs(chk.recordedAt);
      if (chkMs !== null && options.latestEditMs > chkMs + 2000) {
        chk.status = 'stale';
        chk.invalidatedAt = new Date(options.latestEditMs).toISOString();
        chk.invalidatedReason = 'New file edits or commits recorded after check';
        anyBecameStale = true;
      }
    }
  }

  checks.sort((a, b) => (parseIsoMs(b.recordedAt) ?? 0) - (parseIsoMs(a.recordedAt) ?? 0));
  return { checks: checks.slice(0, 30), anyBecameStale };
}

function computeImplementationStage(options: {
  prevStage?: ImplementationStage;
  checks: VerificationCheck[];
  anyBecameStale: boolean;
  filesTouchedCount: number;
  reportedImplemented?: boolean;
  hasCodeBlocksInReply?: boolean;
  hasPlanArtifact?: boolean;
  keyDecisionsCount: number;
}): ImplementationStage {
  const hasPassed = options.checks.some((c) => c.status === 'passed');
  const hasFailed = options.checks.some((c) => c.status === 'failed');
  if (hasPassed && !hasFailed) return 'verified';
  if (
    options.prevStage === 'verified' &&
    !hasFailed &&
    !options.anyBecameStale &&
    !options.checks.some((c) => c.status === 'stale')
  ) {
    return 'verified';
  }
  if (options.filesTouchedCount > 0) return 'edited';
  if (options.reportedImplemented || options.prevStage === 'reported') return 'reported';
  if (options.hasCodeBlocksInReply || options.prevStage === 'code-suggested') return 'code-suggested';
  if (options.hasPlanArtifact || options.keyDecisionsCount > 0 || options.prevStage === 'proposed') {
    return 'proposed';
  }
  return options.prevStage ?? 'discussed';
}

function mergeKeyDecisions(
  existing: string[] | undefined,
  incoming: string[] | undefined,
  maxItems = 6,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of [existing, incoming]) {
    if (!list) continue;
    for (const raw of list) {
      const item = raw.trim();
      if (!item) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= maxItems) return out;
    }
  }
  return out;
}

function extractWeightedModuleBuckets(
  files: string[],
  projectName = '',
  monorepoPrefix: string | null = null,
): WeightedBucket[] {
  const primary: WeightedBucket[] = [];
  for (const f of files) {
    const norm = stripMonorepoPrefix(f, monorepoPrefix);
    const parts = norm.split('/').filter(Boolean);
    if (parts.length <= 1) continue; // Ignore root-level dotfiles / package.json for bucket voting

    const dirParts = parts.slice(0, -1);
    const isAsset = dirParts.some((d) =>
      ASSET_DIRS.has(stripRepoPrefix(d, projectName).toLowerCase()),
    );
    if (isAsset) continue;

    const firstDirLower = stripRepoPrefix(dirParts[0], projectName).toLowerCase();
    const isPackageRoot = firstDirLower === 'apps' || firstDirLower === 'packages';
    if (isPackageRoot) {
      let pkgBucket: string | null = null;
      for (const dir of dirParts.slice(1)) {
        const stripped = stripRepoPrefix(dir, projectName).toLowerCase();
        if (!stripped || VERSION_DIR_RE.test(stripped)) continue;
        if (stripped === 'apps' || stripped === 'packages' || stripped === 'engineering') continue;
        if (PACKAGE_ROLE_DIRS.has(stripped)) {
          pkgBucket = stripped;
          break;
        }
        if (WRAPPER_DIRS.has(stripped) || NOISE_TOP_DIRS.has(stripped)) continue;
        pkgBucket = stripped;
        break;
      }
      if (pkgBucket) {
        primary.push({ bucket: pkgBucket, isDir: true });
        continue;
      }
    }

    const meaningfulDirs: string[] = [];
    let isNoise = false;

    for (const dir of dirParts) {
      const stripped = stripRepoPrefix(dir, projectName).toLowerCase();
      if (!stripped) continue;
      if (WRAPPER_DIRS.has(stripped)) continue;
      if (VERSION_DIR_RE.test(stripped)) continue;
      if (meaningfulDirs.length === 0 && NOISE_TOP_DIRS.has(stripped)) {
        isNoise = true;
        break;
      }
      meaningfulDirs.push(stripped);
    }

    if (isNoise) continue;

    if (meaningfulDirs.length > 0) {
      // Prefer the deepest non-version meaningful dir within the first 2 segments after wrappers
      const candidates = meaningfulDirs.slice(0, 2);
      primary.push({ bucket: candidates[candidates.length - 1], isDir: true });
    } else {
      const explicitRoleDir = dirParts
        .map((d) => stripRepoPrefix(d, projectName).toLowerCase())
        .find((d) => PACKAGE_ROLE_DIRS.has(d));
      if (explicitRoleDir) {
        primary.push({ bucket: explicitRoleDir, isDir: true });
      } else {
        const stem = parts[parts.length - 1].replace(/\.[^.]+$/, '').toLowerCase();
        if (stem && !GENERIC_FILE_STEMS.has(stem)) {
          primary.push({ bucket: stem, isDir: false });
        }
      }
    }
  }

  if (primary.length > 0) return primary;

  // Fallback if conversation only touched noise dirs or static assets (tests/docs/scripts/dist/build/marks/fonts/...)
  const secondary: WeightedBucket[] = [];
  for (const f of files) {
    const parts = stripMonorepoPrefix(f, monorepoPrefix).split('/').filter(Boolean);
    if (parts.length < 2) continue;
    const dirs = parts.slice(0, -1);
    let picked: string | null = null;
    for (const dir of dirs) {
      const stripped = stripRepoPrefix(dir, projectName).toLowerCase();
      if (
        !stripped ||
        WRAPPER_DIRS.has(stripped) ||
        VERSION_DIR_RE.test(stripped) ||
        ASSET_DIRS.has(stripped)
      ) {
        continue;
      }
      picked = stripped;
      break;
    }
    if (!picked) {
      for (const dir of dirs) {
        const stripped = stripRepoPrefix(dir, projectName).toLowerCase();
        if (!stripped || WRAPPER_DIRS.has(stripped) || VERSION_DIR_RE.test(stripped)) continue;
        picked = stripped;
        break;
      }
    }
    if (picked) secondary.push({ bucket: picked, isDir: true });
  }
  return secondary;
}

export function extractModuleBuckets(
  files: string[],
  projectName = '',
  monorepoPrefix?: string | null,
): string[] {
  const effectivePrefix =
    monorepoPrefix !== undefined ? monorepoPrefix : detectMonorepoRootPrefix(files);
  return extractWeightedModuleBuckets(files, projectName, effectivePrefix).map((b) => b.bucket);
}

function classifyZeroFileTopic(
  c: ConversationEntity,
): { id: string; title: string; role: NodeRole; summary: string } {
  const text = `${c.title} ${c.summary}`.toLowerCase();
  if (/\b(machine|install|env|environment|setup|move|moved|migrate|migration|config)\b/.test(text)) {
    return {
      id: 'topic-setup',
      title: 'Setup & Environment',
      role: 'pillar',
      summary: 'Machine setup, migrations, and workspace configuration.',
    };
  }
  if (/\b(article|blog|post|readme|docs|documentation|roadmap|plan|write)\b/.test(text)) {
    return {
      id: 'topic-writing',
      title: 'Writing & Docs',
      role: 'pillar',
      summary: 'Articles, documentation, roadmaps, and planning threads.',
    };
  }
  if (c.role === 'spike') {
    return {
      id: 'topic-experiments',
      title: 'Experiments',
      role: 'spike',
      summary: 'Exploratory threads without direct file edits.',
    };
  }
  return {
    id: 'topic-discussions',
    title: 'Discussions',
    role: 'feature',
    summary: 'Conversations without direct file edits.',
  };
}

function pickWinningBucket(buckets: WeightedBucket[], projectName: string): string | null {
  const repoTokens = new Set(getRepoTokens(projectName));
  const valid = buckets
    .map((entry) => ({
      bucket: stripRepoPrefix(entry.bucket, projectName).toLowerCase(),
      isDir: entry.isDir,
    }))
    .filter(
      (entry) =>
        entry.bucket &&
        (!WRAPPER_DIRS.has(entry.bucket) || PACKAGE_ROLE_DIRS.has(entry.bucket)) &&
        !VERSION_DIR_RE.test(entry.bucket) &&
        !repoTokens.has(entry.bucket),
    );
  if (valid.length === 0) return null;

  // Prefer real subdirectory buckets over bare file stems inside wrapper dirs
  const hasDir = valid.some((entry) => entry.isDir);
  const pool = hasDir ? valid.filter((entry) => entry.isDir) : valid;

  const counts = new Map<string, number>();
  for (const entry of pool) {
    counts.set(entry.bucket, (counts.get(entry.bucket) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });
  return sorted[0]?.[0] ?? null;
}

function projectNameFromPath(workspacePath: string): string {
  const parts = workspacePath.replaceAll('\\', '/').replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || 'Workspace';
}

function inferSharedCodeEdges(
  conversations: ConversationEntity[],
  existingEdges: TransitEdge[],
): TransitEdge[] {
  const out: TransitEdge[] = existingEdges
    .filter((e) => e.type !== 'shared-code')
    .map((e) => ({ ...e }));

  const validIds = new Set(conversations.map((c) => c.id));
  const filtered = out.filter((e) => validIds.has(e.from) && validIds.has(e.to));

  for (let i = 0; i < conversations.length; i++) {
    for (let j = i + 1; j < conversations.length; j++) {
      const a = conversations[i];
      const b = conversations[j];
      if (a.filesTouched.length === 0 || b.filesTouched.length === 0) continue;
      const files = a.filesTouched.filter((f) => b.filesTouched.includes(f));
      if (files.length === 0) continue;

      const existing = filtered.find(
        (e) =>
          (e.from === a.id && e.to === b.id) ||
          (e.to === a.id && e.from === b.id),
      );
      if (existing) {
        existing.files = [...new Set([...(existing.files ?? []), ...files])];
      } else {
        filtered.push({
          from: a.id,
          to: b.id,
          type: 'shared-code',
          weight: Math.min(0.95, 0.38 + 0.18 * files.length),
          files,
        });
      }
    }
  }
  return filtered;
}

export function reconcileGraph(input: ReconcileInput): {
  config: ProjectMindConfig;
  graph: ProjectMindGraph;
} {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const nowMs = parseIsoMs(nowIso) ?? Date.now();
  const projectName =
    input.existingConfig?.projectName ||
    input.projectNameFallback ||
    projectNameFromPath(input.workspacePath);

  const existingConvs = new Map<string, ConversationEntity>();
  for (const c of input.existingGraph?.conversations ?? []) {
    existingConvs.set(c.id, structuredClone(c));
  }
  const existingFeats = new Map<string, FeatureEntity>();
  for (const f of input.existingGraph?.features ?? []) {
    existingFeats.set(f.id, structuredClone(f));
  }

  // Group hook telemetry events by conversationId
  const hooksByConv = new Map<string, HookTelemetryEvent[]>();
  for (const ev of input.hookEvents) {
    if (!ev.conversationId) continue;
    const list = hooksByConv.get(ev.conversationId) ?? [];
    list.push(ev);
    hooksByConv.set(ev.conversationId, list);
  }

  const topLevelSet =
    input.knownTopLevelIds && input.knownTopLevelIds.length > 0
      ? new Set(input.knownTopLevelIds)
      : null;
  const explicitLiveIds = new Set(input.liveConversations.map((c) => c.id));
  const resolveIsSubagent = (
    id: string,
    liveIsSubagent: boolean | undefined,
    prevIsSubagent: boolean | undefined,
  ): boolean | undefined => {
    if (topLevelSet !== null) {
      if (topLevelSet.has(id)) return false;
      if (id === input.activeConversationId || id.startsWith('fork-')) return false;
      if (!explicitLiveIds.has(id)) return true;
      if (prevIsSubagent === true || liveIsSubagent === true) return true;
      if (hooksByConv.has(id)) return true;
      return undefined;
    }
    return liveIsSubagent ?? prevIsSubagent;
  };

  // Synthesize LiveConversationRecords for conversations observed only in hook telemetry
  const liveById = new Map<string, LiveConversationRecord>();
  for (const live of input.liveConversations) {
    liveById.set(live.id, live);
  }
  for (const [convId, hooks] of hooksByConv.entries()) {
    if (liveById.has(convId)) continue;
    const timestamps = hooks
      .map((h) => ({ ts: h.ts, ms: parseIsoMs(h.ts) }))
      .filter((t): t is { ts: string; ms: number } => t.ms !== null)
      .sort((a, b) => a.ms - b.ms);
    const firstNote = hooks
      .map((h) => cleanTitleText(h.note, 180))
      .find((n): n is string => Boolean(n));
    const touchCount = hooks.filter((h) => h.event === 'file_touch' && h.file && !isIgnoredGraphFile(h.file)).length;
    liveById.set(convId, {
      id: convId,
      title: firstNote,
      summary:
        firstNote ||
        (touchCount > 0
          ? `Captured live via YakScope hooks (${touchCount} file edit${touchCount === 1 ? '' : 's'}).`
          : 'Captured live via YakScope hooks.'),
      createTime: timestamps[0]?.ts ?? nowIso,
      updateTime: timestamps[timestamps.length - 1]?.ts ?? nowIso,
    });
  }
  const effectiveLiveConversations = [...liveById.values()];
  const includeArchived =
    input.includeArchived ?? input.existingConfig?.memory?.includeArchived ?? true;

  // Fold subagents with known top-level ancestors into their root ancestor conversation
  const foldedSubagentIds = new Set<string>();
  const foldedFilesByAncestor = new Map<string, string[]>();
  const foldedSubagentsByAncestor = new Map<string, SubagentContribution[]>();

  const resolveRootAncestor = (live: LiveConversationRecord): { rootId: string; depth: number } | null => {
    const startParent = live.parentConversationId || live.rootConversationId;
    if (!startParent || startParent === live.id) return null;
    let curId = startParent;
    let depth = 1;
    const visited = new Set<string>([live.id]);
    while (curId && !visited.has(curId) && depth <= 8) {
      visited.add(curId);
      const parentLive = liveById.get(curId);
      const parentPrev = existingConvs.get(curId);
      if (!parentLive && !parentPrev) return null;
      const parentIsSub = parentLive
        ? resolveIsSubagent(curId, parentLive.isSubagent, parentPrev?.isSubagent) === true
        : parentPrev?.isSubagent === true;
      const nextParent = parentLive?.parentConversationId || parentLive?.rootConversationId;
      if (!parentIsSub || !nextParent || nextParent === curId) {
        return { rootId: curId, depth };
      }
      curId = nextParent;
      depth++;
    }
    return null;
  };

  for (const live of effectiveLiveConversations) {
    const prev = existingConvs.get(live.id);
    const isSub = resolveIsSubagent(live.id, live.isSubagent, prev?.isSubagent) === true;
    if (!isSub) continue;
    const ancestor = resolveRootAncestor(live);
    if (!ancestor) continue;

    foldedSubagentIds.add(live.id);
    const subHookFiles = (hooksByConv.get(live.id) ?? [])
      .filter((h) => h.event === 'file_touch' && h.file)
      .map((h) => normalizeRepoPath(h.file!))
      .filter((f) => !isIgnoredGraphFile(f));
    const subPrevFiles = (prev?.filesTouched ?? [])
      .map(normalizeRepoPath)
      .filter((f) => !isIgnoredGraphFile(f));
    const allSubFiles = [...new Set([...subPrevFiles, ...subHookFiles])];

    const filesBucket = foldedFilesByAncestor.get(ancestor.rootId) ?? [];
    filesBucket.push(...allSubFiles);
    foldedFilesByAncestor.set(ancestor.rootId, filesBucket);

    const subBucket = foldedSubagentsByAncestor.get(ancestor.rootId) ?? [];
    subBucket.push({
      id: live.id,
      title: distillTitle({
        rawTitle: live.title ?? prev?.title,
        summary: live.summary ?? prev?.summary,
        filesTouched: allSubFiles,
        hasOfficialTitle: live.hasOfficialTitle,
      }),
      parentId: live.parentConversationId || live.rootConversationId || ancestor.rootId,
      filesTouched: allSubFiles,
      createdAt: live.createTime ?? prev?.createdAt,
      lastTouchedAt: live.updateTime ?? prev?.lastTouchedAt,
      summary: cleanTitleText(live.summary ?? prev?.summary, 140),
      depth: ancestor.depth,
    });
    foldedSubagentsByAncestor.set(ancestor.rootId, subBucket);
  }

  // Determine origin day across all conversations, existing timestamps, and commits
  const allMs: number[] = [];
  if (input.existingConfig?.projectOriginIso) {
    const originMs = parseIsoMs(input.existingConfig.projectOriginIso);
    if (originMs !== null) allMs.push(originMs);
  }
  for (const c of effectiveLiveConversations) {
    const cm = parseIsoMs(c.createTime);
    const um = parseIsoMs(c.updateTime);
    if (cm !== null) allMs.push(cm);
    if (um !== null) allMs.push(um);
  }
  for (const c of existingConvs.values()) {
    const cm = parseIsoMs(c.createdAt);
    const um = parseIsoMs(c.lastTouchedAt);
    if (cm !== null) allMs.push(cm);
    if (um !== null) allMs.push(um);
  }
  for (const ev of input.hookEvents) {
    const em = parseIsoMs(ev.ts);
    if (em !== null) allMs.push(em);
  }
  if (effectiveLiveConversations.length === 0) {
    for (const commit of input.gitInfo.commits) {
      const dm = parseIsoMs(commit.dateIso);
      if (dm !== null) allMs.push(dm);
    }
  }

  const earliestMs = allMs.length > 0 ? Math.min(...allMs) : nowMs;
  const originDayMs = startOfUtcDay(earliestMs);
  const projectOriginIso = new Date(originDayMs).toISOString();
  const maxDay = Math.max(
    1,
    toDayIndex(nowMs, originDayMs),
    input.existingGraph?.maxDay ?? 1,
  );

  const mergedBranchSet = new Set(input.gitInfo.mergedBranches.map((b) => b.trim()));
  const branchInfoMap = new Map(input.gitInfo.branches.map((b) => [b.name.trim(), b]));

  const mergedConvs: ConversationEntity[] = [];
  const seenIds = new Set<string>();
  const openLoopsByConv = new Map<
    string,
    Array<{ title: string; detail?: string; source: 'artifact' | 'transcript' }>
  >();

  for (const live of effectiveLiveConversations) {
    if (foldedSubagentIds.has(live.id)) continue;
    const prev = existingConvs.get(live.id);
    if (!includeArchived && live.archived === true && !prev?.pinned && live.id !== input.activeConversationId) {
      continue;
    }
    seenIds.add(live.id);
    const hooks = hooksByConv.get(live.id) ?? [];

    const hookFiles = hooks
      .filter((h) => h.event === 'file_touch' && h.file)
      .map((h) => normalizeRepoPath(h.file!))
      .filter((f) => !isIgnoredGraphFile(f));
    const hookBranch = [...hooks].reverse().find((h) => h.gitBranch)?.gitBranch;

    const createMs =
      parseIsoMs(live.createTime) ?? parseIsoMs(prev?.createdAt) ?? nowMs;
    const updateMs =
      parseIsoMs(live.updateTime) ?? parseIsoMs(prev?.lastTouchedAt) ?? createMs;

    // Retroactive git correlation when no hook touches are recorded for this conversation
    let matchedCommits: GitCommitRecord[] = [];
    if (input.gitInfo.available) {
      const winStart = createMs - 5 * 60_000;
      const winEnd = updateMs + 15 * 60_000;
      matchedCommits = input.gitInfo.commits.filter((commit) => {
        const cms = parseIsoMs(commit.dateIso);
        return cms !== null && cms >= winStart && cms <= winEnd;
      });
    }

    const commitFiles =
      hookFiles.length === 0
        ? matchedCommits
            .flatMap((c) => c.files.map(normalizeRepoPath))
            .filter((f) => !isIgnoredGraphFile(f))
        : [];

    const foldedSubFiles = foldedFilesByAncestor.get(live.id) ?? [];
    const subagents = mergeSubagents(
      prev?.subagents,
      [...(live.subagents ?? []), ...(foldedSubagentsByAncestor.get(live.id) ?? [])],
    );
    const subagentFiles = subagents.flatMap((s) => s.filesTouched);

    const filesTouched = [
      ...new Set([
        ...(prev?.filesTouched.map(normalizeRepoPath).filter((f) => !isIgnoredGraphFile(f)) ?? []),
        ...hookFiles,
        ...commitFiles,
        ...foldedSubFiles,
        ...subagentFiles,
      ]),
    ].filter(Boolean);

    const isCurrent =
      input.activeConversationId !== undefined
        ? live.id === input.activeConversationId
        : Boolean(prev?.isCurrent);

    const gitBranch =
      hookBranch ||
      prev?.gitBranch ||
      (isCurrent ? input.gitInfo.currentBranch : undefined) ||
      input.gitInfo.currentBranch ||
      'main';

    const branchInfo = branchInfoMap.get(gitBranch);
    const isMain = gitBranch === 'main' || gitBranch === 'master';
    const isMerged = isCurrent
      ? prev?.merged === true && prev?.status === 'shipped' && !hooks.some((h) => h.event === 'file_touch')
      : prev?.merged === true
        ? true
        : isMain
          ? matchedCommits.length > 0 || (prev?.commitsCount ?? 0) > 0
          : mergedBranchSet.has(gitBranch);

    const createdDay = prev?.createdAt
      ? toDayIndex(parseIsoMs(prev.createdAt) ?? createMs, originDayMs)
      : toDayIndex(createMs, originDayMs);
    const lastTouchedDay = Math.max(
      createdDay,
      Math.min(maxDay, toDayIndex(updateMs, originDayMs)),
    );

    const officialLiveTitle = live.hasOfficialTitle
      ? cleanOfficialTitle(live.title)
      : undefined;
    const prevTitleValid =
      prev?.title &&
      !isRejectedTitleText(prev.title.trim()) &&
      prev.title.length <= 44
        ? prev.title
        : undefined;
    const title =
      prev?.manualTitle && prev.title.trim()
        ? prev.title
        : distillTitle({
            rawTitle:
              officialLiveTitle ??
              sanitizePromptCandidate(live.title) ??
              prevTitleValid ??
              prev?.title,
            summary: live.summary ?? prev?.summary,
            filesTouched,
            gitBranch,
            isCurrent,
            hasOfficialTitle: Boolean(officialLiveTitle),
          });
    const summary =
      cleanTitleText(live.summary, 180) ||
      prev?.summary ||
      cleanTitleText(live.title, 180) ||
      (filesTouched.length
        ? `Touched ${filesTouched.length} file${filesTouched.length === 1 ? '' : 's'} on branch ${gitBranch}.`
        : `Tracked Antigravity session on branch ${gitBranch}.`);

    // Preserve manual kill/revive/promote state strictly
    let killedDay = prev?.killedDay;
    let killedAt = prev?.killedAt;
    let tombstone = prev?.tombstone ?? null;
    let revivedDay = prev?.revivedDay;
    let status: StoredStatus = prev?.status ?? 'active';

    if (live.archived && killedDay === undefined && revivedDay === undefined) {
      killedDay = lastTouchedDay;
      killedAt = live.updateTime ?? nowIso;
      tombstone = tombstone || 'Archived in Antigravity.';
      status = 'killed';
    } else if (killedDay !== undefined && revivedDay === undefined) {
      status = 'killed';
    } else if (isMerged) {
      status = 'shipped';
    } else if (status === 'killed' && revivedDay !== undefined) {
      status = 'active';
    } else if (status !== 'dormant') {
      status = 'active';
    }

    const role: NodeRole = prev?.manualPosition || prev?.role
      ? prev.role
      : inferRole(title, gitBranch, filesTouched);

    const isSubagent = resolveIsSubagent(live.id, live.isSubagent, prev?.isSubagent);
    const mergedKeyDecisions = mergeKeyDecisions(prev?.keyDecisions, live.keyDecisions);
    const layers = analyzeSpatialContext(filesTouched, { projectName }).layers.map((l) => l.layer);

    const hookTestRuns = hooks.filter((h) => h.event === 'test_run');
    const editTimestamps: number[] = [];
    for (const h of hooks) {
      if (h.event === 'file_touch' && h.file && !isIgnoredGraphFile(h.file)) {
        const ms = parseIsoMs(h.ts);
        if (ms !== null) editTimestamps.push(ms);
      }
    }
    for (const commit of matchedCommits) {
      const ms = parseIsoMs(commit.dateIso);
      if (ms !== null) editTimestamps.push(ms);
    }
    if (prev && filesTouched.length > prev.filesTouched.length) {
      editTimestamps.push(updateMs);
    }
    const latestEditMs = editTimestamps.length > 0 ? Math.max(...editTimestamps) : null;

    const { checks, anyBecameStale } = mergeVerificationChecks({
      existing: prev?.checks,
      hookRuns: hookTestRuns,
      transcriptRuns: live.testRuns,
      latestEditMs,
    });
    const implementationStage = computeImplementationStage({
      prevStage: prev?.implementationStage,
      checks,
      anyBecameStale,
      filesTouchedCount: filesTouched.length,
      reportedImplemented: live.reportedImplemented,
      hasCodeBlocksInReply: live.hasCodeBlocksInReply,
      hasPlanArtifact: live.hasPlanArtifact,
      keyDecisionsCount: mergedKeyDecisions.length,
    });

    if (live.extractedOpenLoops && live.extractedOpenLoops.length > 0) {
      openLoopsByConv.set(live.id, live.extractedOpenLoops);
    }

    mergedConvs.push({
      id: live.id,
      title,
      featureId: prev?.manualFeature ? prev.featureId : prev?.featureId ?? null,
      role,
      status,
      sourceTool: prev?.sourceTool ?? 'antigravity',
      createdDay,
      lastTouchedDay,
      createdAt: new Date(createMs).toISOString(),
      lastTouchedAt: new Date(updateMs).toISOString(),
      promotedDay: prev?.promotedDay,
      promotedAt: prev?.promotedAt,
      killedDay,
      killedAt,
      revivedDay,
      gitBranch,
      merged: isMerged,
      wasMerged: prev?.wasMerged,
      commitsCount: Math.max(
        prev?.commitsCount ?? 0,
        matchedCommits.length,
        branchInfo?.commitCount ?? 0,
      ),
      filesTouched,
      summary,
      earlySummary: prev?.earlySummary,
      keyDecisions: mergedKeyDecisions,
      tombstone,
      isCurrent,
      position: prev?.position ?? [0, 0, 76],
      portraitPosition: prev?.portraitPosition,
      runState: live.runState ?? prev?.runState,
      pinned: live.pinned ?? prev?.pinned,
      archived: live.archived ?? prev?.archived,
      conversationGroupId: live.conversationGroupId ?? prev?.conversationGroupId,
      manualPosition: prev?.manualPosition,
      manualFeature: prev?.manualFeature,
      ...(prev?.manualTitle ? { manualTitle: true } : {}),
      ...(isSubagent !== undefined ? { isSubagent } : {}),
      ...(prev?.secondaryFeatureIds?.length
        ? { secondaryFeatureIds: prev.secondaryFeatureIds }
        : {}),
      ...(layers.length > 0 ? { layers } : {}),
      ...(prev?.workCategory ? { workCategory: prev.workCategory } : {}),
      ...(prev?.intent ? { intent: prev.intent } : {}),
      ...(prev?.reportedImpact ? { reportedImpact: prev.reportedImpact } : {}),
      implementationStage,
      ...(checks.length > 0 ? { checks } : {}),
      ...(subagents.length > 0 ? { subagents } : {}),
      ...(prev?.memoryAnalyzedAt ? { memoryAnalyzedAt: prev.memoryAnalyzedAt } : {}),
      ...(prev?.memorySourceHash ? { memorySourceHash: prev.memorySourceHash } : {}),
    });
  }

  // Keep manually created or previously stored conversations not returned by live API
  for (const prev of existingConvs.values()) {
    if (seenIds.has(prev.id) || foldedSubagentIds.has(prev.id)) continue;
    const isCurrent =
      input.activeConversationId !== undefined
        ? prev.id === input.activeConversationId
        : prev.isCurrent;
    const needsRedistill =
      !prev.manualTitle &&
      (!prev.title ||
        isRejectedTitleText(prev.title.trim()) ||
        prev.title.length > 44);
    const title = needsRedistill
      ? distillTitle({
          rawTitle: prev.title,
          summary: prev.summary,
          filesTouched: prev.filesTouched,
          gitBranch: prev.gitBranch,
          isCurrent,
        })
      : prev.title;
    const isSubagent = resolveIsSubagent(prev.id, undefined, prev.isSubagent);
    const layers =
      prev.layers && prev.layers.length > 0
        ? prev.layers
        : analyzeSpatialContext(prev.filesTouched, { projectName }).layers.map((l) => l.layer);
    mergedConvs.push({
      ...prev,
      title,
      isCurrent,
      lastTouchedDay: Math.min(maxDay, Math.max(1, prev.lastTouchedDay)),
      createdDay: Math.min(maxDay, Math.max(1, prev.createdDay)),
      ...(layers.length > 0 ? { layers } : {}),
      ...(isSubagent !== undefined ? { isSubagent } : {}),
    });
  }

  // Detect shared nested monorepo wrapper directory across all conversations
  const allWorkspaceFiles = mergedConvs.flatMap((c) => c.filesTouched);
  const monorepoPrefix = detectMonorepoRootPrefix(allWorkspaceFiles);

  // If no conversations exist at all but git commits exist, keep graph empty
  // (server decides whether to fall back to sample Daytrip view with notice).
  // Assign auto-clustered Feature platforms for any conversation missing featureId.
  const featuresMap = new Map<string, FeatureEntity>(existingFeats);

  const ensureFeature = (
    id: string,
    title: string,
    role: NodeRole,
    summary: string,
  ): FeatureEntity => {
    const existing = featuresMap.get(id);
    if (existing) return existing;
    const created: FeatureEntity = {
      id,
      title,
      role,
      status: 'active',
      summary,
      tombstone: null,
      anchor: [0, 0, 76],
      labelOffset: [0, 0],
      autoGenerated: true,
    };
    featuresMap.set(id, created);
    return created;
  };

  const fileClusterCandidates: ConversationEntity[] = [];

  for (const c of mergedConvs) {
    if (c.manualFeature) continue;
    const currentFeat = c.featureId ? featuresMap.get(c.featureId) : undefined;
    if (currentFeat && !currentFeat.autoGenerated) continue;

    if (c.conversationGroupId) {
      const fid = `grp-${slugify(c.conversationGroupId)}`;
      ensureFeature(
        fid,
        `Group · ${c.conversationGroupId.slice(0, 12)}`,
        'feature',
        'Auto-grouped from Antigravity conversation group.',
      );
      c.featureId = fid;
      continue;
    }

    const fromBranch = branchPrefixFeatureName(c.gitBranch);
    if (fromBranch) {
      const fid = `br-${slugify(fromBranch)}`;
      ensureFeature(
        fid,
        fromBranch,
        c.role === 'bugfix' ? 'bugfix' : c.role === 'spike' ? 'spike' : 'feature',
        `Auto-grouped from git branch (${c.gitBranch}).`,
      );
      c.featureId = fid;
      continue;
    }

    if (c.filesTouched.length === 0) {
      if (c.isCurrent) {
        c.featureId = null;
        continue;
      }
      const topic = classifyZeroFileTopic(c);
      ensureFeature(topic.id, topic.title, topic.role, topic.summary);
      c.featureId = topic.id;
      continue;
    }

    fileClusterCandidates.push(c);
  }

  // Connected-component voting across auto-grouped conversations that share >= 1 file
  if (fileClusterCandidates.length > 0) {
    const parent = fileClusterCandidates.map((_, idx) => idx);
    const find = (i: number): number => {
      let root = i;
      while (parent[root] !== root) root = parent[root];
      let cur = i;
      while (parent[cur] !== root) {
        const next = parent[cur];
        parent[cur] = root;
        cur = next;
      }
      return root;
    };
    const union = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const fileToIndices = new Map<string, number[]>();
    for (let i = 0; i < fileClusterCandidates.length; i++) {
      const conv = fileClusterCandidates[i];
      const seenFiles = new Set<string>();
      for (const f of conv.filesTouched) {
        const norm = normalizeRepoPath(f).toLowerCase();
        if (!norm || seenFiles.has(norm)) continue;
        seenFiles.add(norm);
        const list = fileToIndices.get(norm) ?? [];
        list.push(i);
        fileToIndices.set(norm, list);
      }
    }

    for (const indices of fileToIndices.values()) {
      for (let i = 1; i < indices.length; i++) {
        union(indices[0], indices[i]);
      }
    }

    const components = new Map<number, ConversationEntity[]>();
    for (let i = 0; i < fileClusterCandidates.length; i++) {
      const root = find(i);
      const group = components.get(root) ?? [];
      group.push(fileClusterCandidates[i]);
      components.set(root, group);
    }

    for (const members of components.values()) {
      const combinedBuckets: WeightedBucket[] = [];
      for (const c of members) {
        combinedBuckets.push(
          ...extractWeightedModuleBuckets(c.filesTouched, projectName, monorepoPrefix),
        );
      }
      const winner = pickWinningBucket(combinedBuckets, projectName);
      if (winner) {
        const fid = `mod-${slugify(winner)}`;
        const title = formatTitleCase(winner);
        const memberFiles = [...new Set(members.flatMap((c) => c.filesTouched))];
        const strategicSummary = analyzeSpatialContext(memberFiles, {
          projectName,
          monorepoPrefix,
        }).strategicSummary;
        const feat = ensureFeature(
          fid,
          title,
          winner === 'core' ? 'pillar' : 'feature',
          strategicSummary,
        );
        if (feat.autoGenerated) {
          feat.summary = strategicSummary;
        }
        for (const c of members) {
          c.featureId = fid;
        }
      } else {
        for (const c of members) {
          const topic = classifyZeroFileTopic(c);
          ensureFeature(topic.id, topic.title, topic.role, topic.summary);
          c.featureId = topic.id;
        }
      }
    }
  }

  // Drop empty auto-generated features and refresh strategic summaries across all members
  const referencedFeatureIds = new Set(
    mergedConvs.map((c) => c.featureId).filter((id): id is string => Boolean(id)),
  );
  const finalFeatures = [...featuresMap.values()].filter(
    (f) => !f.autoGenerated || referencedFeatureIds.has(f.id),
  );
  for (const feat of finalFeatures) {
    if (!feat.autoGenerated) continue;
    const memberFiles = [
      ...new Set(
        mergedConvs
          .filter((c) => c.featureId === feat.id)
          .flatMap((c) => c.filesTouched),
      ),
    ];
    if (memberFiles.length > 0) {
      feat.summary = analyzeSpatialContext(memberFiles, {
        projectName,
        monorepoPrefix,
      }).strategicSummary;
    }
  }

  // Build lineage edges from parentConversationId (preserving custom non-shared edges)
  const existingEdges = (input.existingGraph?.edges ?? []).filter(
    (e) => e.type !== 'shared-code',
  );
  const convIdSet = new Set(mergedConvs.map((c) => c.id));
  const edgeKey = (a: string, b: string, type: string) => `${type}:${a}->${b}`;
  const seenEdges = new Set(existingEdges.map((e) => edgeKey(e.from, e.to, e.type)));

  for (const live of effectiveLiveConversations) {
    const parentId = live.parentConversationId;
    if (!parentId || parentId === live.id) continue;
    if (!convIdSet.has(parentId) || !convIdSet.has(live.id)) continue;
    const key = edgeKey(parentId, live.id, 'lineage');
    if (seenEdges.has(key)) continue;
    existingEdges.push({
      from: parentId,
      to: live.id,
      type: 'lineage',
      weight: 0.82,
    });
    seenEdges.add(key);
  }

  const edges = inferSharedCodeEdges(mergedConvs, existingEdges);

  // Merge existing Open Loops with deterministic candidates from transcripts/artifacts
  const mergedOpenLoops: OpenLoopItem[] = (input.existingGraph?.openLoops ?? []).map((l) => ({
    ...l,
    implementedByConversationIds: [...(l.implementedByConversationIds ?? [])],
  }));
  const seenLoops = new Set(
    mergedOpenLoops.map(
      (l) => `${l.sourceConversationId}:${l.title.replace(/[:.\s]+$/, '').toLowerCase()}`,
    ),
  );
  const convById = new Map(mergedConvs.map((c) => [c.id, c]));
  for (const [convId, candidates] of openLoopsByConv.entries()) {
    const conv = convById.get(convId);
    if (!conv) continue;
    for (const cand of candidates) {
      const normKey = `${convId}:${cand.title.replace(/[:.\s]+$/, '').toLowerCase()}`;
      if (seenLoops.has(normKey)) continue;
      seenLoops.add(normKey);
      mergedOpenLoops.push({
        id: `loop-${stableHash(normKey)}`,
        title: cand.title,
        ...(cand.detail ? { detail: cand.detail } : {}),
        status: 'open',
        sourceConversationId: convId,
        featureId: conv.featureId,
        implementedByConversationIds: [],
        createdAt: conv.lastTouchedAt ?? nowIso,
        updatedAt: nowIso,
        source: cand.source,
      });
    }
  }

  const config: ProjectMindConfig = {
    version: '0.6.0',
    tool: 'YakScope',
    projectName,
    projectTagline: input.gitInfo.available
      ? `Live workspace · ${input.gitInfo.currentBranch || 'git'}`
      : 'Live workspace · Local folder',
    storageMode: input.existingConfig?.storageMode ?? 'local',
    defaultViewMode: input.existingConfig?.defaultViewMode ?? 'hybrid',
    defaultLens: input.existingConfig?.defaultLens ?? 'product',
    decay: input.existingConfig?.decay ?? {
      dormantAfterDays: 6,
      ghostAfterDays: 14,
      requireUnmergedBranch: true,
    },
    memory: {
      ...DEFAULT_MEMORY_CONFIG,
      ...(input.existingConfig?.memory ?? {}),
    },
    workspacePath: input.workspacePath,
    projectOriginIso,
  };

  const rawGraph: ProjectMindGraph = {
    schemaVersion: '0.6.0',
    projectName,
    maxDay,
    features: finalFeatures,
    conversations: mergedConvs,
    edges,
    ...(mergedOpenLoops.length > 0 ? { openLoops: mergedOpenLoops } : {}),
    ...(input.existingGraph?.memoryUsage ? { memoryUsage: input.existingGraph.memoryUsage } : {}),
    generatedAt: nowIso,
    source: 'live',
    workspacePath: input.workspacePath,
  };

  return {
    config,
    graph: computeAutoLayout(rawGraph),
  };
}
