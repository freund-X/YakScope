import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import yakInkUrl from './assets/marks/yak-ink.svg';
import yakTileUrl from './assets/marks/yak-tile.svg';
import sceneHeroUrl from './assets/scene-hero.jpg';
import sceneNightUrl from './assets/scene-night.jpg';
import sceneShavedUrl from './assets/scene-shaved.jpg';
import { ArchitecturalTransitScene } from './scene';
import { ProjectMindStore } from './state';
import {
  getThemeMeta,
  isLightTheme,
  THEME_ROLE_COLORS,
  type MapTheme,
} from './themes';

gsap.registerPlugin(ScrollTrigger);

interface WoolTuft {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  size: number;
  life: number;
  maxLife: number;
  color: string;
}

function trackEvent(event: string, label?: string): void {
  if (typeof window === 'undefined') return;
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
  if (typeof navigator.sendBeacon !== 'function') return;
  try {
    const body = JSON.stringify(label ? { event, label } : { event });
    navigator.sendBeacon('/api/event', new Blob([body], { type: 'application/json' }));
  } catch {
    // Fail open: analytics beacons must never interfere with UI actions.
  }
}

const WOOL_COLORS = ['#4f2f1e', '#6d4129', '#8a5638', '#3c2216', '#9d6847'];

const MOOD_LEVELS: { min: number; text: string }[] = [
  { min: 0, text: 'Just a 5-min tweak.' },
  { min: 8, text: 'Redesigning the trip card...' },
  { min: 28, text: 'Yak getting nervous.' },
  { min: 55, text: 'Deeply suspicious.' },
  { min: 82, text: 'Bald. Shipped nothing.' },
];

class HeroShaveStage {
  private shaveCanvas: HTMLCanvasElement;
  private shaveCtx: CanvasRenderingContext2D;
  private tuftsCanvas: HTMLCanvasElement;
  private tuftsCtx: CanvasRenderingContext2D;
  private maskCanvas: HTMLCanvasElement;
  private maskCtx: CanvasRenderingContext2D;

  private heroImg = new Image();
  private heroReady = false;
  private tufts: WoolTuft[] = [];
  private rafId: number | null = null;
  private sweepRafId: number | null = null;
  private lastTime = 0;

  private w = 1;
  private h = 1;
  private dpr = 1;
  private dragging = false;
  private lastPt: { x: number; y: number } | null = null;
  private shavedPct = 0;
  private strokeCount = 0;
  private isVisible = true;
  private isPageVisible = !document.hidden;
  private reduced: boolean;
  private disposed = false;

  private coverBox = { sx: 0, sy: 0, sw: 1600, sh: 900, dx: 0, dy: 0, dw: 1, dh: 1 };
  private onProgress: (pct: number) => void;
  private resizeObserver: ResizeObserver;
  private intersectionObserver: IntersectionObserver;

  constructor(
    shaveCanvas: HTMLCanvasElement,
    tuftsCanvas: HTMLCanvasElement,
    reduced: boolean,
    onProgress: (pct: number) => void,
  ) {
    this.shaveCanvas = shaveCanvas;
    this.shaveCtx = shaveCanvas.getContext('2d')!;
    this.tuftsCanvas = tuftsCanvas;
    this.tuftsCtx = tuftsCanvas.getContext('2d')!;
    this.maskCanvas = document.createElement('canvas');
    this.maskCtx = this.maskCanvas.getContext('2d', { willReadFrequently: true })!;
    this.reduced = reduced;
    this.onProgress = onProgress;

    this.resize();

    this.heroImg.decoding = 'async';
    this.heroImg.onload = () => {
      if (this.disposed) return;
      this.heroReady = true;
      this.resetCoat();
    };
    this.heroImg.src = sceneHeroUrl;

    this.resizeObserver = new ResizeObserver(() => this.resize(true));
    this.resizeObserver.observe(shaveCanvas);

    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        this.isVisible = entries.some((e) => e.isIntersecting);
        if (!this.isVisible) this.stopLoop();
      },
      { threshold: 0.02 },
    );
    this.intersectionObserver.observe(shaveCanvas);

    document.addEventListener('visibilitychange', this.onVisibility);
    shaveCanvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove, { passive: true });
    window.addEventListener('pointerup', this.onPointerUp);
  }

  private focalPoint(): { fx: number; fy: number } {
    const mobile = window.innerWidth <= 768;
    return mobile ? { fx: 0.7, fy: 0.18 } : { fx: 0.74, fy: 0.18 };
  }

  private computeCover(iw: number, ih: number, cw: number, ch: number): void {
    const { fx, fy } = this.focalPoint();
    const imgRatio = iw / ih;
    const boxRatio = cw / ch;
    let sw = iw;
    let sh = ih;
    let sx = 0;
    let sy = 0;

    if (imgRatio > boxRatio) {
      sw = ih * boxRatio;
      sx = (iw - sw) * fx;
    } else {
      sh = iw / boxRatio;
      sy = (ih - sh) * fy;
    }
    this.coverBox = { sx, sy, sw, sh, dx: 0, dy: 0, dw: cw, dh: ch };
  }

  private resize(preserve = false): void {
    const rect = this.shaveCanvas.getBoundingClientRect();
    const nw = Math.max(1, Math.round(rect.width));
    const nh = Math.max(1, Math.round(rect.height));
    if (preserve && nw === this.w && nh === this.h) return;

    this.w = nw;
    this.h = nh;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    this.shaveCanvas.width = Math.round(this.w * this.dpr);
    this.shaveCanvas.height = Math.round(this.h * this.dpr);
    this.shaveCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.tuftsCanvas.width = Math.round(this.w * this.dpr);
    this.tuftsCanvas.height = Math.round(this.h * this.dpr);
    this.tuftsCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.maskCanvas.width = Math.round(this.w * this.dpr);
    this.maskCanvas.height = Math.round(this.h * this.dpr);
    this.maskCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    if (this.heroReady) {
      this.drawHeroCoat();
      if (this.shavedPct >= 88) {
        this.maskCtx.clearRect(0, 0, this.w, this.h);
        this.shaveCtx.clearRect(0, 0, this.w, this.h);
      }
    }
  }

  private drawHeroCoat(): void {
    if (!this.heroReady) return;
    this.computeCover(this.heroImg.naturalWidth, this.heroImg.naturalHeight, this.w, this.h);
    const { sx, sy, sw, sh, dx, dy, dw, dh } = this.coverBox;
    this.maskCtx.globalCompositeOperation = 'source-over';
    this.maskCtx.clearRect(0, 0, this.w, this.h);
    this.maskCtx.drawImage(this.heroImg, sx, sy, sw, sh, dx, dy, dw, dh);
    this.composite();
  }

  private composite(): void {
    this.shaveCtx.clearRect(0, 0, this.w, this.h);
    this.shaveCtx.drawImage(this.maskCanvas, 0, 0, this.w, this.h);
  }

  public resetCoat(): void {
    this.cancelSweep();
    this.shavedPct = 0;
    this.strokeCount = 0;
    this.drawHeroCoat();
    this.onProgress(0);
  }

  public triggerShaveSweep(): void {
    this.cancelSweep();
    if (!this.heroReady) return;

    if (this.reduced) {
      this.maskCtx.clearRect(0, 0, this.w, this.h);
      this.shaveCtx.clearRect(0, 0, this.w, this.h);
      this.shavedPct = 100;
      this.onProgress(100);
      return;
    }

    const start = performance.now();
    const duration = 880;
    const bandTop = this.h * 0.08;
    const bandBottom = this.h * 0.94;
    const leftX = this.w * (window.innerWidth <= 768 ? 0.14 : 0.36);
    const rightX = this.w * 1.02;

    const step = (now: number) => {
      if (this.disposed) return;
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const cx = leftX + (rightX - leftX) * eased;

      // Sweep clipper passes across the yak body and head
      for (let i = 0; i < 4; i++) {
        const py = bandTop + ((bandBottom - bandTop) * (i + 0.45)) / 4 + Math.sin(t * 24 + i) * 28;
        this.eraseCircle(cx, py, Math.max(72, this.w * 0.09), 3);
      }

      const pct = Math.min(100, Math.round(eased * 100));
      this.shavedPct = pct;
      this.onProgress(pct);

      if (t < 1) {
        this.sweepRafId = requestAnimationFrame(step);
      } else {
        this.sweepRafId = null;
        this.maskCtx.clearRect(0, 0, this.w, this.h);
        this.shaveCtx.clearRect(0, 0, this.w, this.h);
      }
    };
    this.sweepRafId = requestAnimationFrame(step);
  }

  private cancelSweep(): void {
    if (this.sweepRafId !== null) {
      cancelAnimationFrame(this.sweepRafId);
      this.sweepRafId = null;
    }
  }

  private onPointerDown = (e: PointerEvent): void => {
    // Keep touch scrolling natural on mobile; drag-to-shave works seamlessly with mouse/pen
    if (e.pointerType === 'touch') return;
    if (e.button !== 0 || !this.heroReady) return;
    this.cancelSweep();
    this.dragging = true;
    const rect = this.shaveCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    this.lastPt = { x, y };
    this.eraseCircle(x, y, 56, 4);
    this.updateProgressEstimate();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging || !this.lastPt) return;
    const rect = this.shaveCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const dx = x - this.lastPt.x;
    const dy = y - this.lastPt.y;
    const dist = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(dist / 18));

    for (let i = 1; i <= steps; i++) {
      const ix = this.lastPt.x + (dx * i) / steps;
      const iy = this.lastPt.y + (dy * i) / steps;
      this.eraseCircle(ix, iy, 58, i % 2 === 0 ? 2 : 0);
    }

    this.lastPt = { x, y };
    this.strokeCount++;
    if (this.strokeCount % 3 === 0) {
      this.updateProgressEstimate();
    }
  };

  private onPointerUp = (): void => {
    if (!this.dragging) return;
    this.dragging = false;
    this.lastPt = null;
    this.updateProgressEstimate();
  };

  private eraseCircle(x: number, y: number, r: number, tuftCount: number): void {
    const mctx = this.maskCtx;
    mctx.save();
    mctx.globalCompositeOperation = 'destination-out';
    const g = mctx.createRadialGradient(x, y, r * 0.35, x, y, r);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    mctx.fillStyle = g;
    mctx.beginPath();
    mctx.arc(x, y, r, 0, Math.PI * 2);
    mctx.fill();
    mctx.restore();
    this.composite();

    if (!this.reduced && tuftCount > 0 && x > this.w * 0.35) {
      this.spawnTufts(x, y, tuftCount);
    }
  }

  private spawnTufts(x: number, y: number, count: number): void {
    for (let i = 0; i < count; i++) {
      if (this.tufts.length > 90) this.tufts.shift();
      this.tufts.push({
        x: x + (Math.random() - 0.5) * 44,
        y: y + (Math.random() - 0.5) * 44,
        vx: (Math.random() - 0.5) * 180 + 40,
        vy: -50 - Math.random() * 110,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 8,
        size: 5 + Math.random() * 9,
        life: 0,
        maxLife: 0.75 + Math.random() * 0.75,
        color: WOOL_COLORS[Math.floor(Math.random() * WOOL_COLORS.length)],
      });
    }
    this.startLoop();
  }

  private updateProgressEstimate(): void {
    // Sample alpha across the yak region in maskCanvas
    const startX = Math.floor(this.maskCanvas.width * 0.42);
    const endX = Math.floor(this.maskCanvas.width * 0.94);
    const startY = Math.floor(this.maskCanvas.height * 0.14);
    const endY = Math.floor(this.maskCanvas.height * 0.92);
    const w = endX - startX;
    const h = endY - startY;
    if (w <= 0 || h <= 0) return;

    const data = this.maskCtx.getImageData(startX, startY, w, h).data;
    const stride = Math.max(8, Math.floor(Math.min(w, h) / 14)) * 4;
    let total = 0;
    let cleared = 0;
    for (let i = 3; i < data.length; i += stride) {
      total++;
      if (data[i] < 130) cleared++;
    }
    const pct = total > 0 ? Math.min(100, Math.round((cleared / total) * 128)) : 0;
    if (pct !== this.shavedPct) {
      this.shavedPct = pct;
      this.onProgress(pct);
    }
  }

  private onVisibility = (): void => {
    this.isPageVisible = !document.hidden;
    if (!this.isPageVisible) this.stopLoop();
  };

  private startLoop(): void {
    if (this.rafId !== null || this.disposed || this.reduced || !this.isVisible || !this.isPageVisible) return;
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private tick = (now: number): void => {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    const ctx = this.tuftsCtx;
    ctx.clearRect(0, 0, this.w, this.h);

    for (let i = this.tufts.length - 1; i >= 0; i--) {
      const t = this.tufts[i];
      t.life += dt;
      if (t.life >= t.maxLife) {
        this.tufts.splice(i, 1);
        continue;
      }
      t.vy += 420 * dt;
      t.vx *= Math.exp(-2.2 * dt);
      t.x += t.vx * dt;
      t.y += t.vy * dt;
      t.rot += t.vrot * dt;

      const alpha = Math.max(0, 1 - t.life / t.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(t.x, t.y);
      ctx.rotate(t.rot);
      ctx.fillStyle = t.color;
      ctx.beginPath();
      ctx.ellipse(0, 0, t.size, t.size * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (this.tufts.length > 0 && this.isVisible && this.isPageVisible) {
      this.rafId = requestAnimationFrame(this.tick);
    } else {
      this.rafId = null;
    }
  };

  public getShavedPct(): number {
    return this.shavedPct;
  }

  public dispose(): void {
    this.disposed = true;
    this.cancelSweep();
    this.stopLoop();
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.shaveCanvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
  }
}

export class YakScopeLanding {
  private root: HTMLElement;
  private onExplore: () => void;
  private lenis: Lenis | null = null;
  private tickerCb: ((time: number) => void) | null = null;
  private ctx: gsap.Context | null = null;
  private previewScene: ArchitecturalTransitScene | null = null;
  private previewStore: ProjectMindStore | null = null;
  private syncNavPolarityFn: (() => void) | null = null;
  private hideCursorFn: (() => void) | null = null;
  private shaveStage: HeroShaveStage | null = null;
  private cleanups: (() => void)[] = [];

  constructor(root: HTMLElement, onExplore: () => void) {
    this.root = root;
    this.onExplore = onExplore;

    document.body.classList.add('is-landing');
    document.documentElement.dataset.navTheme = 'light';

    // Hydrate imported brand marks & optimized scenes
    const setSrc = (id: string, src: string) => {
      const el = this.root.querySelector<HTMLImageElement>(id);
      if (el) el.src = src;
    };
    setSrc('#nav-yak-ink', yakInkUrl);
    setSrc('#nav-yak-tile', yakTileUrl);
    setSrc('#dl-yak-tile', yakTileUrl);
    setSrc('#codex-yak-tile', yakTileUrl);
    setSrc('#hero-shaved-img', sceneShavedUrl);
    setSrc('#night-yak-img', sceneNightUrl);
    setSrc('#kofi-yak-img', sceneNightUrl);
    setSrc('#closer-shaved-img', sceneShavedUrl);

    this.mountHerdPreview();
    this.bindHerdThemes();
    this.hydrateReleaseInfo();
    this.bindNavigation();
    this.bindDownloadSection();
    this.initMotion();
  }

  private hydrateReleaseInfo(): void {
    const release = __YAKSCOPE_PLUGIN_RELEASE__;
    const codex = __YAKSCOPE_CODEX_RELEASE__;
    const versionLabel = `v${release.version}`;
    const codexVersionLabel = `v${codex.version} beta`;

    const heroNote = this.root.querySelector<HTMLElement>('#hero-release-note');
    if (heroNote) {
      heroNote.textContent = `Antigravity ${versionLabel} & Codex ${codexVersionLabel} · Direct download ↓`;
    }

    const versionEl = this.root.querySelector<HTMLElement>('#dl-version');
    if (versionEl) versionEl.textContent = versionLabel;

    const sizeEl = this.root.querySelector<HTMLElement>('#dl-size');
    if (sizeEl) {
      sizeEl.textContent =
        release.sizeBytes !== null ? `${Math.max(1, Math.round(release.sizeBytes / 1024))} KB .zip` : '.zip';
    }

    const zipLink = this.root.querySelector<HTMLAnchorElement>('#dl-zip-link');
    if (zipLink) {
      zipLink.href = release.downloadHref;
      zipLink.download = release.archiveName;
    }

    const shaLink = this.root.querySelector<HTMLAnchorElement>('#dl-sha-link');
    if (shaLink) {
      shaLink.href = release.shaHref;
      shaLink.download = `${release.archiveName}.sha256`;
    }

    const verifyWrap = this.root.querySelector<HTMLElement>('#dl-verify');
    if (release.sha256 && shaLink && verifyWrap) {
      shaLink.title = `Download SHA-256 checksum (${release.sha256})`;
      verifyWrap.hidden = false;
    } else if (verifyWrap) {
      verifyWrap.hidden = true;
    }

    const cmdUnix = this.root.querySelector<HTMLElement>('#cmd-unix');
    if (cmdUnix) {
      cmdUnix.textContent = `unzip ${release.archiveName} -d yakscope\ncd yakscope && chmod +x install.sh && ./install.sh`;
    }

    const cmdWin = this.root.querySelector<HTMLElement>('#cmd-win');
    if (cmdWin) {
      cmdWin.textContent = `Expand-Archive ${release.archiveName} yakscope\ncd yakscope; .\\install.ps1`;
    }

    const cmdManual = this.root.querySelector<HTMLElement>('#cmd-manual');
    if (cmdManual) {
      cmdManual.textContent =
        '# Copy yakscope/ so plugin.json sits at:\nmacOS / Linux: ~/.gemini/config/plugins/yakscope/plugin.json\nWindows:       %USERPROFILE%\\.gemini\\config\\plugins\\yakscope\\plugin.json';
    }

    // Hydrate Codex Desktop (Windows beta) release info
    const codexVersionEl = this.root.querySelector<HTMLElement>('#codex-version');
    if (codexVersionEl) codexVersionEl.textContent = codexVersionLabel;

    const codexSizeEl = this.root.querySelector<HTMLElement>('#codex-size');
    if (codexSizeEl) {
      codexSizeEl.textContent =
        codex.sizeBytes !== null ? `${Math.max(1, Math.round(codex.sizeBytes / 1024))} KB .zip` : '.zip';
    }

    const codexZipLink = this.root.querySelector<HTMLAnchorElement>('#codex-zip-link');
    if (codexZipLink) {
      codexZipLink.href = codex.downloadHref;
      codexZipLink.download = codex.archiveName;
    }

    const codexShaLink = this.root.querySelector<HTMLAnchorElement>('#codex-sha-link');
    if (codexShaLink) {
      codexShaLink.href = codex.shaHref;
      codexShaLink.download = `${codex.archiveName}.sha256`;
      if (codex.sha256) {
        codexShaLink.title = `Download SHA-256 checksum (${codex.sha256})`;
      }
    }

    const codexVerifyWrap = this.root.querySelector<HTMLElement>('#codex-verify');
    if (codexVerifyWrap) {
      codexVerifyWrap.hidden = !codex.sha256;
    }

    const codexCmdInstall = this.root.querySelector<HTMLElement>('#codex-cmd-install');
    if (codexCmdInstall) {
      codexCmdInstall.textContent = `Expand-Archive .\\${codex.archiveName} .\\yakscope-codex\ncd .\\yakscope-codex; node install.mjs`;
    }

    const codexCmdVerify = this.root.querySelector<HTMLElement>('#codex-cmd-verify');
    if (codexCmdVerify) {
      codexCmdVerify.textContent = codex.sha256
        ? `Get-FileHash .\\${codex.archiveName} -Algorithm SHA256\n# Expected: ${codex.sha256}`
        : `Get-FileHash .\\${codex.archiveName} -Algorithm SHA256`;
    }
  }

  private async copyText(text: string): Promise<boolean> {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to textarea fallback
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  private bindDownloadSection(): void {
    const tabs = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-install-tab]'));
    const panels = Array.from(this.root.querySelectorAll<HTMLElement>('[data-install-panel]'));
    const copyCmdBtn = this.root.querySelector<HTMLButtonElement>('#install-copy-btn');
    const statusEl = this.root.querySelector<HTMLElement>('#dl-copy-status');

    let activeTab = /windows/i.test(navigator.userAgent) ? 'win' : 'unix';

    const selectTab = (key: string, focus = false) => {
      activeTab = key;
      for (const tab of tabs) {
        const isActive = tab.dataset.installTab === key;
        tab.setAttribute('aria-selected', String(isActive));
        tab.tabIndex = isActive ? 0 : -1;
        if (isActive && focus) tab.focus();
      }
      for (const panel of panels) {
        panel.hidden = panel.dataset.installPanel !== key;
      }
    };

    if (tabs.length > 0) {
      selectTab(activeTab);
    }

    tabs.forEach((tab, idx) => {
      const onClick = () => {
        if (tab.dataset.installTab) selectTab(tab.dataset.installTab);
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const next = tabs[(idx + dir + tabs.length) % tabs.length];
        if (next?.dataset.installTab) selectTab(next.dataset.installTab, true);
      };
      tab.addEventListener('click', onClick);
      tab.addEventListener('keydown', onKeyDown);
      this.cleanups.push(() => {
        tab.removeEventListener('click', onClick);
        tab.removeEventListener('keydown', onKeyDown);
      });
    });

    const announce = (msg: string) => {
      if (statusEl) statusEl.textContent = msg;
    };

    if (copyCmdBtn) {
      let timer: number | null = null;
      const onCopy = async () => {
        const activeCode = this.root.querySelector<HTMLElement>(`[data-install-panel="${activeTab}"] code`);
        const text = activeCode?.textContent?.trim();
        if (!text) return;
        const ok = await this.copyText(text);
        if (ok) {
          trackEvent(`copy_install_${activeTab}`);
        }
        if (timer !== null) window.clearTimeout(timer);
        copyCmdBtn.textContent = ok ? 'Copied' : 'Failed';
        copyCmdBtn.classList.toggle('is-copied', ok);
        announce(ok ? 'Install command copied to clipboard.' : 'Could not copy install command.');
        timer = window.setTimeout(() => {
          copyCmdBtn.textContent = 'Copy';
          copyCmdBtn.classList.remove('is-copied');
          timer = null;
        }, 2000);
      };
      copyCmdBtn.addEventListener('click', onCopy);
      this.cleanups.push(() => {
        copyCmdBtn.removeEventListener('click', onCopy);
        if (timer !== null) window.clearTimeout(timer);
      });
    }

    // Platform switcher (Antigravity / Codex Desktop)
    const platformTabs = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-dl-platform]'));
    const platformPanels = Array.from(this.root.querySelectorAll<HTMLElement>('[data-dl-platform-panel]'));
    const selectPlatform = (key: string, focus = false) => {
      for (const tab of platformTabs) {
        const isActive = tab.dataset.dlPlatform === key;
        tab.setAttribute('aria-selected', String(isActive));
        tab.tabIndex = isActive ? 0 : -1;
        if (isActive && focus) tab.focus();
      }
      for (const panel of platformPanels) {
        panel.hidden = panel.dataset.dlPlatformPanel !== key;
      }
    };
    platformTabs.forEach((tab, idx) => {
      const onClick = () => {
        if (tab.dataset.dlPlatform) selectPlatform(tab.dataset.dlPlatform);
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const next = platformTabs[(idx + dir + platformTabs.length) % platformTabs.length];
        if (next?.dataset.dlPlatform) selectPlatform(next.dataset.dlPlatform, true);
      };
      tab.addEventListener('click', onClick);
      tab.addEventListener('keydown', onKeyDown);
      this.cleanups.push(() => {
        tab.removeEventListener('click', onClick);
        tab.removeEventListener('keydown', onKeyDown);
      });
    });

    // Codex install tabs & copy button
    const codexTabs = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-codex-tab]'));
    const codexPanels = Array.from(this.root.querySelectorAll<HTMLElement>('[data-codex-panel]'));
    const codexCopyBtn = this.root.querySelector<HTMLButtonElement>('#codex-copy-btn');
    const codexStatusEl = this.root.querySelector<HTMLElement>('#codex-copy-status');
    let activeCodexTab = 'install';

    const selectCodexTab = (key: string, focus = false) => {
      activeCodexTab = key;
      for (const tab of codexTabs) {
        const isActive = tab.dataset.codexTab === key;
        tab.setAttribute('aria-selected', String(isActive));
        tab.tabIndex = isActive ? 0 : -1;
        if (isActive && focus) tab.focus();
      }
      for (const panel of codexPanels) {
        panel.hidden = panel.dataset.codexPanel !== key;
      }
    };
    codexTabs.forEach((tab, idx) => {
      const onClick = () => {
        if (tab.dataset.codexTab) selectCodexTab(tab.dataset.codexTab);
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const next = codexTabs[(idx + dir + codexTabs.length) % codexTabs.length];
        if (next?.dataset.codexTab) selectCodexTab(next.dataset.codexTab, true);
      };
      tab.addEventListener('click', onClick);
      tab.addEventListener('keydown', onKeyDown);
      this.cleanups.push(() => {
        tab.removeEventListener('click', onClick);
        tab.removeEventListener('keydown', onKeyDown);
      });
    });

    if (codexCopyBtn) {
      let timer: number | null = null;
      const onCopyCodex = async () => {
        const activeCode = this.root.querySelector<HTMLElement>(`[data-codex-panel="${activeCodexTab}"] code`);
        const text = activeCode?.textContent?.trim();
        if (!text) return;
        const ok = await this.copyText(text);
        if (ok) {
          trackEvent('copy_install_codex', activeCodexTab);
        }
        if (timer !== null) window.clearTimeout(timer);
        codexCopyBtn.textContent = ok ? 'Copied' : 'Failed';
        codexCopyBtn.classList.toggle('is-copied', ok);
        if (codexStatusEl) {
          codexStatusEl.textContent = ok
            ? 'Codex command copied to clipboard.'
            : 'Could not copy Codex command.';
        }
        timer = window.setTimeout(() => {
          codexCopyBtn.textContent = 'Copy';
          codexCopyBtn.classList.remove('is-copied');
          timer = null;
        }, 2000);
      };
      codexCopyBtn.addEventListener('click', onCopyCodex);
      this.cleanups.push(() => {
        codexCopyBtn.removeEventListener('click', onCopyCodex);
        if (timer !== null) window.clearTimeout(timer);
      });
    }
  }

  public scrollToHash(hash: string): void {
    this.hideCursorFn?.();
    const id = hash.startsWith('#') ? hash : `#${hash}`;
    const target = this.root.querySelector<HTMLElement>(id);
    if (!target) return;
    if (this.lenis) {
      this.lenis.scrollTo(target, { offset: 0 });
    } else {
      target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  }

  private mountHerdPreview(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>('#herd-preview-canvas');
    if (!canvas) return;
    const previewStore = new ProjectMindStore({ theme: 'midnight' });
    this.previewStore = previewStore;
    this.previewScene = new ArchitecturalTransitScene(
      canvas,
      previewStore,
      () => 48,
      {
        previewMode: true,
        onPreviewSelect: () => this.onExplore(),
      },
    );
  }

  private bindHerdThemes(): void {
    const stage = this.root.querySelector<HTMLElement>('#section-herd');
    const switcher = this.root.querySelector<HTMLElement>('.yk-theme-switcher');
    const pills = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-preview-theme]'));
    const caption = this.root.querySelector<HTMLElement>('#herd-theme-caption');
    const canvas = this.root.querySelector<HTMLCanvasElement>('#herd-preview-canvas');
    const dotShipped = this.root.querySelector<HTMLElement>('#legend-dot-shipped');
    const dotActive = this.root.querySelector<HTMLElement>('#legend-dot-active');
    const dotKilled = this.root.querySelector<HTMLElement>('#legend-dot-killed');
    if (!stage || pills.length === 0) return;

    const themes: MapTheme[] = ['midnight', 'alpine', 'transit'];
    const AUTO_THEME_MS = 6500;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let currentIdx = 0;
    let userLocked = false;
    let isVisible = false;
    let isDragging = false;
    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };

    const applyTheme = (theme: MapTheme, isAutoCycle: boolean) => {
      currentIdx = Math.max(0, themes.indexOf(theme));
      this.previewStore?.setTheme(theme, false);

      stage.dataset.mapTheme = theme;
      stage.dataset.themeSection = isLightTheme(theme) ? 'light' : 'dark';

      switcher?.classList.toggle('is-auto', isAutoCycle && !reduced);

      for (const pill of pills) {
        const active = pill.dataset.previewTheme === theme;
        pill.classList.toggle('is-active', active);
        pill.setAttribute('aria-pressed', String(active));
        const bar = pill.querySelector<HTMLElement>('.yk-theme-progress');
        if (bar) {
          bar.style.animation = 'none';
          if (active && isAutoCycle && !reduced) {
            void bar.offsetWidth;
            bar.style.animation = '';
          }
        }
      }

      if (caption) {
        const meta = getThemeMeta(theme);
        caption.textContent = `${meta.shortDesc} · ${isAutoCycle && !reduced ? 'auto-cycling' : 'click any style'}`;
      }

      const roleColors = THEME_ROLE_COLORS[theme];
      if (dotShipped) dotShipped.style.background = roleColors.pillar;
      if (dotActive) dotActive.style.background = roleColors.feature;
      if (dotKilled) dotKilled.style.background = roleColors.ghost;

      if (canvas) {
        canvas.dataset.cursorZone = theme === 'transit' ? 'Click to explore' : 'Drag to orbit';
      }

      this.syncNavPolarityFn?.();
    };

    const syncTimer = () => {
      clearTimer();
      if (reduced || userLocked || !isVisible || document.hidden || isDragging) return;
      timerId = window.setInterval(() => {
        const nextTheme = themes[(currentIdx + 1) % themes.length];
        applyTheme(nextTheme, true);
      }, AUTO_THEME_MS);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        isVisible = entries.some((e) => e.isIntersecting);
        syncTimer();
      },
      { threshold: 0.25 },
    );
    observer.observe(stage);

    const onVisibility = () => syncTimer();
    document.addEventListener('visibilitychange', onVisibility);

    pills.forEach((pill) => {
      const onClick = () => {
        const theme = pill.dataset.previewTheme as MapTheme | undefined;
        if (!theme || !themes.includes(theme)) return;
        userLocked = true;
        clearTimer();
        applyTheme(theme, false);
      };
      pill.addEventListener('click', onClick);
      this.cleanups.push(() => pill.removeEventListener('click', onClick));
    });

    if (canvas) {
      const onDown = () => {
        isDragging = true;
        syncTimer();
      };
      const onUp = () => {
        if (!isDragging) return;
        isDragging = false;
        syncTimer();
      };
      canvas.addEventListener('pointerdown', onDown);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      this.cleanups.push(() => {
        canvas.removeEventListener('pointerdown', onDown);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      });
    }

    applyTheme('midnight', !reduced);

    this.cleanups.push(() => {
      clearTimer();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  private bindNavigation(): void {
    this.root.querySelectorAll<HTMLElement>('[data-explore-trigger]').forEach((el) => {
      const handler = (e: Event) => {
        e.preventDefault();
        trackEvent('explore_sample');
        this.onExplore();
      };
      el.addEventListener('click', handler);
      this.cleanups.push(() => el.removeEventListener('click', handler));
    });

    this.root.querySelectorAll<HTMLAnchorElement>('a[href*="ko-fi.com"]').forEach((el) => {
      const handler = () => {
        trackEvent('click_kofi');
      };
      el.addEventListener('click', handler);
      this.cleanups.push(() => el.removeEventListener('click', handler));
    });

    this.root.querySelectorAll<HTMLElement>('[data-scroll-to]').forEach((el) => {
      const handler = (e: Event) => {
        const targetHash = el.dataset.scrollTo;
        if (!targetHash) return;
        e.preventDefault();
        if (window.location.hash !== targetHash) {
          window.history.pushState(null, '', targetHash);
        }
        this.scrollToHash(targetHash);
      };
      el.addEventListener('click', handler);
      this.cleanups.push(() => el.removeEventListener('click', handler));
    });
  }

  private initMotion(): void {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

    // 1. Interactive Hero Yak-Shaving Stage
    const shaveCanvas = this.root.querySelector<HTMLCanvasElement>('#hero-shave-canvas');
    const tuftsCanvas = this.root.querySelector<HTMLCanvasElement>('#hero-tufts-canvas');
    const pctEl = this.root.querySelector<HTMLElement>('#shave-pct');
    const barEl = this.root.querySelector<HTMLElement>('#shave-bar-fill');
    const moodEl = this.root.querySelector<HTMLElement>('#scope-mood');
    const toggleBtn = this.root.querySelector<HTMLButtonElement>('#shave-toggle-btn');
    const toggleLbl = this.root.querySelector<HTMLElement>('#shave-btn-label');

    const syncShaveUi = (pct: number) => {
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (barEl) barEl.style.transform = `scaleX(${Math.max(0, Math.min(1, pct / 100))})`;
      if (moodEl) {
        let chosen = MOOD_LEVELS[0].text;
        for (const m of MOOD_LEVELS) {
          if (pct >= m.min) chosen = m.text;
        }
        moodEl.textContent = chosen;
      }
      const isShaved = pct >= 5;
      toggleBtn?.classList.toggle('is-shaved', isShaved);
      if (toggleLbl) {
        toggleLbl.textContent = isShaved ? 'Undo haircut' : 'Shave the yak';
      }
    };

    if (shaveCanvas && tuftsCanvas) {
      this.shaveStage = new HeroShaveStage(shaveCanvas, tuftsCanvas, reduced, syncShaveUi);
    }

    if (toggleBtn) {
      const onToggle = () => {
        if (!this.shaveStage) return;
        if (this.shaveStage.getShavedPct() >= 5) {
          this.shaveStage.resetCoat();
        } else {
          this.shaveStage.triggerShaveSweep();
        }
      };
      toggleBtn.addEventListener('click', onToggle);
      this.cleanups.push(() => toggleBtn.removeEventListener('click', onToggle));
    }

    // Pin-safe navbar polarity & scrolled backdrop state
    const syncNavPolarity = () => {
      document.documentElement.dataset.scrollingStarted = window.scrollY > 24 ? 'true' : 'false';
      const els = document.elementsFromPoint(window.innerWidth / 2, 42);
      for (const el of els) {
        const section = (el as HTMLElement).closest?.<HTMLElement>('[data-theme-section]');
        if (section?.dataset.themeSection) {
          document.documentElement.dataset.navTheme = section.dataset.themeSection;
          return;
        }
      }
    };
    this.syncNavPolarityFn = syncNavPolarity;
    window.addEventListener('scroll', syncNavPolarity, { passive: true });
    this.cleanups.push(() => window.removeEventListener('scroll', syncNavPolarity));
    syncNavPolarity();

    // Immediate fail-safe state for reduced motion
    if (reduced) {
      this.root.querySelectorAll<HTMLElement>('.yk-odo-strip').forEach((strip) => {
        gsap.set(strip, { yPercent: -Number(strip.dataset.digit ?? 0) * 10 });
      });
      const numEl = this.root.querySelector('#yk-yak-num');
      if (numEl) numEl.textContent = '17';
      return;
    }

    // 2. Single-ticker Lenis + GSAP Sync
    this.lenis = new Lenis({
      autoRaf: false,
      duration: 1.05,
      smoothWheel: true,
    });
    this.lenis.on('scroll', () => {
      ScrollTrigger.update();
      syncNavPolarity();
    });
    window.addEventListener('resize', syncNavPolarity, { passive: true });
    this.cleanups.push(() => window.removeEventListener('resize', syncNavPolarity));

    this.tickerCb = (time: number) => {
      this.lenis?.raf(time * 1000);
    };
    gsap.ticker.add(this.tickerCb);
    gsap.ticker.lagSmoothing(0);

    // 3. Scoped GSAP timelines
    this.ctx = gsap.context(() => {
      syncNavPolarity();

      // Hero rolling 00 -> 17 odometer
      this.root.querySelectorAll<HTMLElement>('.yk-odo-strip').forEach((strip, i) => {
        const target = Number(strip.dataset.digit ?? 0);
        gsap.fromTo(
          strip,
          { yPercent: 0 },
          {
            yPercent: -target * 10,
            duration: 1.25,
            delay: 0.16 + i * 0.15,
            ease: 'expo.out',
          },
        );
      });

      // Fail-safe hero entrance
      gsap.from('.yk-hero-enter', {
        y: 22,
        opacity: 0,
        duration: 0.8,
        stagger: 0.08,
        ease: 'power3.out',
        clearProps: 'transform,opacity',
      });

      // Section 02: Pinned Midnight Detour Story
      const mm = gsap.matchMedia();
      mm.add('(min-width: 769px)', () => {
        const paths = gsap.utils.toArray<SVGGeometryElement>('.yk-shave-path');
        const deadEndRect = this.root.querySelector<SVGRectElement>('#yk-deadend-rect');
        const nodes = gsap.utils.toArray<SVGGElement>('.yk-shave-node');
        const beats = gsap.utils.toArray<HTMLElement>('.yk-beat');
        const numEl = this.root.querySelector<HTMLElement>('#yk-yak-num');

        paths.forEach((p) => {
          const len = p.getTotalLength();
          gsap.set(p, { strokeDasharray: len, strokeDashoffset: len });
        });
        if (deadEndRect) {
          gsap.set(deadEndRect, { attr: { width: 0 } });
        }
        nodes.forEach((n, idx) => gsap.set(n, { opacity: idx === 0 ? 1 : 0 }));
        beats.forEach((b, idx) => {
          b.classList.toggle('is-active', idx === 0);
          gsap.set(b, { opacity: idx === 0 ? 1 : 0, y: idx === 0 ? 0 : 16 });
        });

        const counterObj = { val: 1 };
        const tl = gsap.timeline({
          scrollTrigger: {
            trigger: '.yk-night-stage',
            start: 'top top',
            end: '+=200%',
            pin: true,
            scrub: 0.65,
            invalidateOnRefresh: true,
            onUpdate: syncNavPolarity,
          },
        });

        tl.to(paths[0], { strokeDashoffset: 0, duration: 0.9, ease: 'none' }, 0);
        tl.to(
          counterObj,
          {
            val: 17,
            duration: 1,
            ease: 'none',
            onUpdate: () => {
              if (numEl) numEl.textContent = String(Math.round(counterObj.val)).padStart(2, '0');
            },
          },
          0,
        );

        tl.to(beats[0], { opacity: 0, y: -14, duration: 0.12 }, 0.22)
          .to(paths[1], { strokeDashoffset: 0, duration: 0.24, ease: 'none' }, 0.22)
          .to(nodes[1], { opacity: 1, duration: 0.1 }, 0.34)
          .to(beats[1], { opacity: 1, y: 0, duration: 0.12 }, 0.28);

        tl.to(beats[1], { opacity: 0, y: -14, duration: 0.12 }, 0.5);
        if (deadEndRect) {
          tl.to(deadEndRect, { attr: { width: 270 }, duration: 0.24, ease: 'none' }, 0.5);
        }
        tl.to(nodes[2], { opacity: 1, duration: 0.1 }, 0.62)
          .to(beats[2], { opacity: 1, y: 0, duration: 0.12 }, 0.56);

        tl.to(beats[2], { opacity: 0, y: -14, duration: 0.12 }, 0.78)
          .to(paths[2], { strokeDashoffset: 0, duration: 0.22, ease: 'none' }, 0.76)
          .to(nodes[3], { opacity: 1, duration: 0.1 }, 0.88)
          .to(beats[3], { opacity: 1, y: 0, duration: 0.12 }, 0.84);
      });

      // Section 03.5: 5 Questions editorial rail reveal
      gsap.from('.yk-mem-reveal', {
        y: 18,
        opacity: 0,
        duration: 0.6,
        stagger: 0.07,
        ease: 'power3.out',
        clearProps: 'transform,opacity',
        scrollTrigger: {
          trigger: '#section-memory',
          start: 'top 84%',
          once: true,
        },
      });

      // Section 04: Early-access download & Ko-fi card entrance
      gsap.from('.yk-dl-reveal', {
        y: 20,
        opacity: 0,
        duration: 0.65,
        stagger: 0.08,
        ease: 'power3.out',
        clearProps: 'transform,opacity',
        scrollTrigger: {
          trigger: '#section-download',
          start: 'top 84%',
          once: true,
        },
      });
    }, this.root);

    // 4. Desktop-only tactile polish: magnetic pills, cursor zones & hover-inflate
    if (finePointer) {
      this.initMagneticButtons();
      this.initCursorZone();
      this.initHoverInflate();
    }

    document.fonts.ready.then(() => {
      ScrollTrigger.refresh();
    });
  }

  private initMagneticButtons(): void {
    this.root.querySelectorAll<HTMLElement>('[data-magnetic]').forEach((btn) => {
      const xTo = gsap.quickTo(btn, 'x', { duration: 0.28, ease: 'power3.out' });
      const yTo = gsap.quickTo(btn, 'y', { duration: 0.28, ease: 'power3.out' });
      const onMove = (e: PointerEvent) => {
        const r = btn.getBoundingClientRect();
        xTo((e.clientX - (r.left + r.width / 2)) * 0.24);
        yTo((e.clientY - (r.top + r.height / 2)) * 0.28);
      };
      const onLeave = () => {
        gsap.to(btn, { x: 0, y: 0, duration: 0.65, ease: 'elastic.out(1, 0.44)' });
      };
      btn.addEventListener('pointermove', onMove);
      btn.addEventListener('pointerleave', onLeave);
      this.cleanups.push(() => {
        btn.removeEventListener('pointermove', onMove);
        btn.removeEventListener('pointerleave', onLeave);
      });
    });
  }

  private initCursorZone(): void {
    const cursorEl = this.root.querySelector<HTMLElement>('.yk-cursor');
    if (!cursorEl) return;
    const xTo = gsap.quickTo(cursorEl, 'x', { duration: 0.2, ease: 'power3.out' });
    const yTo = gsap.quickTo(cursorEl, 'y', { duration: 0.2, ease: 'power3.out' });

    const hideCursor = () => {
      gsap.to(cursorEl, { scale: 0, opacity: 0, duration: 0.14, ease: 'power2.in' });
    };
    this.hideCursorFn = hideCursor;

    const onMove = (e: PointerEvent) => {
      xTo(e.clientX);
      yTo(e.clientY);
    };
    const onOver = (e: PointerEvent) => {
      const zone = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-cursor-zone]');
      if (!zone) return;
      const label = zone.dataset.cursorZone ?? '';
      cursorEl.textContent = label;
      cursorEl.classList.toggle('is-orbit', label.toLowerCase().includes('orbit'));
      gsap.to(cursorEl, { scale: 1, opacity: 1, duration: 0.22, ease: 'power3.out' });
    };
    const onOut = (e: PointerEvent) => {
      const zone = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-cursor-zone]');
      if (!zone) return;
      const related = e.relatedTarget as HTMLElement | null;
      if (related && zone.contains(related)) return;
      hideCursor();
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('scroll', hideCursor, { passive: true });
    document.addEventListener('pointerleave', hideCursor);
    this.root.addEventListener('pointerover', onOver);
    this.root.addEventListener('pointerout', onOut);
    this.cleanups.push(() => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('scroll', hideCursor);
      document.removeEventListener('pointerleave', hideCursor);
      this.root.removeEventListener('pointerover', onOver);
      this.root.removeEventListener('pointerout', onOut);
      this.hideCursorFn = null;
    });
  }

  private initHoverInflate(): void {
    const word = this.root.querySelector<HTMLElement>('#yk-mega-word');
    if (!word) return;
    const letters = Array.from(word.querySelectorAll<HTMLSpanElement>('span'));

    const onEnter = (idx: number) => {
      letters.forEach((el, i) => {
        const dist = Math.abs(i - idx);
        const factor = dist === 0 ? 1 : dist === 1 ? 0.55 : dist === 2 ? 0.2 : 0;
        gsap.to(el, {
          scaleY: 1 + factor * 0.24,
          scaleX: 1 + factor * 0.04,
          y: -factor * 12,
          duration: 0.3,
          ease: 'power3.out',
        });
      });
    };
    const onLeave = () => {
      gsap.to(letters, {
        scaleY: 1,
        scaleX: 1,
        y: 0,
        duration: 0.65,
        ease: 'elastic.out(1, 0.52)',
      });
    };

    letters.forEach((el, i) => {
      const h = () => onEnter(i);
      el.addEventListener('pointerenter', h);
      this.cleanups.push(() => el.removeEventListener('pointerenter', h));
    });
    word.addEventListener('pointerleave', onLeave);
    this.cleanups.push(() => word.removeEventListener('pointerleave', onLeave));
  }

  public destroy(): void {
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];

    this.ctx?.revert();
    this.ctx = null;

    if (this.tickerCb) {
      gsap.ticker.remove(this.tickerCb);
      this.tickerCb = null;
    }
    this.lenis?.destroy();
    this.lenis = null;

    this.shaveStage?.dispose();
    this.shaveStage = null;

    this.previewScene?.dispose();
    this.previewScene = null;
    this.previewStore = null;
    this.syncNavPolarityFn = null;

    document.body.classList.remove('is-landing');
    delete document.documentElement.dataset.navTheme;
    delete document.documentElement.dataset.scrollingStarted;
    window.scrollTo(0, 0);
  }
}
