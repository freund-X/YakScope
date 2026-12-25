import type { LiveConversationRecord } from '../src/core/reconcile.js';
import {
  fetchConversationPages,
  mapRawConversation,
  type RawConversation,
} from './shared.js';

function getEndpointConfig(): { baseUrl: string; csrfToken: string } | null {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrfToken) return null;
  const cleanAddr = addr.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return { baseUrl: `http://${cleanAddr}`, csrfToken };
}

async function callConversationService<T>(
  method: string,
  body: Record<string, unknown>,
): Promise<T> {
  const cfg = getEndpointConfig();
  if (!cfg) {
    throw new Error('Antigravity ConversationService environment variables are not set.');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${cfg.baseUrl}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': cfg.csrfToken,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`ConversationService/${method} returned HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

export async function listLiveConversations(options?: {
  projectId?: string;
  includeArchived?: boolean;
  maxPages?: number;
}): Promise<{
  available: boolean;
  conversations: LiveConversationRecord[];
  warning?: string;
}> {
  const cfg = getEndpointConfig();
  if (!cfg) {
    return {
      available: false,
      conversations: [],
      warning: 'Antigravity ConversationService unavailable in this process; showing stored/git state.',
    };
  }

  try {
    const conversations = await fetchConversationPages({
      baseUrl: cfg.baseUrl,
      csrfToken: cfg.csrfToken,
      maxPages: options?.maxPages ?? 3,
      projectId: options?.projectId,
      includeArchived: options?.includeArchived ?? true,
      timeoutMs: 4000,
    });
    return { available: true, conversations };
  } catch (err) {
    return {
      available: false,
      conversations: [],
      warning: `Could not reach ConversationService: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function createLiveConversation(options: {
  projectId?: string;
  title: string;
  tags?: string[];
  promptText?: string;
}): Promise<{
  available: boolean;
  conversation?: LiveConversationRecord;
  warning?: string;
}> {
  if (!getEndpointConfig()) {
    return {
      available: false,
      warning: 'ConversationService unavailable; created local draft branch node.',
    };
  }
  try {
    const body: Record<string, unknown> = {
      title: options.title,
      tags: options.tags ?? ['yakscope'],
      model: 'flash',
    };
    const pid = options.projectId || process.env.ANTIGRAVITY_PROJECT_ID;
    if (pid) body.projectId = pid;
    if (options.promptText) {
      body.prompt = [{ text: options.promptText }];
    }

    const resp = await callConversationService<{ conversation?: RawConversation }>(
      'CreateConversation',
      body,
    );
    const mapped = resp.conversation ? mapRawConversation(resp.conversation) : null;
    if (!mapped) {
      return { available: false, warning: 'CreateConversation returned no conversation object.' };
    }
    return { available: true, conversation: mapped };
  } catch (err) {
    return {
      available: false,
      warning: `CreateConversation failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
