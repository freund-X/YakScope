import './styles.css';
import yakTileUrl from './assets/marks/yak-tile.svg';
import { YakScopeMcpBridge } from './mcp-bridge';
import { ArchitecturalTransitScene } from './scene';
import { ProjectMindStore } from './state';
import { ProjectMindUI } from './ui';

const explorerMark = document.getElementById('explorer-yak-mark') as HTMLImageElement | null;
if (explorerMark) {
  explorerMark.src = yakTileUrl;
}

const canvas = document.getElementById('map') as HTMLCanvasElement | null;
const baseEl = document.getElementById('base');
const loadingEl = document.getElementById('app-loading');

function setLoading(loading: boolean, label?: string): void {
  if (!loadingEl) return;
  loadingEl.hidden = !loading;
  if (label) loadingEl.textContent = label;
}

if (canvas && baseEl) {
  const store = new ProjectMindStore();
  const scene = new ArchitecturalTransitScene(canvas, store, () => {
    const canvasRect = canvas.getBoundingClientRect();
    const baseRect = baseEl.getBoundingClientRect();
    return Math.max(80, canvasRect.bottom - baseRect.top);
  });

  const bridge = new YakScopeMcpBridge(store, {
    onLoadingChange: setLoading,
    onStatusMessage: (title, body) => {
      const toast = document.getElementById('toast');
      if (!toast) return;
      toast.hidden = false;
      toast.replaceChildren();
      const head = document.createElement('div');
      head.className = 'between';
      const bold = document.createElement('b');
      bold.textContent = title;
      head.appendChild(bold);
      toast.appendChild(head);
      if (body) {
        const pre = document.createElement('pre');
        pre.className = 'mono';
        pre.textContent = body;
        toast.appendChild(pre);
      }
      window.setTimeout(() => {
        toast.hidden = true;
      }, 4500);
    },
  });

  const ui = new ProjectMindUI(store, scene, undefined, {
    mode: 'mcp-app',
    canAttachContext: () => bridge.canAttachContext(),
    canOpenFile: () => bridge.canOpenFile(),
    onAttachContext: (entity, payload) => bridge.attachContext(entity, payload),
    onGuardrailAction: (insight) => bridge.attachGuardrailPrompt(insight),
    onOpenFile: (filePath) => bridge.openFile(filePath),
    onMutate: (mutation) => bridge.mutate(mutation),
    onBranch: (parentId, title, role) => bridge.branch(parentId, title, role),
    onSync: () => bridge.sync(),
    onToggleSample: (useSample) => bridge.sync({ useSample }),
  });

  void bridge.connect();

  window.addEventListener('beforeunload', () => {
    ui.dispose();
    scene.dispose();
  });
}
