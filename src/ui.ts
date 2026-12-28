import yakInkUrl from './assets/marks/yak-ink.svg';
import yakTileUrl from './assets/marks/yak-tile.svg';
import {
  analyzeSpatialContext,
  formatDateRange,
  isSubstantiveCodeFile,
  type StackLayer,
} from './core/context';
import type { GuardrailInsight } from './core/guardrails';
import { type ArchitecturalTransitScene } from './scene';
import { type AttentionLens, type ProjectMindStore } from './state';
import {
  getAttentionColors,
  getLayerColors,
  getRoleColors,
  getThemeMeta,
  hasSeenThemeHint,
  is2DTheme,
  isLightTheme,
  markThemeHintSeen,
  type MapTheme,
} from './themes';
import {
  ALL_LEGEND_ROLES,
  DEFAULT_MEMORY_CONFIG,
  EDGE_LABELS,
  LEGEND_SHORT_LABELS,
  OPEN_LOOP_STATUS_LABELS,
  ROLE_LABELS,
  STAGE_LABELS,
  STATUS_LABELS,
  TOOL_LABELS,
  VERIFICATION_KIND_LABELS,
  WORK_CATEGORY_LABELS,
  isFeatureEntity,
  type ConversationEntity,
  type EffectiveStatus,
  type ImplementationStage,
  type MapEntity,
  type MapLensMode,
  type NodeRole,
  type OpenLoopStatus,
  type VerificationKind,
  type ViewGranularity,
  type WorkCategory,
  type YakScopeMutation,
} from './types';

export interface ExplorerAdapter {
  mode: 'web-demo' | 'mcp-app';
  canAttachContext?: () => boolean;
  canOpenFile?: () => boolean;
  onAttachContext?: (entity: MapEntity, payloadJson: string) => Promise<void> | void;
  onAttachBrief?: (title: string, briefText: string, groupLabel?: string) => Promise<void> | void;
  onGuardrailAction?: (insight: GuardrailInsight) => Promise<void> | void;
  onOpenFile?: (repoRelativePath: string) => Promise<void> | void;
  onMutate?: (mutation: YakScopeMutation) => Promise<void> | void;
  onBranch?: (parentId: string, title: string, role: NodeRole, promptText?: string) => Promise<void> | void;
  onSync?: () => Promise<void> | void;
  onToggleSample?: (useSample: boolean) => Promise<void> | void;
}

const ICONS: Record<string, string> = {
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  layers: 'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5M2 17l10 5 10-5',
  chat: 'M20 14a4 4 0 0 1-4 4H9l-6 4V7a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4zM8 9h7M8 13h4',
  box: 'M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5M12 12v10',
  tune: 'M3 6h9m4 0h5M3 12h3m4 0h11M3 18h11m4 0h3 M16 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M10 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 2.8c-1 .4-1 1.2-1 2.2M12 17v.1',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5',
  locate: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v5M12 18v5M1 12h5M18 12h5M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  fit: 'M4 9V4h5m6 0h5v5M4 15v5h5m11-5v5h-5',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  orbit: 'M19 7c7 5-2 12-11 9S1 6 11 6M8 3l4 3-4 3M9 12c0 12 7 11 7 0 0-5-1-8-3-9',
  mouse: 'M5 9a7 7 0 0 1 14 0v6a7 7 0 0 1-14 0zM12 6v4',
  close: 'M6 6l12 12M6 18 18 6',
  play: 'M6 4l13 8-13 8z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  branch: 'M6 3v13M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M18 9q0 9-9 9',
  clip: 'M9 13l7-7a2.1 2.1 0 0 1 3 3L9 19a4 4 0 0 1-6-6L14 2m6 12-7 7',
  sync: 'M21 12a9 9 0 0 1-15.4 6.4L3 16M3 12a9 9 0 0 1 15.4-6.4L21 8M21 3v5h-5M3 21v-5h5',
  theme: 'M12 3a9 9 0 1 0 0 18 2 2 0 0 0 1.6-3.2 2 2 0 0 1 1.6-3.2H18a3 3 0 0 0 3-3A8.6 8.6 0 0 0 12 3zM7.5 11.5h.01M10.5 7.5h.01M15 8h.01',
  pan: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
  loop: 'M4 12a8 8 0 0 1 14-5.3L20 4v5h-5l2-2A6 6 0 1 0 18 14h2a8 8 0 0 1-16-2z',
  diag: 'M3 12h4l3-8 4 16 3-8h4',
};

const svg = (name: string): string =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${ICONS[name] ?? ''}"/></svg>`;

const esc = (s: unknown): string =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const dot = (color: string): string =>
  `<i class="dot" style="color:${color}"></i>`;

const fileBasename = (filePath: string): string => {
  const norm = filePath.replaceAll('\\', '/').trim();
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
};

const getEntityDateRange = (
  list: ConversationEntity[],
): { createdAt?: string; lastTouchedAt?: string } => {
  let minMs = Infinity;
  let maxMs = -Infinity;
  let createdAt: string | undefined;
  let lastTouchedAt: string | undefined;
  for (const c of list) {
    if (c.createdAt) {
      const ms = Date.parse(c.createdAt);
      if (Number.isFinite(ms) && ms < minMs) {
        minMs = ms;
        createdAt = c.createdAt;
      }
    }
    if (c.lastTouchedAt) {
      const ms = Date.parse(c.lastTouchedAt);
      if (Number.isFinite(ms) && ms > maxMs) {
        maxMs = ms;
        lastTouchedAt = c.lastTouchedAt;
      }
    }
  }
  return { createdAt, lastTouchedAt };
};

const GENERIC_AREA_NAMES = new Set([
  'Root',
  'Config',
  'Docs',
  'Misc',
  'Other',
  'Shared',
  'Utils',
  'Helpers',
  'Common',
  'Types',
  'Styles',
  'Assets',
  'Tests',
]);

const STATUS_BREAKDOWN_ORDER: Exclude<EffectiveStatus, 'hidden'>[] = [
  'active',
  'shipped',
  'dormant',
  'ghost',
  'killed',
];

type PreviewEnv = 'antigravity' | 'claude-code' | 'codex' | 'ide';

const ENV_PRESETS: Record<PreviewEnv, { cmd: string; placeholder: string }> = {
  antigravity: {
    cmd: '> open yakscope',
    placeholder: 'Message Antigravity...',
  },
  'claude-code': {
    cmd: '/yakscope',
    placeholder: 'Message Claude Code...',
  },
  codex: {
    cmd: '$ yakscope open',
    placeholder: 'Message Codex...',
  },
  ide: {
    cmd: '⌘⇧P → YakScope: Open Map',
    placeholder: 'Message your IDE agent...',
  },
};

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

export class ProjectMindUI {
  private store: ProjectMindStore;
  private scene: ArchitecturalTransitScene;
  private adapter: ExplorerAdapter;
  private unsubscribe: () => void;
  private playTimer: number | null = null;
  private toastTimer: number | null = null;

  private statsEl = $('stats');
  private attentionStripEl = document.getElementById('attention-strip');
  private lensCardEl = document.getElementById('lens-card');
  private guardrailsToggleBtn = document.getElementById('guardrails-toggle');
  private resetSnoozesBtn = document.getElementById('resetSnoozes') as HTMLButtonElement | null;
  private legendEl = $('legend');
  private subagentsBtn = document.getElementById('subagents');
  private subagentCountEl = document.getElementById('subagent-count');
  private gravesBtn = $('graves');
  private filePill = $('file-filter-pill');
  private filePillName = $('file-filter-name');
  private dayInput = $<HTMLInputElement>('day');
  private dayText = $('daytext');
  private ticksEl = $('ticks');
  private playBtn = $('play');
  private speedSelect = $<HTMLSelectElement>('speed');

  private idleInput = $<HTMLInputElement>('idle');
  private fadeInput = $<HTMLInputElement>('fade');
  private idledOut = $('idled');
  private fadedOut = $('faded');
  private decayCount = $('decayCount');

  private browsePop = $('browse');
  private decayPop = $('decay');
  private modePop = $('modes');
  private loopsPop = document.getElementById('loops-pop');
  private loopsBtn = document.getElementById('loops-btn') as HTMLButtonElement | null;
  private loopsBadge = document.getElementById('loops-badge');
  private diagPop = document.getElementById('diag-pop');
  private diagBtn = document.getElementById('diag-btn') as HTMLButtonElement | null;
  private lensToggleEl = document.getElementById('lens-toggle');
  private liveSettingsSection = document.getElementById('live-settings-section');
  private storagePathHint = document.getElementById('storage-path-hint');
  private archivedToggleBtn = document.getElementById('archived-toggle');
  private memEnabledBtn = document.getElementById('memory-enabled-toggle');
  private memHistBtn = document.getElementById('memory-historical-toggle');
  private memLimitInput = document.getElementById('memory-limit') as HTMLInputElement | null;
  private memUsageOut = document.getElementById('memory-usage-out');
  private memStatusHint = document.getElementById('memory-status-hint');
  private memPauseBtn = document.getElementById('memory-pause-btn') as HTMLButtonElement | null;
  private memRunBtn = document.getElementById('memory-run-btn') as HTMLButtonElement | null;
  private memClearBtn = document.getElementById('memory-clear-btn') as HTMLButtonElement | null;
  private loopFilter: OpenLoopStatus | 'active' | 'done' | 'all' = 'active';
  private modeTriggerBtn = document.getElementById('mode-trigger') as HTMLButtonElement | null;
  private modeTriggerIcon = document.getElementById('mode-trigger-icon');
  private themePop = document.getElementById('themes');
  private themeTriggerBtn = document.getElementById('theme-trigger') as HTMLButtonElement | null;
  private themeCoachEl = document.getElementById('theme-coach');
  private themeCoachCloseBtn = document.getElementById('theme-coach-close');
  private explorerMarkEl = document.getElementById('explorer-yak-mark') as HTMLImageElement | null;
  private hintsEl = document.querySelector<HTMLElement>('#base .hints');
  private coachShowTimer: number | null = null;
  private coachHideTimer: number | null = null;
  private timelineEl = $('timeline');
  private baseEl = $('base');
  private tuneBadgeEl = document.getElementById('tune-badge');
  private modalEl = $<HTMLDialogElement>('modal');
  private toastEl = $('toast');

  private explorerEl = $('explorer-view');
  private syncBtn = document.getElementById('sync-btn') as HTMLButtonElement | null;
  private modeBadgeEl = document.querySelector<HTMLElement>('#project .sample-chip');
  private chatSplitBtn = document.getElementById('chat-split-btn') as HTMLButtonElement | null;
  private chatSplitLabel = document.getElementById('chat-split-label');
  private chatPane = document.getElementById('chat-pane');
  private chatCmdCode = document.getElementById('chat-cmd-code');
  private chatMessages = document.getElementById('chat-messages');
  private chatPillsEl = document.getElementById('chat-pills');
  private chatForm = document.getElementById('chat-send-form') as HTMLFormElement | null;
  private chatInput = document.getElementById('chat-input') as HTMLInputElement | null;
  private attachedPills: { id: string; title: string; color: string; filesCount: number }[] = [];

  private drawerEl = $('drawer');
  private kindEl = $('kind');
  private detailEl = $('detail');
  private actionsEl = $('actions');
  private hoverCardEl = document.getElementById('hover-card');
  private hoverMedia = window.matchMedia('(hover: none)');

  private activeAreaFilter: string | null = null;
  private lastSelectedId: string | null = null;

  constructor(
    store: ProjectMindStore,
    scene: ArchitecturalTransitScene,
    onNavigateHome?: () => void,
    adapter?: ExplorerAdapter,
  ) {
    this.store = store;
    this.scene = scene;
    this.adapter = adapter ?? { mode: 'web-demo' };

    const brandHomeBtn = document.getElementById('explorer-home-btn');
    if (brandHomeBtn && onNavigateHome) {
      brandHomeBtn.addEventListener('click', onNavigateHome);
    }

    // Hydrate inline SVG icons
    document.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
      const iconName = el.dataset.icon!;
      el.outerHTML = svg(iconName);
    });

    this.renderTicks();
    this.bindEvents();
    if (this.chatPane && this.chatSplitBtn) {
      this.setChatSplit(window.innerWidth > 1090);
    }
    this.syncThemeChrome();
    this.refresh();
    this.maybeShowThemeCoach();

    this.unsubscribe = this.store.subscribe((reason) => {
      if (reason === 'hover') {
        this.renderHoverCard();
        return;
      }
      if (reason === 'theme') {
        this.syncThemeChrome();
      }
      this.refresh();
    });
  }

  private syncThemeChrome(): void {
    const theme = this.store.theme;
    const light = isLightTheme(theme);
    const flat = is2DTheme(theme);
    this.explorerEl.dataset.mapTheme = theme;
    document.documentElement.dataset.mapTheme = theme;
    if (this.explorerMarkEl) {
      this.explorerMarkEl.src = light ? yakInkUrl : yakTileUrl;
    }
    document.querySelectorAll<HTMLButtonElement>('[data-theme]').forEach((btn) => {
      const on = btn.dataset.theme === theme;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
    });
    if (this.themeTriggerBtn) {
      this.themeTriggerBtn.title = `Map style: ${getThemeMeta(theme).label}`;
    }
    if (this.hintsEl) {
      this.hintsEl.innerHTML = flat
        ? `${svg('pan')}Drag to pan<i>·</i>${svg('mouse')}Scroll to zoom`
        : `${svg('orbit')}Drag to orbit<i>·</i>${svg('mouse')}Scroll to zoom`;
    }
    const mapCanvas = document.getElementById('map');
    if (mapCanvas) {
      mapCanvas.setAttribute(
        'aria-label',
        flat
          ? 'YakScope flat 2D Pocket Transit map. Drag to pan, scroll to zoom, or press slash to search.'
          : 'YakScope 3D transit map. Drag to orbit, scroll to zoom, or press slash to search.',
      );
    }
  }

  private anchorToThemeTrigger(el: HTMLElement, caretEl?: HTMLElement | null): void {
    if (!this.themeTriggerBtn) return;
    const stage = this.explorerEl.querySelector<HTMLElement>('.explorer-stage') ?? this.explorerEl;
    const stageRect = stage.getBoundingClientRect();
    const btnRect = this.themeTriggerBtn.getBoundingClientRect();
    const rightPx = Math.max(8, Math.round(stageRect.right - btnRect.right - 6));
    el.style.right = `${rightPx}px`;
    el.style.left = 'auto';
    if (caretEl) {
      const btnCenterFromRight = stageRect.right - (btnRect.left + btnRect.width / 2);
      const caretRight = Math.max(12, Math.round(btnCenterFromRight - rightPx - 5));
      caretEl.style.right = `${caretRight}px`;
    }
  }

  private dismissThemeCoach(): void {
    if (this.coachShowTimer !== null) {
      clearTimeout(this.coachShowTimer);
      this.coachShowTimer = null;
    }
    if (this.coachHideTimer !== null) {
      clearTimeout(this.coachHideTimer);
      this.coachHideTimer = null;
    }
    if (this.themeCoachEl && !this.themeCoachEl.hidden) {
      this.themeCoachEl.hidden = true;
      markThemeHintSeen();
    }
  }

  private maybeShowThemeCoach(): void {
    if (!this.themeCoachEl || !this.themeTriggerBtn || hasSeenThemeHint()) return;
    this.coachShowTimer = window.setTimeout(() => {
      if (!this.themeCoachEl || !this.themeTriggerBtn || hasSeenThemeHint()) return;
      const caret = this.themeCoachEl.querySelector<HTMLElement>('.theme-coach-caret');
      this.themeCoachEl.hidden = false;
      this.anchorToThemeTrigger(this.themeCoachEl, caret);
      this.coachHideTimer = window.setTimeout(() => {
        this.dismissThemeCoach();
      }, 10000);
    }, 450);
  }

  private renderTicks(): void {
    const maxDay = Math.max(1, this.store.graph.maxDay);
    this.dayInput.max = String(maxDay);
    const tickLabels = new Set<number>([1, maxDay]);
    if (maxDay >= 7) tickLabels.add(7);
    if (maxDay >= 14) tickLabels.add(14);
    if (maxDay >= 21) tickLabels.add(21);
    if (maxDay > 28) {
      tickLabels.add(Math.round(maxDay * 0.33));
      tickLabels.add(Math.round(maxDay * 0.66));
    }

    this.ticksEl.innerHTML = Array.from({ length: maxDay }, (_, i) => {
      const d = i + 1;
      const major = tickLabels.has(d);
      const pct = maxDay === 1 ? 0 : ((d - 1) / (maxDay - 1)) * 100;
      const extraStyle = maxDay === 1 ? ';margin-left:7px' : '';
      return `<span class="tick${major ? ' major' : ''}" style="left:${pct}%${extraStyle}">${major ? `<em>Day ${d}</em>` : ''}</span>`;
    }).join('');
  }

  private setRangeProgress(input: HTMLInputElement): void {
    const min = Number(input.min);
    const max = Number(input.max);
    const val = Number(input.value);
    const pct = ((val - min) / Math.max(1, max - min)) * 100;
    input.style.setProperty('--pos', `${pct}%`);
  }

  private itemHtml(entity: MapEntity, sub = ''): string {
    const col = this.store.getColor(entity);
    return `
      <button type="button" class="item" data-id="${entity.id}">
        ${dot(col)}
        <span>${esc(entity.title)}${sub ? `<small>${esc(sub)}</small>` : ''}</span>
        ${svg('right')}
      </button>
    `;
  }

  private togglePopover(target?: 'browse' | 'decay' | 'modes' | 'themes' | 'loops' | 'diag'): void {
    if (target) {
      this.dismissThemeCoach();
    }
    const map: Record<'browse' | 'decay' | 'modes' | 'themes' | 'loops' | 'diag', HTMLElement | null> = {
      browse: this.browsePop,
      decay: this.decayPop,
      modes: this.modePop,
      themes: this.themePop,
      loops: this.loopsPop,
      diag: this.diagPop,
    };
    for (const name of ['browse', 'decay', 'modes', 'themes', 'loops', 'diag'] as const) {
      const el = map[name];
      if (!el) continue;
      el.hidden = name === target ? !el.hidden : true;
    }
    if (target === 'themes' && this.themePop && !this.themePop.hidden) {
      this.anchorToThemeTrigger(this.themePop);
    }
    if (target === 'loops' && this.loopsPop && !this.loopsPop.hidden) {
      this.renderLoopsPopover();
    }
    if (target === 'diag' && this.diagPop && !this.diagPop.hidden) {
      this.renderDiagnosticsPopover();
    }
    if (this.modeTriggerBtn) {
      this.modeTriggerBtn.setAttribute('aria-expanded', String(!this.modePop.hidden));
    }
    if (this.themeTriggerBtn && this.themePop) {
      this.themeTriggerBtn.setAttribute('aria-expanded', String(!this.themePop.hidden));
    }
    if (this.loopsBtn && this.loopsPop) {
      this.loopsBtn.setAttribute('aria-expanded', String(!this.loopsPop.hidden));
    }
    if (this.diagBtn && this.diagPop) {
      this.diagBtn.setAttribute('aria-expanded', String(!this.diagPop.hidden));
    }
  }

  private notify(title: string, body = '', duration = 3600): void {
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastEl.hidden = false;
    this.toastEl.innerHTML = `
      <div class="between">
        <b>${esc(title)}</b>
        <button type="button" class="icon" id="toast-dismiss" aria-label="Dismiss">${svg('close')}</button>
      </div>
      ${body ? `<pre class="mono">${esc(body)}</pre>` : ''}
    `;
    this.toastEl.querySelector('#toast-dismiss')?.addEventListener('click', () => {
      this.toastEl.hidden = true;
    });
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.hidden = true;
    }, duration);
  }

  private renderChatPills(): void {
    if (!this.chatPillsEl) return;
    if (!this.attachedPills.length) {
      this.chatPillsEl.hidden = true;
      this.chatPillsEl.innerHTML = '';
      return;
    }
    this.chatPillsEl.hidden = false;
    this.chatPillsEl.innerHTML = this.attachedPills
      .map(
        (p) => `
        <span class="chat-pill">
          ${dot(p.color)}
          <span>${esc(p.title)}</span>
          <small>${p.filesCount} file${p.filesCount === 1 ? '' : 's'}</small>
          <button type="button" data-remove-pill="${esc(p.id)}" aria-label="Remove ${esc(p.title)}">&times;</button>
        </span>
      `,
      )
      .join('');
    this.chatPillsEl.querySelectorAll<HTMLButtonElement>('[data-remove-pill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.removePill!;
        this.attachedPills = this.attachedPills.filter((item) => item.id !== id);
        this.renderChatPills();
      });
    });
  }

  private setChatSplit(open: boolean): void {
    if (!this.chatPane || !this.chatSplitBtn || !this.chatSplitLabel) return;
    this.explorerEl.classList.toggle('is-split', open);
    this.chatPane.hidden = !open;
    this.chatSplitBtn.setAttribute('aria-pressed', String(open));
    this.chatSplitLabel.textContent = open ? 'Hide agent chat' : 'Show agent chat';
    requestAnimationFrame(() => {
      this.scene.resize();
      if (this.store.selectedId) this.scene.flyTo(this.store.selectedId, true);
    });
  }

  private notifyAttachedContext(entity: MapEntity): void {
    const payload = this.store.buildContextPayload(entity);
    if (this.adapter.mode === 'mcp-app' && this.adapter.onAttachContext) {
      Promise.resolve(this.adapter.onAttachContext(entity, payload))
        .then(() => {
          this.notify('Attached to next prompt', `${entity.title}\nReady in your Antigravity composer.`);
        })
        .catch((err) => {
          this.notify('Could not attach context', err instanceof Error ? err.message : String(err));
        });
      return;
    }

    const snap = this.store.getSnapshot(entity);
    const isFeat = isFeatureEntity(snap);
    const list = isFeat
      ? this.store.getMembers(snap.id).map((m) => this.store.getConversationSnapshot(m))
      : [snap];
    const filesCount = new Set(list.flatMap((a) => a.filesTouched)).size;
    const color = this.store.getColor(snap);

    if (!this.attachedPills.some((p) => p.id === snap.id)) {
      this.attachedPills.push({ id: snap.id, title: snap.title, color, filesCount });
      this.renderChatPills();
    }

    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    const splitOpen = this.explorerEl.classList.contains('is-split') && window.innerWidth > 1090;

    this.toastEl.hidden = false;
    this.toastEl.innerHTML = `
      <div class="between">
        <b>Attached to your next prompt</b>
        <button type="button" class="icon" id="toast-dismiss" aria-label="Dismiss">${svg('close')}</button>
      </div>
      <div class="toast-composer">
        <span class="chat-pill is-preview">
          ${dot(color)}
          <span>${esc(snap.title)}</span>
          <small>${filesCount} file${filesCount === 1 ? '' : 's'}</small>
        </span>
        <div class="toast-composer-bar">
          <span>Continue from this thread...</span>
          <span class="toast-send-dot" aria-hidden="true">↑</span>
        </div>
      </div>
      <div class="toast-footer">
        ${splitOpen ? '<span class="toast-hint">Added to Agent Chat composer ←</span>' : '<button type="button" class="toast-link" id="toast-open-split">Preview in Chat view →</button>'}
      </div>
      <details class="payload-details">
        <summary>Inspect MCP payload</summary>
        <pre class="mono">${esc(payload)}</pre>
      </details>
    `;
    this.toastEl.querySelector('#toast-dismiss')?.addEventListener('click', () => {
      this.toastEl.hidden = true;
    });
    this.toastEl.querySelector('#toast-open-split')?.addEventListener('click', () => {
      this.setChatSplit(true);
      this.toastEl.hidden = true;
    });
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.hidden = true;
    }, 11000);
  }

  private openModal(title: string, contentHtml: string): void {
    this.togglePopover();
    this.modalEl.innerHTML = `
      <div class="between">
        <h2>${esc(title)}</h2>
        <button type="button" class="icon" id="modal-cancel" aria-label="Close dialog">${svg('close')}</button>
      </div>
      ${contentHtml}
    `;
    this.modalEl.querySelector('#modal-cancel')?.addEventListener('click', () => {
      this.modalEl.close();
    });
    this.modalEl.showModal();
  }

  private stopReplay(): void {
    this.store.setPlaying(false);
    if (this.playTimer !== null) {
      clearTimeout(this.playTimer);
      this.playTimer = null;
    }
  }

  private scheduleReplay(): void {
    if (this.playTimer !== null) clearTimeout(this.playTimer);
    if (!this.store.playing) return;
    this.playTimer = window.setTimeout(() => {
      const next = Math.min(this.store.day + 1, this.store.graph.maxDay);
      this.store.setDay(next);
      if (next >= this.store.graph.maxDay) {
        this.stopReplay();
        this.refresh();
      } else {
        this.scheduleReplay();
      }
    }, 820 / this.store.playbackRate);
  }

  private renderAttentionStrip(): void {
    if (!this.attentionStripEl) return;
    if (!this.store.showGuardrails) {
      this.attentionStripEl.hidden = true;
      this.attentionStripEl.innerHTML = '';
      this.renderLensCard(null);
      return;
    }
    const guardrails = this.store.getGuardrails();
    if (this.store.activeLens && !guardrails.byLens[this.store.activeLens]) {
      this.store.activeLens = null;
    }

    const attnColors = getAttentionColors(this.store.theme);
    const pills = guardrails.stripInsights;

    if (pills.length === 0) {
      this.attentionStripEl.hidden = true;
      this.attentionStripEl.innerHTML = '';
      this.renderLensCard(null);
      return;
    }

    this.attentionStripEl.hidden = false;
    this.attentionStripEl.innerHTML = pills
      .map((insight) => {
        const active = this.store.activeLens === insight.lens;
        const color = attnColors[insight.lens];
        return `<button type="button" class="attn-pill attn-${insight.lens}${active ? ' is-active' : ''}" data-lens="${insight.lens}" aria-pressed="${active ? 'true' : 'false'}" title="${esc(insight.headline)}"><span class="attn-dot" style="background:${color};--dot-glow:${color}" aria-hidden="true"></span><span>${esc(insight.pillLabel)}</span></button>`;
      })
      .join('');

    const activeInsight =
      !this.store.highlightedFile && this.store.activeLens
        ? (guardrails.byLens[this.store.activeLens] ?? null)
        : null;
    this.renderLensCard(activeInsight);
  }

  private renderLensCard(insight: GuardrailInsight | null): void {
    if (!this.lensCardEl) return;
    if (!insight) {
      this.lensCardEl.hidden = true;
      this.lensCardEl.innerHTML = '';
      return;
    }

    const color = getAttentionColors(this.store.theme)[insight.lens];
    this.lensCardEl.hidden = false;
    this.lensCardEl.innerHTML = `
      <div class="lens-card-head">
        <span class="lens-card-title">
          <span class="attn-dot" style="background:${color};--dot-glow:${color}" aria-hidden="true"></span>
          <span>${esc(insight.headline)}</span>
        </span>
        <button type="button" class="lens-card-close" data-guardrail-close aria-label="Dismiss">${svg('close')}</button>
      </div>
      <p class="lens-card-detail">${esc(insight.detail)}</p>
      <div class="lens-card-actions">
        <button type="button" class="lens-card-cta" data-guardrail-action="${esc(insight.id)}">${esc(insight.actionLabel)}</button>
        <button type="button" class="lens-card-snooze" data-guardrail-snooze="${esc(insight.snoozeKey)}">Snooze</button>
      </div>
    `;

    this.lensCardEl.querySelector('[data-guardrail-close]')?.addEventListener('click', () => {
      this.store.setActiveLens(null);
    });
    this.lensCardEl.querySelector('[data-guardrail-snooze]')?.addEventListener('click', () => {
      this.store.snoozeGuardrail(insight.snoozeKey);
      this.notify('Tip snoozed', 'Hidden for 7 days. Restore anytime in Settings.');
    });
    this.lensCardEl.querySelector('[data-guardrail-action]')?.addEventListener('click', () => {
      this.handleGuardrailAction(insight);
    });
  }

  private handleGuardrailAction(insight: GuardrailInsight): void {
    if (insight.actionKind === 'branch-chat') {
      const parent =
        this.store.getConversation(insight.affectedConvIds[0]) ??
        this.store.getCurrentConversation() ??
        this.store.graph.conversations.find((c) => !this.store.isDead(c));
      if (parent) {
        this.store.setActiveLens(null);
        this.openBranchModal(parent, `Follow-up · ${parent.title}`, 'feature');
      }
      return;
    }

    if (this.adapter.mode === 'mcp-app' && this.adapter.onGuardrailAction) {
      Promise.resolve(this.adapter.onGuardrailAction(insight))
        .then(() => {
          this.notify('Prompt sent to chat composer', insight.actionLabel);
        })
        .catch((err) => {
          this.notify('Could not send prompt', err instanceof Error ? err.message : String(err));
        });
      return;
    }

    // Web-demo preview: drop into split chat composer preview
    const color = getAttentionColors(this.store.theme)[insight.lens];
    const pillId = `guardrail-${insight.lens}`;
    if (!this.attachedPills.some((p) => p.id === pillId)) {
      this.attachedPills.push({
        id: pillId,
        title: insight.actionLabel,
        color,
        filesCount: insight.affectedFiles.length,
      });
      this.renderChatPills();
    }
    this.setChatSplit(true);
    this.notify('Prompt preview added', insight.promptText, 7000);
  }

  private renderLegend(): void {
    const roleColors = getRoleColors(this.store.theme);
    this.legendEl.innerHTML = ALL_LEGEND_ROLES.map((role) => {
      const active =
        role === 'ghost' ? this.store.showGraves : this.store.roleFilters[role];
      return `
        <button
          type="button"
          class="legend-btn${active ? '' : ' is-off'}"
          data-legend-role="${role}"
          aria-pressed="${active}"
          title="Toggle ${ROLE_LABELS[role]}"
        >
          ${dot(roleColors[role])}
          <span>${LEGEND_SHORT_LABELS[role]}</span>
        </button>
      `;
    }).join('');
  }

  private hideHoverCard(): void {
    if (!this.hoverCardEl) return;
    this.hoverCardEl.hidden = true;
    this.hoverCardEl.setAttribute('aria-hidden', 'true');
  }

  private renderHoverCard(): void {
    if (!this.hoverCardEl) return;
    const hoveredId = this.store.hoveredId;
    if (!hoveredId || this.store.playing || this.hoverMedia.matches) {
      this.hideHoverCard();
      return;
    }

    const entity = this.store.getEntity(hoveredId);
    if (!entity || !this.store.isVisible(entity)) {
      this.hideHoverCard();
      return;
    }

    const pt = this.scene.getEntityScreenPoint(entity.id);
    if (!pt) {
      this.hideHoverCard();
      return;
    }

    const snap = this.store.getSnapshot(entity);
    const isFeat = isFeatureEntity(snap);
    const list = isFeat
      ? this.store.getMembers(snap.id).map((m) => this.store.getConversationSnapshot(m))
      : [snap];
    const files = [...new Set(list.flatMap((a) => a.filesTouched))];
    const allWorkspaceFiles = this.store.graph.conversations.flatMap((c) => c.filesTouched);
    const ctx = analyzeSpatialContext(files, {
      projectName: this.store.config.projectName,
      allWorkspaceFiles,
    });
    const sharedCount = files.filter((f) => this.store.getFileCoTouchCount(f) > 1).length;

    const minCreated = list.length ? Math.min(...list.map((a) => a.createdDay)) : this.store.day;
    const maxTouched = list.length
      ? Math.min(this.store.day, Math.max(...list.map((a) => a.lastTouchedDay)))
      : this.store.day;
    const dates = getEntityDateRange(list);
    const dateLabel = formatDateRange({
      createdAt: dates.createdAt,
      lastTouchedAt: dates.lastTouchedAt,
      minDay: minCreated,
      maxDay: maxTouched,
      maxGraphDay: this.store.graph.maxDay,
    });

    const parentFeat = !isFeat ? this.store.getFeature(snap.featureId) : undefined;
    const eyebrow = isFeat
      ? `Feature platform · ${list.length} ${list.length === 1 ? 'thread' : 'threads'}`
      : parentFeat?.title ?? 'Standalone conversation';

    const layerColors = getLayerColors(this.store.theme);
    const layerHtml = ctx.layers.length > 0
      ? `
        <div class="hc-layer-bar" aria-hidden="true">
          ${ctx.layers
            .map(
              (l) =>
                `<span style="flex:${l.count};background:${layerColors[l.layer]}"></span>`,
            )
            .join('')}
        </div>
        <div class="hc-layers">
          ${ctx.layers
            .slice(0, 3)
            .map(
              (l) =>
                `<span class="hc-layer-pill">${dot(layerColors[l.layer])}${esc(l.label)} <b>${l.pct}%</b></span>`,
            )
            .join('')}
        </div>
      `
      : '';

    const bodyHtml = ctx.areas.length > 0
      ? `
        <div class="hc-areas">
          ${ctx.areas
            .slice(0, 3)
            .map((a) => `<span class="hc-area-chip">${esc(a.name)} · ${a.count}</span>`)
            .join('')}
        </div>
      `
      : `<p class="hc-snippet">${esc(this.store.getSummary(snap))}</p>`;

    const accentColor = this.store.getColor(snap);
    this.hoverCardEl.innerHTML = `
      <div class="hc-eyebrow">${dot(accentColor)}<span>${esc(eyebrow)}</span></div>
      <div class="hc-title">${esc(snap.title)}</div>
      ${layerHtml}
      ${bodyHtml}
      <div class="hc-footer">
        <span>${esc(dateLabel)}</span>
        <span class="hc-sep" aria-hidden="true">·</span>
        <span>${files.length} file${files.length === 1 ? '' : 's'}</span>
        ${sharedCount > 0 ? `<span class="hc-shared">${sharedCount} shared</span>` : ''}
      </div>
    `;

    this.hoverCardEl.hidden = false;
    this.hoverCardEl.setAttribute('aria-hidden', 'false');

    const mainEl = this.hoverCardEl.parentElement;
    const stageW = mainEl?.clientWidth ?? window.innerWidth;
    const stageH = mainEl?.clientHeight ?? window.innerHeight;
    const cardW = this.hoverCardEl.offsetWidth || 268;
    const cardH = this.hoverCardEl.offsetHeight || 128;

    const drawerOpen =
      this.drawerEl.classList.contains('open') && window.innerWidth > 680;
    const rightReserve = drawerOpen ? this.drawerEl.offsetWidth + 24 : 68;
    const dockEl = document.getElementById('timeline');
    const bottomReserve = (dockEl?.offsetHeight || 68) + 28;
    const topReserve = 56;
    const edgePad = 12;

    const anchorY = pt.topY !== undefined ? pt.topY : pt.y;
    let left = pt.x + 22;
    if (left + cardW > stageW - rightReserve) {
      left = pt.x - cardW - 22;
    }
    const maxLeft = Math.max(edgePad, stageW - rightReserve - cardW);
    left = Math.max(edgePad, Math.min(maxLeft, left));

    let top = anchorY - Math.round(cardH * 0.35) - 10;
    const maxTop = Math.max(topReserve, stageH - bottomReserve - cardH);
    top = Math.max(topReserve, Math.min(maxTop, top));

    this.hoverCardEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  private refresh(): void {
    if (!this.store.hoveredId || this.store.playing || this.hoverMedia.matches) {
      this.hideHoverCard();
    }

    if (this.store.selectedId !== this.lastSelectedId) {
      this.activeAreaFilter = null;
      this.lastSelectedId = this.store.selectedId;
    }

    const counts = this.store.getCounts();
    const day = this.store.day;
    const maxDay = Math.max(1, this.store.graph.maxDay);

    $('project-label').textContent = this.store.config.projectName;
    if (this.modeBadgeEl) {
      const isLive = this.store.meta.mode === 'live';
      const isRepo = this.store.meta.storageMode === 'repo' && this.store.meta.isGitRepo;
      this.modeBadgeEl.classList.toggle('is-live', isLive && isRepo);
      this.modeBadgeEl.classList.toggle('is-local', isLive && !isRepo);
      this.modeBadgeEl.textContent = isLive
        ? isRepo
          ? 'Live · repo'
          : 'Live · local'
        : 'Sample';
    }

    if (Number(this.dayInput.max) !== maxDay) {
      this.renderTicks();
    }

    this.statsEl.innerHTML = `
      <span class="live${day < maxDay ? ' past' : ''}">${day === maxDay ? 'Live' : `Day ${day}`}</span>
      <span><b>${counts.features}</b> feature${counts.features === 1 ? '' : 's'}</span>
      <i></i>
      <span><b>${counts.conversations}</b> conversation${counts.conversations === 1 ? '' : 's'}</span>
      <i></i>
      <span><b>${counts.links}</b> links</span>
    `;

    this.renderAttentionStrip();

    // Update Product/Layers lens toggle and Open Loops badge
    this.lensToggleEl?.querySelectorAll<HTMLButtonElement>('[data-lens-mode]').forEach((btn) => {
      const active = btn.dataset.lensMode === this.store.lensMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const activeLoopsCount = this.store.getOpenLoops('active').length;
    if (this.loopsBadge) {
      this.loopsBadge.hidden = activeLoopsCount === 0;
      this.loopsBadge.textContent = activeLoopsCount > 0 ? String(activeLoopsCount) : '';
    }
    if (this.loopsPop && !this.loopsPop.hidden) {
      this.renderLoopsPopover();
    }
    if (this.diagPop && !this.diagPop.hidden) {
      this.renderDiagnosticsPopover();
    }
    this.renderLiveSettings();

    // Active file highlight filter pill
    if (this.store.highlightedFile) {
      this.filePill.hidden = false;
      this.filePillName.textContent = this.store.highlightedFile;
    } else {
      this.filePill.hidden = true;
    }

    if (this.subagentsBtn) {
      this.subagentsBtn.hidden = counts.subagents === 0;
      this.subagentsBtn.setAttribute('aria-checked', String(this.store.showSubagents));
    }
    if (this.subagentCountEl) {
      this.subagentCountEl.textContent = counts.subagents > 0 ? String(counts.subagents) : '';
    }
    this.gravesBtn.setAttribute('aria-checked', String(this.store.showGraves));
    this.guardrailsToggleBtn?.setAttribute('aria-checked', String(this.store.showGuardrails));

    const isSingleDay = maxDay <= 1;
    this.dayInput.value = String(day);
    this.dayInput.disabled = isSingleDay;
    this.setRangeProgress(this.dayInput);
    this.dayText.innerHTML = isSingleDay
      ? `Today <span>/ Day 1</span>`
      : `Day ${day} <span>/ ${maxDay}</span>`;

    Array.from(this.ticksEl.children).forEach((el, i) => {
      el.classList.toggle('passed', i < day);
    });

    (this.playBtn as HTMLButtonElement).disabled = isSingleDay;
    this.speedSelect.disabled = isSingleDay;
    this.playBtn.innerHTML = svg(this.store.playing ? 'pause' : 'play');
    const playLabel = isSingleDay
      ? 'Single-day workspace'
      : this.store.playing
        ? 'Pause timeline'
        : 'Play timeline';
    this.playBtn.title = playLabel;
    this.playBtn.setAttribute('aria-label', playLabel);

    const MODE_META: Record<ViewGranularity, { icon: string; label: string }> = {
      hybrid: { icon: 'layers', label: 'Hybrid' },
      conversations: { icon: 'chat', label: 'Conversations' },
      features: { icon: 'box', label: 'Features' },
    };
    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      const on = btn.dataset.mode === this.store.mode;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
    });
    if (this.modeTriggerIcon) {
      this.modeTriggerIcon.innerHTML = svg(MODE_META[this.store.mode].icon);
    }
    if (this.modeTriggerBtn) {
      this.modeTriggerBtn.title = `View mode: ${MODE_META[this.store.mode].label}`;
    }

    this.timelineEl.classList.toggle('is-playing', this.store.playing);
    this.timelineEl.classList.toggle('is-past', day < maxDay);
    this.timelineEl.classList.toggle('is-single-day', isSingleDay);

    const hasRoleFilter = Object.values(this.store.roleFilters).some((v) => !v);
    this.baseEl.classList.toggle('has-filter', hasRoleFilter);

    if (this.tuneBadgeEl) {
      const nonDefault =
        !this.store.showGraves || this.store.showSubagents || !this.store.showGuardrails;
      this.tuneBadgeEl.hidden = !nonDefault;
    }

    this.idleInput.value = String(this.store.dormantDays);
    this.fadeInput.value = String(this.store.ghostDays);
    this.setRangeProgress(this.idleInput);
    this.setRangeProgress(this.fadeInput);
    this.idledOut.textContent = `${this.store.dormantDays} ${this.store.dormantDays === 1 ? 'day' : 'days'}`;
    this.fadedOut.textContent = `${this.store.ghostDays} days`;
    this.decayCount.textContent = `${counts.dormant} dormant · ${counts.ghost} auto-ghosted · ${counts.killed} killed`;
    if (this.resetSnoozesBtn) {
      const snoozedCount = this.store.showGuardrails ? this.store.getSnoozedCount() : 0;
      this.resetSnoozesBtn.hidden = snoozedCount === 0;
      if (snoozedCount > 0) {
        this.resetSnoozesBtn.textContent = `Restore snoozed tips (${snoozedCount})`;
      }
    }

    // Feature browser popover with calm Scope Balance bar
    const visibleFeatures = this.store.graph.features.filter((f) =>
      this.store.isVisible(f),
    );
    const scopeBal = this.store.getScopeBalance();
    const scopeColors = getRoleColors(this.store.theme);
    let scopeBalanceHtml = '';
    if (scopeBal.totalFeatures > 0) {
      const parts: string[] = [];
      if (scopeBal.originalCount > 0) {
        parts.push(`${scopeBal.originalCount} original scope`);
      }
      if (scopeBal.addedCount > 0) {
        parts.push(`+${scopeBal.addedCount} added`);
      }
      if (scopeBal.experimentCount > 0) {
        parts.push(`${scopeBal.experimentCount} experiment${scopeBal.experimentCount === 1 ? '' : 's'}`);
      } else if (scopeBal.experimentThreads > 0) {
        parts.push(`${scopeBal.experimentThreads} experiment thread${scopeBal.experimentThreads === 1 ? '' : 's'}`);
      }
      scopeBalanceHtml = `
        <div class="scope-balance" aria-label="Scope balance">
          <div class="scope-balance-bar" aria-hidden="true">
            ${scopeBal.originalCount > 0 ? `<span style="flex:${scopeBal.originalCount};background:${scopeColors.pillar}"></span>` : ''}
            ${scopeBal.addedCount > 0 ? `<span style="flex:${scopeBal.addedCount};background:${scopeColors.feature}"></span>` : ''}
            ${scopeBal.experimentCount > 0 ? `<span style="flex:${scopeBal.experimentCount};background:${scopeColors.spike}"></span>` : ''}
          </div>
          <div class="scope-balance-text">${esc(parts.join(' · '))}</div>
        </div>
      `;
    }

    const isLiveMode = this.store.meta.mode === 'live';
    const sourcePathLabel =
      this.store.meta.storagePath ||
      (isLiveMode ? `.yakscope/graph.json · ${this.store.config.storageMode}` : '.yakscope/graph.json · sample');
    const warningsHtml =
      this.store.meta.warnings.length > 0
        ? `<div class="warning-banner">${this.store.meta.warnings.map((w) => esc(w)).join('<br>')}</div>`
        : '';
    const toggleBtnHtml =
      this.adapter.mode === 'mcp-app' && this.adapter.onToggleSample
        ? `<div class="browse-footer">
             <button type="button" class="action" id="toggle-sample-btn">${isLiveMode ? 'Preview Daytrip sample map' : 'Return to live workspace'}</button>
           </div>`
        : '';

    this.browsePop.innerHTML = `
      <h3>${esc(this.store.config.projectName)}${isLiveMode ? '' : ' (Sample)'} · Day ${day}</h3>
      <span class="repo-meta">${esc(sourcePathLabel)}</span>
      ${scopeBalanceHtml}
      ${warningsHtml}
      ${visibleFeatures.length
        ? visibleFeatures
            .map((f) => {
              const st = this.store.getEffectiveStatus(f);
              const statusText = st === 'hidden' ? 'Hidden' : STATUS_LABELS[st];
              const memberCount = this.store.getMembers(f.id).length;
              return this.itemHtml(
                f,
                `${statusText} · ${memberCount} ${memberCount === 1 ? 'thread' : 'threads'}`,
              );
            })
            .join('')
        : '<p style="margin:8px">No conversations in this view yet.</p>'
      }
      ${toggleBtnHtml}
    `;
    this.browsePop.querySelector('#toggle-sample-btn')?.addEventListener('click', () => {
      this.togglePopover();
      this.adapter.onToggleSample?.(isLiveMode);
    });

    this.renderLegend();

    if (this.store.selectedId) {
      const ent = this.store.getEntity(this.store.selectedId);
      if (ent && this.store.isVisible(ent)) {
        this.drawerEl.classList.add('open');
        this.drawerEl.setAttribute('aria-hidden', 'false');
        this.renderInspector(ent);
        if (this.store.hoveredId && !this.store.playing && !this.hoverMedia.matches) {
          this.renderHoverCard();
        }
        return;
      }
    }
    this.drawerEl.classList.remove('open');
    this.drawerEl.setAttribute('aria-hidden', 'true');
    if (this.store.hoveredId && !this.store.playing && !this.hoverMedia.matches) {
      this.renderHoverCard();
    }
  }

  private renderInspector(entity: MapEntity, preserveScroll = false): void {
    const prevScroll = preserveScroll ? this.detailEl.scrollTop : 0;
    const snap = this.store.getSnapshot(entity);
    const isFeat = isFeatureEntity(snap);
    const list = isFeat
      ? this.store.getMembers(snap.id).map((m) => this.store.getConversationSnapshot(m))
      : [snap];
    const neigh = this.store.getRelated(snap.id);
    const files = [...new Set(list.flatMap((a) => a.filesTouched))];
    const allWorkspaceFiles = this.store.graph.conversations.flatMap((c) => c.filesTouched);
    const ctx = analyzeSpatialContext(files, {
      projectName: this.store.config.projectName,
      allWorkspaceFiles,
    });

    if (this.activeAreaFilter && !ctx.areas.some((a) => a.name === this.activeAreaFilter)) {
      this.activeAreaFilter = null;
    }

    const commits = list.reduce((sum, a) => sum + a.commitsCount, 0);
    const st = this.store.getEffectiveStatus(snap);
    const statusText = st === 'hidden' ? 'Hidden' : STATUS_LABELS[st];
    const role = this.store.getEffectiveRole(snap);
    const col = this.store.getColor(snap);
    const dead = this.store.isDead(snap);

    const badge = (text: string, color = ''): string =>
      `<span${color ? ` style="color:${color}"` : ''}>${esc(text)}</span>`;

    const parentFeat = !isFeat ? this.store.getFeature(snap.featureId) : undefined;
    this.kindEl.textContent = isFeat
      ? 'Feature overview'
      : parentFeat?.title ?? 'Standalone conversation';

    const minCreated = list.length ? Math.min(...list.map((a) => a.createdDay)) : this.store.day;
    const maxTouched = list.length
      ? Math.min(this.store.day, Math.max(...list.map((a) => a.lastTouchedDay)))
      : this.store.day;
    const dates = getEntityDateRange(list);
    const dateLabel = formatDateRange({
      createdAt: dates.createdAt,
      lastTouchedAt: dates.lastTouchedAt,
      minDay: minCreated,
      maxDay: maxTouched,
      maxGraphDay: this.store.graph.maxDay,
    });
    const isLiveNonGit = this.store.meta.mode === 'live' && !this.store.meta.isGitRepo;
    const repoMetaText = isLiveNonGit
      ? `Local workspace · ${files.length} file${files.length === 1 ? '' : 's'}`
      : `${commits} commit${commits === 1 ? '' : 's'}${this.store.day < this.store.graph.maxDay ? ' total' : ''}`;

    const rawSummary = this.store.getSummary(snap).trim();
    const isAutoSummary = !rawSummary || /^auto-grouped from\b/i.test(rawSummary);
    const displaySummary = files.length > 0 && isAutoSummary ? ctx.strategicSummary : rawSummary;

    const roleColors = getRoleColors(this.store.theme);
    const layerColors = getLayerColors(this.store.theme);
    const attnColors = getAttentionColors(this.store.theme);
    const light = isLightTheme(this.store.theme);
    const guardrails = this.store.getGuardrails();
    const entityGuardrail = this.store.getGuardrailForEntity(snap);
    const isOriginalScope = isFeat
      ? snap.originalScope !== undefined
        ? snap.originalScope
        : snap.role === 'pillar'
      : false;

    let html = `
      <div class="inspector-title-row">
        <h2>${esc(snap.title)}</h2>
        ${this.store.day === this.store.graph.maxDay && !(isFeat && snap.isLayerPlatform)
          ? `<button type="button" class="rename-btn" id="rename-entity-btn" title="Rename" aria-label="Rename ${esc(snap.title)}">✎</button>`
          : ''
        }
      </div>
      <div class="badges">
        ${badge(ROLE_LABELS[role], col)}
        ${badge(statusText, dead ? roleColors.ghost : light ? '#0d7a5f' : '#86e3c3')}
        ${!isFeat && snap.workCategory ? badge(WORK_CATEGORY_LABELS[snap.workCategory], '#bba2ff') : ''}
        ${!isFeat && snap.implementationStage ? badge(STAGE_LABELS[snap.implementationStage], '#63dff5') : ''}
        ${isFeat
          ? badge(`${list.length} ${list.length === 1 ? 'thread' : 'threads'}`)
          : badge(TOOL_LABELS[snap.sourceTool]) + badge(st === 'shipped' ? 'Merged' : 'Unmerged')
        }
      </div>
    `;

    if (!isFeat && (snap.intent || snap.reportedImpact)) {
      html += `
        <div class="intent-box">
          ${snap.intent ? `<div><b>Intent:</b> ${esc(snap.intent)}</div>` : ''}
          ${snap.reportedImpact ? `<div><b>Impact:</b> ${esc(snap.reportedImpact)}</div>` : ''}
        </div>
      `;
    }

    if (isFeat && !snap.isLayerPlatform && this.store.day === this.store.graph.maxDay) {
      html += `
        <div class="scope-toggle-row">
          <button type="button" class="scope-toggle-btn${isOriginalScope ? ' is-on' : ''}" id="toggle-original-scope" aria-pressed="${isOriginalScope ? 'true' : 'false'}">
            ${isOriginalScope ? 'Original scope ✓' : 'Mark as original scope'}
          </button>
        </div>
      `;
    }

    if (!isFeat) {
      html += `<div class="row branch">${svg('branch')}<code>${esc(snap.gitBranch)}</code></div>`;
      if (this.store.day === this.store.graph.maxDay && this.store.lensMode === 'product') {
        const workOpts = (['feature', 'supporting', 'side', 'admin'] as WorkCategory[])
          .map((cat) => `<option value="${cat}"${snap.workCategory === cat ? ' selected' : ''}>${WORK_CATEGORY_LABELS[cat]}</option>`)
          .join('');
        html += `
          <div class="feature-assign-row">
            <label for="work-category-select">Category</label>
            <select id="work-category-select" class="feature-select">
              <option value=""${!snap.workCategory ? ' selected' : ''}>Unclassified</option>
              ${workOpts}
            </select>
          </div>
        `;
      }
      if (this.adapter.mode === 'mcp-app' && this.store.meta.mode === 'live' && this.store.day === this.store.graph.maxDay) {
        const featOptions = this.store.getProductFeatures()
          .map(
            (f) =>
              `<option value="${esc(f.id)}"${snap.featureId === f.id ? ' selected' : ''}>${esc(f.title)}</option>`,
          )
          .join('');
        html += `
          <div class="feature-assign-row">
            <label for="feature-select">Feature group</label>
            <select id="feature-select" class="feature-select">
              <option value=""${!snap.featureId ? ' selected' : ''}>Standalone</option>
              ${featOptions}
              <option value="__new__">+ New feature…</option>
            </select>
          </div>
        `;
      }
    }

    html += `
      <p class="inspector-meta">${esc(dateLabel)} &nbsp;·&nbsp; ${esc(repoMetaText)}</p>
      <p>${esc(displaySummary)}</p>
    `;

    if (snap.promotedDay !== undefined && snap.promotedDay <= this.store.day && !dead) {
      html += `<div class="call">Promoted to core on Day ${snap.promotedDay}.</div>`;
    }

    if (st === 'killed') {
      const tomb = snap.tombstone || list.find((a) => a.tombstone)?.tombstone || 'Manually pruned.';
      html += `<div class="call" style="border-color:#93a1b6"><b>Tombstone · Day ${snap.killedDay ?? this.store.day}</b><br>${esc(tomb)}</div>`;
    }

    if (entityGuardrail) {
      const gColor = attnColors[entityGuardrail.lens];
      html += `
        <div class="guardrail-call" style="--guardrail-accent:${gColor}">
          <div class="guardrail-call-title">${esc(entityGuardrail.headline)}</div>
          <p class="guardrail-call-detail">${esc(entityGuardrail.detail)}</p>
          <div class="guardrail-call-actions">
            <button type="button" class="lens-card-cta" id="inspector-guardrail-action">${esc(entityGuardrail.actionLabel)}</button>
            <button type="button" class="lens-card-snooze" id="inspector-guardrail-snooze">Snooze</button>
          </div>
        </div>
      `;
    }

    const canOpenFile = this.adapter.canOpenFile?.() ?? false;
    const renderFileRow = (
      fullPath: string,
      displayBase: string,
      layer?: StackLayer,
      showSplitTag = false,
    ): string => {
      const co = this.store.getFileCoTouchCount(fullPath);
      const active = this.store.highlightedFile === fullPath;
      const dotColor = layer ? layerColors[layer] : light ? '#64708a' : '#8695b0';
      const hotspot = showSplitTag ? guardrails.refactorHotspots.get(fullPath) : undefined;
      const splitBadge = hotspot
        ? `<span class="file-split-badge" title="${esc(hotspot.reason)}">Split?</span>`
        : '';
      const openBtn = canOpenFile
        ? `<button type="button" class="file-open-btn" data-open-file="${esc(fullPath)}" title="Open ${esc(fullPath)} in side pane" aria-label="Open ${esc(fullPath)}">↗</button>`
        : '';
      return `
        <div class="file-row">
          <button type="button" class="file-row-btn${active ? ' is-active' : ''}" data-file="${esc(fullPath)}" title="${esc(fullPath)}">
            ${dot(dotColor)}
            <span class="file-row-name">${esc(displayBase)}</span>
            ${splitBadge}
            ${co > 1 ? `<span class="file-co-badge">×${co}</span>` : ''}
          </button>
          ${openBtn}
        </div>
      `;
    };

    const chevronSvg = `<span class="acc-chevron" aria-hidden="true">${svg('right')}</span>`;

    // 1. Conversations accordion (for Feature overview)
    if (isFeat) {
      const statusCounts = new Map<EffectiveStatus, number>();
      for (const a of list) {
        const ast = this.store.getEffectiveStatus(a);
        if (ast === 'hidden') continue;
        statusCounts.set(ast, (statusCounts.get(ast) ?? 0) + 1);
      }
      const statusPreview = STATUS_BREAKDOWN_ORDER.filter(
        (s) => (statusCounts.get(s) ?? 0) > 0,
      )
        .map((s) => `${statusCounts.get(s)} ${STATUS_LABELS[s].toLowerCase()}`)
        .join(' · ');
      const convOpen = list.length <= 3;

      html += `
        <details class="inspector-accordion"${convOpen ? ' open' : ''}>
          <summary class="inspector-accordion-summary">
            ${chevronSvg}
            <span class="acc-title">Conversations · ${list.length}</span>
            ${statusPreview ? `<span class="acc-preview">${esc(statusPreview)}</span>` : ''}
          </summary>
          <div class="inspector-accordion-body">
            ${list
              .map((a) => {
                const ast = this.store.getEffectiveStatus(a);
                return this.itemHtml(
                  a,
                  `${ast === 'hidden' ? '' : STATUS_LABELS[ast]} · ${TOOL_LABELS[a.sourceTool]}`,
                );
              })
              .join('')}
          </div>
        </details>
      `;
    } else if (snap.keyDecisions.length > 0) {
      html += `<h4>Key decisions</h4><ul>${snap.keyDecisions.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`;
    }

    // 1b. Implementation & Verification Checks (conversation level)
    if (!isFeat) {
      const checks = snap.checks ?? [];
      const latestByKind = new Map<VerificationKind, { status: string; note?: string; command?: string; reason?: string }>();
      for (const chk of checks) {
        if (!latestByKind.has(chk.kind)) {
          latestByKind.set(chk.kind, {
            status: chk.status,
            note: chk.note,
            command: chk.command,
            reason: chk.invalidatedReason,
          });
        }
      }
      const curStage: ImplementationStage = snap.implementationStage ?? (files.length > 0 ? 'edited' : 'discussed');
      const stageOpts = (['discussed', 'proposed', 'code-suggested', 'reported', 'edited', 'verified'] as ImplementationStage[])
        .map((s) => `<option value="${s}"${curStage === s ? ' selected' : ''}>${STAGE_LABELS[s]}</option>`)
        .join('');
      const hasStale = [...latestByKind.values()].some((v) => v.status === 'stale');

      html += `
        <details class="inspector-accordion"${hasStale || checks.length > 0 ? ' open' : ''}>
          <summary class="inspector-accordion-summary">
            ${chevronSvg}
            <span class="acc-title">Verification</span>
            <span class="acc-preview">${esc(STAGE_LABELS[curStage])}${hasStale ? ' · stale' : ''}</span>
          </summary>
          <div class="inspector-accordion-body">
            <div class="feature-assign-row" style="margin-bottom:6px">
              <label for="stage-select">Stage</label>
              <select id="stage-select" class="feature-select">${stageOpts}</select>
            </div>
            <div class="verify-grid">
              ${(['review', 'tests', 'acceptance'] as VerificationKind[])
                .map((kind) => {
                  const rec = latestByKind.get(kind);
                  const stateCls = rec ? `is-${rec.status}` : 'is-none';
                  const stateLabel = rec
                    ? rec.status === 'passed'
                      ? '✓ Pass'
                      : rec.status === 'failed'
                        ? '✕ Fail'
                        : '⚠ Stale'
                    : '—';
                  const tip = rec?.reason || rec?.note || rec?.command || '';
                  return `
                    <div class="verify-row" title="${esc(tip)}">
                      <span>${VERIFICATION_KIND_LABELS[kind]}</span>
                      <span class="verify-state ${stateCls}">${stateLabel}</span>
                      <span class="verify-btns">
                        <button type="button" class="loop-mini-btn" data-check-kind="${kind}" data-check-status="passed">Pass</button>
                        <button type="button" class="loop-mini-btn" data-check-kind="${kind}" data-check-status="failed">Fail</button>
                      </span>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        </details>
      `;
    }

    // 1c. Open Loops scoped to this conversation or feature
    const entityLoops = this.store.getOpenLoopsForEntity(snap);
    const openEntityLoopsCount = entityLoops.filter((l) => l.status === 'open' || l.status === 'partial').length;
    html += `
      <details class="inspector-accordion"${openEntityLoopsCount > 0 ? ' open' : ''}>
        <summary class="inspector-accordion-summary">
          ${chevronSvg}
          <span class="acc-title">Open Loops · ${entityLoops.length}</span>
          ${openEntityLoopsCount > 0 ? `<span class="acc-preview">${openEntityLoopsCount} active</span>` : ''}
        </summary>
        <div class="inspector-accordion-body">
          ${entityLoops.length > 0
            ? `<div class="loop-list">
                ${entityLoops.map((l) => this.renderLoopCardHtml(l, false)).join('')}
              </div>`
            : '<p style="margin:2px 0 6px;font-size:12px">No open loops linked here yet.</p>'
          }
          <form class="loop-add-form" id="inspector-add-loop">
            <input class="field field-compact" id="inspector-loop-title" placeholder="Add follow-up or recommendation…" maxlength="140" />
            <button type="submit" class="loop-mini-btn">Add</button>
          </form>
        </div>
      </details>
    `;

    // 1d. Rolled-up Subagents accordion
    if (!isFeat && snap.subagents && snap.subagents.length > 0) {
      html += `
        <details class="inspector-accordion">
          <summary class="inspector-accordion-summary">
            ${chevronSvg}
            <span class="acc-title">Subagents · ${snap.subagents.length}</span>
            <span class="acc-preview">Rolled up</span>
          </summary>
          <div class="inspector-accordion-body">
            ${snap.subagents
              .map(
                (sub) => `
                <div class="subagent-row">
                  <b>${esc(sub.title)}</b>
                  <div class="subagent-meta">depth ${sub.depth} · ${sub.filesTouched.length} file${sub.filesTouched.length === 1 ? '' : 's'}</div>
                  ${sub.summary ? `<div style="margin-top:3px;font-size:11.5px;color:#9ba8be">${esc(sub.summary)}</div>` : ''}
                </div>
              `,
              )
              .join('')}
          </div>
        </details>
      `;
    }

    // 2. Code collisions accordion (strictly real substantive source files)
    const hotspots = files
      .filter((f) => isSubstantiveCodeFile(f) && this.store.getFileCoTouchCount(f) > 1)
      .sort(
        (a, b) =>
          this.store.getFileCoTouchCount(b) - this.store.getFileCoTouchCount(a) ||
          fileBasename(a).localeCompare(fileBasename(b)),
      );
    if (hotspots.length > 0) {
      const layerLookup = new Map<string, StackLayer>();
      for (const fg of ctx.folders) {
        for (const entry of fg.files) {
          layerLookup.set(entry.fullPath, entry.layer);
        }
      }
      const collisionsOpen = hotspots.length <= 3;
      const previewNames = hotspots.slice(0, 2).map(fileBasename).join(', ');
      const shownHotspots = hotspots.slice(0, 10);
      const extraHotspots = hotspots.length - shownHotspots.length;

      html += `
        <details class="inspector-accordion is-collision"${collisionsOpen ? ' open' : ''}>
          <summary class="inspector-accordion-summary">
            ${chevronSvg}
            <span class="acc-title is-emerald">Code collisions · ${hotspots.length}</span>
            <span class="acc-preview is-mono-emerald">${esc(previewNames)}</span>
          </summary>
          <div class="inspector-accordion-body">
            <div class="file-rows">
              ${shownHotspots
                .map((f) =>
                  renderFileRow(
                    f,
                    fileBasename(f),
                    layerLookup.get(f),
                    this.store.showGuardrails,
                  ),
                )
                .join('')}
            </div>
            ${extraHotspots > 0
              ? `<div class="acc-more-note">+${extraHotspots} more in Files touched</div>`
              : ''
            }
          </div>
        </details>
      `;
    }

    // 3. Architectural footprint accordion (collapsed by default unless area filter active)
    if (files.length > 0) {
      const footprintOpen = this.activeAreaFilter !== null;
      const topLayersText = ctx.layers
        .slice(0, 2)
        .map((l) => `${l.label} ${l.pct}%`)
        .join(' · ');

      const prioritizedAreas = [...ctx.areas].sort((a, b) => {
        const aMulti = a.count >= 2 ? 1 : 0;
        const bMulti = b.count >= 2 ? 1 : 0;
        if (aMulti !== bMulti) return bMulti - aMulti;
        const aMeaningful = GENERIC_AREA_NAMES.has(a.name) ? 0 : 1;
        const bMeaningful = GENERIC_AREA_NAMES.has(b.name) ? 0 : 1;
        if (aMeaningful !== bMeaningful) return bMeaningful - aMeaningful;
        return b.count - a.count || a.name.localeCompare(b.name);
      });
      const visibleAreas = prioritizedAreas.slice(0, 6);
      const hiddenAreaCount = Math.max(0, ctx.areas.length - visibleAreas.length);

      html += `
        <details class="inspector-accordion"${footprintOpen ? ' open' : ''} aria-label="Architectural footprint">
          <summary class="inspector-accordion-summary">
            ${chevronSvg}
            <span class="acc-title">Footprint</span>
            <span class="acc-preview acc-preview-footprint">
              <span class="layer-bar-mini" aria-hidden="true">
                ${ctx.layers
                  .map(
                    (l) =>
                      `<span style="flex:${l.count};background:${layerColors[l.layer]}"></span>`,
                  )
                  .join('')}
              </span>
              <span class="acc-preview-text">${esc(topLayersText)}</span>
            </span>
          </summary>
          <div class="inspector-accordion-body">
            <div class="footprint-meta-row">
              <span class="scope-pill">${esc(ctx.scopeTag)}</span>
            </div>
            <div class="layer-bar" aria-hidden="true">
              ${ctx.layers
                .map(
                  (l) =>
                    `<span title="${esc(l.label)} ${l.pct}%" style="flex:${l.count};background:${layerColors[l.layer]}"></span>`,
                )
                .join('')}
            </div>
            <div class="layer-pills">
              ${ctx.layers
                .map(
                  (l) =>
                    `<span class="layer-pill">${dot(layerColors[l.layer])}${esc(l.label)} <b>${l.pct}%</b></span>`,
                )
                .join('')}
            </div>
            ${visibleAreas.length > 0
              ? `<div class="area-chips" role="group" aria-label="Filter files by area">
                  ${visibleAreas
                    .map((a) => {
                      const active = this.activeAreaFilter === a.name;
                      return `<button type="button" class="area-chip${active ? ' is-active' : ''}" data-area-filter="${esc(a.name)}" aria-pressed="${active}">${esc(a.name)} <span>· ${a.count}</span></button>`;
                    })
                    .join('')}
                  ${hiddenAreaCount > 0
                    ? `<span class="area-chip is-more" aria-hidden="true">+${hiddenAreaCount} more</span>`
                    : ''
                  }
                </div>`
              : ''
            }
          </div>
        </details>
      `;
    }

    // 4. Collapsible, Folder-Grouped Files Accordion
    if (files.length === 0) {
      html += `<h4>Files touched · 0</h4><p>No file changes yet.</p>`;
    } else {
      const activeArea = this.activeAreaFilter
        ? ctx.areas.find((a) => a.name === this.activeAreaFilter)
        : undefined;
      const filteredFiles = activeArea ? activeArea.files : files;
      const openByDefault =
        filteredFiles.length <= 5 ||
        activeArea !== undefined ||
        this.store.highlightedFile !== null;
      const folderCtx = analyzeSpatialContext(filteredFiles, {
        projectName: this.store.config.projectName,
        monorepoPrefix: ctx.monorepoPrefix,
      });
      const summaryTitle = activeArea
        ? `Filtered · ${filteredFiles.length} / ${files.length}`
        : `Files touched · ${files.length}`;
      const folderPreview = `${folderCtx.folders.length} folder${folderCtx.folders.length === 1 ? '' : 's'}`;

      html += `
        <details class="inspector-accordion files-accordion"${openByDefault ? ' open' : ''}>
          <summary class="inspector-accordion-summary files-accordion-summary">
            ${chevronSvg}
            <span class="acc-title">${esc(summaryTitle)}</span>
            <span class="acc-preview">${esc(folderPreview)}</span>
          </summary>
          <div class="inspector-accordion-body files-accordion-body">
            ${folderCtx.folders
              .map(
                (fg) => `
                <div class="folder-group">
                  <div class="folder-dir" title="${esc(fg.dir)}">${esc(fg.dir)}</div>
                  <div class="file-rows">
                    ${fg.files
                      .map((entry) =>
                        renderFileRow(entry.fullPath, entry.basename, entry.layer),
                      )
                      .join('')}
                  </div>
                </div>
              `,
              )
              .join('')}
          </div>
        </details>
      `;
    }

    html += `<h4>Connected · ${neigh.size}</h4>${
      neigh.size
        ? [...neigh.entries()]
            .map(([id, edge]) => {
              const target = this.store.getEntity(id);
              if (!target) return '';
              const extra = edge.files?.length ? ` · ${edge.files.join(', ')}` : '';
              return this.itemHtml(
                target,
                `${EDGE_LABELS[edge.type]} · ${Math.round(edge.weight * 100)}%${extra}`,
              );
            })
            .join('')
        : '<p>No visible connections.</p>'
    }`;

    const sourceTag =
      this.store.meta.mode === 'live'
        ? `${this.store.meta.storageMode}-tracked · live`
        : 'sample project';
    const sourcePath =
      this.store.meta.storageMode === 'local' && this.store.meta.mode === 'live'
        ? 'local store · outside repo'
        : '.yakscope/graph.json';
    html += `<div class="inspector-source">Source · ${esc(sourcePath)} (${esc(sourceTag)})</div>`;

    this.detailEl.innerHTML = html;
    if (preserveScroll) {
      this.detailEl.scrollTop = prevScroll;
    }

    // Action bar
    const canAttach = this.adapter.canAttachContext?.() ?? true;
    let actions = canAttach
      ? `<button type="button" class="primary action" id="attach">${svg('clip')}Attach context to chat</button>`
      : '';
    if (this.store.day < this.store.graph.maxDay) {
      actions += `<button type="button" class="action" id="today">Go to Day ${this.store.graph.maxDay} to edit</button>`;
    } else if (isFeat) {
      actions += `<span style="font-size:12px;color:#9da9bc;margin:2px auto 0">Select a conversation station to edit its branch.</span>`;
    } else if (dead) {
      actions += `<button type="button" class="action" id="revive">Revive branch</button>`;
    } else {
      actions += `<button type="button" class="action" id="spawn">${svg('branch')}Branch Here</button>`;
      if (snap.role !== 'pillar' && snap.promotedDay === undefined) {
        actions += `<button type="button" class="action" id="promote">Promote to Core</button>`;
      }
      actions += `<button type="button" class="action danger" id="kill">Kill &amp; Prune</button>`;
    }
    this.actionsEl.innerHTML = actions;

    // Bind inline rename button
    this.detailEl.querySelector('#rename-entity-btn')?.addEventListener('click', () => {
      this.openRenameModal(entity);
    });

    // Bind Work Category & Stage selectors
    this.detailEl.querySelector<HTMLSelectElement>('#work-category-select')?.addEventListener('change', (e) => {
      const val = (e.currentTarget as HTMLSelectElement).value as WorkCategory | '';
      if (!val) return;
      this.store.setWorkCategory(entity.id, val);
      this.adapter.onMutate?.({ type: 'set_work_category', id: entity.id, workCategory: val });
      this.notify('Updated category', WORK_CATEGORY_LABELS[val]);
    });

    this.detailEl.querySelector<HTMLSelectElement>('#stage-select')?.addEventListener('change', (e) => {
      const val = (e.currentTarget as HTMLSelectElement).value as ImplementationStage;
      this.store.setImplementationStage(entity.id, val);
      this.adapter.onMutate?.({ type: 'set_implementation_stage', id: entity.id, stage: val });
      this.notify('Updated stage', STAGE_LABELS[val]);
    });

    // Bind verification check buttons
    this.detailEl.querySelectorAll<HTMLButtonElement>('[data-check-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.checkKind as VerificationKind;
        const status = btn.dataset.checkStatus as 'passed' | 'failed';
        this.store.recordCheck(entity.id, kind, status);
        this.adapter.onMutate?.({ type: 'record_check', id: entity.id, kind, status });
        this.notify(`${VERIFICATION_KIND_LABELS[kind]} recorded`, status === 'passed' ? 'Passed' : 'Failed');
      });
    });

    // Bind Inspector Open Loops add & status actions
    this.bindLoopActions(this.detailEl);
    this.detailEl.querySelector<HTMLFormElement>('#inspector-add-loop')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.detailEl.querySelector<HTMLInputElement>('#inspector-loop-title');
      const title = input?.value.trim() ?? '';
      if (!title) return;
      const sourceConvId = isFeat
        ? (this.store.getMembers(snap.id, false)[0]?.id ?? snap.id)
        : snap.id;
      const featId = isFeat ? (snap.isLayerPlatform ? null : snap.id) : snap.featureId;
      this.store.addOpenLoop({ title, sourceConversationId: sourceConvId, featureId: featId });
      this.adapter.onMutate?.({
        type: 'add_open_loop',
        title,
        sourceConversationId: sourceConvId,
        featureId: featId,
      });
      if (input) input.value = '';
      this.notify('Open loop added', title);
    });

    // Bind Original Scope toggle on Feature platforms
    if (isFeat) {
      this.detailEl.querySelector('#toggle-original-scope')?.addEventListener('click', () => {
        const next = !isOriginalScope;
        this.store.setFeatureOriginalScope(snap.id, next);
        this.adapter.onMutate?.({ type: 'set_original_scope', id: snap.id, originalScope: next });
        this.notify(
          next ? 'Marked as original scope' : 'Removed from original scope',
          snap.title,
        );
      });
    }

    // Bind inline guardrail callout actions
    if (entityGuardrail) {
      this.detailEl.querySelector('#inspector-guardrail-action')?.addEventListener('click', () => {
        this.handleGuardrailAction(entityGuardrail);
      });
      this.detailEl.querySelector('#inspector-guardrail-snooze')?.addEventListener('click', () => {
        this.store.snoozeGuardrail(entityGuardrail.snoozeKey);
        this.notify('Tip snoozed', 'Hidden for 7 days. Restore anytime in Settings.');
      });
    }

    // Bind file highlight chips & open-in-pane buttons
    this.detailEl.querySelector<HTMLSelectElement>('#feature-select')?.addEventListener('change', (e) => {
      const sel = e.currentTarget as HTMLSelectElement;
      const val = sel.value;
      if (val === '__new__') {
        sel.value = isFeat ? '' : (snap.featureId ?? '');
        this.openModal(
          'New feature group',
          `
            <p>Create a new platform to organize related conversations.</p>
            <form id="new-feature-form">
              <label for="new-feat-title" class="field-label">Feature title</label>
              <input id="new-feat-title" class="field" placeholder="e.g. Auth & Billing" required maxlength="60" autocomplete="off" />
              <label for="new-feat-role" class="field-label">Role</label>
              <select id="new-feat-role" class="field">
                <option value="feature" selected>Feature</option>
                <option value="pillar">Roadmap Pillar</option>
                <option value="spike">Experiment</option>
                <option value="decision">Architecture</option>
                <option value="bugfix">Bugfix</option>
              </select>
              <div class="row" style="gap:8px;margin-top:6px">
                <button type="button" class="action" id="new-feat-cancel">Cancel</button>
                <button type="submit" class="primary action">Create</button>
              </div>
            </form>
          `,
        );
        const input = this.modalEl.querySelector<HTMLInputElement>('#new-feat-title')!;
        input.focus();
        this.modalEl.querySelector('#new-feat-cancel')?.addEventListener('click', () => this.modalEl.close());
        this.modalEl.querySelector('#new-feature-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const title = input.value.trim();
          const fRole = this.modalEl.querySelector<HTMLSelectElement>('#new-feat-role')!.value as NodeRole;
          if (!title) return;
          this.modalEl.close();
          this.adapter.onMutate?.({ type: 'create_feature', title, role: fRole });
          this.notify('Feature created', title);
        });
        return;
      }
      const nextFeatureId = val || null;
      this.adapter.onMutate?.({ type: 'assign_feature', id: entity.id, featureId: nextFeatureId });
      this.notify('Updated feature group', nextFeatureId ? 'Moved station to feature platform.' : 'Marked as standalone.');
    });

    this.detailEl.querySelectorAll<HTMLButtonElement>('[data-area-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const areaName = btn.dataset.areaFilter!;
        this.activeAreaFilter = this.activeAreaFilter === areaName ? null : areaName;
        this.renderInspector(entity, true);
      });
    });

    this.detailEl.querySelectorAll<HTMLButtonElement>('[data-file]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.file!;
        this.store.setHighlightedFile(f);
      });
    });
    this.detailEl.querySelectorAll<HTMLButtonElement>('[data-open-file]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const f = btn.dataset.openFile!;
        this.adapter.onOpenFile?.(f);
      });
    });

    // Bind action buttons
    this.actionsEl.querySelector('#attach')?.addEventListener('click', () => {
      this.notifyAttachedContext(entity);
    });

    this.actionsEl.querySelector('#today')?.addEventListener('click', () => {
      this.store.setDay(this.store.graph.maxDay);
      if (!this.store.isVisible(entity)) this.store.setShowGraves(true);
      this.store.setSelected(entity.id);
    });

    this.actionsEl.querySelector('#revive')?.addEventListener('click', () => {
      const updated = this.store.reviveConversation(entity.id);
      if (updated) {
        this.notify('Branch revived', updated.gitBranch);
        this.adapter.onMutate?.({ type: 'revive', id: entity.id });
      }
    });

    this.actionsEl.querySelector('#promote')?.addEventListener('click', () => {
      const updated = this.store.promoteConversation(entity.id);
      if (updated) {
        this.notify('Promoted to core', `${updated.title} elevated.`);
        this.adapter.onMutate?.({ type: 'promote', id: entity.id });
      }
    });

    this.actionsEl.querySelector('#kill')?.addEventListener('click', () => {
      this.openModal(
        'Kill & prune',
        `
          <p>Close “${esc(entity.title)}” and sink it into the Graveyard stratum while preserving its context.</p>
          <form id="prune-form">
            <label for="reason" class="field-label">Tombstone note</label>
            <input id="reason" class="field" placeholder="Why is this branch ending?" required maxlength="160" autocomplete="off" />
            <div class="row" style="gap:8px;margin-top:6px">
              <button type="button" class="action" id="prune-back">Cancel</button>
              <button type="submit" class="action danger">Kill &amp; Prune</button>
            </div>
          </form>
        `,
      );
      const input = this.modalEl.querySelector<HTMLInputElement>('#reason')!;
      input.focus();
      this.modalEl.querySelector('#prune-back')?.addEventListener('click', () => {
        this.modalEl.close();
      });
      this.modalEl.querySelector('#prune-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const note = input.value.trim();
        if (!note) return;
        this.store.killConversation(entity.id, note);
        this.modalEl.close();
        this.notify(`Pruned · ${entity.title}`, note);
        this.adapter.onMutate?.({ type: 'kill', id: entity.id, tombstone: note });
      });
    });

    this.actionsEl.querySelector('#spawn')?.addEventListener('click', () => {
      this.openBranchModal(entity, '', 'spike');
    });
  }

  private openRenameModal(entity: MapEntity): void {
    const isFeat = isFeatureEntity(entity);
    this.openModal(
      isFeat ? 'Rename feature' : 'Rename conversation',
      `
        <form id="rename-form">
          <label for="rename-input" class="field-label">Display title</label>
          <input id="rename-input" class="field" value="${esc(entity.title)}" required maxlength="${isFeat ? 60 : 80}" autocomplete="off" />
          <div class="row" style="gap:8px;margin-top:8px">
            <button type="button" class="action" id="rename-cancel">Cancel</button>
            <button type="submit" class="primary action">Save title</button>
          </div>
        </form>
      `,
    );
    const input = this.modalEl.querySelector<HTMLInputElement>('#rename-input')!;
    input.focus();
    input.select();
    this.modalEl.querySelector('#rename-cancel')?.addEventListener('click', () => this.modalEl.close());
    this.modalEl.querySelector('#rename-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const next = input.value.trim();
      if (!next) return;
      this.modalEl.close();
      if (isFeat) {
        this.store.renameFeature(entity.id, next);
        this.adapter.onMutate?.({ type: 'rename_feature', id: entity.id, title: next });
      } else {
        this.store.renameConversation(entity.id, next);
        this.adapter.onMutate?.({ type: 'rename_conversation', id: entity.id, title: next });
      }
      this.notify('Renamed', next);
    });
  }

  private renderLoopCardHtml(loop: ReturnType<ProjectMindStore['getOpenLoops']>[number], showSource: boolean): string {
    const sourceConv = this.store.getConversation(loop.sourceConversationId);
    const isClosed = loop.status === 'verified' || loop.status === 'implemented';
    const isDeferred = loop.status === 'deferred' || loop.status === 'dismissed';
    return `
      <div class="loop-card" data-loop-id="${esc(loop.id)}">
        <div class="loop-card-head">
          <span class="loop-card-title">${esc(loop.title)}</span>
          <span class="loop-status-pill is-${esc(loop.status)}">${esc(OPEN_LOOP_STATUS_LABELS[loop.status])}</span>
        </div>
        ${loop.detail ? `<div class="loop-card-note">${esc(loop.detail)}</div>` : ''}
        ${loop.progressNote ? `<div class="loop-card-note"><b>Progress:</b> ${esc(loop.progressNote)}</div>` : ''}
        ${showSource && sourceConv
          ? `<button type="button" class="loop-mini-btn" style="align-self:flex-start" data-id="${esc(sourceConv.id)}">From: ${esc(sourceConv.title)}</button>`
          : ''
        }
        <div class="loop-card-actions">
          ${!isClosed ? `<button type="button" class="loop-mini-btn" data-loop-set="${esc(loop.id)}" data-loop-status="verified">Verify</button>` : ''}
          ${loop.status === 'open' || loop.status === 'partial'
            ? `<button type="button" class="loop-mini-btn" data-loop-set="${esc(loop.id)}" data-loop-status="deferred">Defer</button>
               <button type="button" class="loop-mini-btn" data-loop-set="${esc(loop.id)}" data-loop-status="dismissed">Dismiss</button>`
            : ''
          }
          ${isClosed || isDeferred
            ? `<button type="button" class="loop-mini-btn" data-loop-set="${esc(loop.id)}" data-loop-status="open">Reopen</button>`
            : ''
          }
        </div>
      </div>
    `;
  }

  private bindLoopActions(root: HTMLElement): void {
    root.querySelectorAll<HTMLButtonElement>('[data-loop-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.loopSet!;
        const status = btn.dataset.loopStatus as OpenLoopStatus;
        this.store.updateOpenLoop(id, { status });
        this.adapter.onMutate?.({ type: 'update_open_loop', id, status });
        this.notify('Open Loop updated', OPEN_LOOP_STATUS_LABELS[status]);
      });
    });
  }

  private renderLoopsPopover(): void {
    if (!this.loopsPop) return;
    const allLoops = this.store.getOpenLoops('all');
    const filtered = allLoops.filter((l) => {
      if (this.loopFilter === 'all') return true;
      if (this.loopFilter === 'active') return l.status === 'open' || l.status === 'partial';
      if (this.loopFilter === 'done') return l.status === 'implemented' || l.status === 'verified';
      return l.status === this.loopFilter;
    });

    const filters: Array<{ key: OpenLoopStatus | 'active' | 'done' | 'all'; label: string }> = [
      { key: 'active', label: `Active (${allLoops.filter((l) => l.status === 'open' || l.status === 'partial').length})` },
      { key: 'done', label: 'Done' },
      { key: 'deferred', label: 'Deferred' },
      { key: 'all', label: `All (${allLoops.length})` },
    ];

    this.loopsPop.innerHTML = `
      <div class="between">
        <h3>Open Loops</h3>
        <span class="setting-hint" style="margin:0">Unfinished recommendations</span>
      </div>
      <div class="loop-filters">
        ${filters
          .map(
            (f) =>
              `<button type="button" class="loop-filter-btn${this.loopFilter === f.key ? ' is-active' : ''}" data-loop-filter="${f.key}">${esc(f.label)}</button>`,
          )
          .join('')}
      </div>
      <form class="loop-add-form" id="pop-add-loop">
        <input class="field field-compact" id="pop-loop-title" placeholder="Track a follow-up item…" maxlength="140" />
        <button type="submit" class="loop-mini-btn">Add</button>
      </form>
      <div class="loop-list">
        ${filtered.length > 0
          ? filtered.map((l) => this.renderLoopCardHtml(l, true)).join('')
          : '<p style="margin:8px 0">No items in this filter.</p>'
        }
      </div>
    `;

    this.loopsPop.querySelectorAll<HTMLButtonElement>('[data-loop-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.loopFilter = btn.dataset.loopFilter as OpenLoopStatus | 'active' | 'done' | 'all';
        this.renderLoopsPopover();
      });
    });
    this.bindLoopActions(this.loopsPop);
    this.loopsPop.querySelector<HTMLFormElement>('#pop-add-loop')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.loopsPop?.querySelector<HTMLInputElement>('#pop-loop-title');
      const title = input?.value.trim() ?? '';
      if (!title) return;
      const cur =
        this.store.getCurrentConversation() ??
        this.store.graph.conversations[0];
      if (!cur) return;
      this.store.addOpenLoop({ title, sourceConversationId: cur.id, featureId: cur.featureId });
      this.adapter.onMutate?.({
        type: 'add_open_loop',
        title,
        sourceConversationId: cur.id,
        featureId: cur.featureId,
      });
      if (input) input.value = '';
      this.renderLoopsPopover();
    });
  }

  private renderDiagnosticsPopover(): void {
    if (!this.diagPop) return;
    const d = this.store.meta.diagnostics;
    if (!d) {
      this.diagPop.innerHTML = `
        <h3>Diagnostics</h3>
        <p style="margin-top:6px">Open YakScope in a live Antigravity workspace to view hook telemetry, transcript coverage, and storage diagnostics.</p>
      `;
      return;
    }
    this.diagPop.innerHTML = `
      <div class="between">
        <h3>Diagnostics</h3>
        <span class="loop-status-pill ${d.conversationServiceAvailable ? 'is-verified' : 'is-deferred'}">${d.conversationServiceAvailable ? 'Live API' : 'Offline API'}</span>
      </div>
      <div class="diag-grid">
        <div class="diag-tile"><small>Hooks logged</small><strong>${d.hookEventsCount}</strong></div>
        <div class="diag-tile"><small>Transcripts</small><strong>${d.transcriptsMatched} / ${d.transcriptsScanned}</strong></div>
        <div class="diag-tile"><small>Subagents rolled up</small><strong>${d.subagentsRolledUp}</strong></div>
        <div class="diag-tile"><small>Cached titles</small><strong>${d.cachedConversationsCount}</strong></div>
        <div class="diag-tile"><small>Archived skipped</small><strong>${d.archivedExcluded}</strong></div>
        <div class="diag-tile"><small>Empty sessions</small><strong>${d.emptySessionsCount}</strong></div>
      </div>
      <p class="setting-hint"><b>Storage:</b> ${esc(d.storagePath)}</p>
      <p class="setting-hint"><b>Git:</b> ${d.gitAvailable ? 'Available' : 'Not detected'}${d.lastHookAt ? ` · Last hook: ${esc(d.lastHookAt.slice(0, 19).replace('T', ' '))}` : ''}</p>
    `;
  }

  private renderLiveSettings(): void {
    if (!this.liveSettingsSection) return;
    const showLive = this.adapter.mode === 'mcp-app' && this.store.meta.mode === 'live';
    this.liveSettingsSection.hidden = !showLive;
    if (!showLive) return;

    const mode = this.store.meta.storageMode;
    this.liveSettingsSection.querySelectorAll<HTMLButtonElement>('[data-storage-mode]').forEach((btn) => {
      const active = btn.dataset.storageMode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (this.storagePathHint) {
      this.storagePathHint.textContent = this.store.meta.storagePath ?? '';
    }

    const mem = this.store.meta.memoryConfig ?? this.store.config.memory ?? DEFAULT_MEMORY_CONFIG;
    const usage = this.store.meta.memoryUsage ?? this.store.graph.memoryUsage;
    const pending = this.store.meta.pendingAnalysisCount ?? usage?.pendingCount ?? 0;

    this.archivedToggleBtn?.setAttribute('aria-checked', String(mem.includeArchived));
    this.memEnabledBtn?.setAttribute('aria-checked', String(mem.enabled));
    this.memHistBtn?.setAttribute('aria-checked', String(mem.allowHistoricalAnalysis));
    if (this.memLimitInput) this.memLimitInput.value = String(mem.dailyLimit);
    if (this.memUsageOut) {
      this.memUsageOut.textContent = `${usage?.analyzedToday ?? 0} / ${mem.dailyLimit}`;
    }
    if (this.memStatusHint) {
      const statusText = !mem.enabled
        ? 'Off · zero AI quota used.'
        : mem.paused
          ? `Paused · ${pending} pending.`
          : `${pending} pending · bounded excerpts (≤ ${mem.maxExcerptChars} chars).`;
      this.memStatusHint.textContent = statusText;
    }
    if (this.memPauseBtn) {
      this.memPauseBtn.textContent = mem.paused ? 'Resume' : 'Pause';
    }
  }

  private openBranchModal(parent: MapEntity, prefillTitle: string, defaultRole: NodeRole): void {
    const initialBrief = this.store.buildContinuationBrief(parent);
    this.openModal(
      'Continue in Antigravity',
      `
        <p>Review or edit the continuation brief below, then attach it to this chat or spawn a linked follow-up conversation.</p>
        <form id="branch-form">
          <label for="branch-title" class="field-label">Conversation title</label>
          <input id="branch-title" class="field" placeholder="e.g. Add airport shuttle split" value="${esc(prefillTitle || `Continue · ${parent.title}`)}" required maxlength="80" autocomplete="off" />
          <label for="branch-role" class="field-label">Node role</label>
          <select id="branch-role" class="field">
            <option value="spike"${defaultRole === 'spike' ? ' selected' : ''}>Experiment / Spike</option>
            <option value="feature"${defaultRole === 'feature' ? ' selected' : ''}>Feature</option>
            <option value="decision"${defaultRole === 'decision' ? ' selected' : ''}>Architecture Decision</option>
            <option value="bugfix"${defaultRole === 'bugfix' ? ' selected' : ''}>Bugfix</option>
            <option value="pillar"${defaultRole === 'pillar' ? ' selected' : ''}>Roadmap Pillar</option>
          </select>
          <label for="branch-brief" class="field-label">Continuation brief</label>
          <textarea id="branch-brief" class="brief-textarea">${esc(initialBrief)}</textarea>
          <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">
            <button type="button" class="action" id="branch-copy">Copy</button>
            <button type="button" class="action" id="branch-attach">Attach to chat</button>
            <button type="submit" class="primary action">Start New Thread</button>
          </div>
        </form>
      `,
    );
    const titleInput = this.modalEl.querySelector<HTMLInputElement>('#branch-title')!;
    const briefInput = this.modalEl.querySelector<HTMLTextAreaElement>('#branch-brief')!;
    titleInput.focus();
    titleInput.select();

    this.modalEl.querySelector('#branch-copy')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(briefInput.value).catch(() => {});
      this.notify('Copied continuation brief', 'Ready to paste into a new chat.');
    });
    this.modalEl.querySelector('#branch-attach')?.addEventListener('click', () => {
      const brief = briefInput.value;
      const t = titleInput.value.trim() || parent.title;
      this.modalEl.close();
      if (this.adapter.mode === 'mcp-app' && this.adapter.onAttachBrief) {
        Promise.resolve(this.adapter.onAttachBrief(t, brief))
          .then(() => this.notify('Continuation brief attached', 'Ready in your Antigravity composer.'))
          .catch((err) => this.notify('Could not attach brief', err instanceof Error ? err.message : String(err)));
      } else {
        this.notifyAttachedContext(parent);
      }
    });
    this.modalEl.querySelector('#branch-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const roleVal = this.modalEl.querySelector<HTMLSelectElement>('#branch-role')!.value as NodeRole;
      const branchTitle = titleInput.value;
      const briefText = briefInput.value;
      this.modalEl.close();
      if (this.adapter.mode === 'mcp-app' && this.adapter.onBranch) {
        this.notify('Spawning branch…', branchTitle);
        Promise.resolve(this.adapter.onBranch(parent.id, branchTitle, roleVal, briefText)).catch((err) => {
          this.notify('Branch failed', err instanceof Error ? err.message : String(err));
        });
        return;
      }
      const created = this.store.branchConversation(parent.id, branchTitle, roleVal);
      if (created) {
        this.notify('Live branch created', `${created.gitBranch}\nBeacon moved to "${created.title}".`);
      }
    });
  }

  private openSearch(): void {
    this.stopReplay();
    this.refresh();
    this.openModal(
      `Search ${this.store.config.projectName}`,
      `
        <input class="field" id="query" placeholder="Conversation, feature, branch or file…" aria-label="Search map" autocomplete="off" />
        <div id="results"></div>
      `,
    );
    const queryEl = this.modalEl.querySelector<HTMLInputElement>('#query')!;
    const resultsEl = this.modalEl.querySelector('#results')!;

    const run = () => {
      const q = queryEl.value.toLowerCase().trim();
      const entities: MapEntity[] = [
        ...this.store.graph.features,
        ...this.store.graph.conversations,
      ];
      const matches = entities.filter((n) => {
        if (!this.store.isVisible(n)) return false;
        const hay = isFeatureEntity(n)
          ? n.title
          : [n.title, n.gitBranch, ...n.filesTouched].join(' ');
        return hay.toLowerCase().includes(q);
      });
      resultsEl.innerHTML = matches.length
        ? matches
            .map((n) => {
              const st = this.store.getEffectiveStatus(n);
              const label = st === 'hidden' ? '' : STATUS_LABELS[st];
              const sub = isFeatureEntity(n)
                ? `Feature · ${label}`
                : `${TOOL_LABELS[n.sourceTool]} · ${label} · ${n.gitBranch}`;
              return this.itemHtml(n, sub);
            })
            .join('')
        : '<p>No matches in the visible history.</p>';
    };

    queryEl.addEventListener('input', run);
    queryEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        resultsEl.querySelector<HTMLButtonElement>('button')?.click();
      }
    });
    run();
    queryEl.focus();
  }

  private openHelp(): void {
    this.openModal(
      'Reading the map',
      `
        <p>Each station represents a conversation, grouped inside feature platforms. Switch styles anytime from the palette icon in the header: <b>Midnight</b> (dark 3D glass), <b>Alpine Topo</b> (daylight 3D contours), or <b>Pocket Transit</b> (flat 2D metro diagram).</p>
        <h4>Height &amp; state</h4>
        <p>In 3D styles, shipped and promoted work rises higher while decaying or killed branches sink toward the datum grid. In 2D Pocket Transit, hierarchy reads through solid vs. hollow station rings and rail buffer-stops.</p>
        <h4>Connections</h4>
        <p>Solid rails trace lineage and strong dependencies. Dashed lines with a crossing diamond or interchange pill indicate shared files. Hover any line to preview its coupling and filenames.</p>
        <h4>Explore</h4>
        <p>Click any role in the bottom legend to filter. Click any file inside the Inspector to highlight every conversation touching that file. Drag to orbit (or pan in 2D), right-drag to pan, scroll to zoom.</p>
        <p><kbd>/</kbd> Search &nbsp; <kbd>F</kbd> Fit &nbsp; <kbd>Esc</kbd> Close</p>
        <h4>Guardrails &amp; scope</h4>
        <p>The top strip stays quiet when your workspace is healthy and only surfaces actionable risks (save points, file collisions, sprawling chats, or stalled branches). Click any pill for a plain-English hint and safe agent handoff, snooze it for 7 days, or toggle <b>Guardrails</b> on/off anytime from Settings (tune icon). Open the workspace menu in the top-left header to check Scope Balance between original roadmap items and new ideas.</p>
        <h4>Replay &amp; schema</h4>
        <p><strong>Daytrip</strong> is a sample project loaded from <code class="mono">.yakscope/graph.json</code>. Day 19 kills the live flight tracker; Day 21 promotes rainy-day backup plans. Edits on Day 28 are sandboxed locally. Runs right inside Antigravity today as a native side-pane &amp; sidebar MCP App; support for other coding environments is coming soon.</p>
      `,
    );
  }

  private onDocumentClick = (e: MouseEvent): void => {
    const id = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-id]')?.dataset.id;
    if (id) {
      this.togglePopover();
      if (this.modalEl.open) this.modalEl.close();
      this.stopReplay();
      this.store.setSelected(id);
    }
  };

  private onDocumentPointerDown = (e: PointerEvent): void => {
    if (
      !(e.target as HTMLElement | null)?.closest(
        '.pop, #tune, #project, #mode-trigger, #theme-trigger, #theme-coach, #loops-btn, #diag-btn',
      )
    ) {
      this.togglePopover();
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.modalEl.open || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape') {
      if (this.themeCoachEl && !this.themeCoachEl.hidden) {
        this.dismissThemeCoach();
      } else if (!this.toastEl.hidden) {
        this.toastEl.hidden = true;
      } else if (
        !this.decayPop.hidden ||
        !this.browsePop.hidden ||
        !this.modePop.hidden ||
        (this.themePop && !this.themePop.hidden)
      ) {
        this.togglePopover();
      } else if (this.store.highlightedFile) {
        this.store.setHighlightedFile(null);
      } else if (this.store.activeLens) {
        this.store.setActiveLens(null);
      } else {
        this.store.setSelected(null);
      }
    } else if (e.key === '/') {
      e.preventDefault();
      this.openSearch();
    } else if (e.key.toLowerCase() === 'f') {
      this.store.setSelected(null);
      this.scene.flyTo(null);
    }
  };

  private bindEvents(): void {
    // Product / Layers lens switch
    this.lensToggleEl?.addEventListener('click', (e) => {
      const mode = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-lens-mode]')
        ?.dataset.lensMode as MapLensMode | undefined;
      if (mode && mode !== this.store.lensMode) {
        this.store.setLensMode(mode);
        this.scene.flyTo(null, true);
      }
    });

    // Open Loops & Diagnostics popovers
    this.loopsBtn?.addEventListener('click', () => this.togglePopover('loops'));
    this.diagBtn?.addEventListener('click', () => this.togglePopover('diag'));

    // Live storage & Product Memory controls inside Settings
    this.liveSettingsSection?.querySelectorAll<HTMLButtonElement>('[data-storage-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.storageMode as 'local' | 'repo';
        if (mode === this.store.meta.storageMode) return;
        this.adapter.onMutate?.({ type: 'set_storage_mode', storageMode: mode });
        this.notify(
          mode === 'local' ? 'Switched to local storage' : 'Switched to repo storage',
          mode === 'local' ? 'Stored outside repo in plugin data.' : 'Stored in .yakscope/graph.json.',
        );
      });
    });

    this.archivedToggleBtn?.addEventListener('click', () => {
      const cur = this.store.meta.memoryConfig ?? this.store.config.memory ?? DEFAULT_MEMORY_CONFIG;
      this.adapter.onMutate?.({
        type: 'set_memory_config',
        patch: { includeArchived: !cur.includeArchived },
      });
    });

    this.memEnabledBtn?.addEventListener('click', () => {
      const cur = this.store.meta.memoryConfig ?? this.store.config.memory ?? DEFAULT_MEMORY_CONFIG;
      this.adapter.onMutate?.({
        type: 'set_memory_config',
        patch: { enabled: !cur.enabled },
      });
    });

    this.memHistBtn?.addEventListener('click', () => {
      const cur = this.store.meta.memoryConfig ?? this.store.config.memory ?? DEFAULT_MEMORY_CONFIG;
      this.adapter.onMutate?.({
        type: 'set_memory_config',
        patch: { allowHistoricalAnalysis: !cur.allowHistoricalAnalysis },
      });
    });

    this.memLimitInput?.addEventListener('change', () => {
      const n = Number(this.memLimitInput?.value ?? 20);
      if (Number.isFinite(n)) {
        this.adapter.onMutate?.({
          type: 'set_memory_config',
          patch: { dailyLimit: Math.max(1, Math.min(200, Math.round(n))) },
        });
      }
    });

    this.memPauseBtn?.addEventListener('click', () => {
      const cur = this.store.meta.memoryConfig ?? this.store.config.memory ?? DEFAULT_MEMORY_CONFIG;
      this.adapter.onMutate?.({
        type: 'set_memory_config',
        patch: { paused: !cur.paused },
      });
    });

    this.memRunBtn?.addEventListener('click', () => {
      const prompt = `Run a YakScope Product Memory pass on "${this.store.meta.workspacePath ?? this.store.config.projectName}": call yakscope_get_pending_analysis, analyze the returned bounded excerpts (semantic titles, product features, workCategory, intent, reportedImpact, Open Loops & partial completions), and save with yakscope_save_memory_analysis.`;
      if (this.adapter.onAttachBrief) {
        Promise.resolve(this.adapter.onAttachBrief('Run Product Memory pass', prompt, 'YakScope memory'))
          .then(() => this.notify('Memory pass ready', 'Prompt attached to your Antigravity composer.'))
          .catch((err) => this.notify('Could not attach prompt', err instanceof Error ? err.message : String(err)));
      }
    });

    this.memClearBtn?.addEventListener('click', () => {
      this.openModal(
        'Clear Product Memory?',
        `
          <p>This removes AI-inferred titles/intents, AI-extracted Open Loops, and usage counters. Manual renames, manual feature assignments, tombstones, and manual checks are kept.</p>
          <div class="row" style="gap:8px;margin-top:10px">
            <button type="button" class="action" id="clear-mem-cancel">Cancel</button>
            <button type="button" class="action danger" id="clear-mem-confirm">Clear memory</button>
          </div>
        `,
      );
      this.modalEl.querySelector('#clear-mem-cancel')?.addEventListener('click', () => this.modalEl.close());
      this.modalEl.querySelector('#clear-mem-confirm')?.addEventListener('click', () => {
        this.modalEl.close();
        this.adapter.onMutate?.({ type: 'clear_memory' });
        this.notify('Product Memory cleared', 'Manual edits and checks preserved.');
      });
    });

    // Map-style theme dropdown popover + first-launch tooltip
    this.themeTriggerBtn?.addEventListener('click', () => {
      this.dismissThemeCoach();
      this.togglePopover('themes');
    });
    this.themeCoachCloseBtn?.addEventListener('click', () => {
      this.dismissThemeCoach();
    });
    this.themePop?.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset.theme as
        | MapTheme
        | undefined;
      if (t) {
        this.dismissThemeCoach();
        this.store.setTheme(t, true);
        this.togglePopover();
      }
    });

    // View-mode dropdown popover
    this.modeTriggerBtn?.addEventListener('click', () => this.togglePopover('modes'));
    this.modePop.addEventListener('click', (e) => {
      const m = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset.mode as
        | ViewGranularity
        | undefined;
      if (m) {
        this.store.setMode(m);
        this.togglePopover();
      }
    });

    // Interactive legend role filtering
    this.legendEl.addEventListener('click', (e) => {
      const role = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-legend-role]')?.dataset
        .legendRole as Parameters<ProjectMindStore['toggleLegendRole']>[0] | undefined;
      if (role) this.store.toggleLegendRole(role);
    });

    // Clear active file highlight pill
    this.filePill.addEventListener('click', () => {
      this.store.setHighlightedFile(null);
    });

    // Top-HUD Attention Strip click delegation
    this.attentionStripEl?.addEventListener('click', (e) => {
      const lens = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-lens]')
        ?.dataset.lens as AttentionLens | undefined;
      if (lens) {
        this.store.setActiveLens(lens);
      }
    });

    // Top bar actions
    $('project').addEventListener('click', () => this.togglePopover('browse'));
    $('tune').addEventListener('click', () => this.togglePopover('decay'));
    $('search').addEventListener('click', () => this.openSearch());
    $('help').addEventListener('click', () => this.openHelp());
    this.syncBtn?.addEventListener('click', () => {
      if (!this.adapter.onSync || !this.syncBtn) return;
      this.syncBtn.classList.add('is-syncing');
      Promise.resolve(this.adapter.onSync())
        .then(() => {
          this.notify('Workspace synced', `${this.store.config.projectName} · ${this.store.graph.conversations.length} conversations`);
        })
        .catch((err) => {
          this.notify('Sync failed', err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          this.syncBtn?.classList.remove('is-syncing');
        });
    });
    if (this.chatSplitBtn && this.chatPane && this.chatForm && this.chatInput && this.chatMessages && this.chatCmdCode) {
      this.chatSplitBtn.addEventListener('click', () => {
        this.setChatSplit(!this.explorerEl.classList.contains('is-split'));
      });
      document.getElementById('chat-pane-close')?.addEventListener('click', () => this.setChatSplit(false));
      this.chatPane.querySelectorAll<HTMLButtonElement>('[data-env]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const env = btn.dataset.env as PreviewEnv;
          const preset = ENV_PRESETS[env];
          if (!preset || !this.chatCmdCode || !this.chatInput) return;
          this.chatPane!.querySelectorAll<HTMLButtonElement>('[data-env]').forEach((other) => {
            const active = other === btn;
            other.classList.toggle('is-active', active);
            other.setAttribute('aria-pressed', String(active));
          });
          this.chatCmdCode.textContent = preset.cmd;
          this.chatInput.placeholder = preset.placeholder;
        });
      });
      this.chatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!this.chatInput || !this.chatMessages) return;
        const text = this.chatInput.value.trim();
        const pillNames = this.attachedPills.map((p) => p.title);
        if (!text && !pillNames.length) return;

        const userBubble = document.createElement('div');
        userBubble.className = 'chat-msg is-user';
        userBubble.innerHTML =
          (pillNames.length
            ? `<div class="chat-msg-pills">${pillNames.map((n) => `<span>${esc(n)}</span>`).join('')}</div>`
            : '') + esc(text || 'Continue using the attached context.');
        this.chatMessages.appendChild(userBubble);

        const agentBubble = document.createElement('div');
        agentBubble.className = 'chat-msg is-agent';
        agentBubble.innerHTML = pillNames.length
          ? `Got it. Using context from <strong>${esc(pillNames.join(', '))}</strong> (demo preview).`
          : 'Demo preview: click any station in YakScope and hit <strong>Attach context to chat</strong> to see it land right here.';
        this.chatMessages.appendChild(agentBubble);

        this.chatInput.value = '';
        this.attachedPills = [];
        this.renderChatPills();
        this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
      });
    }
    this.subagentsBtn?.addEventListener('click', () => {
      this.store.setShowSubagents(!this.store.showSubagents);
    });
    this.gravesBtn.addEventListener('click', () => {
      this.store.setShowGraves(!this.store.showGraves);
    });
    this.guardrailsToggleBtn?.addEventListener('click', () => {
      this.store.setShowGuardrails(!this.store.showGuardrails);
    });

    // Decay sliders (live preview on input, persist on change)
    this.idleInput.addEventListener('input', () => {
      const d = Number(this.idleInput.value);
      const g = Math.max(this.store.ghostDays, d + 1);
      this.store.setDecay(d, g);
    });
    this.idleInput.addEventListener('change', () => {
      const d = Number(this.idleInput.value);
      const g = Math.max(this.store.ghostDays, d + 1);
      this.adapter.onMutate?.({ type: 'set_decay', dormantAfterDays: d, ghostAfterDays: g });
    });
    this.fadeInput.addEventListener('input', () => {
      const g = Number(this.fadeInput.value);
      const d = Math.min(this.store.dormantDays, g - 1);
      this.store.setDecay(d, g);
    });
    this.fadeInput.addEventListener('change', () => {
      const g = Number(this.fadeInput.value);
      const d = Math.min(this.store.dormantDays, g - 1);
      this.adapter.onMutate?.({ type: 'set_decay', dormantAfterDays: d, ghostAfterDays: g });
    });
    $('resetDecay').addEventListener('click', () => {
      this.store.resetDecay();
      this.adapter.onMutate?.({ type: 'reset_decay' });
    });
    this.resetSnoozesBtn?.addEventListener('click', () => {
      this.store.clearSnoozes();
      this.notify('Snoozed tips restored', 'Active guardrails are visible again.');
    });

    // Navigation rail
    $('locate').addEventListener('click', () => {
      this.stopReplay();
      this.store.setDay(this.store.graph.maxDay);
      const cur = this.store.getCurrentConversation();
      if (cur) {
        this.store.setSelected(cur.id);
      } else {
        this.store.setShowGraves(true);
        const fallback = this.store.graph.conversations.find((c) => c.isCurrent);
        if (fallback) this.store.setSelected(fallback.id);
      }
    });
    $('fit').addEventListener('click', () => {
      this.store.setSelected(null);
      this.scene.flyTo(null);
    });
    $('plus').addEventListener('click', () => this.scene.zoomBy(1.25));
    $('minus').addEventListener('click', () => this.scene.zoomBy(0.8));
    $('close').addEventListener('click', () => this.store.setSelected(null));

    // Timeline scrubber & replay
    this.playBtn.addEventListener('click', () => {
      if (this.store.playing) {
        this.stopReplay();
        this.refresh();
      } else {
        this.store.setSelected(null);
        if (this.store.day >= this.store.graph.maxDay) {
          this.store.setDay(1);
        }
        this.store.setPlaying(true);
        this.scheduleReplay();
      }
    });
    this.speedSelect.addEventListener('change', () => {
      this.store.setPlaybackRate(Number(this.speedSelect.value));
      this.scheduleReplay();
    });
    this.dayInput.addEventListener('input', () => {
      this.stopReplay();
      if (this.store.selectedId) this.store.setSelected(null);
      this.store.setDay(Number(this.dayInput.value));
    });

    // Backdrop click closes dialog
    this.modalEl.addEventListener('click', (e) => {
      if (e.target === this.modalEl) {
        const r = this.modalEl.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
          this.modalEl.close();
        }
      }
    });

    document.addEventListener('click', this.onDocumentClick);
    document.addEventListener('pointerdown', this.onDocumentPointerDown);
    document.addEventListener('keydown', this.onKeyDown);
  }

  public dispose(): void {
    this.stopReplay();
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    if (this.coachShowTimer !== null) clearTimeout(this.coachShowTimer);
    if (this.coachHideTimer !== null) clearTimeout(this.coachHideTimer);
    this.unsubscribe();
    document.removeEventListener('click', this.onDocumentClick);
    document.removeEventListener('pointerdown', this.onDocumentPointerDown);
    document.removeEventListener('keydown', this.onKeyDown);
  }
}
