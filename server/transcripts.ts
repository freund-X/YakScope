import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { distillTitle, type LiveConversationRecord } from '../src/core/reconcile.js';
import type { SubagentContribution } from '../src/types.js';
import { IGNORED_FILES } from './shared.js';
import { atomicWriteJson, readJsonIfExists } from './storage.js';

export interface TranscriptOpenLoopCandidate {
  title: string;
  detail?: string;
  source: 'artifact' | 'transcript';
}

export interface TranscriptTestRunCandidate {
  ts: string;
  command: string;
  passed?: boolean;
}

export interface TranscriptConversationRecord extends LiveConversationRecord {
  filesTouched: string[];
  readFilesCount: number;
  keyDecisions?: string[];
  subagents?: SubagentContribution[];
  extractedOpenLoops?: TranscriptOpenLoopCandidate[];
  assistantExcerpts?: string[];
  hasCodeBlocksInReply?: boolean;
  hasPlanArtifact?: boolean;
  reportedImplemented?: boolean;
  testRuns?: TranscriptTestRunCandidate[];
}

export interface TranscriptScanStats {
  transcriptsScanned: number;
  transcriptsMatched: number;
  subagentsRolledUp: number;
}

interface TranscriptLine {
  type?: string;
  source?: string;
  created_at?: string;
  content?: string;
  tool_calls?: Array<{
    name?: string;
    args?: Record<string, unknown>;
  }>;
  tool_results?: unknown;
  output?: unknown;
  result?: unknown;
}

interface TranscriptIndexEntry {
  mtimeMs: number;
  size: number;
  isSubagent: boolean;
  subagentRole?: string;
  spawnedSubagentIds: string[];
  createTime: string;
  updateTime: string;
  firstPrompt?: string;
  assistantExcerpts: string[];
  extractedOpenLoops: TranscriptOpenLoopCandidate[];
  hasCodeBlocksInReply: boolean;
  hasPlanArtifact: boolean;
  reportedImplemented: boolean;
  testRuns: TranscriptTestRunCandidate[];
  keyDecisions: string[];
  referencedPaths: string[];
  editedPaths: string[];
  readCount: number;
}

interface TranscriptIndexFile {
  version: 2;
  entries: Record<string, TranscriptIndexEntry>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const MAX_TRANSCRIPT_BYTES = 25 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 4096;
const MAX_LOOP_ARTIFACT_BYTES = 8192;
const MAX_INDEXED_PATHS = 200;
const MAX_ASSISTANT_EXCERPTS = 3;
const MAX_EXCERPT_CHARS = 600;
const MAX_OPEN_LOOPS_PER_CONV = 6;
const ARTIFACT_FILES = ['implementation_plan.md', 'walkthrough.md'];
const LOOP_ARTIFACT_FILES = ['task.md', 'implementation_plan.md', 'walkthrough.md'];
const SUBAGENT_PROMPT_RE = /^You are Subagent\b/i;
const SUBAGENT_ROLE_RE = /^You are Subagent\s+[A-Z0-9_-]*\s*\("([^"]+)"\)/i;
const LOOP_HEADING_RE =
  /^##\s+(next steps|recommendations|follow[- ]?ups?|future enhancements|remaining work|open loops|todo|suggested improvements)/i;
const TEST_CMD_RE =
  /\b(?:npm\s+(?:test|run\s+(?:test|build|check|typecheck|lint))|pnpm\s+(?:test|run\s+(?:test|build))|yarn\s+(?:test|build)|node\s+--test|vitest|jest|pytest|go\s+test|cargo\s+test|tsc\b)/i;
const REPORTED_IMPLEMENTED_RE =
  /\b(?:i(?:'ve| have)\s+(?:implemented|updated|added|fixed|created|refactored|completed)|changes\s+made|implementation\s+complete|all\s+tests?\s+pass(?:ed|ing)?)\b/i;
const ABSOLUTE_PATH_TOKEN_RE =
  /(?:[a-zA-Z]:[\\/][^\s"'`<>|;,()\]\r\n]+|\/(?:Users|home|workspace|workspaces|repos|projects|src|opt|var|tmp)[^\s"'`<>|;,()\]\r\n]*)/g;
const QUOTED_WIN_PATH_RE = /"([a-zA-Z]:[\\/][^"\r\n]+)"/g;

const GENERIC_DECISION_HEADINGS = new Set([
  'goal',
  'goals',
  'overview',
  'verification',
  'verification plan',
  'summary',
  'next steps',
  'changes made',
  'what changed',
  'context',
  'background',
  'problem',
  'proposed changes',
  'user review required',
  'open questions',
]);

const EDIT_TOOLS = new Set([
  'write_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_to_file',
]);

const READ_TOOLS = new Set(['read_file', 'view_file', 'grep_search', 'list_dir']);

function normalizeSlashes(p: string): string {
  return p.replaceAll('\\', '/').replace(/\/+$/, '');
}

const SLASH_COMMAND_RE = /^\/[a-z0-9_-]+$/i;
const SLASH_COMMAND_PREFIX_RE = /^\/[a-z0-9_-]+\s+/i;
const SYNTHETIC_SESSION_RE = /^Session\s+[0-9a-f]{6,}$/i;
const SYNTHETIC_SUMMARY_PATTERNS: RegExp[] = [
  /^Captured live via YakScope hooks/i,
  /^Tracked Antigravity session/i,
  /^Edited \d+ files? in this workspace/i,
  /^Read\/analyzed files in this workspace/i,
];

function isRejectedPrompt(text: string): boolean {
  return (
    SLASH_COMMAND_RE.test(text) ||
    SYNTHETIC_SESSION_RE.test(text) ||
    SYNTHETIC_SUMMARY_PATTERNS.some((re) => re.test(text))
  );
}

function cleanPromptText(raw: string | undefined, maxLen: number): string | undefined {
  if (!raw) return undefined;
  const match = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const body = match ? match[1] : raw;
  let cleaned = body
    .replace(/@\[[^\]]*\]/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  if (isRejectedPrompt(cleaned)) return undefined;
  const stripped = cleaned.replace(SLASH_COMMAND_PREFIX_RE, '').trim();
  if (stripped !== cleaned) {
    cleaned = stripped;
    if (!cleaned || isRejectedPrompt(cleaned)) return undefined;
  }
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

function readFirstBytesUtf8(filePath: string, maxBytes: number): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    if (bytesRead <= 0) return null;
    const text = buf.subarray(0, bytesRead).toString('utf8');
    if (bytesRead === maxBytes) {
      const lastNewline = text.lastIndexOf('\n');
      return lastNewline > 0 ? text.slice(0, lastNewline) : text;
    }
    return text;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }
}

function cleanMarkdownSnippet(raw: string): string {
  const cleaned = raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s*#+\s*$/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= 96) return cleaned;
  const slice = cleaned.slice(0, 95);
  const lastSpace = slice.lastIndexOf(' ');
  return `${(lastSpace > 48 ? slice.slice(0, lastSpace) : slice).trimEnd()}…`;
}

function extractArtifactDecisions(convBrainDir: string, maxItems = 3): string[] {
  const decisions: string[] = [];
  const seen = new Set<string>();

  const pushDecision = (candidate: string): void => {
    const cleaned = cleanMarkdownSnippet(candidate);
    if (cleaned.length < 4) return;
    const normalized = cleaned.replace(/[:.\s]+$/, '').toLowerCase();
    if (!normalized || GENERIC_DECISION_HEADINGS.has(normalized)) return;
    if (seen.has(normalized)) return;
    seen.add(normalized);
    decisions.push(cleaned);
  };

  for (const filename of ARTIFACT_FILES) {
    if (decisions.length >= maxItems) break;
    const content = readFirstBytesUtf8(path.join(convBrainDir, filename), MAX_ARTIFACT_BYTES);
    if (!content) continue;

    let inFence = false;
    for (const rawLine of content.split(/\r?\n/)) {
      if (decisions.length >= maxItems) break;
      const trimmed = rawLine.trim();
      if (trimmed.startsWith('```')) {
        inFence = !inFence;
        continue;
      }
      if (inFence || !trimmed) continue;

      const headingMatch = trimmed.match(/^##\s+(.+)$/);
      if (headingMatch) {
        pushDecision(headingMatch[1]);
        continue;
      }

      // Strictly top-level "- " bullet points (no leading indentation)
      const bulletMatch = rawLine.match(/^-\s+(.+)$/);
      if (bulletMatch) {
        pushDecision(bulletMatch[1]);
      }
    }
  }

  return decisions.slice(0, maxItems);
}

function cleanExcerptText(raw: string, maxLen = MAX_EXCERPT_CHARS): string {
  const cleaned = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

function extractOpenLoopsFromMarkdown(
  content: string,
  source: 'artifact' | 'transcript',
  maxItems: number,
  out: TranscriptOpenLoopCandidate[],
  seen: Set<string>,
): void {
  let inFence = false;
  let inLoopSection = false;

  const pushLoop = (rawTitle: string): void => {
    if (out.length >= maxItems) return;
    const cleaned = cleanMarkdownSnippet(rawTitle);
    if (cleaned.length < 5) return;
    const key = cleaned.replace(/[:.\s]+$/, '').toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ title: cleaned, source });
  };

  for (const rawLine of content.split(/\r?\n/)) {
    if (out.length >= maxItems) break;
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;

    // Unchecked checkbox anywhere outside code fences
    const checkboxMatch = trimmed.match(/^-\s+\[\s\]\s+(.+)$/);
    if (checkboxMatch) {
      pushLoop(checkboxMatch[1]);
      continue;
    }

    if (/^#{1,3}\s+/.test(trimmed)) {
      inLoopSection = LOOP_HEADING_RE.test(trimmed);
      continue;
    }

    if (inLoopSection) {
      const bulletMatch = rawLine.match(/^(?:-\s+|\*\s+|\d+[.)]\s+)(.+)$/);
      if (bulletMatch) {
        const text = bulletMatch[1].trim();
        if (!/^\[[xX]\]/.test(text)) {
          pushLoop(text);
        }
      }
    }
  }
}

function extractArtifactOpenLoops(
  convBrainDir: string,
  maxItems = MAX_OPEN_LOOPS_PER_CONV,
): TranscriptOpenLoopCandidate[] {
  const out: TranscriptOpenLoopCandidate[] = [];
  const seen = new Set<string>();
  for (const filename of LOOP_ARTIFACT_FILES) {
    if (out.length >= maxItems) break;
    const content = readFirstBytesUtf8(path.join(convBrainDir, filename), MAX_LOOP_ARTIFACT_BYTES);
    if (!content) continue;
    extractOpenLoopsFromMarkdown(content, 'artifact', maxItems, out, seen);
  }
  return out.slice(0, maxItems);
}

function extractReplyOpenLoops(
  assistantText: string,
  existing: TranscriptOpenLoopCandidate[],
  maxItems = MAX_OPEN_LOOPS_PER_CONV,
): TranscriptOpenLoopCandidate[] {
  const out = [...existing];
  const seen = new Set(out.map((l) => l.title.replace(/[:.\s]+$/, '').toLowerCase()));
  extractOpenLoopsFromMarkdown(assistantText, 'transcript', maxItems, out, seen);
  return out.slice(0, maxItems);
}

function collectUuidsFromValue(value: unknown, out: Set<string>, selfId?: string): void {
  if (!value) return;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text || text.length < 36) return;
  for (const m of text.matchAll(UUID_GLOBAL_RE)) {
    const id = m[0].toLowerCase();
    if (id !== selfId?.toLowerCase()) {
      out.add(id);
    }
  }
}

function isAssistantLine(parsed: TranscriptLine): boolean {
  const t = (parsed.type ?? '').toUpperCase();
  if (t === 'PLANNER_RESPONSE' || t === 'ASSISTANT_RESPONSE' || t === 'MODEL_RESPONSE') {
    return true;
  }
  return Boolean(t && t !== 'USER_INPUT' && t !== 'TOOL_RESULT' && t !== 'SYSTEM' && parsed.content);
}

function resolveInsideWorkspace(
  candidate: string,
  workspaceRootNorm: string,
  workspaceRootLower: string,
): string | null {
  const cleaned = normalizeSlashes(candidate.trim());
  if (!cleaned) return null;

  const isAbs = /^[a-zA-Z]:\//.test(cleaned) || cleaned.startsWith('/');
  if (!isAbs) return null;

  const lower = cleaned.toLowerCase();
  if (lower === workspaceRootLower) return '';
  if (!lower.startsWith(`${workspaceRootLower}/`)) return null;

  const rel = cleaned.slice(workspaceRootNorm.length + 1).replace(/^\/+/, '');
  if (!rel || IGNORED_FILES.has(rel.toLowerCase())) return null;
  return rel;
}

function unwrapJsonString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Return raw trimmed string if not valid JSON
    }
  }
  return trimmed;
}

function extractPathArg(args: Record<string, unknown> | undefined): string | undefined {
  if (!args) return undefined;
  for (const key of [
    'Path',
    'TargetFile',
    'file_path',
    'AbsolutePath',
    'path',
    'Cwd',
    'cwd',
    'SearchPath',
    'DirectoryPath',
  ]) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      const unwrapped = unwrapJsonString(val);
      if (unwrapped) return unwrapped;
    }
  }
  return undefined;
}

function extractAbsolutePathsFromText(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(QUOTED_WIN_PATH_RE)) {
    if (match[1]) found.push(normalizeSlashes(match[1]));
  }
  for (const match of text.matchAll(ABSOLUTE_PATH_TOKEN_RE)) {
    if (match[0]) found.push(normalizeSlashes(match[0]));
  }
  return found;
}

function addCappedPath(set: Set<string>, rawPath: string): void {
  if (set.size >= MAX_INDEXED_PATHS) return;
  const norm = normalizeSlashes(rawPath.trim());
  if (!norm) return;
  const isAbs = /^[a-zA-Z]:\//.test(norm) || norm.startsWith('/');
  if (!isAbs) return;
  set.add(norm);
}

function stripPromptEnvelope(raw: string): string {
  const match = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const body = match ? match[1] : raw;
  return body
    .replace(/@\[[^\]]*\]/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTranscriptEntry(
  convId: string,
  logPath: string,
  convBrainDir: string,
  mtimeMs: number,
  size: number,
): TranscriptIndexEntry | null {
  let raw: string;
  try {
    raw = readFileSync(logPath, 'utf8');
  } catch {
    return null;
  }

  let firstTs: string | undefined;
  let lastTs: string | undefined;
  let firstPrompt: string | undefined;
  let seenFirstUserInput = false;
  let isSubagent = false;
  let subagentRole: string | undefined;
  let readCount = 0;
  let hasCodeBlocksInReply = false;
  let reportedImplemented = false;
  let lastAssistantRaw = '';
  const assistantExcerpts: string[] = [];
  const spawnedSubagentIds = new Set<string>();
  const testRuns: TranscriptTestRunCandidate[] = [];
  const editedPaths = new Set<string>();
  const referencedPaths = new Set<string>();

  for (const line of raw.split(/\r?\n/)) {
    if (!line || line[0] !== '{') continue;
    const needsParse =
      line.includes('"USER_INPUT"') ||
      line.includes('"PLANNER_RESPONSE"') ||
      line.includes('"ASSISTANT_RESPONSE"') ||
      line.includes('"MODEL_RESPONSE"') ||
      line.includes('"tool_calls"') ||
      line.includes('"tool_results"') ||
      line.includes('invoke_subagent') ||
      line.includes('conversationId') ||
      !firstTs ||
      line.includes('"created_at"');
    if (!needsParse) continue;

    let parsed: TranscriptLine;
    try {
      parsed = JSON.parse(line) as TranscriptLine;
    } catch {
      continue;
    }

    if (parsed.created_at) {
      if (!firstTs) firstTs = parsed.created_at;
      lastTs = parsed.created_at;
    }

    if (parsed.type === 'USER_INPUT') {
      if (!seenFirstUserInput) {
        seenFirstUserInput = true;
        const source = typeof parsed.source === 'string' ? parsed.source.trim() : '';
        if (source.length > 0 && source !== 'USER_EXPLICIT') {
          isSubagent = true;
        }
        if (parsed.content) {
          const unwrappedBody = stripPromptEnvelope(parsed.content);
          if (SUBAGENT_PROMPT_RE.test(unwrappedBody)) {
            isSubagent = true;
            const roleMatch = unwrappedBody.match(SUBAGENT_ROLE_RE);
            if (roleMatch?.[1]) subagentRole = roleMatch[1].trim();
          }
        }
      }
      if (parsed.content) {
        if (!firstPrompt && cleanPromptText(parsed.content, 180)) {
          firstPrompt = parsed.content;
        }
        for (const p of extractAbsolutePathsFromText(parsed.content)) {
          addCappedPath(referencedPaths, p);
        }
      }
    } else if (isAssistantLine(parsed) && typeof parsed.content === 'string' && parsed.content.trim()) {
      const content = parsed.content;
      lastAssistantRaw = content;
      if (content.includes('```')) hasCodeBlocksInReply = true;
      if (REPORTED_IMPLEMENTED_RE.test(content)) reportedImplemented = true;
      const excerpt = cleanExcerptText(content, MAX_EXCERPT_CHARS);
      if (excerpt.length >= 20) {
        assistantExcerpts.push(excerpt);
        if (assistantExcerpts.length > MAX_ASSISTANT_EXCERPTS) {
          assistantExcerpts.shift();
        }
      }
    }

    if (Array.isArray(parsed.tool_calls)) {
      for (const call of parsed.tool_calls) {
        const toolName = call.name ?? '';
        const pArg = extractPathArg(call.args);
        if (pArg) {
          addCappedPath(referencedPaths, pArg);
          if (EDIT_TOOLS.has(toolName)) {
            addCappedPath(editedPaths, pArg);
          } else if (READ_TOOLS.has(toolName)) {
            readCount++;
          }
        }
        if (toolName === 'run_command' && typeof call.args?.CommandLine === 'string') {
          const cmdLine = unwrapJsonString(call.args.CommandLine);
          for (const p of extractAbsolutePathsFromText(cmdLine)) {
            addCappedPath(referencedPaths, p);
          }
          if (TEST_CMD_RE.test(cmdLine) && testRuns.length < 20) {
            testRuns.push({
              ts: parsed.created_at ?? lastTs ?? new Date(mtimeMs).toISOString(),
              command: cmdLine.slice(0, 140),
            });
          }
        }
        if (toolName === 'invoke_subagent' || toolName === 'send_message') {
          collectUuidsFromValue(call.args, spawnedSubagentIds, convId);
        }
      }
    }

    if (parsed.tool_results !== undefined) {
      collectUuidsFromValue(parsed.tool_results, spawnedSubagentIds, convId);
    }
    if (parsed.output !== undefined) {
      collectUuidsFromValue(parsed.output, spawnedSubagentIds, convId);
    }
    if (parsed.result !== undefined) {
      collectUuidsFromValue(parsed.result, spawnedSubagentIds, convId);
    }
  }

  const hasPlanArtifact = existsSync(path.join(convBrainDir, 'implementation_plan.md'));
  const keyDecisions = isSubagent ? [] : extractArtifactDecisions(convBrainDir);
  const artifactLoops = isSubagent ? [] : extractArtifactOpenLoops(convBrainDir);
  const extractedOpenLoops =
    !isSubagent && lastAssistantRaw
      ? extractReplyOpenLoops(lastAssistantRaw, artifactLoops)
      : artifactLoops;
  const fallbackIso = new Date(mtimeMs).toISOString();

  return {
    mtimeMs,
    size,
    isSubagent,
    ...(subagentRole ? { subagentRole } : {}),
    spawnedSubagentIds: [...spawnedSubagentIds].slice(0, 50),
    createTime: firstTs ?? fallbackIso,
    updateTime: lastTs ?? fallbackIso,
    ...(firstPrompt ? { firstPrompt } : {}),
    assistantExcerpts,
    extractedOpenLoops,
    hasCodeBlocksInReply,
    hasPlanArtifact,
    reportedImplemented,
    testRuns,
    keyDecisions,
    referencedPaths: [...referencedPaths].slice(0, MAX_INDEXED_PATHS),
    editedPaths: [...editedPaths].slice(0, MAX_INDEXED_PATHS),
    readCount,
  };
}

export interface ScanTranscriptsOptions {
  workspacePath: string;
  brainDir?: string;
  dataDir?: string;
  maxConversations?: number;
  knownConversationIds?: string[];
  parentLinks?: Record<string, string>;
}

export async function scanAntigravityTranscriptsWithStats(
  options: ScanTranscriptsOptions,
): Promise<{
  conversations: TranscriptConversationRecord[];
  stats: TranscriptScanStats;
}> {
  const brainDir = options.brainDir ?? path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  const maxConversations = options.maxConversations ?? 300;
  const knownIds = new Set(options.knownConversationIds ?? []);
  const wsNorm = normalizeSlashes(path.resolve(options.workspacePath));
  const wsLower = wsNorm.toLowerCase();

  const indexPath = options.dataDir ? path.join(options.dataDir, 'transcript-index.json') : null;
  const loadedIndex = indexPath ? readJsonIfExists<TranscriptIndexFile>(indexPath) : null;
  const indexEntries: Record<string, TranscriptIndexEntry> =
    loadedIndex && loadedIndex.version === 2 && loadedIndex.entries
      ? { ...loadedIndex.entries }
      : {};
  let indexDirty = false;

  let entries: Array<{ id: string; logPath: string; mtimeMs: number; size: number }> = [];
  try {
    const dirents = readdirSync(brainDir, { withFileTypes: true });
    for (const d of dirents) {
      if (!d.isDirectory() || !UUID_RE.test(d.name)) continue;
      const logPath = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = statSync(logPath);
        if (st.size === 0 || st.size > MAX_TRANSCRIPT_BYTES) continue;
        entries.push({ id: d.name, logPath, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // Missing or unreadable transcript — skip gracefully
      }
    }
  } catch {
    return {
      conversations: [],
      stats: { transcriptsScanned: 0, transcriptsMatched: 0, subagentsRolledUp: 0 },
    };
  }

  entries = entries
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .filter((entry, idx) => idx < maxConversations || knownIds.has(entry.id));

  const indexedMap = new Map<string, TranscriptIndexEntry>();
  for (const entry of entries) {
    let indexed = indexEntries[entry.id];
    if (!indexed || indexed.mtimeMs !== entry.mtimeMs || indexed.size !== entry.size) {
      const parsed = parseTranscriptEntry(
        entry.id,
        entry.logPath,
        path.join(brainDir, entry.id),
        entry.mtimeMs,
        entry.size,
      );
      if (!parsed) continue;
      indexed = parsed;
      indexEntries[entry.id] = parsed;
      indexDirty = true;
    }
    indexedMap.set(entry.id, indexed);
  }

  // Build parent -> child subagent map from ConversationService links and spawnedSubagentIds
  const childToParent = new Map<string, string>();
  const parentToChildren = new Map<string, Set<string>>();
  const linkChild = (childId: string, parentId: string): void => {
    const c = childId.toLowerCase();
    const p = parentId.toLowerCase();
    if (c === p) return;
    if (!childToParent.has(c)) {
      childToParent.set(c, p);
    }
    const set = parentToChildren.get(p) ?? new Set<string>();
    set.add(c);
    parentToChildren.set(p, set);
  };

  for (const [childId, parentId] of Object.entries(options.parentLinks ?? {})) {
    if (childId && parentId) linkChild(childId, parentId);
  }
  for (const [parentId, entry] of indexedMap.entries()) {
    for (const childId of entry.spawnedSubagentIds ?? []) {
      const childEntry = indexedMap.get(childId);
      if (childEntry?.isSubagent) {
        linkChild(childId, parentId);
      }
    }
  }

  // Helper to resolve workspace files for an indexed entry
  const getWorkspaceFiles = (entry: TranscriptIndexEntry): { matched: boolean; edited: string[] } => {
    let matched = false;
    const edited = new Set<string>();
    for (const p of entry.editedPaths) {
      const rel = resolveInsideWorkspace(p, wsNorm, wsLower);
      if (rel !== null) {
        matched = true;
        if (rel) edited.add(rel);
      }
    }
    for (const p of entry.referencedPaths) {
      const rel = resolveInsideWorkspace(p, wsNorm, wsLower);
      if (rel !== null) {
        matched = true;
      }
    }
    return { matched, edited: [...edited] };
  };

  const results: TranscriptConversationRecord[] = [];
  let subagentsRolledUp = 0;

  for (const entry of entries) {
    const indexed = indexedMap.get(entry.id);
    if (!indexed || indexed.isSubagent) continue;

    const own = getWorkspaceFiles(indexed);
    let matchedWorkspace = own.matched;
    const filesTouched = new Set<string>(own.edited);
    const subagents: SubagentContribution[] = [];

    // Recursively roll up nested descendant subagents (cycle-safe)
    const visited = new Set<string>([entry.id.toLowerCase()]);
    const queue: Array<{ parentId: string; childId: string; depth: number }> = [];
    for (const cid of parentToChildren.get(entry.id.toLowerCase()) ?? []) {
      queue.push({ parentId: entry.id, childId: cid, depth: 1 });
    }

    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur.childId)) continue;
      visited.add(cur.childId);

      const childIndexed = indexedMap.get(cur.childId);
      if (childIndexed && childIndexed.isSubagent) {
        const childWs = getWorkspaceFiles(childIndexed);
        if (childWs.matched || childWs.edited.length > 0) {
          matchedWorkspace = true;
          for (const f of childWs.edited) filesTouched.add(f);
        }
        const subTitle =
          childIndexed.subagentRole ||
          distillTitle({
            rawTitle: childIndexed.firstPrompt,
            filesTouched: childWs.edited,
          });
        subagents.push({
          id: cur.childId,
          title: subTitle,
          ...(childIndexed.subagentRole ? { role: childIndexed.subagentRole } : {}),
          parentId: cur.parentId,
          filesTouched: childWs.edited,
          createdAt: childIndexed.createTime,
          lastTouchedAt: childIndexed.updateTime,
          summary: cleanPromptText(childIndexed.firstPrompt, 140),
          depth: cur.depth,
        });
        subagentsRolledUp++;
      }

      for (const grandChildId of parentToChildren.get(cur.childId) ?? []) {
        queue.push({ parentId: cur.childId, childId: grandChildId, depth: cur.depth + 1 });
      }
    }

    if (!matchedWorkspace && !knownIds.has(entry.id)) continue;

    const touchedFiles = [...filesTouched];
    const title = distillTitle({
      rawTitle: indexed.firstPrompt,
      filesTouched: touchedFiles,
    });
    const editCount = touchedFiles.length;
    const summaryPrompt = cleanPromptText(indexed.firstPrompt, 160);
    const summary = summaryPrompt
      ? editCount > 0
        ? `${summaryPrompt} (${editCount} file${editCount === 1 ? '' : 's'} edited)`
        : summaryPrompt
      : editCount > 0
        ? `Edited ${editCount} file${editCount === 1 ? '' : 's'} in this workspace.`
        : matchedWorkspace
          ? 'Read/analyzed files in this workspace.'
          : 'Linked project conversation.';

    results.push({
      id: entry.id,
      title,
      summary,
      createTime: indexed.createTime,
      updateTime: indexed.updateTime,
      filesTouched: touchedFiles,
      readFilesCount: matchedWorkspace ? indexed.readCount : 0,
      ...(indexed.keyDecisions.length > 0 ? { keyDecisions: indexed.keyDecisions } : {}),
      ...(subagents.length > 0 ? { subagents } : {}),
      ...(indexed.extractedOpenLoops.length > 0
        ? { extractedOpenLoops: indexed.extractedOpenLoops }
        : {}),
      ...(indexed.assistantExcerpts.length > 0
        ? { assistantExcerpts: indexed.assistantExcerpts }
        : {}),
      hasCodeBlocksInReply: indexed.hasCodeBlocksInReply,
      hasPlanArtifact: indexed.hasPlanArtifact,
      reportedImplemented: indexed.reportedImplemented,
      ...(indexed.testRuns.length > 0 ? { testRuns: indexed.testRuns } : {}),
    });
  }

  if (indexDirty && indexPath) {
    try {
      const payload: TranscriptIndexFile = {
        version: 2,
        entries: indexEntries,
      };
      atomicWriteJson(indexPath, payload);
    } catch {
      // Read-only dataDir must never break sync
    }
  }

  return {
    conversations: results,
    stats: {
      transcriptsScanned: entries.length,
      transcriptsMatched: results.length,
      subagentsRolledUp,
    },
  };
}

export async function scanAntigravityTranscripts(
  options: ScanTranscriptsOptions,
): Promise<TranscriptConversationRecord[]> {
  const { conversations } = await scanAntigravityTranscriptsWithStats(options);
  return conversations;
}
