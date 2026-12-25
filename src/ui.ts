import { type ArchitecturalTransitScene } from './scene';
import { type ProjectMindStore } from './state';
import {
  ALL_LEGEND_ROLES,
  EDGE_LABELS,
  LEGEND_SHORT_LABELS,
  ROLE_COLORS,
  ROLE_LABELS,
  STATUS_LABELS,
  TOOL_LABELS,
  isFeatureEntity,
  type MapEntity,
  type NodeRole,
  type ViewGranularity,
} from './types';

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
  private unsubscribe: () => void;
  private playTimer: number | null = null;
  private toastTimer: number | null = null;

  private statsEl = $('stats');
  private legendEl = $('legend');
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
  private modalEl = $<HTMLDialogElement>('modal');
  private toastEl = $('toast');

  private explorerEl = $('explorer-view');
  private chatSplitBtn = $<HTMLButtonElement>('chat-split-btn');
  private chatSplitLabel = $('chat-split-label');
  private chatPane = $('chat-pane');
  private chatCmdCode = $('chat-cmd-code');
  private chatMessages = $('chat-messages');
  private chatPillsEl = $('chat-pills');
  private chatForm = $<HTMLFormElement>('chat-send-form');
  private chatInput = $<HTMLInputElement>('chat-input');
  private attachedPills: { id: string; title: string; color: string; filesCount: number }[] = [];

  private drawerEl = $('drawer');
  private kindEl = $('kind');
  private detailEl = $('detail');
  private actionsEl = $('actions');

  constructor(
    store: ProjectMindStore,
    scene: ArchitecturalTransitScene,
    onNavigateHome?: () => void,
  ) {
    this.store = store;
    this.scene = scene;

    const brandHomeBtn = document.getElementById('explorer-home-btn');
    if (brandHomeBtn && onNavigateHome) {
      brandHomeBtn.addEventListener('click', onNavigateHome);
    }

    // Hydrate inline SVG icons
    document.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
      const iconName = el.dataset.icon!;
      el.outerHTML = svg(iconName);
    });

    $('project-label').textContent = store.config.projectName;

    // Build 28 timeline tick marks
    const maxDay = store.graph.maxDay;
    this.dayInput.max = String(maxDay);
    this.ticksEl.innerHTML = Array.from({ length: maxDay }, (_, i) => {
      const d = i + 1;
      const major = d === 1 || d === 7 || d === 14 || d === 21 || d === maxDay;
      const pct = ((d - 1) / Math.max(1, maxDay - 1)) * 100;
      return `<span class="tick${major ? ' major' : ''}" style="left:${pct}%">${major ? `<em>Day ${d}</em>` : ''}</span>`;
    }).join('');

    this.bindEvents();
    this.setChatSplit(window.innerWidth > 1090);
    this.refresh();

    this.unsubscribe = this.store.subscribe((reason) => {
      if (reason === 'hover') return; // Canvas updates smoothly without DOM thrash
      this.refresh();
    });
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

  private togglePopover(target?: 'browse' | 'decay'): void {
    const list: ('browse' | 'decay')[] = ['browse', 'decay'];
    for (const name of list) {
      const el = name === 'browse' ? this.browsePop : this.decayPop;
      el.hidden = name === target ? !el.hidden : true;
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
    const payload = this.store.buildContextPayload(entity);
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

  private renderLegend(): void {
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
          ${dot(ROLE_COLORS[role])}
          <span>${LEGEND_SHORT_LABELS[role]}</span>
        </button>
      `;
    }).join('');
  }

  private refresh(): void {
    const counts = this.store.getCounts();
    const day = this.store.day;
    const maxDay = this.store.graph.maxDay;

    this.statsEl.innerHTML = `
      <span class="live${day < maxDay ? ' past' : ''}">${day === maxDay ? 'Live' : `Day ${day}`}</span>
      <span><b>${counts.features}</b> feature${counts.features === 1 ? '' : 's'}</span>
      <i></i>
      <span><b>${counts.conversations}</b> conversation${counts.conversations === 1 ? '' : 's'}</span>
      <i></i>
      <span><b>${counts.links}</b> links</span>
    `;

    // Active file highlight filter pill
    if (this.store.highlightedFile) {
      this.filePill.hidden = false;
      this.filePillName.textContent = this.store.highlightedFile;
    } else {
      this.filePill.hidden = true;
    }

    this.gravesBtn.setAttribute('aria-checked', String(this.store.showGraves));

    this.dayInput.value = String(day);
    this.setRangeProgress(this.dayInput);
    this.dayText.innerHTML = `Day ${day} <span>/ ${maxDay}</span>`;

    Array.from(this.ticksEl.children).forEach((el, i) => {
      el.classList.toggle('passed', i < day);
    });

    this.playBtn.innerHTML = svg(this.store.playing ? 'pause' : 'play');
    const playLabel = this.store.playing ? 'Pause timeline' : 'Play timeline';
    this.playBtn.title = playLabel;
    this.playBtn.setAttribute('aria-label', playLabel);

    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      const on = btn.dataset.mode === this.store.mode;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });

    this.idleInput.value = String(this.store.dormantDays);
    this.fadeInput.value = String(this.store.ghostDays);
    this.setRangeProgress(this.idleInput);
    this.setRangeProgress(this.fadeInput);
    this.idledOut.textContent = `${this.store.dormantDays} ${this.store.dormantDays === 1 ? 'day' : 'days'}`;
    this.fadedOut.textContent = `${this.store.ghostDays} days`;
    this.decayCount.textContent = `${counts.dormant} dormant · ${counts.ghost} auto-ghosted · ${counts.killed} killed`;

    // Feature browser popover
    const visibleFeatures = this.store.graph.features.filter((f) =>
      this.store.isVisible(f),
    );
    this.browsePop.innerHTML = `
      <h3>${esc(this.store.config.projectName)} (Sample) · Day ${day}</h3>
      <span class="repo-meta">.yakscope/graph.json · ${this.store.config.storageMode}-tracked</span>
      ${visibleFeatures
        .map((f) => {
          const st = this.store.getEffectiveStatus(f);
          const statusText = st === 'hidden' ? 'Hidden' : STATUS_LABELS[st];
          return this.itemHtml(
            f,
            `${statusText} · ${this.store.getMembers(f.id).length} threads`,
          );
        })
        .join('')}
    `;

    this.renderLegend();

    if (this.store.selectedId) {
      const ent = this.store.getEntity(this.store.selectedId);
      if (ent && this.store.isVisible(ent)) {
        this.drawerEl.classList.add('open');
        this.drawerEl.setAttribute('aria-hidden', 'false');
        this.renderInspector(ent);
        return;
      }
    }
    this.drawerEl.classList.remove('open');
    this.drawerEl.setAttribute('aria-hidden', 'true');
  }

  private renderInspector(entity: MapEntity): void {
    const snap = this.store.getSnapshot(entity);
    const isFeat = isFeatureEntity(snap);
    const list = isFeat
      ? this.store.getMembers(snap.id).map((m) => this.store.getConversationSnapshot(m))
      : [snap];
    const neigh = this.store.getRelated(snap.id);
    const files = [...new Set(list.flatMap((a) => a.filesTouched))];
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

    let html = `
      <h2>${esc(snap.title)}</h2>
      <div class="badges">
        ${badge(ROLE_LABELS[role], col)}
        ${badge(statusText, dead ? ROLE_COLORS.ghost : '#86e3c3')}
        ${isFeat
          ? badge(`${list.length} threads`)
          : badge(TOOL_LABELS[snap.sourceTool]) + badge(st === 'shipped' ? 'Merged' : 'Unmerged')
        }
      </div>
    `;

    if (!isFeat) {
      html += `<div class="row branch">${svg('branch')}<code>${esc(snap.gitBranch)}</code></div>`;
    }

    html += `
      <p>Day ${minCreated} – ${maxTouched} &nbsp;·&nbsp; ${commits} commits${this.store.day < this.store.graph.maxDay ? ' total' : ''}</p>
      <p>${esc(this.store.getSummary(snap))}</p>
    `;

    if (snap.promotedDay !== undefined && snap.promotedDay <= this.store.day && !dead) {
      html += `<div class="call">Promoted to core on Day ${snap.promotedDay}.</div>`;
    }

    if (st === 'killed') {
      const tomb = snap.tombstone || list.find((a) => a.tombstone)?.tombstone || 'Manually pruned.';
      html += `<div class="call" style="border-color:#93a1b6"><b>Tombstone · Day ${snap.killedDay ?? this.store.day}</b><br>${esc(tomb)}</div>`;
    }

    if (!isFeat && (st === 'dormant' || st === 'ghost')) {
      html += `<div class="call">No activity for ${this.store.day - snap.lastTouchedDay} days on this unmerged branch. Elevation sank automatically.</div>`;
    }

    if (isFeat) {
      html += `<h4>Conversations</h4>${list
        .map((a) => {
          const ast = this.store.getEffectiveStatus(a);
          return this.itemHtml(a, `${ast === 'hidden' ? '' : STATUS_LABELS[ast]} · ${TOOL_LABELS[a.sourceTool]}`);
        })
        .join('')}`;
    } else {
      html += `<h4>Key decisions</h4>${
        snap.keyDecisions.length
          ? `<ul>${snap.keyDecisions.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`
          : '<p>No decisions recorded yet.</p>'
      }`;
    }

    html += `
      <h4><span>Files touched · ${files.length}</span><span style="font-size:10px;letter-spacing:0;text-transform:none;font-weight:400;color:#7e8ba3">Show shared files</span></h4>
      <div class="file-list">
        ${
          files.length
            ? files
                .map((f) => {
                  const co = this.store.getFileCoTouchCount(f);
                  const active = this.store.highlightedFile === f;
                  return `<button type="button" class="file-chip${active ? ' is-active' : ''}" data-file="${esc(f)}">${esc(f)}${co > 1 ? `<span>×${co}</span>` : ''}</button>`;
                })
                .join('')
            : '<p>No file changes yet.</p>'
        }
      </div>
    `;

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

    html += `<div style="margin-top:18px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08);font:10.5px var(--mono);color:#7e8ba3;letter-spacing:0.03em">Source · .yakscope/graph.json (${this.store.config.storageMode}-tracked · sample project)</div>`;

    this.detailEl.innerHTML = html;

    // Action bar
    let actions = `<button type="button" class="primary action" id="attach">${svg('clip')}Attach context to chat</button>`;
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

    // Bind file highlight chips
    this.detailEl.querySelectorAll<HTMLButtonElement>('[data-file]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.file!;
        this.store.setHighlightedFile(f);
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
      if (updated) this.notify('Branch revived', updated.gitBranch);
    });

    this.actionsEl.querySelector('#promote')?.addEventListener('click', () => {
      const updated = this.store.promoteConversation(entity.id);
      if (updated) this.notify('Promoted to core', `${updated.title} elevated.`);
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
      });
    });

    this.actionsEl.querySelector('#spawn')?.addEventListener('click', () => {
      this.openModal(
        'Branch new conversation',
        `
          <p>Spawn a new Antigravity conversation linked from “${esc(entity.title)}” and move the <em>You Are Here</em> beacon to it.</p>
          <form id="branch-form">
            <label for="branch-title" class="field-label">Conversation title</label>
            <input id="branch-title" class="field" placeholder="e.g. Add airport shuttle split" required maxlength="80" autocomplete="off" />
            <label for="branch-role" class="field-label">Node role</label>
            <select id="branch-role" class="field">
              <option value="spike" selected>Experiment / Spike</option>
              <option value="feature">Feature</option>
              <option value="decision">Architecture Decision</option>
              <option value="bugfix">Bugfix</option>
              <option value="pillar">Roadmap Pillar</option>
            </select>
            <div class="row" style="gap:8px;margin-top:6px">
              <button type="button" class="action" id="branch-back">Cancel</button>
              <button type="submit" class="primary action">Spawn Branch</button>
            </div>
          </form>
        `,
      );
      const titleInput = this.modalEl.querySelector<HTMLInputElement>('#branch-title')!;
      titleInput.focus();
      this.modalEl.querySelector('#branch-back')?.addEventListener('click', () => {
        this.modalEl.close();
      });
      this.modalEl.querySelector('#branch-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const roleVal = this.modalEl.querySelector<HTMLSelectElement>('#branch-role')!.value as NodeRole;
        const created = this.store.branchConversation(entity.id, titleInput.value, roleVal);
        this.modalEl.close();
        if (created) {
          this.notify('Live branch created', `${created.gitBranch}\nBeacon moved to "${created.title}".`);
        }
      });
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
        <p>Each machined station represents a conversation. Extruded frosted glass platforms group features. <b>Height encodes maturity</b>: shipped and promoted work rises higher; decaying or killed branches sink toward the datum grid.</p>
        <h4>Connections</h4>
        <p>Thick glowing rails trace lineage and strong dependencies. Dashed ice-blue arcs with an interchange ring indicate shared files. Hover any rail to preview its coupling and filenames.</p>
        <h4>Explore</h4>
        <p>Click any role in the bottom legend to filter. Click any file inside the Inspector to highlight every conversation touching that file. Drag to orbit, right-drag to pan, scroll to zoom.</p>
        <p><kbd>/</kbd> Search &nbsp; <kbd>F</kbd> Fit &nbsp; <kbd>Esc</kbd> Close</p>
        <h4>Replay &amp; schema</h4>
        <p><strong>Daytrip</strong> is a sample project loaded from <code class="mono">.yakscope/graph.json</code>. Day 19 kills the live flight tracker; Day 21 promotes rainy-day backup plans. Edits on Day 28 are sandboxed locally. Opens right inside your existing coding workspace (Antigravity, Claude Code, Codex, or your IDE), not a separate tool.</p>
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
    if (!(e.target as HTMLElement | null)?.closest('.pop, #tune, #project')) {
      this.togglePopover();
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.modalEl.open || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape') {
      if (!this.toastEl.hidden) {
        this.toastEl.hidden = true;
      } else if (!this.decayPop.hidden || !this.browsePop.hidden) {
        this.togglePopover();
      } else if (this.store.highlightedFile) {
        this.store.setHighlightedFile(null);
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
    // Granularity segmented switch
    $('modes').addEventListener('click', (e) => {
      const m = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset.mode as
        | ViewGranularity
        | undefined;
      if (m) this.store.setMode(m);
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

    // Top bar actions
    $('project').addEventListener('click', () => this.togglePopover('browse'));
    $('tune').addEventListener('click', () => this.togglePopover('decay'));
    $('search').addEventListener('click', () => this.openSearch());
    $('help').addEventListener('click', () => this.openHelp());
    this.chatSplitBtn.addEventListener('click', () => {
      this.setChatSplit(!this.explorerEl.classList.contains('is-split'));
    });
    $('chat-pane-close').addEventListener('click', () => this.setChatSplit(false));
    this.chatPane.querySelectorAll<HTMLButtonElement>('[data-env]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const env = btn.dataset.env as PreviewEnv;
        const preset = ENV_PRESETS[env];
        if (!preset) return;
        this.chatPane.querySelectorAll<HTMLButtonElement>('[data-env]').forEach((other) => {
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
    this.gravesBtn.addEventListener('click', () => {
      this.store.setShowGraves(!this.store.showGraves);
    });

    // Decay sliders
    this.idleInput.addEventListener('input', () => {
      const d = Number(this.idleInput.value);
      this.store.setDecay(d, Math.max(this.store.ghostDays, d + 1));
    });
    this.fadeInput.addEventListener('input', () => {
      const g = Number(this.fadeInput.value);
      this.store.setDecay(Math.min(this.store.dormantDays, g - 1), g);
    });
    $('resetDecay').addEventListener('click', () => this.store.resetDecay());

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
    this.unsubscribe();
    document.removeEventListener('click', this.onDocumentClick);
    document.removeEventListener('pointerdown', this.onDocumentPointerDown);
    document.removeEventListener('keydown', this.onKeyDown);
  }
}
