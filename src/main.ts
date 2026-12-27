import './styles.css';
import './landing.css';
import yakTileUrl from './assets/marks/yak-tile.svg';
import { YakScopeLanding } from './landing';
import { ArchitecturalTransitScene } from './scene';
import { ProjectMindStore } from './state';
import { ProjectMindUI } from './ui';

let landingInstance: YakScopeLanding | null = null;
let explorerScene: ArchitecturalTransitScene | null = null;
let explorerUI: ProjectMindUI | null = null;
let isTransitioning = false;

const landingEl = document.getElementById('landing-view')!;
const explorerEl = document.getElementById('explorer-view')!;
const curtainEl = document.getElementById('view-curtain')!;

const explorerMark = document.getElementById('explorer-yak-mark') as HTMLImageElement | null;
if (explorerMark) {
  explorerMark.src = yakTileUrl;
}

function mountLanding(): void {
  teardownLanding();
  teardownExplorer();
  explorerEl.hidden = true;
  landingEl.hidden = false;
  document.title = 'YakScope · You Stayed to Shave 17 Yaks';
  landingInstance = new YakScopeLanding(landingEl, () => navigateTo('#explore'));
}

function teardownLanding(): void {
  landingInstance?.destroy();
  landingInstance = null;
}

function mountExplorer(): void {
  teardownLanding();
  landingEl.hidden = true;
  explorerEl.hidden = false;
  document.title = 'YakScope · Daytrip (Sample)';

  const canvas = document.getElementById('map') as HTMLCanvasElement | null;
  const baseEl = document.getElementById('base');
  if (!canvas || !baseEl) return;

  const store = new ProjectMindStore();
  explorerScene = new ArchitecturalTransitScene(canvas, store, () => {
    const canvasRect = canvas.getBoundingClientRect();
    const baseRect = baseEl.getBoundingClientRect();
    return Math.max(80, canvasRect.bottom - baseRect.top);
  });
  explorerUI = new ProjectMindUI(store, explorerScene, () => navigateTo(''));
}

function teardownExplorer(): void {
  explorerUI?.dispose();
  explorerUI = null;
  explorerScene?.dispose();
  explorerScene = null;
}

function applyRoute(hash: string): void {
  if (hash === '#explore') {
    if (!explorerScene) {
      mountExplorer();
    }
    return;
  }

  const wasMounted = Boolean(landingInstance);
  if (!landingInstance) {
    mountLanding();
  }
  if (hash && hash !== '#top') {
    const instance = landingInstance;
    if (wasMounted) {
      instance?.scrollToHash(hash);
    } else {
      requestAnimationFrame(() => {
        instance?.scrollToHash(hash);
      });
    }
  }
}

function navigateTo(targetHash: string): void {
  const current = window.location.hash;
  const normalizedTarget = targetHash === '#explore' ? '#explore' : '';
  if (current === normalizedTarget && ((normalizedTarget === '#explore' && explorerScene) || (normalizedTarget === '' && landingInstance))) {
    return;
  }

  if (isTransitioning) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const commit = () => {
    if (window.location.hash !== normalizedTarget) {
      window.history.pushState(null, '', normalizedTarget || window.location.pathname + window.location.search);
    }
    applyRoute(normalizedTarget);
  };

  if (reduced) {
    commit();
    return;
  }

  isTransitioning = true;
  curtainEl.classList.remove('is-leaving');
  curtainEl.classList.add('is-active');

  window.setTimeout(() => {
    commit();
    requestAnimationFrame(() => {
      curtainEl.classList.remove('is-active');
      curtainEl.classList.add('is-leaving');
      window.setTimeout(() => {
        curtainEl.classList.remove('is-leaving');
        isTransitioning = false;
      }, 280);
    });
  }, 260);
}

window.addEventListener('hashchange', () => {
  applyRoute(window.location.hash);
});

window.addEventListener('beforeunload', () => {
  teardownLanding();
  teardownExplorer();
});

// Initial boot
applyRoute(window.location.hash);
