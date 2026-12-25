import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LiveConversationRecord } from '../src/core/reconcile.js';

export const IGNORED_FILES = new Set([
  '.yakscope/graph.json',
  '.yakscope/config.json',
  '.yakscope/telemetry.jsonl',
]);

export function defaultDataDir(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'yakscope');
}

export function normalizeWorkspaceKey(workspacePath: string): string {
  return path.resolve(workspacePath).replaceAll('\\', '/').toLowerCase();
}

export function workspaceHash(workspacePath: string): string {
  return createHash('sha256').update(normalizeWorkspaceKey(workspacePath)).digest('hex').slice(0, 12);
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
}

export function readJsonIfExists<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export interface RawConversation {
  id?: string;
  metadata?: {
    createTime?: string;
    projectId?: string;
    parentConversationId?: string;
    rootConversationId?: string;
    tags?: string[];
  };
  annotations?: {
    title?: string;
    tags?: string[];
    archived?: boolean;
    pinned?: boolean;
    starred?: boolean;
    conversationGroupId?: string;
  };
  state?: {
    summary?: string;
    runState?: string;
    updateTime?: string;
  };
}

export function mapRawConversation(raw: RawConversation): LiveConversationRecord | null {
  if (!raw.id) return null;
  const trimmedTitle = raw.annotations?.title?.trim();
  const title = trimmedTitle || undefined;
  const tags = [
    ...new Set([...(raw.metadata?.tags ?? []), ...(raw.annotations?.tags ?? [])]),
  ];
  return {
    id: raw.id,
    title,
    hasOfficialTitle: Boolean(trimmedTitle),
    summary: raw.state?.summary || undefined,
    createTime: raw.metadata?.createTime,
    updateTime: raw.state?.updateTime || raw.metadata?.createTime,
    parentConversationId: raw.metadata?.parentConversationId || undefined,
    rootConversationId: raw.metadata?.rootConversationId || undefined,
    projectId: raw.metadata?.projectId || undefined,
    tags,
    archived: Boolean(raw.annotations?.archived),
    pinned: Boolean(raw.annotations?.pinned),
    starred: Boolean(raw.annotations?.starred),
    conversationGroupId: raw.annotations?.conversationGroupId || undefined,
    runState: raw.state?.runState,
  };
}

export function mergeConversationRecord(
  existing: LiveConversationRecord | undefined,
  incoming: LiveConversationRecord,
): LiveConversationRecord {
  if (!existing) return incoming;
  const existingOfficial = Boolean(existing.hasOfficialTitle);
  const incomingOfficial = Boolean(incoming.hasOfficialTitle);
  const mergedTags = [...new Set([...(existing.tags ?? []), ...(incoming.tags ?? [])])];
  const mergedDecisions = [
    ...new Set([...(existing.keyDecisions ?? []), ...(incoming.keyDecisions ?? [])]),
  ];
  const title = incomingOfficial
    ? incoming.title || existing.title
    : existingOfficial
      ? existing.title
      : incoming.title || existing.title;
  return {
    ...existing,
    ...incoming,
    title,
    hasOfficialTitle: existingOfficial || incomingOfficial,
    summary: incoming.summary || existing.summary,
    createTime: existing.createTime || incoming.createTime,
    updateTime: incoming.updateTime || existing.updateTime,
    parentConversationId: incoming.parentConversationId || existing.parentConversationId,
    rootConversationId: incoming.rootConversationId || existing.rootConversationId,
    projectId: incoming.projectId || existing.projectId,
    conversationGroupId: incoming.conversationGroupId || existing.conversationGroupId,
    runState: incoming.runState || existing.runState,
    archived: Boolean(existing.archived || incoming.archived),
    pinned: Boolean(existing.pinned || incoming.pinned),
    starred: Boolean(existing.starred || incoming.starred),
    tags: mergedTags,
    ...(mergedDecisions.length > 0 ? { keyDecisions: mergedDecisions } : {}),
  };
}

interface ListConversationsResponse {
  conversations?: RawConversation[];
  nextPageToken?: string;
}

export async function fetchConversationPages(options: {
  baseUrl: string;
  csrfToken: string;
  maxPages: number;
  projectId?: string;
  includeArchived?: boolean;
  timeoutMs?: number;
}): Promise<LiveConversationRecord[]> {
  const collected: LiveConversationRecord[] = [];
  let pageToken: string | undefined;
  const includeArchived = options.includeArchived ?? true;
  const timeoutMs = options.timeoutMs ?? 5000;

  for (let page = 0; page < options.maxPages; page++) {
    const payload: Record<string, unknown> = {
      pageSize: 50,
      includeArchived,
    };
    if (options.projectId) payload.projectId = options.projectId;
    if (pageToken) payload.pageToken = pageToken;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let resp: ListConversationsResponse;
    try {
      const res = await fetch(`${options.baseUrl}/product.v1.ConversationService/ListConversations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': options.csrfToken,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`ConversationService/ListConversations returned HTTP ${res.status}`);
      }
      resp = (await res.json()) as ListConversationsResponse;
    } finally {
      clearTimeout(timeout);
    }

    for (const raw of resp.conversations ?? []) {
      const mapped = mapRawConversation(raw);
      if (mapped) collected.push(mapped);
    }
    if (!resp.nextPageToken) break;
    pageToken = resp.nextPageToken;
  }

  return collected;
}
