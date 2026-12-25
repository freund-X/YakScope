import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { distillTitle, type LiveConversationRecord } from '../src/core/reconcile.js';
import { IGNORED_FILES } from './shared.js';
import { atomicWriteJson, readJsonIfExists } from './storage.js';

export interface TranscriptConversationRecord extends LiveConversationRecord {
  filesTouched: string[];
  readFilesCount: number;
  keyDecisions?: string[];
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
}

interface TranscriptIndexEntry {
  mtimeMs: number;
  size: number;
  isSubagent: boolean;
  createTime: string;
  updateTime: string;
  firstPrompt?: string;
  keyDecisions: string[];
  referencedPaths: string[];
  editedPaths: string[];
  readCount: number;
}

interface TranscriptIndexFile {
  version: 1;
  entries: Record<string, TranscriptIndexEntry>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRANSCRIPT_BYTES = 25 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 4096;
const MAX_INDEXED_PATHS = 200;
const ARTIFACT_FILES = ['implementation_plan.md', 'walkthrough.md'];
const SUBAGENT_PROMPT_RE = /^You are Subagent\b/i;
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
  let readCount = 0;
  const editedPaths = new Set<string>();
  const referencedPaths = new Set<string>();

  for (const line of raw.split(/\r?\n/)) {
    if (!line || line[0] !== '{') continue;
    const needsParse =
      line.includes('"USER_INPUT"') ||
      line.includes('"tool_calls"') ||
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
        }
      }
    }
  }

  const keyDecisions = isSubagent ? [] : extractArtifactDecisions(convBrainDir);
  const fallbackIso = new Date(mtimeMs).toISOString();

  return {
    mtimeMs,
    size,
    isSubagent,
    createTime: firstTs ?? fallbackIso,
    updateTime: lastTs ?? fallbackIso,
    ...(firstPrompt ? { firstPrompt } : {}),
    keyDecisions,
    referencedPaths: [...referencedPaths].slice(0, MAX_INDEXED_PATHS),
    editedPaths: [...editedPaths].slice(0, MAX_INDEXED_PATHS),
    readCount,
  };
}

export async function scanAntigravityTranscripts(options: {
  workspacePath: string;
  brainDir?: string;
  dataDir?: string;
  maxConversations?: number;
  knownConversationIds?: string[];
}): Promise<TranscriptConversationRecord[]> {
  const brainDir = options.brainDir ?? path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  const maxConversations = options.maxConversations ?? 300;
  const knownIds = new Set(options.knownConversationIds ?? []);
  const wsNorm = normalizeSlashes(path.resolve(options.workspacePath));
  const wsLower = wsNorm.toLowerCase();

  const indexPath = options.dataDir ? path.join(options.dataDir, 'transcript-index.json') : null;
  const loadedIndex = indexPath ? readJsonIfExists<TranscriptIndexFile>(indexPath) : null;
  const indexEntries: Record<string, TranscriptIndexEntry> =
    loadedIndex && loadedIndex.version === 1 && loadedIndex.entries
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
    return [];
  }

  entries = entries
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .filter((entry, idx) => idx < maxConversations || knownIds.has(entry.id));

  const results: TranscriptConversationRecord[] = [];

  for (const entry of entries) {
    let indexed = indexEntries[entry.id];
    if (!indexed || indexed.mtimeMs !== entry.mtimeMs || indexed.size !== entry.size) {
      const parsed = parseTranscriptEntry(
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

    if (indexed.isSubagent) continue;

    let matchedWorkspace = false;
    const filesTouched = new Set<string>();

    for (const p of indexed.editedPaths) {
      const rel = resolveInsideWorkspace(p, wsNorm, wsLower);
      if (rel !== null) {
        matchedWorkspace = true;
        if (rel) filesTouched.add(rel);
      }
    }

    for (const p of indexed.referencedPaths) {
      const rel = resolveInsideWorkspace(p, wsNorm, wsLower);
      if (rel !== null) {
        matchedWorkspace = true;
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
    });
  }

  if (indexDirty && indexPath) {
    try {
      const payload: TranscriptIndexFile = {
        version: 1,
        entries: indexEntries,
      };
      atomicWriteJson(indexPath, payload);
    } catch {
      // Read-only dataDir must never break sync
    }
  }

  return results;
}
