import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import type { GuardrailInsight } from './core/guardrails';
import type { ProjectMindStore } from './state';
import {
  isFeatureEntity,
  type MapEntity,
  type NodeRole,
  type YakScopeMutation,
  type YakScopePayload,
} from './types';

function toFileUri(workspacePath: string, repoRelativePath: string): string {
  const base = workspacePath.replaceAll('\\', '/').replace(/\/+$/, '');
  const rel = repoRelativePath.replaceAll('\\', '/').replace(/^\/+/, '');
  const combined = `${base}/${rel}`;
  const encoded = combined
    .split('/')
    .map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
  return /^[A-Za-z]:\//.test(encoded) ? `file:///${encoded}` : `file://${encoded.startsWith('/') ? '' : '/'}${encoded}`;
}

function isPayload(value: unknown): value is YakScopePayload {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<YakScopePayload>;
  return Boolean(v.config && v.graph && v.meta);
}

const ToggleAuxPaneResultSchema = z
  .object({ isError: z.boolean().optional() })
  .passthrough();

export class YakScopeMcpBridge {
  public readonly app: App;
  private store: ProjectMindStore;
  private connected = false;
  private onLoadingChange?: (loading: boolean, label?: string) => void;
  private onStatusMessage?: (title: string, body?: string) => void;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(
    store: ProjectMindStore,
    callbacks?: {
      onLoadingChange?: (loading: boolean, label?: string) => void;
      onStatusMessage?: (title: string, body?: string) => void;
    },
  ) {
    this.store = store;
    this.onLoadingChange = callbacks?.onLoadingChange;
    this.onStatusMessage = callbacks?.onStatusMessage;

    this.app = new App(
      { name: 'YakScope', version: '0.6.0' },
      {},
      { autoResize: false },
    );

    // Register all handlers BEFORE connect() so no notification is missed.
    this.app.ontoolinput = () => {
      this.onLoadingChange?.(true, 'Mapping workspace conversations & git topology…');
    };

    this.app.ontoolresult = (result) => {
      this.onLoadingChange?.(false);
      const structured = result.structuredContent;
      if (isPayload(structured)) {
        this.applyPayload(structured);
      }
    };

    this.app.ontoolcancelled = () => {
      this.onLoadingChange?.(false);
    };

    this.app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) {
        applyDocumentTheme(ctx.theme);
        if (ctx.theme === 'light' || ctx.theme === 'dark') {
          this.store.applyHostTheme(ctx.theme);
        }
      }
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };
  }

  public async connect(): Promise<boolean> {
    if (window.parent === window) {
      return false;
    }
    try {
      await this.app.connect();
      this.connected = true;
      const ctx = this.app.getHostContext();
      if (ctx?.theme) {
        applyDocumentTheme(ctx.theme);
        if (ctx.theme === 'light' || ctx.theme === 'dark') {
          this.store.applyHostTheme(ctx.theme);
        }
      }
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      return true;
    } catch (err) {
      console.warn('[YakScope] MCP App connect skipped:', err);
      this.connected = false;
      return false;
    }
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public canAttachContext(): boolean {
    if (!this.connected) return false;
    const caps = this.app.getHostCapabilities();
    return Boolean(caps?.updateModelContext);
  }

  public canOpenFile(): boolean {
    return this.connected && Boolean(this.store.meta.workspacePath);
  }

  private applyPayload(payload: YakScopePayload, options?: { keepDay?: boolean }): void {
    this.store.replaceData(payload.config, payload.graph, payload.meta, {
      keepDay: options?.keepDay,
      focusId: payload.meta.focusId,
    });
  }

  public async attachContext(entity: MapEntity, payloadJson: string): Promise<void> {
    if (!this.connected) return;
    const snap = this.store.getSnapshot(entity);
    const isFeat = isFeatureEntity(snap);
    const branchInfo = !isFeat ? ` · branch ${snap.gitBranch}` : '';
    const desc = `${this.store.config.projectName}${branchInfo} (${this.store.getEffectiveStatus(snap)})`;

    await this.app.updateModelContext({
      content: [
        {
          type: 'text',
          text: `YakScope context for "${snap.title}":\n${payloadJson}`,
          _meta: {
            'com.google.antigravity/ui': {
              label: snap.title,
              description: desc,
              group: { label: 'YakScope context' },
            },
          },
        } as Parameters<App['updateModelContext']>[0]['content'] extends Array<infer T>
          ? T
          : never,
      ],
    });
  }

  public async attachGuardrailPrompt(insight: GuardrailInsight): Promise<void> {
    if (!this.connected) return;
    const filesNote =
      insight.affectedFiles.length > 0
        ? `\nRelevant files: ${insight.affectedFiles.join(', ')}`
        : '';
    await this.app.updateModelContext({
      content: [
        {
          type: 'text',
          text: `${insight.promptText}${filesNote}`,
          _meta: {
            'com.google.antigravity/ui': {
              label: insight.actionLabel,
              description: insight.headline,
              group: { label: 'YakScope guardrail' },
            },
          },
        } as Parameters<App['updateModelContext']>[0]['content'] extends Array<infer T>
          ? T
          : never,
      ],
    });
  }

  public async openFile(repoRelativePath: string): Promise<void> {
    const workspacePath = this.store.meta.workspacePath;
    if (!this.connected || !workspacePath) return;

    const uri = toFileUri(workspacePath, repoRelativePath);
    try {
      const res = await this.app.request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        },
        ToggleAuxPaneResultSchema,
      );
      if (res.isError) {
        this.onStatusMessage?.('Could not open file', repoRelativePath);
      }
    } catch {
      this.onStatusMessage?.('File preview unavailable', repoRelativePath);
    }
  }

  public async attachBrief(
    title: string,
    briefText: string,
    groupLabel = 'YakScope continuation',
  ): Promise<void> {
    if (!this.connected) return;
    await this.app.updateModelContext({
      content: [
        {
          type: 'text',
          text: briefText,
          _meta: {
            'com.google.antigravity/ui': {
              label: title,
              description: `${this.store.config.projectName} · continuation brief`,
              group: { label: groupLabel },
            },
          },
        } as Parameters<App['updateModelContext']>[0]['content'] extends Array<infer T>
          ? T
          : never,
      ],
    });
  }

  public async setStorageMode(mode: 'local' | 'repo'): Promise<void> {
    await this.mutate({ type: 'set_storage_mode', storageMode: mode });
  }

  public async sync(options?: { useSample?: boolean; keepDay?: boolean }): Promise<void> {
    if (!this.connected) return;
    const result = await this.app.callServerTool({
      name: 'yakscope_sync',
      arguments: {
        workspacePath: this.store.meta.workspacePath,
        conversationId: this.store.meta.activeConversationId,
        useSample: options?.useSample,
      },
    });
    if (isPayload(result.structuredContent)) {
      this.applyPayload(result.structuredContent, { keepDay: options?.keepDay ?? false });
    }
  }

  public mutate(mutation: YakScopeMutation): Promise<void> {
    if (!this.connected) return Promise.resolve();
    if (this.store.meta.mode === 'sample') return Promise.resolve();

    this.mutationQueue = this.mutationQueue.then(async () => {
      try {
        const result = await this.app.callServerTool({
          name: 'yakscope_mutate',
          arguments: {
            workspacePath: this.store.meta.workspacePath,
            mutation,
          },
        });
        if (isPayload(result.structuredContent)) {
          this.applyPayload(result.structuredContent, { keepDay: true });
        }
      } catch (err) {
        this.onStatusMessage?.(
          'Could not save edit',
          err instanceof Error ? err.message : String(err),
        );
      }
    });
    return this.mutationQueue;
  }

  public async branch(
    parentId: string,
    title: string,
    role: NodeRole,
    promptText?: string,
  ): Promise<void> {
    if (!this.connected) return;
    const result = await this.app.callServerTool({
      name: 'yakscope_branch',
      arguments: {
        workspacePath: this.store.meta.workspacePath,
        parentId,
        title,
        role,
        ...(promptText?.trim() ? { promptText: promptText.trim() } : {}),
      },
    });
    if (isPayload(result.structuredContent)) {
      this.applyPayload(result.structuredContent, { keepDay: false });
      const created = this.store.graph.conversations.find((c) => c.isCurrent);
      if (created) {
        this.store.setSelected(created.id);
        this.onStatusMessage?.('Live branch created', `${created.gitBranch}\n${created.title}`);
      }
    }
  }
}
