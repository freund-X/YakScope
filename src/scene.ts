import {
  CatmullRomCurve3,
  CubicBezierCurve3,
  MOUSE,
  OrthographicCamera,
  QuadraticBezierCurve3,
  Quaternion,
  TOUCH,
  Vector3,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { type ChangeReason, type ProjectMindStore } from './state';
import {
  getRoleColors,
  is2DTheme,
  isLightTheme,
  type MapTheme,
} from './themes';
import {
  EDGE_LABELS,
  isConversationEntity,
  isFeatureEntity,
  type FeatureEntity,
  type MapEntity,
  type TransitEdge,
  type Vec3Tuple,
} from './types';

interface ProjectedPoint {
  x: number;
  y: number;
  z: number;
}

interface StationPoint extends ProjectedPoint {
  v: Vector3;
  n: MapEntity;
}

interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
  id: string;
}

interface HitSpot {
  x: number;
  y: number;
  id: string;
  r: number;
  z: number;
}

interface HitLine {
  pts: ProjectedPoint[];
  e: TransitEdge;
}

interface HitIsland {
  id: string;
  surface: Path2D;
}

interface FlightState {
  origin: Vector3;
  dir: Vector3;
  target: Vector3;
  end: Vector3;
  oldZoom: number;
  mag: number;
  start: number;
  duration: number;
}

const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const ink = (hex: string, alpha: number): string =>
  hex +
  Math.round(clamp(alpha, 0, 1) * 255)
    .toString(16)
    .padStart(2, '0');
const uiFont = (size: number, weight = 500): string =>
  `${weight} ${size}px 'DM Sans', -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

const DATUM_Y = -75;

export interface SceneOptions {
  previewMode?: boolean;
  onPreviewSelect?: (id: string) => void;
}

export class ArchitecturalTransitScene {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private store: ProjectMindStore;
  private getBottomSafeInset: () => number;
  private previewMode: boolean;
  private onPreviewSelect?: (id: string) => void;

  private camera: OrthographicCamera;
  private controls: OrbitControls;
  private homeDir = new Vector3(0, 0.5, Math.sqrt(0.75)).multiplyScalar(2600);
  private homeDir2D = new Vector3(0, 2600, 2.6);
  private lastTheme: MapTheme;
  private motionMedia: MediaQueryList;
  private reducedMotion = false;

  private width = 1280;
  private height = 720;
  private dpr = 1;
  private baseScale = 1;
  private originX = 640;
  private originY = 360;
  private narrow = false;

  private scale = 1;
  private tilt = 0.5;
  private flight: FlightState | null = null;
  private dirty = true;
  private fold = 0;
  private glass = 1;

  // Animated per-entity elevation offset for smooth lifting/sinking transitions
  private elevationOffsets = new Map<string, number>();

  private boxes: LabelBox[] = [];
  private spots: HitSpot[] = [];
  private lines: HitLine[] = [];
  private islands: HitIsland[] = [];
  private points = new Map<string, StationPoint>();
  private platformBounds = new Map<string, { cx: number; topY: number; botY: number }>();

  private hoveredEdge: { edge: TransitEdge; x: number; y: number } | null = null;
  private pointerPress: { x: number; y: number; id: number; button: number } | null = null;

  private rafId: number | null = null;
  private lastTime = 0;
  private lastPainted = 0;
  private isVisible = true;
  private isPageVisible = !document.hidden;
  private disposed = false;

  private resizeObserver: ResizeObserver;
  private intersectionObserver: IntersectionObserver;
  private unsubscribeStore: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    store: ProjectMindStore,
    getBottomSafeInset: () => number,
    options?: SceneOptions,
  ) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Canvas 2D context unavailable');
    this.ctx = context;
    this.store = store;
    this.getBottomSafeInset = getBottomSafeInset;
    this.previewMode = options?.previewMode ?? false;
    this.onPreviewSelect = options?.onPreviewSelect;

    this.motionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.reducedMotion = this.motionMedia.matches;

    this.camera = new OrthographicCamera(-1, 1, 1, -1, 1, 10000);
    this.lastTheme = this.store.theme;
    this.camera.position.copy(this.activeHomeDir());

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.rotateSpeed = 0.55;
    this.controls.minPolarAngle = 0.14;
    this.controls.maxPolarAngle = 1.42;
    this.controls.minZoom = 0.42;
    this.controls.maxZoom = 3.6;
    if (this.previewMode) {
      this.controls.enableZoom = false;
      this.controls.enablePan = false;
      this.controls.autoRotate = !this.reducedMotion;
      this.controls.autoRotateSpeed = 0.11;
      this.camera.zoom = 0.84;
    }
    this.syncCameraMode(true);

    this.controls.addEventListener('start', () => {
      this.flight = null;
      this.hoveredEdge = null;
      this.store.setHovered(null);
      this.dirty = true;
    });
    this.controls.addEventListener('change', () => {
      this.dirty = true;
    });

    // Seed current elevation offsets immediately (zero jump on initial load)
    for (const f of this.store.graph.features) {
      this.elevationOffsets.set(f.id, this.store.getElevationOffset(f));
    }
    for (const c of this.store.graph.conversations) {
      this.elevationOffsets.set(c.id, this.store.getElevationOffset(c));
    }

    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);

    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        this.isVisible = entries.some((e) => e.isIntersecting);
        this.updateLoopState();
      },
      { threshold: 0.05 },
    );
    this.intersectionObserver.observe(canvas);

    this.unsubscribeStore = this.store.subscribe((reason) =>
      this.onStoreChange(reason),
    );

    this.resize();
    if (!this.previewMode && this.store.meta.mode === 'live' && !this.store.selectedId) {
      this.flyTo(null, true);
      if (this.flight) {
        this.controls.target.copy(this.flight.target);
        this.camera.position.copy(this.flight.target).add(this.flight.end);
        this.camera.zoom = this.flight.mag;
        this.camera.updateProjectionMatrix();
        this.controls.update();
        this.camera.updateMatrixWorld();
        this.flight = null;
      }
    }
    this.draw(performance.now());
    this.updateLoopState();
  }

  private is2D(): boolean {
    return is2DTheme(this.store.theme);
  }

  private activeHomeDir(): Vector3 {
    return this.is2D() ? this.homeDir2D : this.homeDir;
  }

  private syncCameraMode(instant = false): void {
    const flat = this.is2D();
    this.controls.screenSpacePanning = true;
    if (flat) {
      this.controls.enableRotate = false;
      this.controls.enablePan = !this.previewMode;
      this.controls.autoRotate = false;
      this.controls.minPolarAngle = 0.0005;
      this.controls.maxPolarAngle = 0.002;
      this.controls.mouseButtons = {
        LEFT: MOUSE.PAN,
        MIDDLE: MOUSE.DOLLY,
        RIGHT: MOUSE.PAN,
      };
      this.controls.touches = {
        ONE: TOUCH.PAN,
        TWO: TOUCH.DOLLY_PAN,
      };
    } else {
      this.controls.enableRotate = true;
      this.controls.enablePan = !this.previewMode;
      this.controls.autoRotate = this.previewMode && !this.reducedMotion;
      this.controls.minPolarAngle = 0.14;
      this.controls.maxPolarAngle = 1.42;
      this.controls.mouseButtons = {
        LEFT: MOUSE.ROTATE,
        MIDDLE: MOUSE.DOLLY,
        RIGHT: MOUSE.PAN,
      };
      this.controls.touches = {
        ONE: TOUCH.ROTATE,
        TWO: TOUCH.DOLLY_PAN,
      };
    }

    if (instant) {
      this.flight = null;
      this.camera.position.copy(this.controls.target).add(this.activeHomeDir());
      this.camera.lookAt(this.controls.target);
      this.controls.update();
      this.camera.updateMatrixWorld();
    } else {
      this.flyTo(this.store.selectedId, false, undefined, true);
    }
    this.dirty = true;
  }

  private onStoreChange(reason: ChangeReason): void {
    this.dirty = true;
    if (reason === 'theme') {
      const modeChanged = is2DTheme(this.store.theme) !== is2DTheme(this.lastTheme);
      this.lastTheme = this.store.theme;
      if (modeChanged) {
        this.syncCameraMode(false);
      }
      this.ensureLoopAwake();
      return;
    }
    if (reason === 'selection' || reason === 'mode') {
      if (this.store.selectedId) {
        this.flyTo(this.store.selectedId);
      } else if (reason === 'selection') {
        this.flyTo(null);
      }
    }
    if (reason === 'timeline' || reason === 'decay' || reason === 'data' || reason === 'mode') {
      // Ensure any newly synced/branched/projected features & conversations get an initial elevation
      for (const f of this.store.graph.features) {
        if (!this.elevationOffsets.has(f.id)) {
          this.elevationOffsets.set(f.id, this.store.getElevationOffset(f));
        }
      }
      for (const c of this.store.graph.conversations) {
        if (!this.elevationOffsets.has(c.id)) {
          this.elevationOffsets.set(c.id, this.store.getElevationOffset(c));
        }
      }
    }
    if (
      reason === 'data' &&
      !this.store.selectedId &&
      !this.previewMode &&
      this.store.meta.mode === 'live'
    ) {
      this.flyTo(null, true);
    }
    this.ensureLoopAwake();
  }

  private ensureLoopAwake(): void {
    if (!this.disposed && this.isVisible && this.isPageVisible && this.rafId === null) {
      this.lastTime = performance.now();
      this.rafId = requestAnimationFrame(this.frame);
    }
  }

  private updateLoopState(): void {
    const run = !this.disposed && this.isVisible && this.isPageVisible;
    if (run && this.rafId === null) {
      this.lastTime = performance.now();
      this.rafId = requestAnimationFrame(this.frame);
    } else if (!run && this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private layoutCoords(entity: MapEntity): Vec3Tuple {
    if (!this.narrow) {
      return isFeatureEntity(entity) ? entity.anchor : entity.position;
    }
    if (isFeatureEntity(entity)) {
      return entity.portraitAnchor ?? entity.anchor;
    }
    if (entity.portraitPosition) {
      return entity.portraitPosition;
    }
    const parentFeat = this.store.getFeature(entity.featureId);
    if (parentFeat?.portraitAnchor) {
      return [
        parentFeat.portraitAnchor[0] + (entity.position[0] - parentFeat.anchor[0]) * 0.78,
        parentFeat.portraitAnchor[1] + (entity.position[1] - parentFeat.anchor[1]) * 0.94,
        entity.position[2],
      ];
    }
    const lineageParent = this.store.graph.edges.find(
      (e) => e.to === entity.id && e.type === 'lineage',
    );
    if (lineageParent) {
      const parentConv = this.store.getConversation(lineageParent.from);
      if (parentConv) {
        const base = this.layoutCoords(parentConv);
        return [
          base[0] + (entity.position[0] - parentConv.position[0]) * 0.78,
          base[1] + (entity.position[1] - parentConv.position[1]) * 0.94,
          entity.position[2],
        ];
      }
    }
    return [295, 555, entity.position[2]];
  }

  private worldPos(entity: MapEntity): Vector3 {
    const [x, y, baseH] = this.layoutCoords(entity);
    if (this.is2D()) {
      const wx = this.narrow
        ? (x - 310) * clamp((this.width - 70) / this.baseScale / 514, 1, 1.42)
        : x - 600;
      const wz = y - (this.narrow ? 425 : 275);
      return new Vector3(wx, 0, wz);
    }
    const offset = this.elevationOffsets.get(entity.id) ?? 0;
    const h = Math.max(-44, baseH + offset);
    const wx = this.narrow
      ? (x - 310) * clamp((this.width - 70) / this.baseScale / 514, 1, 1.42)
      : x - 600;
    const wz = (y - (this.narrow ? 425 : 275) + 0.8660254 * h) * 2;
    return new Vector3(wx, h, wz);
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.narrow = this.width <= 680;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    const framedPreview = this.previewMode && this.width < 860;
    const bottomSafe = this.previewMode
      ? framedPreview
        ? 18
        : 58
      : this.getBottomSafeInset() + (this.narrow ? 40 : 0);
    const topSafe = this.previewMode
      ? framedPreview
        ? 18
        : 158
      : this.narrow
        ? 60
        : this.height < 520
          ? 36
          : 56;
    const usable = Math.max(100, this.height - bottomSafe - topSafe);

    this.baseScale = this.previewMode
      ? framedPreview
        ? Math.min((this.width - 28) / 1040, usable / 540)
        : Math.min((this.width - 160) / 1260, usable / 635)
      : this.narrow
        ? Math.min((this.width - 14) / 616, usable / 868)
        : Math.min((this.width - 52) / 1170, usable / 565);

    this.originX = this.previewMode && !framedPreview ? this.width * 0.57 : this.width / 2;
    this.originY = this.previewMode && !framedPreview ? topSafe + usable * 0.53 : topSafe + usable / 2;

    this.camera.left = -this.originX / this.baseScale;
    this.camera.right = (this.width - this.originX) / this.baseScale;
    this.camera.top = this.originY / this.baseScale;
    this.camera.bottom = -(this.height - this.originY) / this.baseScale;
    this.camera.updateProjectionMatrix();

    this.dirty = true;
    if (this.store.selectedId) {
      this.flyTo(this.store.selectedId, true);
    }
  }

  private project(v: Vector3): ProjectedPoint {
    const p = v.clone().project(this.camera);
    return {
      x: ((1 + p.x) * this.width) / 2,
      y: ((1 - p.y) * this.height) / 2,
      z: p.z,
    };
  }

  private computeFitView(): { target: Vector3; zoom: number } {
    if (this.previewMode || this.store.meta.mode !== 'live') {
      return { target: new Vector3(), zoom: 1 };
    }

    const entities: MapEntity[] = [
      ...this.store.graph.features.filter((f) => this.store.isVisible(f)),
      ...this.store.graph.conversations.filter((c) => this.store.isVisible(c)),
    ];
    if (entities.length === 0) {
      return { target: new Vector3(), zoom: 1 };
    }

    const minW = new Vector3(Infinity, Infinity, Infinity);
    const maxW = new Vector3(-Infinity, -Infinity, -Infinity);
    const items: Array<{ pos: Vector3; padXZ: number; padY: number }> = [];

    for (const ent of entities) {
      const pos = this.worldPos(ent);
      const isFeat = isFeatureEntity(ent);
      const padXZ = isFeat ? 110 : 55;
      const padY = this.is2D() ? 0 : isFeat ? 45 : 35;
      items.push({ pos, padXZ, padY });
      minW.x = Math.min(minW.x, pos.x - padXZ);
      maxW.x = Math.max(maxW.x, pos.x + padXZ);
      minW.y = Math.min(minW.y, pos.y - padY);
      maxW.y = Math.max(maxW.y, pos.y + padY);
      minW.z = Math.min(minW.z, pos.z - padXZ);
      maxW.z = Math.max(maxW.z, pos.z + padXZ);
    }

    const target = minW.clone().add(maxW).multiplyScalar(0.5);

    const tmpCam = new OrthographicCamera(
      this.camera.left,
      this.camera.right,
      this.camera.top,
      this.camera.bottom,
      this.camera.near,
      this.camera.far,
    );
    tmpCam.zoom = 1;
    tmpCam.position.copy(target).add(this.activeHomeDir());
    tmpCam.lookAt(target);
    tmpCam.updateProjectionMatrix();
    tmpCam.updateMatrixWorld(true);

    let minPx = Infinity;
    let maxPx = -Infinity;
    let minPy = Infinity;
    let maxPy = -Infinity;
    const corner = new Vector3();

    for (const { pos, padXZ, padY } of items) {
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          for (const sz of [-1, 1]) {
            corner.set(pos.x + sx * padXZ, pos.y + sy * padY, pos.z + sz * padXZ);
            corner.project(tmpCam);
            const px = ((1 + corner.x) * this.width) / 2;
            const py = ((1 - corner.y) * this.height) / 2;
            if (px < minPx) minPx = px;
            if (px > maxPx) maxPx = px;
            if (py < minPy) minPy = py;
            if (py > maxPy) maxPy = py;
          }
        }
      }
    }

    const spanX = Math.max(1, maxPx - minPx);
    const spanY = Math.max(1, maxPy - minPy);
    const leftSafe = 24;
    const rightSafe = this.narrow ? 20 : 76;
    const topSafe = this.narrow ? 64 : 62;
    const bottomSafe = this.getBottomSafeInset() + 24;
    const safeW = Math.max(180, this.width - leftSafe - rightSafe);
    const safeH = Math.max(160, this.height - topSafe - bottomSafe);
    const fitZoom = clamp(Math.min(safeW / spanX, safeH / spanY), 0.52, 1.25);

    const midPx = (minPx + maxPx) / 2;
    const midPy = (minPy + maxPy) / 2;
    const safeCenterX = leftSafe + safeW / 2;
    const safeCenterY = topSafe + safeH / 2;

    target.add(
      new Vector3(
        (midPx - this.originX) / this.baseScale -
          (safeCenterX - this.originX) / (fitZoom * this.baseScale),
        (this.originY - midPy) / this.baseScale +
          (safeCenterY - this.originY) / (fitZoom * this.baseScale),
        0,
      ).applyQuaternion(tmpCam.quaternion),
    );

    return { target, zoom: fitZoom };
  }

  public flyTo(
    id: string | null,
    instant = false,
    zoomFactor?: number,
    resetOrientation = false,
  ): void {
    const obj = this.store.getEntity(id);
    const shouldFit =
      !obj && !zoomFactor && !this.previewMode && this.store.meta.mode === 'live';
    const fit = shouldFit ? this.computeFitView() : null;
    const target = obj ? this.worldPos(obj) : fit ? fit.target : new Vector3();
    const defaultZoom = this.previewMode ? 0.84 : 1;
    const mag = zoomFactor ?? (fit ? fit.zoom : !obj ? defaultZoom : this.narrow ? 1.24 : 1.32);
    const home = this.activeHomeDir();
    const endDir =
      resetOrientation || this.is2D() || (!obj && !zoomFactor)
        ? home.clone()
        : this.camera.position.clone().sub(this.controls.target);

    if (zoomFactor) {
      target.copy(this.controls.target);
    }

    if (obj) {
      const dx = this.narrow ? 0 : -Math.min(194, this.width * 0.23);
      const dy = this.narrow
        ? this.height * 0.197 - this.originY
        : (this.height - 80) / 2 - this.originY;
      const targetCam = this.camera.clone();
      if (resetOrientation || this.is2D()) {
        targetCam.position.copy(target).add(endDir);
        targetCam.lookAt(target);
        targetCam.updateMatrixWorld();
      }
      target.add(
        new Vector3(
          -dx / (mag * this.baseScale),
          dy / (mag * this.baseScale),
          0,
        ).applyQuaternion(targetCam.quaternion),
      );
    }

    this.flight = {
      origin: this.controls.target.clone(),
      dir: this.camera.position.clone().sub(this.controls.target),
      target,
      end: endDir,
      oldZoom: this.camera.zoom,
      mag: clamp(mag, 0.42, 3.6),
      start: performance.now(),
      duration: instant || this.reducedMotion ? 0 : zoomFactor ? 210 : resetOrientation ? 460 : 540,
    };
    this.dirty = true;
    this.ensureLoopAwake();
  }

  public zoomBy(multiplier: number): void {
    this.flyTo(null, false, clamp(this.camera.zoom * multiplier, 0.42, 3.6));
  }

  public getEntityScreenPoint(
    id: string,
  ): { x: number; y: number; topY?: number; botY?: number } | null {
    const pt = this.points.get(id);
    if (!pt) return null;
    const bounds = this.platformBounds.get(id);
    if (bounds) {
      return { x: pt.x, y: pt.y, topY: bounds.topY, botY: bounds.botY };
    }
    return { x: pt.x, y: pt.y };
  }

  private path(pts: { x: number; y: number }[], close = false): Path2D {
    const p = new Path2D();
    pts.forEach(({ x, y }, i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
    if (close) p.closePath();
    return p;
  }

  private stroke(p: Path2D, color: string | CanvasGradient, width = 1, dash: number[] = []): void {
    const ctx = this.ctx;
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.setLineDash(dash);
    ctx.stroke(p);
    ctx.setLineDash([]);
  }

  private fill(p: Path2D, color: string | CanvasGradient): void {
    this.ctx.fillStyle = color;
    this.ctx.fill(p);
  }

  private ellipse(
    x: number,
    y: number,
    rx: number,
    ry: number,
    fillColor: string | CanvasGradient | null,
    edgeColor?: string | null,
    width = 1,
  ): void {
    const p = new Path2D();
    p.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), 0, 0, Math.PI * 2);
    if (fillColor) this.fill(p, fillColor);
    if (edgeColor) this.stroke(p, edgeColor, width);
  }

  private roundRect(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    fillColor: string | CanvasGradient,
    edgeColor?: string,
    lineWidth = 1,
  ): void {
    const p = new Path2D();
    p.roundRect(x, y, w, h, r);
    this.fill(p, fillColor);
    if (edgeColor) this.stroke(p, edgeColor, lineWidth);
  }

  private wash(
    x: number,
    y: number,
    rx: number,
    ry: number,
    hex: string,
    amt: number,
  ): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(Math.max(1, rx), Math.max(1, ry));
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, ink(hex, amt));
    g.addColorStop(0.38, ink(hex, amt * 0.46));
    g.addColorStop(1, ink(hex, 0));
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  private linGrad(
    a: { x: number; y: number },
    b: { x: number; y: number },
    ...stops: string[]
  ): CanvasGradient {
    const g = this.ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    stops.forEach((s, i) => g.addColorStop(i / Math.max(1, stops.length - 1), s));
    return g;
  }

  private hashUnit(input: string, salt = 0): number {
    let h = 2166136261 ^ salt;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 10000) / 10000;
  }

  private drawYakIcon(cx: number, cy: number, color: string, scale = 1): void {
    const s = scale;
    // Curved upward horns
    this.stroke(
      this.path([
        { x: cx - 5.2 * s, y: cy - 4.2 * s },
        { x: cx - 3.6 * s, y: cy - 1.5 * s },
        { x: cx + 3.6 * s, y: cy - 1.5 * s },
        { x: cx + 5.2 * s, y: cy - 4.2 * s },
      ]),
      color,
      1.45 * s,
    );
    // Tiny ears
    this.stroke(
      this.path([
        { x: cx - 4.8 * s, y: cy - 0.5 * s },
        { x: cx - 3.1 * s, y: cy - 0.6 * s },
      ]),
      color,
      1.25 * s,
    );
    this.stroke(
      this.path([
        { x: cx + 3.1 * s, y: cy - 0.6 * s },
        { x: cx + 4.8 * s, y: cy - 0.5 * s },
      ]),
      color,
      1.25 * s,
    );
    // Compact rounded geometric head
    this.ellipse(cx, cy + 0.6 * s, 3.7 * s, 3.0 * s, color);
  }

  private drawUnderlay(): void {
    const theme = this.store.theme;
    if (theme === 'alpine') {
      this.drawUnderlayAlpine();
      return;
    }
    if (theme === 'transit') {
      this.drawUnderlayTransit();
      return;
    }
    const ctx = this.ctx;
    ctx.fillStyle = '#090C15';
    ctx.fillRect(0, 0, this.width, this.height);

    // Soft atmospheric pool behind the architectural slab
    this.wash(
      this.width * 0.48,
      this.originY,
      this.width * 0.69,
      this.height * 0.68,
      '#23344e',
      0.4,
    );

    // 3D-projected orthogonal survey grid on datum plane (y = -75)
    const step = this.scale < 0.5 ? 112 : 64;
    const cx = Math.round(this.controls.target.x / step);
    const cz = Math.round(this.controls.target.z / step);
    const minor = new Path2D();
    const major = new Path2D();
    const dots = new Path2D();

    const start = this.project(new Vector3(cx * step, DATUM_Y, cz * step));
    const v = this.project(new Vector3((cx + 1) * step, DATUM_Y, (cz + 1) * step));
    const u = this.project(new Vector3((cx + 1) * step, DATUM_Y, (cz - 1) * step));
    const dx = v.x - start.x;
    const dy = v.y - start.y;
    const ex = u.x - start.x;
    const ey = u.y - start.y;
    const count = Math.min(
      110,
      Math.ceil((Math.max(this.width, this.height) / step / this.scale / Math.max(0.2, this.tilt)) * 0.66) + 5,
    );

    for (let i = -count; i <= count; i++) {
      const target = (i + Math.round((cx + cz) / 2)) % 4 === 0 ? major : minor;
      target.moveTo(start.x + i * dx - count * ex, start.y + i * dy - count * ey);
      target.lineTo(start.x + i * dx + count * ex, start.y + i * dy + count * ey);
      target.moveTo(start.x + i * ex - count * dx, start.y + i * ey - count * dy);
      target.lineTo(start.x + i * ex + count * dx, start.y + i * ey + count * dy);

      for (let j = -count; j <= count; j++) {
        const px = start.x + i * dx + j * ex;
        const py = start.y + i * dy + j * ey;
        if (px < 0 || px > this.width || py < 0 || py > this.height) continue;
        if (i % 4 === 0 && j % 4 === 0) {
          dots.rect(px - 3, py - 0.5, 6, 1);
          dots.rect(px - 0.5, py - 3, 1, 6);
        } else {
          dots.rect(px - 0.75, py - 0.75, 1.5, 1.5);
        }
      }
    }

    this.stroke(minor, '#9bbee011', 0.7);
    this.stroke(major, '#9bbee01b', 0.8);
    this.fill(dots, '#95b8e144');

    // Soft radial vignette to anchor focus on the transit deck
    const shade = ctx.createRadialGradient(
      this.width / 2,
      this.originY,
      0,
      this.width / 2,
      this.originY,
      Math.max(this.width, this.height) * 0.66,
    );
    shade.addColorStop(0.28, '#090C1500');
    shade.addColorStop(1, '#070a10eb');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, this.width, this.height);
  }

  private drawUnderlayAlpine(): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#FAF9FF';
    ctx.fillRect(0, 0, this.width, this.height);

    // Subtle hairline topographic survey grid on datum plane (y = -75)
    const step = this.scale < 0.5 ? 112 : 64;
    const cx = Math.round(this.controls.target.x / step);
    const cz = Math.round(this.controls.target.z / step);
    const minor = new Path2D();
    const major = new Path2D();
    const crosses = new Path2D();

    const start = this.project(new Vector3(cx * step, DATUM_Y, cz * step));
    const v = this.project(new Vector3((cx + 1) * step, DATUM_Y, (cz + 1) * step));
    const u = this.project(new Vector3((cx + 1) * step, DATUM_Y, (cz - 1) * step));
    const dx = v.x - start.x;
    const dy = v.y - start.y;
    const ex = u.x - start.x;
    const ey = u.y - start.y;
    const count = Math.min(
      110,
      Math.ceil((Math.max(this.width, this.height) / step / this.scale / Math.max(0.2, this.tilt)) * 0.66) + 5,
    );

    for (let i = -count; i <= count; i++) {
      const target = (i + Math.round((cx + cz) / 2)) % 4 === 0 ? major : minor;
      target.moveTo(start.x + i * dx - count * ex, start.y + i * dy - count * ey);
      target.lineTo(start.x + i * dx + count * ex, start.y + i * dy + count * ey);
      target.moveTo(start.x + i * ex - count * dx, start.y + i * ey - count * dy);
      target.lineTo(start.x + i * ex + count * dx, start.y + i * ey + count * dy);

      for (let j = -count; j <= count; j++) {
        if (i % 4 !== 0 || j % 4 !== 0) continue;
        const px = start.x + i * dx + j * ex;
        const py = start.y + i * dy + j * ey;
        if (px < 0 || px > this.width || py < 0 || py > this.height) continue;
        crosses.rect(px - 3.5, py - 0.5, 7, 1);
        crosses.rect(px - 0.5, py - 3.5, 1, 7);
      }
    }

    this.stroke(minor, '#1713290b', 0.7);
    this.stroke(major, '#17132917', 0.85);
    this.fill(crosses, '#1713292b');

    // Distant minimalist alpine horizon ridge with subtle orbit/pan parallax
    const parallax = clamp(-this.controls.target.x * 0.04, -70, 70);
    const horizonY = this.height * (this.narrow ? 0.24 : 0.28);
    const span = this.width + 180;
    const basePts = [
      { x: -90, y: horizonY + 26 },
      { x: span * 0.14 - 90, y: horizonY - 22 },
      { x: span * 0.22 - 90, y: horizonY + 4 },
      { x: span * 0.34 - 90, y: horizonY - 46 },
      { x: span * 0.45 - 90, y: horizonY - 6 },
      { x: span * 0.56 - 90, y: horizonY - 32 },
      { x: span * 0.68 - 90, y: horizonY + 8 },
      { x: span * 0.81 - 90, y: horizonY - 52 },
      { x: span * 0.92 - 90, y: horizonY - 8 },
      { x: span - 90, y: horizonY + 28 },
    ].map((pt) => ({ x: pt.x + parallax, y: pt.y }));

    const ridgeFill = new Path2D();
    ridgeFill.moveTo(basePts[0].x, horizonY + 72);
    basePts.forEach((pt) => ridgeFill.lineTo(pt.x, pt.y));
    ridgeFill.lineTo(basePts[basePts.length - 1].x, horizonY + 72);
    ridgeFill.closePath();
    this.fill(
      ridgeFill,
      this.linGrad(
        { x: 0, y: horizonY - 54 },
        { x: 0, y: horizonY + 72 },
        '#ACD7FF22',
        '#FAF9FF00',
      ),
    );
    this.stroke(this.path(basePts), '#17132914', 0.85);

    // Subtle shaded snow-ridge facets on the three main peaks
    const peakIndices = [1, 3, 7];
    for (const idx of peakIndices) {
      const prev = basePts[idx - 1];
      const peak = basePts[idx];
      const next = basePts[idx + 1];
      if (!prev || !peak || !next) continue;
      const facet = this.path(
        [
          peak,
          { x: peak.x + (next.x - peak.x) * 0.46, y: peak.y + (next.y - peak.y) * 0.46 },
          { x: peak.x + 8, y: peak.y + 42 },
        ],
        true,
      );
      this.fill(facet, '#ACD7FF22');
    }

    // Two wide, ultra-faint curved contour isolines framing the corners
    const iso1 = new Path2D();
    iso1.moveTo(-40, this.height * 0.72);
    iso1.quadraticCurveTo(this.width * 0.16, this.height * 0.64, this.width * 0.28, this.height + 20);
    this.stroke(iso1, '#1713290a', 0.85);

    const iso2 = new Path2D();
    iso2.moveTo(this.width * 0.74, -20);
    iso2.quadraticCurveTo(this.width * 0.86, this.height * 0.16, this.width + 40, this.height * 0.24);
    this.stroke(iso2, '#1713290a', 0.85);

    // 3D-projected ink compass rose anchored on the datum plane
    const compassCenter = new Vector3(
      this.narrow ? -210 : -510,
      DATUM_Y,
      this.narrow ? 340 : 290,
    );
    const arm = 26;
    const c = this.project(compassCenter);
    if (c.x > -40 && c.x < this.width + 40 && c.y > -40 && c.y < this.height + 40) {
      const pN = this.project(compassCenter.clone().add(new Vector3(0, 0, -arm)));
      const pS = this.project(compassCenter.clone().add(new Vector3(0, 0, arm)));
      const pE = this.project(compassCenter.clone().add(new Vector3(arm, 0, 0)));
      const pW = this.project(compassCenter.clone().add(new Vector3(-arm, 0, 0)));
      const pSideA = this.project(compassCenter.clone().add(new Vector3(-5.5, 0, 0)));
      const pSideB = this.project(compassCenter.clone().add(new Vector3(5.5, 0, 0)));
      const ringPts: { x: number; y: number }[] = [];
      for (let i = 0; i <= 28; i++) {
        const ang = (i / 28) * Math.PI * 2;
        ringPts.push(
          this.project(
            compassCenter
              .clone()
              .add(new Vector3(Math.cos(ang) * arm * 0.84, 0, Math.sin(ang) * arm * 0.84)),
          ),
        );
      }
      this.stroke(this.path(ringPts, true), '#17132920', 0.85);
      this.stroke(this.path([pW, pE]), '#17132922', 0.75);
      this.stroke(this.path([pS, pN]), '#17132922', 0.75);

      // Hollow South needle
      const southNeedle = this.path([pS, pSideA, pSideB], true);
      this.fill(southNeedle, '#FAF9FF');
      this.stroke(southNeedle, '#17132930', 0.85);

      // Filled dark-ink North arrowhead
      const northNeedle = this.path([pN, pSideA, pSideB], true);
      this.fill(northNeedle, '#1713294d');

      const nLabel = this.project(compassCenter.clone().add(new Vector3(0, 0, -(arm + 11))));
      ctx.save();
      ctx.font = `400 9px 'Space Mono', ui-monospace, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#17132959';
      ctx.fillText('N', nLabel.x, nLabel.y);
      ctx.restore();
    }
  }

  private drawUnderlayTransit(): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#F7F6F1';
    ctx.fillRect(0, 0, this.width, this.height);

    // Crisp flat 2D dot matrix anchored in world space so panning feels grounded
    const step = this.scale < 0.5 ? 96 : 48;
    const tx = this.controls.target.x;
    const tz = this.controls.target.z;
    const cx = Math.round(tx / step);
    const cz = Math.round(tz / step);
    const p0 = this.project(new Vector3(cx * step, 0, cz * step));
    const px = this.project(new Vector3((cx + 1) * step, 0, cz * step));
    const pz = this.project(new Vector3(cx * step, 0, (cz + 1) * step));
    const sx = Math.max(8, Math.abs(px.x - p0.x));
    const sz = Math.max(8, Math.abs(pz.y - p0.y));
    const halfX = Math.min(80, Math.ceil(this.width / sx) + 2);
    const halfZ = Math.min(80, Math.ceil(this.height / sz) + 2);

    const dots = new Path2D();
    for (let i = -halfX; i <= halfX; i++) {
      const x = p0.x + i * (px.x - p0.x);
      if (x < -4 || x > this.width + 4) continue;
      for (let j = -halfZ; j <= halfZ; j++) {
        const y = p0.y + j * (pz.y - p0.y);
        if (y < -4 || y > this.height + 4) continue;
        dots.rect(x - 0.65, y - 0.65, 1.3, 1.3);
      }
    }
    this.fill(dots, '#17132917');
  }

  private convexRoundedHull(pts: Vector3[]): Vector3[] {
    const sorted = [...pts].sort((a, b) => a.x - b.x || a.z - b.z);
    const half = (arr: Vector3[]): Vector3[] => {
      const stack: Vector3[] = [];
      for (const p of arr) {
        while (stack.length > 1) {
          const a = stack[stack.length - 2];
          const b = stack[stack.length - 1];
          if ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x) > 0) break;
          stack.pop();
        }
        stack.push(p);
      }
      return stack.slice(0, -1);
    };

    const hull = half(sorted).concat(half(sorted.reverse()));
    const out: Vector3[] = [];
    hull.forEach((b, i) => {
      const a = hull[(i + hull.length - 1) % hull.length];
      const c = hull[(i + 1) % hull.length];
      const start = b.clone().lerp(a, Math.min(0.47, 40 / Math.max(1, a.distanceTo(b))));
      const end = b.clone().lerp(c, Math.min(0.47, 40 / Math.max(1, c.distanceTo(b))));
      out.push(...new QuadraticBezierCurve3(start, b, end).getPoints(8));
    });
    return out;
  }

  private drawPlatform(f: FeatureEntity, alpha: number): void {
    const theme = this.store.theme;
    if (theme === 'alpine') {
      this.drawPlatformAlpine(f, alpha);
      return;
    }
    if (theme === 'transit') {
      this.drawPlatformTransit(f, alpha);
      return;
    }
    const ctx = this.ctx;
    const center = this.worldPos(f);
    const col = this.store.getColor(f);
    const old = this.store.isDead(f);
    const children = this.store.getMembers(f.id);
    const footprint = children
      .map((n) => this.points.get(n.id)?.v)
      .filter((v): v is Vector3 => v !== undefined);
    if (footprint.length === 0) return;

    const r = (this.narrow ? 67 : 82) * (1 + 0.52 * this.fold);
    // Platform deck tracks average elevation of its member stations cleanly
    const avgY = footprint.reduce((acc, v) => acc + v.y, 0) / footprint.length;
    const outline = this.convexRoundedHull(
      footprint.flatMap((v) =>
        [
          [r, 0],
          [-r, 0],
          [0, r],
          [0, -r],
        ].map(([ox, oz]) => new Vector3(v.x + ox, avgY - 5, v.z + oz)),
      ),
    );

    const top = outline.map((v) => this.project(v));
    const bot = outline.map((v) =>
      this.project(v.clone().add(new Vector3(0, this.previewMode ? -6 : -8, 0))),
    );
    const surface = this.path(top, true);
    const base = this.path(bot, true);
    const q = this.project(new Vector3(center.x, avgY, center.z));

    ctx.save();
    ctx.globalAlpha = alpha * this.glass;
    if (this.glass > 0.35) {
      this.islands.push({ id: f.id, surface });
    }

    // Soft floating drop shadow & calm ambient bounce
    this.wash(q.x, q.y + 14 * this.scale, 220 * this.scale, 90 * this.scale, '#000000', 0.52);
    this.wash(q.x, q.y, 285 * this.scale, 130 * this.scale, col, old ? 0.03 : 0.065);

    // Highlight rim when file filter matches a member of this platform
    const fileMatch =
      this.store.highlightedFile !== null &&
      this.store.isEntityTouchingFile(f, this.store.highlightedFile);

    const ys = top.map((p) => p.y);
    const t = Math.min(...ys);
    const b = Math.max(...ys);

    this.platformBounds.set(f.id, {
      cx: q.x,
      topY: t,
      botY: Math.max(...bot.map((p) => p.y)),
    });

    // Extruded glass bevel walls
    for (let i = 0; i < top.length; i++) {
      const j = (i + 1) % top.length;
      if (top[j].x >= top[i].x) continue;
      this.fill(
        this.path([top[i], top[j], bot[j], bot[i]], true),
        ink(col, old ? 0.035 : 0.09 + 0.07 * ((top[i].y - t) / Math.max(1, b - t))),
      );
    }

    this.stroke(base, ink(col, 0.22), 0.65, old ? [4, 6] : []);
    this.fill(
      surface,
      this.linGrad(
        { x: 0, y: t },
        { x: 0, y: b },
        ink(col, old ? 0.025 : fileMatch ? 0.1 : 0.05),
        ink(col, old ? 0.05 : fileMatch ? 0.18 : 0.11),
      ),
    );
    this.stroke(
      surface,
      fileMatch ? '#55dfb4cc' : ink(col, old ? 0.42 : 0.54),
      fileMatch ? 1.5 : 0.85,
      old ? [5, 6] : [],
    );

    // Inner specular top edge + subtle diagonal blueprint pinstripes
    ctx.save();
    ctx.clip(surface);
    const pinstripe = new Path2D();
    const step = Math.max(4, 7 * this.scale);
    for (let j = -280 * this.scale; j < 280 * this.scale; j += step) {
      pinstripe.moveTo(q.x + j - 80 * this.scale, t);
      pinstripe.lineTo(q.x + j + 80 * this.scale, b);
    }
    this.stroke(pinstripe, ink(col, 0.045), 0.7);
    ctx.restore();

    ctx.restore();
  }

  private drawPlatformAlpine(f: FeatureEntity, alpha: number): void {
    const ctx = this.ctx;
    const center = this.worldPos(f);
    const col = this.store.getColor(f);
    const old = this.store.isDead(f);
    const children = this.store.getMembers(f.id);
    const footprint = children
      .map((n) => this.points.get(n.id)?.v)
      .filter((v): v is Vector3 => v !== undefined);
    if (footprint.length === 0) return;

    const r = (this.narrow ? 67 : 82) * (1 + 0.52 * this.fold);
    const avgY = footprint.reduce((acc, v) => acc + v.y, 0) / footprint.length;
    const fileMatch =
      this.store.highlightedFile !== null &&
      this.store.isEntityTouchingFile(f, this.store.highlightedFile);

    const makeRing = (pad: number, yOff: number) =>
      this.convexRoundedHull(
        footprint.flatMap((v) =>
          [
            [r + pad, 0],
            [-(r + pad), 0],
            [0, r + pad],
            [0, -(r + pad)],
          ].map(([ox, oz]) => new Vector3(v.x + ox, avgY + yOff, v.z + oz)),
        ),
      ).map((v) => this.project(v));

    const outerPts = makeRing(22, -13);
    const midPts = makeRing(11, -9);
    const topPts = makeRing(0, -5);
    const outerPath = this.path(outerPts, true);
    const midPath = this.path(midPts, true);
    const surface = this.path(topPts, true);
    const q = this.project(new Vector3(center.x, avgY, center.z));

    const ys = topPts.map((p) => p.y);
    const t = Math.min(...ys);
    const b = Math.max(...ys);
    this.platformBounds.set(f.id, { cx: q.x, topY: t, botY: b });

    ctx.save();
    ctx.globalAlpha = alpha * this.glass;
    if (this.glass > 0.35) {
      this.islands.push({ id: f.id, surface });
    }

    // Concentric Swiss topographic contour rings
    this.fill(outerPath, ink(col, old ? 0.025 : 0.045));
    this.stroke(outerPath, ink(col, old ? 0.16 : 0.24), 0.75, old ? [4, 5] : []);

    this.fill(midPath, ink(col, old ? 0.035 : 0.065));
    this.stroke(midPath, ink(col, old ? 0.24 : 0.36), 0.85, old ? [4, 5] : []);

    this.fill(surface, '#FAF9FFd9');
    this.fill(surface, ink(col, old ? 0.04 : fileMatch ? 0.16 : 0.09));
    this.stroke(
      surface,
      fileMatch ? '#0d7a5f' : ink(col, old ? 0.45 : 0.68),
      fileMatch ? 1.6 : 1.05,
      old ? [5, 5] : [],
    );

    // Subtle elevation contour stamp + summit trig-point (△) near lower-right rim
    if (!old && this.scale > 0.62) {
      const rightPt = topPts.reduce((best, p) => (p.x + p.y * 0.45 > best.x + best.y * 0.45 ? p : best), topPts[0]);
      const meters = Math.round(Math.max(10, avgY + 75));
      ctx.font = `400 9.5px 'Space Mono', ui-monospace, Menlo, monospace`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = '#17132966';
      const labelX = rightPt.x - 10;
      const labelY = rightPt.y - 4;
      ctx.fillText(`${meters}m`, labelX, labelY);

      if (avgY >= 85) {
        const textW = ctx.measureText(`${meters}m`).width;
        const tx = labelX - textW - 7;
        const ty = labelY - 4;
        const tri = this.path(
          [
            { x: tx, y: ty - 3.6 },
            { x: tx + 3.4, y: ty + 2.6 },
            { x: tx - 3.4, y: ty + 2.6 },
          ],
          true,
        );
        this.stroke(tri, '#17132966', 0.9);
        this.ellipse(tx, ty + 0.8, 0.85, 0.85, '#17132966');
      }
    }

    // Minimalist Swiss topo pine trees (alive) or sparse scree stipple (killed/ghost)
    if (old && outerPts.length >= 4) {
      const stippleCount = 4;
      for (let i = 0; i < stippleCount; i++) {
        const idx = Math.floor(this.hashUnit(f.id, 10 + i) * outerPts.length);
        const pt = outerPts[idx];
        const jx = (this.hashUnit(f.id, 20 + i) - 0.5) * 10;
        const jy = (this.hashUnit(f.id, 30 + i) - 0.5) * 8;
        this.ellipse(pt.x + jx, pt.y + jy, 1.1, 1.1, '#767d9255');
      }
    } else if (!old && this.scale >= 0.52 && outerPts.length >= 6) {
      const desired = this.narrow || children.length <= 2 ? 2 : 3;
      const treeScale = clamp(this.scale, 0.75, 1.15);
      const stampPt = topPts.reduce((best, p) => (p.x + p.y * 0.45 > best.x + best.y * 0.45 ? p : best), topPts[0]);
      const baseOffset = Math.floor(this.hashUnit(f.id, 7) * outerPts.length);
      let placed = 0;
      for (let k = 0; k < desired * 2 && placed < desired; k++) {
        const idx = (baseOffset + Math.floor((k * outerPts.length) / (desired * 2))) % outerPts.length;
        const ringPt = k % 2 === 0 ? outerPts[idx] : midPts[idx % midPts.length];
        if (!ringPt) continue;
        // Avoid elevation stamp & stations
        if (Math.hypot(ringPt.x - (stampPt.x - 18), ringPt.y - (stampPt.y - 6)) < 30) continue;
        const nearStation = [...this.points.values()].some(
          (sp) => Math.hypot(sp.x - ringPt.x, sp.y - ringPt.y) < 22,
        );
        if (nearStation) continue;

        const tx = ringPt.x;
        const ty = ringPt.y;
        const h1 = 4.6 * treeScale;
        const w1 = 3.2 * treeScale;
        const h2 = 4.0 * treeScale;
        const w2 = 2.4 * treeScale;
        // Tiny trunk
        this.stroke(
          this.path([
            { x: tx, y: ty },
            { x: tx, y: ty - 2.4 * treeScale },
          ]),
          '#1713294a',
          1.1,
        );
        // Bottom tier
        const tier1 = this.path(
          [
            { x: tx, y: ty - (1.8 * treeScale + h1) },
            { x: tx + w1, y: ty - 1.8 * treeScale },
            { x: tx - w1, y: ty - 1.8 * treeScale },
          ],
          true,
        );
        this.fill(tier1, '#0d7a5f6b');
        this.stroke(tier1, '#0d7a5f99', 0.7);
        // Top tier
        const tier2 = this.path(
          [
            { x: tx, y: ty - (4.6 * treeScale + h2) },
            { x: tx + w2, y: ty - 4.6 * treeScale },
            { x: tx - w2, y: ty - 4.6 * treeScale },
          ],
          true,
        );
        this.fill(tier2, '#0d7a5f6b');
        this.stroke(tier2, '#0d7a5f99', 0.7);
        placed++;
      }
    }

    ctx.restore();
  }

  private drawPlatformTransit(f: FeatureEntity, alpha: number): void {
    const ctx = this.ctx;
    const center = this.worldPos(f);
    const col = this.store.getColor(f);
    const old = this.store.isDead(f);
    const children = this.store.getMembers(f.id);
    const footprint = children
      .map((n) => this.points.get(n.id)?.v)
      .filter((v): v is Vector3 => v !== undefined);
    if (footprint.length === 0) return;

    const r = (this.narrow ? 56 : 68) * (1 + 0.42 * this.fold);
    const outline = this.convexRoundedHull(
      footprint.flatMap((v) =>
        [
          [r, 0],
          [-r, 0],
          [0, r],
          [0, -r],
        ].map(([ox, oz]) => new Vector3(v.x + ox, 0, v.z + oz)),
      ),
    );
    const pts = outline.map((v) => this.project(v));
    const surface = this.path(pts, true);
    const q = this.project(new Vector3(center.x, 0, center.z));
    const ys = pts.map((p) => p.y);
    this.platformBounds.set(f.id, {
      cx: q.x,
      topY: Math.min(...ys),
      botY: Math.max(...ys),
    });

    const fileMatch =
      this.store.highlightedFile !== null &&
      this.store.isEntityTouchingFile(f, this.store.highlightedFile);

    ctx.save();
    ctx.globalAlpha = alpha * this.glass;
    if (this.glass > 0.35) {
      this.islands.push({ id: f.id, surface });
    }

    // Flat Vignelli fare zone — no bevel walls, no drop shadow
    this.fill(surface, ink(col, old ? 0.03 : fileMatch ? 0.14 : 0.075));
    this.stroke(
      surface,
      fileMatch ? '#059669' : ink(col, old ? 0.34 : 0.52),
      fileMatch ? 1.8 : 1.2,
      [3, 4],
    );

    ctx.restore();
  }

  private routePoints(
    e: TransitEdge,
    A: StationPoint,
    B: StationPoint,
    weak: boolean,
  ): ProjectedPoint[] {
    const a = A.v;
    const b = B.v;
    const d = b.clone().sub(a);
    const len = Math.max(1, d.length());
    const sameFeature =
      isConversationEntity(A.n) &&
      isConversationEntity(B.n) &&
      A.n.featureId !== null &&
      A.n.featureId === B.n.featureId;

    if (weak) {
      const lift =
        sameFeature && e.type === 'shared-code'
          ? clamp(len * 0.15, 14, 54)
          : clamp(len * 0.29, 34, 168);
      const u = a.clone().lerp(b, 0.31);
      const v = a.clone().lerp(b, 0.69);
      u.y += lift;
      v.y += lift;
      if (e.type === 'pruned-tether' && (this.store.isDead(A.n) || this.store.isDead(B.n))) {
        u.y -= lift * 1.54;
        v.y -= lift * 1.54;
      }
      return new CubicBezierCurve3(a, u, v, b).getPoints(44).map((pt) => this.project(pt));
    }

    if (!e.bend && Math.abs(a.y - b.y) < 1) {
      return [A, B];
    }

    const mid = a.clone().lerp(b, 0.5);
    if (this.narrow && e.from === 'plan' && e.to === 'invite') {
      mid.x -= 45;
    } else if (this.narrow && e.from === 'totals' && e.to === 'packing') {
      mid.x -= 47;
    } else if (e.bend) {
      const amount = Math.min(92, len * 0.31);
      mid.x += (amount * e.bend * d.z) / len;
      mid.z -= (amount * e.bend * d.x) / len;
    }

    return new CatmullRomCurve3([
      a,
      a.clone().lerp(mid, 0.74),
      mid,
      mid.clone().lerp(b, 0.26),
      b,
    ])
      .getPoints(36)
      .map((pt) => this.project(pt));
  }

  private routePointsTransit(
    e: TransitEdge,
    A: StationPoint,
    B: StationPoint,
    weak: boolean,
  ): ProjectedPoint[] {
    if (weak && (e.type === 'shared-code' || e.type === 'pruned-tether')) {
      const dx = B.x - A.x;
      const dy = B.y - A.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const sign = e.type === 'pruned-tether' ? 1 : (e.bend ?? 1) >= 0 ? -1 : 1;
      const bow = clamp(dist * 0.14, 12, 42) * sign;
      const mx = (A.x + B.x) / 2 - (dy / dist) * bow;
      const my = (A.y + B.y) / 2 + (dx / dist) * bow;
      const pts: ProjectedPoint[] = [];
      const steps = 20;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const omt = 1 - t;
        pts.push({
          x: omt * omt * A.x + 2 * omt * t * mx + t * t * B.x,
          y: omt * omt * A.y + 2 * omt * t * my + t * t * B.y,
          z: mix(A.z, B.z, t),
        });
      }
      return pts;
    }

    // Octilinear 45° / 90° Vignelli metro routing with rounded corner elbow
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const adx = Math.abs(dx);
    const ady = Math.abs(dy);
    if (Math.min(adx, ady) < 5 || Math.abs(adx - ady) < 5) {
      return [A, B];
    }

    const sx = Math.sign(dx);
    const sy = Math.sign(dy);
    let mx: number;
    let my: number;
    if ((e.bend ?? 0) >= 0) {
      // Diagonal first, then straight
      const diag = Math.min(adx, ady);
      mx = A.x + sx * diag;
      my = A.y + sy * diag;
    } else {
      // Straight first, then 45° diagonal
      if (adx > ady) {
        mx = B.x - sx * ady;
        my = A.y;
      } else {
        mx = A.x;
        my = B.y - sy * adx;
      }
    }

    const seg1 = Math.max(1, Math.hypot(mx - A.x, my - A.y));
    const seg2 = Math.max(1, Math.hypot(B.x - mx, B.y - my));
    const corner = Math.min(18 * this.scale, seg1 * 0.42, seg2 * 0.42);
    const sPt = {
      x: mx - ((mx - A.x) / seg1) * corner,
      y: my - ((my - A.y) / seg1) * corner,
    };
    const ePt = {
      x: mx + ((B.x - mx) / seg2) * corner,
      y: my + ((B.y - my) / seg2) * corner,
    };

    const pts: ProjectedPoint[] = [{ x: A.x, y: A.y, z: A.z }];
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      pts.push({
        x: omt * omt * sPt.x + 2 * omt * t * mx + t * t * ePt.x,
        y: omt * omt * sPt.y + 2 * omt * t * my + t * t * ePt.y,
        z: mix(A.z, B.z, 0.5),
      });
    }
    pts.push({ x: B.x, y: B.y, z: B.z });
    return pts;
  }

  private drawRail(
    e: TransitEdge,
    A: StationPoint,
    B: StationPoint,
    alpha: number,
    hot: boolean,
    time: number,
    lensCollisionMatch = false,
  ): void {
    const theme = this.store.theme;
    if (theme === 'alpine') {
      this.drawRailAlpine(e, A, B, alpha, hot, time, lensCollisionMatch);
      return;
    }
    if (theme === 'transit') {
      this.drawRailTransit(e, A, B, alpha, hot, time, lensCollisionMatch);
      return;
    }
    const ctx = this.ctx;
    const roleColors = getRoleColors(theme);
    const gone = this.store.isDead(A.n) || this.store.isDead(B.n);
    const weak =
      (e.type !== 'lineage' && e.type !== 'depends-on') || e.weight < 0.55;
    const pts = this.routePoints(e, A, B, weak);
    const p = this.path(pts);

    const featA = isConversationEntity(A.n)
      ? this.store.getFeature(A.n.featureId)
      : undefined;
    const featB = isConversationEntity(B.n)
      ? this.store.getFeature(B.n.featureId)
      : undefined;
    const sameFeature =
      featA !== undefined && featB !== undefined && featA.id === featB.id;

    let ca = gone ? roleColors.ghost : this.store.getColor(featA ?? A.n);
    let cb = gone ? roleColors.ghost : this.store.getColor(featB ?? B.n);
    if (e.type === 'shared-code') {
      ca = '#99cbdc';
      cb = '#99cbdc';
    }

    const fileMatch =
      lensCollisionMatch ||
      (this.store.highlightedFile !== null &&
        e.files?.includes(this.store.highlightedFile));
    if (fileMatch) {
      ca = '#55dfb4';
      cb = '#55dfb4';
    }

    const strongShared = e.type === 'shared-code' && e.weight > 0.8 && !gone;
    const quietIntraShared =
      e.type === 'shared-code' && sameFeature && !hot && !fileMatch;
    const g = this.linGrad(A, B, ca, cb);
    const w =
      e.type === 'shared-code'
        ? hot || fileMatch
          ? clamp(1.4 + e.weight * 0.7, 1.5, 2.2) * Math.min(1.25, this.scale)
          : clamp(0.75 + e.weight * 0.45, 0.8, 1.2) * Math.min(1.15, this.scale)
        : Math.max(0.85, (weak ? 1.25 : 3.2) * e.weight * this.scale) *
          (hot || fileMatch ? 1.32 : 1);

    ctx.save();
    ctx.globalAlpha = fileMatch ? 1 : alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (weak || gone) {
      let dash = gone
        ? [6, 7]
        : e.type === 'tangent'
          ? [2, 6]
          : e.type === 'shared-code'
            ? [4, 4]
            : [2, 3];
      if (quietIntraShared) {
        ctx.globalAlpha = Math.min(alpha, 0.16);
      } else if (strongShared || fileMatch) {
        ctx.globalAlpha = alpha * 0.14;
        this.stroke(p, g, w + (e.type === 'shared-code' ? 4 : 7));
        ctx.globalAlpha = fileMatch ? 0.95 : alpha * 0.68;
        dash = [7, 4];
      } else {
        ctx.globalAlpha *= hot ? 0.95 : gone ? 0.68 : 0.54;
      }
      this.stroke(p, g, e.type === 'shared-code' ? w : Math.max(1, w), dash);

      if (!gone && e.type === 'shared-code' && (!sameFeature || hot || fileMatch)) {
        const q = pts[Math.floor(pts.length / 2)];
        const emphasized = strongShared || fileMatch || hot;
        this.ellipse(
          q.x,
          q.y,
          emphasized ? 3.8 : 2.5,
          emphasized ? 3.8 : 2.5,
          '#182431',
          ca,
          1.1,
        );
        if (strongShared || fileMatch) {
          this.ellipse(q.x, q.y, 1.5, 1.5, ca);
        }
      }
    } else {
      // Sleek multi-layer transit rail: tight casing -> soft bloom -> slim body -> filament
      this.stroke(p, '#080e19a8', w + 2.2);
      ctx.globalAlpha = alpha * 0.08;
      this.stroke(p, g, w + 5.5);
      ctx.globalAlpha = alpha * 0.18;
      this.stroke(p, g, w + 2.2);
      ctx.globalAlpha = alpha * 0.84;
      this.stroke(p, g, w);
      this.stroke(p, '#ffffff80', w * 0.24);

      if (!this.reducedMotion && this.scale > 0.44 && pts.length > 1) {
        const created = isConversationEntity(A.n) ? A.n.createdDay : 1;
        const u = (time * 0.000105 + e.weight * 0.72 + created * 0.11) % 1;
        const idx = Math.min(pts.length - 2, Math.floor(u * (pts.length - 1)));
        const frac = u * (pts.length - 1) - idx;
        const px = mix(pts[idx].x, pts[idx + 1].x, frac);
        const py = mix(pts[idx].y, pts[idx + 1].y, frac);
        this.wash(px, py, 7, 7, '#ffffff', 0.36);
        this.ellipse(px, py, 1.35, 1.35, '#ffffff');
      }
    }

    ctx.restore();
    if (alpha > 0.22) {
      this.lines.push({ pts, e });
    }
  }

  private drawRailAlpine(
    e: TransitEdge,
    A: StationPoint,
    B: StationPoint,
    alpha: number,
    hot: boolean,
    time: number,
    lensCollisionMatch = false,
  ): void {
    const ctx = this.ctx;
    const roleColors = getRoleColors(this.store.theme);
    const gone = this.store.isDead(A.n) || this.store.isDead(B.n);
    const weak =
      (e.type !== 'lineage' && e.type !== 'depends-on') || e.weight < 0.55;
    const pts = this.routePoints(e, A, B, weak);
    const p = this.path(pts);

    const featA = isConversationEntity(A.n)
      ? this.store.getFeature(A.n.featureId)
      : undefined;
    const featB = isConversationEntity(B.n)
      ? this.store.getFeature(B.n.featureId)
      : undefined;
    const sameFeature =
      featA !== undefined && featB !== undefined && featA.id === featB.id;

    let ca = gone ? roleColors.ghost : this.store.getColor(featA ?? A.n);
    let cb = gone ? roleColors.ghost : this.store.getColor(featB ?? B.n);
    if (e.type === 'shared-code') {
      ca = '#4b5c78';
      cb = '#4b5c78';
    }
    const fileMatch =
      lensCollisionMatch ||
      (this.store.highlightedFile !== null &&
        e.files?.includes(this.store.highlightedFile));
    if (fileMatch) {
      ca = '#0d7a5f';
      cb = '#0d7a5f';
    }

    const strongShared = e.type === 'shared-code' && e.weight > 0.8 && !gone;
    const quietIntraShared =
      e.type === 'shared-code' && sameFeature && !hot && !fileMatch;
    const g = this.linGrad(A, B, ca, cb);
    const w =
      e.type === 'shared-code'
        ? hot || fileMatch
          ? clamp(1.5 + e.weight * 0.7, 1.5, 2.3) * Math.min(1.25, this.scale)
          : clamp(0.95 + e.weight * 0.4, 0.95, 1.4) * Math.min(1.15, this.scale)
        : Math.max(1.1, (weak ? 1.35 : 2.9) * e.weight * this.scale) *
          (hot || fileMatch ? 1.28 : 1);

    ctx.save();
    ctx.globalAlpha = fileMatch ? 1 : alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (weak || gone) {
      const dash = gone
        ? [5, 6]
        : e.type === 'tangent'
          ? [3, 5]
          : e.type === 'shared-code'
            ? [4, 4]
            : [2, 3];
      if (quietIntraShared) {
        ctx.globalAlpha = Math.min(alpha, 0.22);
      } else if (strongShared || fileMatch) {
        ctx.globalAlpha = fileMatch ? 0.95 : alpha * 0.82;
      } else {
        ctx.globalAlpha *= hot ? 0.95 : gone ? 0.68 : 0.64;
      }
      this.stroke(p, g, e.type === 'shared-code' ? w : Math.max(1.1, w), dash);

      const q = pts[Math.floor(pts.length / 2)];
      if (gone && q) {
        // Closed-trail snow-fence × marker
        const s = 3.6;
        this.stroke(
          this.path([
            { x: q.x - s, y: q.y - s },
            { x: q.x + s, y: q.y + s },
          ]),
          roleColors.ghost,
          1.4,
        );
        this.stroke(
          this.path([
            { x: q.x + s, y: q.y - s },
            { x: q.x - s, y: q.y + s },
          ]),
          roleColors.ghost,
          1.4,
        );
      } else if (!gone && e.type === 'shared-code' && (!sameFeature || hot || fileMatch) && q) {
        // Chairlift hanger ticks along the arched cableway
        if (this.scale >= 0.52 && pts.length > 10) {
          const midIdx = Math.floor(pts.length / 2);
          const tickStep = Math.max(5, Math.round(pts.length / 7));
          const hangers = new Path2D();
          for (let i = tickStep; i < pts.length - tickStep; i += tickStep) {
            if (Math.abs(i - midIdx) <= 2) continue;
            const hp = pts[i];
            hangers.moveTo(hp.x, hp.y);
            hangers.lineTo(hp.x, hp.y + 3.6);
          }
          this.stroke(hangers, ink(ca, 0.55), 1.0);
        }

        // Rotated diamond trail-crossing sign
        const emphasized = strongShared || fileMatch || hot;
        const d = emphasized ? 5.2 : 3.8;
        const diamond = this.path(
          [
            { x: q.x, y: q.y - d },
            { x: q.x + d, y: q.y },
            { x: q.x, y: q.y + d },
            { x: q.x - d, y: q.y },
          ],
          true,
        );
        this.fill(diamond, '#FAF9FF');
        this.stroke(diamond, ca, 1.3);
        if (emphasized) {
          this.ellipse(q.x, q.y, 1.4, 1.4, ca);
        }
      }
    } else {
      // Crisp alpine ski-piste line with clean paper halo gap
      this.stroke(p, '#FAF9FF', w + 3.0);
      this.stroke(p, g, w);

      if (!this.reducedMotion && this.scale > 0.44 && pts.length > 1) {
        const created = isConversationEntity(A.n) ? A.n.createdDay : 1;
        const u = (time * 0.000105 + e.weight * 0.72 + created * 0.11) % 1;
        const idx = Math.min(pts.length - 2, Math.floor(u * (pts.length - 1)));
        const frac = u * (pts.length - 1) - idx;
        const px = mix(pts[idx].x, pts[idx + 1].x, frac);
        const py = mix(pts[idx].y, pts[idx + 1].y, frac);
        const ang = Math.atan2(pts[idx + 1].y - pts[idx].y, pts[idx + 1].x - pts[idx].x);
        // Tiny directional downhill trail chevron (›)
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang);
        const chev = this.path([
          { x: -2.4, y: -2.9 },
          { x: 2.1, y: 0 },
          { x: -2.4, y: 2.9 },
        ]);
        this.stroke(chev, '#FAF9FF', 3.0);
        this.stroke(chev, '#171329', 1.4);
        ctx.restore();
      }
    }

    ctx.restore();
    if (alpha > 0.22) {
      this.lines.push({ pts, e });
    }
  }

  private drawRailTransit(
    e: TransitEdge,
    A: StationPoint,
    B: StationPoint,
    alpha: number,
    hot: boolean,
    time: number,
    lensCollisionMatch = false,
  ): void {
    const ctx = this.ctx;
    const gone = this.store.isDead(A.n) || this.store.isDead(B.n);
    const weak =
      (e.type !== 'lineage' && e.type !== 'depends-on') || e.weight < 0.55;
    const pts = this.routePointsTransit(e, A, B, weak);
    const p = this.path(pts);

    const featA = isConversationEntity(A.n)
      ? this.store.getFeature(A.n.featureId)
      : undefined;
    const featB = isConversationEntity(B.n)
      ? this.store.getFeature(B.n.featureId)
      : undefined;
    const sameFeature =
      featA !== undefined && featB !== undefined && featA.id === featB.id;

    let ca = gone ? '#9a958d' : this.store.getColor(featA ?? A.n);
    let cb = gone ? '#9a958d' : this.store.getColor(featB ?? B.n);
    if (e.type === 'shared-code') {
      ca = '#17132988';
      cb = '#17132988';
    }
    const fileMatch =
      lensCollisionMatch ||
      (this.store.highlightedFile !== null &&
        e.files?.includes(this.store.highlightedFile));
    if (fileMatch) {
      ca = '#059669';
      cb = '#059669';
    }

    const strongShared = e.type === 'shared-code' && e.weight > 0.8 && !gone;
    const quietIntraShared =
      e.type === 'shared-code' && sameFeature && !hot && !fileMatch;
    const g = this.linGrad(A, B, ca, cb);

    ctx.save();
    ctx.globalAlpha = fileMatch ? 1 : alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (gone || e.type === 'pruned-tether') {
      ctx.globalAlpha *= hot ? 0.92 : 0.72;
      this.stroke(p, '#9a958d', Math.max(1.5, 2.0 * this.scale), [5, 4]);
    } else if (e.type === 'shared-code') {
      if (quietIntraShared) {
        ctx.globalAlpha = Math.min(alpha, 0.22);
      } else {
        ctx.globalAlpha *= fileMatch ? 1 : hot ? 0.95 : 0.78;
      }
      const sw = fileMatch || hot ? 2.1 : 1.45;
      this.stroke(p, g, sw, [4, 4]);

      if (!sameFeature || hot || fileMatch) {
        const midIdx = Math.floor(pts.length / 2);
        const q = pts[midIdx];
        const qPrev = pts[Math.max(0, midIdx - 1)];
        const qNext = pts[Math.min(pts.length - 1, midIdx + 1)];
        const angle = Math.atan2(qNext.y - qPrev.y, qNext.x - qPrev.x);
        const borderCol = fileMatch ? '#059669' : '#171329';
        const capW = strongShared || fileMatch || hot ? 16 : 13;
        const capH = strongShared || fileMatch || hot ? 9 : 7.5;
        ctx.save();
        ctx.translate(q.x, q.y);
        ctx.rotate(angle);
        const pill = new Path2D();
        pill.roundRect(-capW / 2, -capH / 2, capW, capH, capH / 2);
        this.fill(pill, '#F7F6F1');
        this.stroke(pill, borderCol, 1.3);
        const dotOffset = capW * 0.22;
        this.ellipse(-dotOffset, 0, 1.6, 1.6, borderCol);
        this.ellipse(dotOffset, 0, 1.6, 1.6, borderCol);
        ctx.restore();
      }
    } else if (e.type === 'tangent') {
      ctx.globalAlpha *= hot ? 0.98 : 0.76;
      this.stroke(p, g, clamp(2.1 * this.scale, 1.8, 3.6), [5, 5]);
    } else {
      // Bold flat Vignelli metro trunk line with paper separation casing
      const w =
        clamp((2.6 + e.weight * 2.0) * this.scale, 2.2, 6.2) *
        (hot || fileMatch ? 1.25 : 1);
      this.stroke(p, '#F7F6F1', w + 3.4);
      this.stroke(p, g, w);

      if (!this.reducedMotion && this.scale > 0.55 && pts.length > 1) {
        const created = isConversationEntity(A.n) ? A.n.createdDay : 1;
        const u = (time * 0.000095 + e.weight * 0.68 + created * 0.13) % 1;
        const idx = Math.min(pts.length - 2, Math.floor(u * (pts.length - 1)));
        const frac = u * (pts.length - 1) - idx;
        const px = mix(pts[idx].x, pts[idx + 1].x, frac);
        const py = mix(pts[idx].y, pts[idx + 1].y, frac);
        const ang = Math.atan2(pts[idx + 1].y - pts[idx].y, pts[idx + 1].x - pts[idx].x);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang);
        const car = new Path2D();
        car.roundRect(-4, -2.2, 8, 4.4, 2);
        this.fill(car, '#171329');
        this.stroke(car, '#F7F6F1', 0.9);
        ctx.restore();
      }
    }

    ctx.restore();
    if (alpha > 0.22) {
      this.lines.push({ pts, e });
    }
  }

  private drawStation(
    P: StationPoint,
    alpha: number,
    hot: boolean,
    time: number,
  ): void {
    const theme = this.store.theme;
    if (theme === 'alpine') {
      this.drawStationAlpine(P, alpha, hot, time);
      return;
    }
    if (theme === 'transit') {
      this.drawStationTransit(P, alpha, hot, time);
      return;
    }
    const ctx = this.ctx;
    const { x, y, n } = P;
    const col = this.store.getColor(n);
    const old = this.store.isDead(n);
    const st = this.store.getEffectiveStatus(n);
    const idle = st === 'dormant';
    const isFeat = isFeatureEntity(n);
    const cur = this.store.getCurrentConversation();
    const here =
      cur?.id === n.id || (isFeat && cur?.featureId === n.id);
    const role = this.store.getEffectiveRole(n);
    const promoted =
      isConversationEntity(n) &&
      n.promotedDay !== undefined &&
      n.promotedDay <= this.store.day;
    const fileMatch =
      this.store.highlightedFile !== null &&
      this.store.isEntityTouchingFile(n, this.store.highlightedFile);

    const rad =
      Math.max(
        this.narrow ? 5.5 : 6,
        (isFeat ? 24 : here ? 15.5 : role === 'pillar' ? 14 : role === 'decision' ? 11.2 : 11) *
          this.scale *
          (this.previewMode ? 0.92 : 1),
      ) * (hot ? 1.14 : 1);
    const ry = rad * this.tilt;
    const h = rad * 0.3 * Math.sqrt(Math.max(0.01, 1 - this.tilt * this.tilt));

    ctx.save();
    ctx.globalAlpha = fileMatch ? 1 : alpha * (old ? 0.7 : idle ? 0.62 : 1);

    this.spots.push({
      x,
      y,
      id: n.id,
      r: isFeat ? rad + 7 : Math.max(rad + 6, 13),
      z: P.z,
    });

    // Vertical architectural plumb-line down to the datum grid
    const down = this.project(new Vector3(P.v.x, DATUM_Y, P.v.z));
    if (Math.abs(y - down.y) > 15) {
      this.stroke(this.path([P, down]), ink(col, old ? 0.12 : 0.18), 0.75, [2, 4]);
      this.ellipse(x, down.y, 2.6, 1.4, ink(col, 0.16), ink(col, 0.34), 0.7);
    }

    // Contact shadow
    this.wash(x, y + h, rad * 2.1, ry * 2.4, '#000000', 0.72);

    // Emerald file-co-touch highlight halo
    if (fileMatch) {
      this.ellipse(x, y, rad * 1.9, rad * 1.9 * this.tilt, '#55dfb418', '#55dfb4', 1.6);
    }

    // Radar pulse rings on focal / current / promoted / feature stations
    if (here || hot || isFeat || promoted) {
      for (let j = 1; j <= 2; j++) {
        const t = this.reducedMotion ? 0 : (time * 0.00044) % 1;
        const rr = rad * (1.12 + j * 0.36 + (j === 2 ? t * 0.32 : 0));
        this.ellipse(
          x,
          y,
          rr,
          rr * this.tilt,
          ink(col, 0.025),
          ink(col, j === 1 ? 0.62 : 0.34 * (1 - 0.5 * t)),
          0.9,
        );
      }
    }

    this.wash(x, y, rad * 2.1, rad * 1.8, col, old ? 0.06 : here ? 0.44 : 0.2);

    // Machined metallic cylindrical body
    const bodyGrad = this.linGrad(
      { x: x - rad, y },
      { x: x + rad, y },
      ink(col, 0.48),
      '#141821',
      ink(col, 0.82),
      '#101824',
      ink(col, 0.52),
    );
    this.ellipse(x, y + h + 2, rad + 1, ry + 1, '#080c11', '#04070c', 1);
    this.ellipse(x, y + h, rad, ry, '#141a27', ink(col, 0.8), 1);
    const body = new Path2D();
    body.rect(x - rad, y, rad * 2, h);
    this.fill(body, bodyGrad);
    this.ellipse(x, y, rad, ry, '#101620', col, 1.3);
    this.ellipse(
      x,
      y,
      rad * 0.81,
      ry * 0.81,
      this.linGrad({ x, y: y - ry }, { x, y: y + ry }, '#ffffff', col, col),
      ink(col, 0.9),
      1,
    );
    this.ellipse(x, y, rad * 0.54, ry * 0.54, '#111a27', '#070b12', 1);

    // Terminus slash or bumper for dormant / killed stations
    if (old && n.id === 'booking') {
      const dx = rad * 1.3;
      this.stroke(
        this.path([
          { x: x + dx * 0.53, y: y - ry * 1.7 },
          { x: x + dx * 1.45, y: y + ry * 0.2 },
        ]),
        col,
        3.8,
      );
    }
    if (old || idle) {
      this.stroke(
        this.path([
          { x: x - rad * 0.29, y: y - ry * 0.25 },
          { x: x + rad * 0.29, y: y + ry * 0.25 },
        ]),
        col,
        2,
      );
    } else {
      this.ellipse(x, y, rad * (here ? 0.41 : 0.26), ry * (here ? 0.41 : 0.26), here ? '#e7fcff' : col);
    }

    if (here) {
      this.wash(x, y, rad * 1.45, rad * 1.15, col, 0.78);
      this.ellipse(x, y, rad * 0.3, ry * 0.3, '#ffffff');
    }

    ctx.restore();
  }

  private drawStationAlpine(
    P: StationPoint,
    alpha: number,
    hot: boolean,
    time: number,
  ): void {
    const ctx = this.ctx;
    const { x, y, n } = P;
    const col = this.store.getColor(n);
    const old = this.store.isDead(n);
    const st = this.store.getEffectiveStatus(n);
    const idle = st === 'dormant';
    const isFeat = isFeatureEntity(n);
    const cur = this.store.getCurrentConversation();
    const here = cur?.id === n.id || (isFeat && cur?.featureId === n.id);
    const role = this.store.getEffectiveRole(n);
    const promoted =
      isConversationEntity(n) &&
      n.promotedDay !== undefined &&
      n.promotedDay <= this.store.day;
    const fileMatch =
      this.store.highlightedFile !== null &&
      this.store.isEntityTouchingFile(n, this.store.highlightedFile);

    const rad =
      Math.max(
        this.narrow ? 6 : 6.5,
        (isFeat ? 21 : here ? 14 : role === 'pillar' ? 12.5 : role === 'decision' ? 10.5 : 10) *
          this.scale *
          (this.previewMode ? 0.92 : 1),
      ) * (hot ? 1.14 : 1);
    const ry = rad * this.tilt;

    ctx.save();
    ctx.globalAlpha = fileMatch ? 1 : alpha * (old ? 0.72 : idle ? 0.7 : 1);

    this.spots.push({
      x,
      y,
      id: n.id,
      r: isFeat ? rad + 7 : Math.max(rad + 6, 13),
      z: P.z,
    });

    // Dotted survey plumb-line down to the datum plane
    const down = this.project(new Vector3(P.v.x, DATUM_Y, P.v.z));
    if (Math.abs(y - down.y) > 15) {
      this.stroke(this.path([P, down]), '#17132930', 0.85, [2, 4]);
      this.stroke(
        this.path([
          { x: down.x - 2.6, y: down.y },
          { x: down.x + 2.6, y: down.y },
        ]),
        '#17132944',
        0.9,
      );
      this.stroke(
        this.path([
          { x: down.x, y: down.y - 2.2 },
          { x: down.x, y: down.y + 2.2 },
        ]),
        '#17132944',
        0.9,
      );
    }

    // Crisp flat ground contact ellipse (zero blur)
    this.ellipse(x, y + Math.max(2.5, rad * 0.24), rad * 1.1, ry * 1.05, '#17132912');

    // Emerald file co-touch ring
    if (fileMatch) {
      this.ellipse(x, y, rad * 1.75, rad * 1.75 * this.tilt, '#0d7a5f14', '#0d7a5f', 1.6);
    }

    // Crisp topographic contour echo rings (no neon glow)
    if (here || hot || isFeat || promoted) {
      for (let j = 1; j <= 2; j++) {
        const t = this.reducedMotion ? 0 : (time * 0.0004) % 1;
        const rr = rad * (1.28 + j * 0.34 + (j === 2 ? t * 0.24 : 0));
        this.ellipse(
          x,
          y,
          rr,
          rr * this.tilt,
          null,
          ink(here ? '#662BDF' : col, j === 1 ? 0.5 : 0.26 * (1 - 0.55 * t)),
          0.95,
        );
      }
    }

    // Flat cartographic paper-map station marker
    const borderCol = old ? col : here ? '#662BDF' : '#171329';
    this.ellipse(x, y, rad, ry, '#FAF9FF', borderCol, here ? 1.8 : 1.4);

    if (old) {
      // Killed / ghosted camp × marker
      const s = rad * 0.34;
      const sy = ry * 0.36;
      this.stroke(
        this.path([
          { x: x - s, y: y - sy },
          { x: x + s, y: y + sy },
        ]),
        col,
        1.7,
      );
      this.stroke(
        this.path([
          { x: x + s, y: y - sy },
          { x: x - s, y: y + sy },
        ]),
        col,
        1.7,
      );
    } else if (idle) {
      const p = new Path2D();
      p.ellipse(x, y, Math.max(0.5, rad * 0.52), Math.max(0.5, ry * 0.52), 0, 0, Math.PI * 2);
      this.stroke(p, col, 1.3, [2.5, 2.5]);
    } else if (isFeat || role === 'pillar' || promoted) {
      // Summit cairn diamond emblem
      const d = rad * 0.5;
      const dy = Math.max(2.5, ry * 0.56);
      const diamond = this.path(
        [
          { x, y: y - dy },
          { x: x + d, y },
          { x, y: y + dy },
          { x: x - d, y },
        ],
        true,
      );
      this.fill(diamond, col);
      this.ellipse(x, y, rad * 0.16, Math.max(1.2, ry * 0.18), '#FAF9FF');
      // Mini triangular summit flag on milestone/promoted peaks (not when YOU ARE HERE is shown)
      if (!here && (role === 'pillar' || promoted) && this.scale >= 0.58) {
        const fs = clamp(this.scale, 0.8, 1.15);
        const mastH = 10 * fs;
        const fx = x + rad * 0.1;
        const fy = y - ry * 0.15;
        this.stroke(
          this.path([
            { x: fx, y: fy },
            { x: fx, y: fy - mastH },
          ]),
          '#171329',
          1.2,
        );
        this.fill(
          this.path(
            [
              { x: fx, y: fy - mastH },
              { x: fx + 6.2 * fs, y: fy - mastH + 2.25 * fs },
              { x: fx, y: fy - mastH + 4.5 * fs },
            ],
            true,
          ),
          col,
        );
      }
    } else if (here) {
      this.ellipse(x, y, rad * 0.62, ry * 0.62, '#662BDF');
      this.ellipse(x, y, rad * 0.25, ry * 0.25, '#FAF9FF');
    } else if (st === 'shipped') {
      this.ellipse(x, y, rad * 0.56, ry * 0.56, col);
    } else {
      this.ellipse(x, y, rad * 0.58, ry * 0.58, '#FAF9FF', col, 1.6);
      this.ellipse(x, y, rad * 0.2, ry * 0.2, col);
    }

    ctx.restore();
  }

  private drawStationTransit(
    P: StationPoint,
    alpha: number,
    hot: boolean,
    time: number,
  ): void {
    const ctx = this.ctx;
    const { x, y, n } = P;
    const col = this.store.getColor(n);
    const old = this.store.isDead(n);
    const st = this.store.getEffectiveStatus(n);
    const idle = st === 'dormant';
    const isFeat = isFeatureEntity(n);
    const cur = this.store.getCurrentConversation();
    const here = cur?.id === n.id || (isFeat && cur?.featureId === n.id);
    const role = this.store.getEffectiveRole(n);
    const promoted =
      isConversationEntity(n) &&
      n.promotedDay !== undefined &&
      n.promotedDay <= this.store.day;
    const fileMatch =
      this.store.highlightedFile !== null &&
      this.store.isEntityTouchingFile(n, this.store.highlightedFile);

    const rad =
      Math.max(
        5.5,
        (isFeat ? 16 : here ? 11.5 : role === 'pillar' ? 10.5 : 8.5) * this.scale,
      ) * (hot ? 1.16 : 1);

    ctx.save();
    ctx.globalAlpha = fileMatch ? 1 : alpha * (old ? 0.78 : idle ? 0.76 : 1);

    this.spots.push({
      x,
      y,
      id: n.id,
      r: isFeat ? rad + 7 : Math.max(rad + 6, 13),
      z: P.z,
    });

    if (fileMatch) {
      this.ellipse(x, y, rad + 4.5, rad + 4.5, null, '#059669', 2);
    }

    if (here) {
      const pulse = this.reducedMotion ? 0 : Math.sin(time * 0.004) * 1.4;
      this.ellipse(x, y, rad + 4.2 + pulse, rad + 4.2 + pulse, null, '#662BDF', 1.5);
    }

    if (hot && !here) {
      this.ellipse(x, y, rad + 3, rad + 3, null, '#171329', 1.1);
    }

    if (old) {
      // Muted station ring + crisp perpendicular rail buffer-stop
      this.ellipse(x, y, rad, rad, '#F7F6F1', '#8a8680', 1.8);
      const bx = x + rad + 4;
      this.stroke(
        this.path([
          { x: x + rad, y },
          { x: bx, y },
        ]),
        '#8a8680',
        1.8,
      );
      this.stroke(
        this.path([
          { x: bx, y: y - rad * 0.72 },
          { x: bx, y: y + rad * 0.72 },
        ]),
        '#6e6a64',
        2.6,
      );
      const s = rad * 0.32;
      this.stroke(
        this.path([
          { x: x - s, y: y - s },
          { x: x + s, y: y + s },
        ]),
        '#8a8680',
        1.5,
      );
      this.stroke(
        this.path([
          { x: x + s, y: y - s },
          { x: x - s, y: y + s },
        ]),
        '#8a8680',
        1.5,
      );
    } else if (idle) {
      const ring = new Path2D();
      ring.arc(x, y, rad, 0, Math.PI * 2);
      this.fill(ring, '#F7F6F1');
      this.stroke(ring, col, 2.0, [3, 3]);
    } else if (isFeat || promoted || role === 'pillar') {
      // Double-concentric Vignelli interchange hub
      this.ellipse(x, y, rad, rad, '#F7F6F1', col, 2.4);
      this.ellipse(x, y, rad * 0.56, rad * 0.56, col);
      if (here) {
        this.ellipse(x, y, rad * 0.24, rad * 0.24, '#F7F6F1');
      }
    } else if (st === 'shipped') {
      // Solid shipped station with crisp paper outer ring & center dot
      this.ellipse(x, y, rad + 1.5, rad + 1.5, '#F7F6F1');
      this.ellipse(x, y, rad, rad, col);
      this.ellipse(x, y, rad * 0.3, rad * 0.3, '#F7F6F1');
    } else {
      // Classic Vignelli active hollow station ring
      this.ellipse(
        x,
        y,
        rad,
        rad,
        '#F7F6F1',
        here ? '#662BDF' : col,
        here ? 3.0 : 2.6,
      );
      if (here) {
        this.ellipse(x, y, rad * 0.36, rad * 0.36, '#662BDF');
      }
    }

    ctx.restore();
  }

  private overlaps(r: LabelBox): boolean {
    return this.boxes.some(
      (b) =>
        r.x < b.x + b.w + 4 &&
        r.x + r.w > b.x - 4 &&
        r.y < b.y + b.h + 4 &&
        r.y + r.h > b.y - 4,
    );
  }

  private truncateToWidth(text: string, maxPx: number): string {
    if (this.ctx.measureText(text).width <= maxPx) return text;
    const ellipsis = '…';
    if (this.ctx.measureText(ellipsis).width >= maxPx) return ellipsis;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (this.ctx.measureText(text.slice(0, mid).trimEnd() + ellipsis).width <= maxPx) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return text.slice(0, lo).trimEnd() + ellipsis;
  }

  private drawLabel(
    id: string,
    text: string,
    cx: number,
    cy: number,
    kind: 'region' | 'node' | 'here',
    alpha = 1,
    hasFocus = false,
  ): void {
    const n = this.store.getEntity(id);
    if (!n) return;
    const col = this.store.getColor(n);
    const major = kind === 'region';
    const beacon = kind === 'here';
    const size = beacon ? 10 : major ? (this.narrow ? 11.5 : clamp(this.width * 0.0108, 12.5, 15.5)) : this.narrow ? 11 : 12;
    const focusId = this.store.hoveredId ?? this.store.selectedId;
    const isFocused = id === focusId;

    const ctx = this.ctx;
    ctx.save();
    ctx.font = uiFont(size, major || beacon ? 650 : 550);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const displayText =
      kind === 'node'
        ? this.truncateToWidth(text, this.narrow ? 165 : isFocused ? 250 : 210)
        : text;

    const alpineBeacon = beacon && this.store.theme === 'alpine';
    const w = ctx.measureText(displayText).width + (alpineBeacon ? 39 : beacon ? 33 : major ? 26 : 20);
    const h = beacon ? 23 : major ? 27 : 25;

    const leftSafe = 12;
    const rightSafe = this.previewMode ? 12 : 68;
    const topSafe = this.previewMode ? 10 : 54;
    const bottomSafe = this.previewMode ? 14 : this.getBottomSafeInset() + 12;
    const maxY =
      this.store.selectedId && this.narrow
        ? Math.min(this.height * 0.42, this.height - bottomSafe)
        : this.height - bottomSafe;
    const maxX = Math.max(leftSafe, this.width - rightSafe - w);
    const maxClampY = Math.max(topSafe, maxY - h);

    let x = clamp(cx - w / 2, leftSafe, maxX);
    let y = cy - h / 2;

    if (cx < -10 || cx > this.width + 10 || cy < -10 || cy > this.height + 10) {
      ctx.restore();
      return;
    }

    const r: LabelBox = { x, y, w, h, id };
    const obstructed = () =>
      this.spots.some(
        (s) =>
          s.id !== id &&
          s.x + s.r * 0.85 > r.x &&
          s.x - s.r * 0.85 < r.x + w &&
          s.y + s.r * 0.67 > r.y &&
          s.y - s.r * 0.67 < r.y + h,
      );
    const fits = () => !this.overlaps(r) && !obstructed() && r.y >= topSafe && r.y + h <= maxY;

    if (beacon) {
      r.x = clamp(x, leftSafe, maxX);
      r.y = clamp(y, topSafe, maxClampY);
    } else {
      const pt = this.points.get(id);
      if (pt) {
        const jump = Math.max(30, this.scale * 34);
        const preferLeft = pt.x > this.width * 0.62;
        const pBounds = major ? this.platformBounds.get(id) : undefined;
        const autoFeatureBounds =
          major && isFeatureEntity(n) && n.autoGenerated === true && pBounds
            ? pBounds
            : undefined;
        const candidates: [number, number][] = autoFeatureBounds
          ? [
              [x, autoFeatureBounds.topY - h - 10],
              [x, autoFeatureBounds.botY + 10],
              [autoFeatureBounds.cx - w - 12, autoFeatureBounds.topY - h - 10],
              [autoFeatureBounds.cx + 12, autoFeatureBounds.topY - h - 10],
              [autoFeatureBounds.cx - w - 12, autoFeatureBounds.botY + 10],
              [autoFeatureBounds.cx + 12, autoFeatureBounds.botY + 10],
            ]
          : major
            ? [
                [x, y],
                [x, y - 26],
                [x, y + 27],
                [x, y - 54],
                [x, y + 56],
              ]
            : preferLeft
              ? [
                  [pt.x - w - 20, pt.y - h / 2],
                  [x, y],
                  [x, pt.y - jump - h / 2],
                  [pt.x + 22, pt.y - h / 2],
                  [x, y + 31],
                  [x, y - 32],
                  [x, y + 62],
                  [x, y - 62],
                ]
              : [
                  [x, y],
                  [x, pt.y - jump - h / 2],
                  [pt.x + 22, pt.y - h / 2],
                  [pt.x - w - 22, pt.y - h / 2],
                  [x, y + 31],
                  [x, y - 32],
                  [x, y + 62],
                  [x, y - 62],
                ];
        let placed = false;
        for (const [left, top] of candidates) {
          r.x = clamp(left, leftSafe, maxX);
          r.y = top;
          if (fits()) {
            placed = true;
            break;
          }
        }
        if (!placed && id !== focusId && !(major && !hasFocus && !(this.previewMode && this.narrow))) {
          ctx.restore();
          return;
        }
        if (!placed) {
          r.x = clamp(x, leftSafe, maxX);
          if (autoFeatureBounds) {
            const aboveY = autoFeatureBounds.topY - h - 10;
            const belowY = autoFeatureBounds.botY + 10;
            r.y = aboveY >= topSafe ? aboveY : belowY;
          } else {
            r.y = clamp(y, topSafe, maxClampY);
          }
        }
      }
    }

    x = r.x;
    y = r.y;
    this.boxes.push(r);
    ctx.globalAlpha = alpha;

    if (beacon) {
      const pt = this.points.get(id);
      if (pt) {
        const theme = this.store.theme;
        const base = y + h;
        const bot = pt.y;
        const anchorX = clamp(cx, x + 8, x + w - 8);
        if (theme === 'alpine') {
          // Swallowtail alpine summit pennant with shared yak emblem — zero glow
          this.stroke(
            this.path([
              { x: pt.x, y: bot },
              { x: anchorX, y: base },
            ]),
            '#171329',
            1.4,
          );
          this.ellipse(pt.x, bot, 2.6, 2.6, '#171329');

          const radL = 5;
          const notch = 4.5;
          const pennant = new Path2D();
          pennant.moveTo(x + radL, y);
          pennant.lineTo(x + w, y);
          pennant.lineTo(x + w - notch, y + h / 2);
          pennant.lineTo(x + w, y + h);
          pennant.lineTo(x + radL, y + h);
          pennant.arcTo(x, y + h, x, y + h - radL, radL);
          pennant.lineTo(x, y + radL);
          pennant.arcTo(x, y, x + radL, y, radL);
          pennant.closePath();
          this.fill(pennant, '#662BDF');

          this.fill(
            this.path(
              [
                { x: anchorX - 4.5, y: base - 1 },
                { x: anchorX + 4.5, y: base - 1 },
                { x: anchorX, y: base + 5 },
              ],
              true,
            ),
            '#662BDF',
          );
          this.drawYakIcon(x + 14.5, y + h / 2 + 0.5, '#FAF9FF', 1);
          ctx.fillStyle = '#FAF9FF';
          ctx.fillText(displayText, x + w / 2 + 5.5, y + h / 2 + 0.5);
        } else if (theme === 'transit') {
          // Crisp Vignelli yak-badge locator pill — zero glow
          this.stroke(
            this.path([
              { x: pt.x, y: bot },
              { x: anchorX, y: base },
            ]),
            '#171329',
            1.4,
          );
          this.ellipse(pt.x, bot, 2.4, 2.4, '#171329');
          this.roundRect(x, y, w, h, h / 2, '#662BDF');
          this.fill(
            this.path(
              [
                { x: anchorX - 4.5, y: base - 1 },
                { x: anchorX + 4.5, y: base - 1 },
                { x: anchorX, y: base + 5 },
              ],
              true,
            ),
            '#662BDF',
          );
          this.drawYakIcon(x + 14.5, y + h / 2 + 0.5, '#FAF9FF', 1);
          ctx.fillStyle = '#FAF9FF';
          ctx.fillText(displayText, x + w / 2 + 7.5, y + h / 2 + 0.5);
        } else {
          const beam = this.linGrad(
            { x: anchorX, y: base },
            { x: anchorX, y: bot },
            '#66e8ff08',
            '#66e8ff5c',
          );
          this.fill(
            this.path(
              [
                { x: anchorX - 3.5, y: base },
                { x: anchorX + 3.5, y: base },
                { x: pt.x + 8, y: bot },
                { x: pt.x - 8, y: bot },
              ],
              true,
            ),
            beam,
          );
          this.stroke(
            this.path([
              { x: anchorX, y: base },
              { x: pt.x, y: bot },
            ]),
            '#b4f7ff',
            1.2,
          );
          ctx.shadowBlur = 12;
          ctx.shadowColor = '#57e1ff52';
          this.roundRect(x, y, w, h, 6, '#7beaff');
          ctx.shadowBlur = 0;
          this.fill(
            this.path(
              [
                { x: anchorX - 5, y: base - 1 },
                { x: anchorX + 5, y: base - 1 },
                { x: anchorX, y: base + 5 },
              ],
              true,
            ),
            '#7beaff',
          );
          this.ellipse(x + 15, y + h / 2, 4.4, 4.4, null, '#0a3847', 1.3);
          this.ellipse(x + 15, y + h / 2, 1.8, 1.8, '#0a3847');
          ctx.fillStyle = '#092430';
          ctx.fillText(displayText, x + w / 2 + 7, y + h / 2 + 0.5);
        }
      }
    } else if (major) {
      const dead = this.store.isDead(n);
      const st = this.store.getEffectiveStatus(n);
      const promoted =
        isFeatureEntity(n) &&
        n.promotedDay !== undefined &&
        n.promotedDay <= this.store.day;
      const theme = this.store.theme;

      if (theme === 'alpine') {
        ctx.lineWidth = 3.8;
        ctx.strokeStyle = '#FAF9FF';
        ctx.lineJoin = 'round';
        ctx.strokeText(displayText, x + w / 2 + 10, y + h / 2);
        ctx.fillStyle = dead ? '#6e758a' : '#171329';
        ctx.fillText(displayText, x + w / 2 + 10, y + h / 2);

        const sx = x + 10;
        const sy = y + h / 2;
        this.ellipse(sx, sy, 6.7, 6.7, '#FAF9FF', col, 1.5);
        if (promoted && !dead) {
          this.stroke(
            this.path([
              { x: sx - 3, y: sy + 1.5 },
              { x: sx, y: sy - 2 },
              { x: sx + 3, y: sy + 1.5 },
            ]),
            col,
            1.6,
          );
        } else if (st === 'shipped') {
          this.stroke(
            this.path([
              { x: sx - 3, y: sy },
              { x: sx - 1, y: sy + 2 },
              { x: sx + 3, y: sy - 2 },
            ]),
            col,
            1.45,
          );
        } else if (dead) {
          this.stroke(
            this.path([
              { x: sx - 2.5, y: sy - 2.5 },
              { x: sx + 2.5, y: sy + 2.5 },
            ]),
            col,
            1.3,
          );
          this.stroke(
            this.path([
              { x: sx + 2.5, y: sy - 2.5 },
              { x: sx - 2.5, y: sy + 2.5 },
            ]),
            col,
            1.3,
          );
        } else {
          this.ellipse(sx, sy, 2.9, 2.9, col);
        }
      } else if (theme === 'transit') {
        const upperText = displayText.toUpperCase();
        ctx.font = uiFont(Math.max(10.5, size - 1), 700);
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = '#F7F6F1';
        ctx.lineJoin = 'round';
        ctx.strokeText(upperText, x + w / 2 + 10, y + h / 2 + 0.5);
        ctx.fillStyle = dead ? '#787570' : '#171329';
        ctx.fillText(upperText, x + w / 2 + 10, y + h / 2 + 0.5);

        const sx = x + 10;
        const sy = y + h / 2;
        this.roundRect(sx - 7, sy - 7, 14, 14, 3.5, col);
        if (st === 'shipped') {
          this.stroke(
            this.path([
              { x: sx - 3.2, y: sy },
              { x: sx - 0.8, y: sy + 2.5 },
              { x: sx + 3.5, y: sy - 2.4 },
            ]),
            '#F7F6F1',
            1.6,
          );
        } else if (dead) {
          this.stroke(
            this.path([
              { x: sx - 2.8, y: sy - 2.8 },
              { x: sx + 2.8, y: sy + 2.8 },
            ]),
            '#F7F6F1',
            1.5,
          );
          this.stroke(
            this.path([
              { x: sx + 2.8, y: sy - 2.8 },
              { x: sx - 2.8, y: sy + 2.8 },
            ]),
            '#F7F6F1',
            1.5,
          );
        } else {
          this.ellipse(sx, sy, 2.8, 2.8, '#F7F6F1');
        }
      } else {
        ctx.shadowBlur = 7;
        ctx.shadowColor = '#000000';
        ctx.fillStyle = dead ? '#aab4c6' : '#f1f5fb';
        ctx.fillText(displayText, x + w / 2 + 10, y + h / 2);
        ctx.shadowBlur = 0;

        const sx = x + 10;
        const sy = y + h / 2;
        this.ellipse(sx, sy, 6.7, 6.7, '#10151f', col, 1.4);
        if (promoted && !dead) {
          this.stroke(
            this.path([
              { x: sx - 3, y: sy + 1.5 },
              { x: sx, y: sy - 2 },
              { x: sx + 3, y: sy + 1.5 },
            ]),
            col,
            1.6,
          );
        } else if (st === 'shipped') {
          this.stroke(
            this.path([
              { x: sx - 3, y: sy },
              { x: sx - 1, y: sy + 2 },
              { x: sx + 3, y: sy - 2 },
            ]),
            col,
            1.45,
          );
        } else if (dead) {
          this.stroke(
            this.path([
              { x: sx - 2.5, y: sy - 2.5 },
              { x: sx + 2.5, y: sy + 2.5 },
            ]),
            col,
            1.3,
          );
          this.stroke(
            this.path([
              { x: sx + 2.5, y: sy - 2.5 },
              { x: sx - 2.5, y: sy + 2.5 },
            ]),
            col,
            1.3,
          );
        } else {
          this.ellipse(sx, sy, 2.9, 2.9, col);
        }
      }
    } else if (this.store.theme === 'alpine') {
      // Crisp paper label pill with subtle hard offset shadow
      this.roundRect(x, y + 1.5, w, h, 6, '#17132910');
      this.roundRect(x, y, w, h, 6, '#FAF9FFf5', ink(col, 0.62), 1);
      ctx.fillStyle = '#171329';
      ctx.fillText(displayText, x + w / 2, y + h / 2);
    } else if (this.store.theme === 'transit') {
      if (isFocused) {
        this.roundRect(x, y, w, h, 5, '#ffffff', '#171329', 1.2);
        ctx.fillStyle = '#171329';
        ctx.fillText(displayText, x + w / 2, y + h / 2);
      } else {
        // Direct Vignelli paper-halo typography
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = '#F7F6F1';
        ctx.lineJoin = 'round';
        ctx.strokeText(displayText, x + w / 2, y + h / 2);
        ctx.fillStyle = '#171329';
        ctx.fillText(displayText, x + w / 2, y + h / 2);
      }
    } else {
      this.roundRect(x, y, w, h, 6, '#101620f5', ink(col, 0.62));
      ctx.fillStyle = '#f0f4fa';
      ctx.fillText(displayText, x + w / 2, y + h / 2);
    }

    ctx.restore();
  }

  private drawEdgeTooltip(): void {
    if (!this.hoveredEdge || this.store.hoveredId) return;
    const { edge, x, y } = this.hoveredEdge;
    const ctx = this.ctx;
    const filesText = edge.files?.length ? ` · ${edge.files.slice(0, 2).join(', ')}${edge.files.length > 2 ? ` +${edge.files.length - 2}` : ''}` : '';
    const text = `${EDGE_LABELS[edge.type]} · ${Math.round(edge.weight * 100)}%${filesText}`;

    ctx.save();
    ctx.font = uiFont(11.5, 550);
    const w = ctx.measureText(text).width + 18;
    const h = 24;
    const tx = clamp(x - w / 2, 10, this.width - w - 10);
    const ty = clamp(y - h - 12, 10, this.height - h - 10);
    const light = isLightTheme(this.store.theme);
    const bg = this.store.theme === 'transit' ? '#ffffff' : light ? '#FAF9FFf5' : '#0f141ff2';
    const border = light ? '#17132930' : '#ffffff2e';
    const fg = light ? '#171329' : '#e6ecf6';
    this.roundRect(tx, ty, w, h, 7, bg, border, 1);
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, tx + w / 2, ty + h / 2 + 0.5);
    ctx.restore();
  }

  private draw(time: number): void {
    this.scale = this.baseScale * this.camera.zoom;
    this.tilt = Math.max(0.12, Math.cos(this.controls.getPolarAngle()));

    this.boxes = [];
    this.spots = [];
    this.lines = [];
    this.islands = [];
    this.points.clear();
    this.platformBounds.clear();

    this.drawUnderlay();

    const fs = this.store.graph.features.filter((f) => this.store.isVisible(f));
    const ns = this.store.graph.conversations.filter((c) => this.store.isVisible(c));
    const focus = this.store.hoveredId ?? this.store.selectedId;
    const hasFocus = focus !== null;
    const lens = this.store.activeLens;
    const attention = lens ? this.store.getAttentionSummary() : null;
    const lensActive = !hasFocus && !this.store.highlightedFile && lens !== null;
    const collisionFileSet =
      lensActive && lens === 'collisions' && attention
        ? new Set(attention.collisionFiles)
        : null;
    const near = focus ? this.store.getRelated(focus) : new Map<string, TransitEdge>();
    const lit = new Set<string>(focus ? [focus, ...near.keys()] : []);
    if (focus && this.store.getFeature(focus)) {
      this.store.getMembers(focus).forEach((m) => lit.add(m.id));
    }

    const isLit = (n: MapEntity): boolean => {
      if (focus) {
        if (lit.has(n.id)) return true;
        if (isFeatureEntity(n)) {
          return this.store.getMembers(n.id).some((m) => lit.has(m.id));
        }
        return this.store.mode === 'features' && n.featureId !== null && lit.has(n.featureId);
      }
      if (lensActive) {
        return this.store.isEntityInActiveLens(n);
      }
      return true;
    };

    const addPoint = (n: MapEntity): void => {
      const v = this.worldPos(n);
      if (isConversationEntity(n) && n.featureId) {
        const pf = this.store.getFeature(n.featureId);
        if (pf) v.lerp(this.worldPos(pf), this.fold);
      }
      this.points.set(n.id, { ...this.project(v), v, n });
    };

    fs.forEach(addPoint);
    ns.forEach(addPoint);

    const byDepth = (a: MapEntity, b: MapEntity): number =>
      (this.points.get(b.id)?.z ?? 0) - (this.points.get(a.id)?.z ?? 0);
    fs.sort(byDepth);
    ns.sort(byDepth);

    // 1. Frosted beveled glass feature platforms
    if (this.glass > 0.01) {
      for (const f of fs) {
        this.drawPlatform(f, isLit(f) ? 1 : 0.15);
      }
    }

    // 2. Weighted transit rails & shared-code interchange arcs
    const seenPairs = new Set<string>();
    const sortedEdges = [...this.store.graph.edges].sort((a, b) => a.weight - b.weight);
    for (const e of sortedEdges) {
      let A = this.points.get(e.from);
      let B = this.points.get(e.to);
      if (!A || !B) continue;

      const fa = isConversationEntity(A.n) ? A.n.featureId : null;
      const fb = isConversationEntity(B.n) ? B.n.featureId : null;
      const edgeWeight = !fa || !fb || fa === fb ? 1 - this.fold : 1;
      if (edgeWeight < 0.02) continue;

      if (this.fold > 0.95) {
        if (!fa || !fb || fa === fb) continue;
        const pairKey = [fa, fb].sort().join('::');
        if (seenPairs.has(pairKey)) continue;
        const hasStronger = sortedEdges.some((other) => {
          if (other.weight <= e.weight) return false;
          const oa = this.store.getConversation(other.from)?.featureId;
          const ob = this.store.getConversation(other.to)?.featureId;
          if (!oa || !ob || !this.points.has(other.from) || !this.points.has(other.to)) return false;
          return [oa, ob].sort().join('::') === pairKey;
        });
        if (hasStronger) continue;
        seenPairs.add(pairKey);
        A = this.points.get(fa)!;
        B = this.points.get(fb)!;
      }

      const hot =
        hasFocus &&
        (focus === A.n.id || focus === B.n.id || focus === fa || focus === fb);
      if (collisionFileSet) {
        const lensCollisionMatch =
          e.files?.some((f) => collisionFileSet.has(f)) ?? false;
        this.drawRail(
          e,
          A,
          B,
          lensCollisionMatch ? 0.95 : edgeWeight * 0.06,
          lensCollisionMatch,
          time,
          lensCollisionMatch,
        );
      } else if (lensActive) {
        const bothInLens = isLit(A.n) && isLit(B.n);
        this.drawRail(e, A, B, edgeWeight * (bothInLens ? 0.62 : 0.08), false, time);
      } else {
        this.drawRail(e, A, B, edgeWeight * (!hasFocus || hot ? 1 : 0.13), hot, time);
      }
    }

    // 3. Machined cylindrical stations
    if (this.fold < 0.98) {
      for (const n of ns) {
        const pt = this.points.get(n.id);
        if (!pt) continue;
        this.drawStation(pt, (1 - this.fold) * (isLit(n) ? 1 : 0.15), focus === n.id, time);
      }
    }
    if (this.fold > 0.02) {
      for (const f of fs) {
        const pt = this.points.get(f.id);
        if (!pt) continue;
        this.drawStation(pt, this.fold * (isLit(f) ? 1 : 0.15), focus === f.id, time);
      }
    }

    // 4. "YOU ARE HERE" light-beam callout
    const cur = this.store.getCurrentConversation();
    const hereId = cur ? (this.store.mode === 'features' ? cur.featureId : cur.id) : null;
    if (hereId && this.points.has(hereId)) {
      const p = this.points.get(hereId)!;
      const bx = this.narrow ? clamp(p.x - 74, 64, this.width - 64) : p.x;
      this.drawLabel(
        hereId,
        'YOU ARE HERE',
        bx,
        p.y - clamp(this.scale * 88, 49, 116),
        'here',
        isLit(p.n) ? 1 : 0.22,
        hasFocus,
      );
    }

    // 5. Focused conversation labels (1-hop anti-clutter / all feature members), or progressive zoom labels
    if (focus) {
      const focusEnt = this.store.getEntity(focus);
      const labelIds = new Set<string>([focus]);
      if (focusEnt && isFeatureEntity(focusEnt)) {
        for (const m of this.store.getMembers(focusEnt.id)) {
          labelIds.add(m.id);
        }
      }
      for (const k of near.keys()) {
        labelIds.add(k);
      }
      for (const id of labelIds) {
        const pt = this.points.get(id);
        if (!pt || isFeatureEntity(pt.n) || this.store.mode === 'features') continue;
        this.drawLabel(
          id,
          pt.n.title,
          pt.x,
          pt.y + Math.max(26, this.scale * 34),
          'node',
          focus === id ? 1 : 0.92,
          hasFocus,
        );
      }
    } else if (lensActive && this.store.mode !== 'features') {
      const lensPriorityOf = (c: (typeof ns)[number]): number => {
        if (cur?.id === c.id) return 0;
        const st = this.store.getEffectiveStatus(c);
        if (st === 'active') return 1;
        if (st === 'dormant' || st === 'ghost' || st === 'killed') return 2;
        return 3;
      };
      const lensCandidates = ns
        .filter((c) => this.store.isEntityInActiveLens(c))
        .sort((a, b) => lensPriorityOf(a) - lensPriorityOf(b))
        .slice(0, 8);
      for (const c of lensCandidates) {
        const pt = this.points.get(c.id);
        if (!pt) continue;
        this.drawLabel(
          c.id,
          c.title,
          pt.x,
          pt.y + Math.max(26, this.scale * 34),
          'node',
          0.95,
          false,
        );
      }
    } else if (this.store.mode !== 'features' && (ns.length <= 8 || this.camera.zoom >= 1.15)) {
      let candidates = ns;
      if (ns.length > 8) {
        const priorityOf = (c: (typeof ns)[number]): number => {
          if (cur?.id === c.id) return 0;
          const st = this.store.getEffectiveStatus(c);
          if (st === 'active') return 1;
          if (st === 'shipped') return 2;
          return 3;
        };
        candidates = [...ns].sort((a, b) => priorityOf(a) - priorityOf(b));
      }
      for (const c of candidates) {
        const pt = this.points.get(c.id);
        if (!pt) continue;
        if (
          ns.length > 8 &&
          !(pt.x > 0 && pt.x < this.width && pt.y > 0 && pt.y < this.height)
        ) {
          continue;
        }
        this.drawLabel(
          c.id,
          c.title,
          pt.x,
          pt.y + Math.max(26, this.scale * 34),
          'node',
          0.86,
          false,
        );
      }
    }

    // 6. Feature region labels
    const selConv = this.store.selectedId ? this.store.getConversation(this.store.selectedId) : undefined;
    if (this.store.mode !== 'conversations' && !(this.narrow && selConv)) {
      const topSafe = this.previewMode ? 10 : 54;
      for (const f of fs) {
        const pt = this.points.get(f.id);
        if (!pt) continue;
        const bounds = this.platformBounds.get(f.id);
        if (f.autoGenerated === true && bounds) {
          const members = this.store.getMembers(f.id);
          const label = members.length > 1 ? `${f.title} · ${members.length}` : f.title;
          const hasBeacon =
            hereId !== null &&
            this.points.has(hereId) &&
            (hereId === f.id || cur?.featureId === f.id);
          const placeBelow = bounds.topY < topSafe + 34 || hasBeacon;
          this.drawLabel(
            f.id,
            label,
            bounds.cx,
            placeBelow ? bounds.botY + 20 : bounds.topY - 18,
            'region',
            (isLit(f) ? 1 : 0.17) * this.glass,
            hasFocus,
          );
        } else {
          const offset = this.narrow ? f.portraitLabelOffset ?? f.labelOffset : f.labelOffset;
          const mul = this.store.mode === 'features' ? 0.89 : 1;
          const oy = this.store.mode === 'features' && f.id === 'splits' ? 103 : offset[1];
          this.drawLabel(
            f.id,
            f.title,
            pt.x + offset[0] * this.scale,
            pt.y + Math.sign(oy) * Math.max(this.store.mode === 'features' ? 37 : 41, Math.abs(oy) * this.scale * mul),
            'region',
            (isLit(f) ? 1 : 0.17) * this.glass,
            hasFocus,
          );
        }
      }
    }

    // 7. Crisp edge hover tooltip
    this.drawEdgeTooltip();
  }

  private hitTest(x: number, y: number): { id: string | null; edge: TransitEdge | null } {
    // 1. Labels
    const box = this.boxes.find(
      (r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h,
    );
    if (box) return { id: box.id, edge: null };

    // 2. Cylindrical stations
    const spot = [...this.spots].reverse().find((s) => Math.hypot(s.x - x, s.y - y) < s.r);
    if (spot) return { id: spot.id, edge: null };

    // 3. Transit rails & shared-code arcs
    for (const { pts, e } of [...this.lines].reverse()) {
      for (let j = 1; j < pts.length; j++) {
        const a = pts[j - 1];
        const b = pts[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const t = clamp(((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
        if (Math.hypot(x - a.x - t * dx, y - a.y - t * dy) < 5) {
          const id = (j - 1 + t) / Math.max(1, pts.length - 1) < 0.5 ? e.from : e.to;
          const targetId =
            this.store.mode === 'features'
              ? this.store.getConversation(id)?.featureId ?? id
              : id;
          return { id: targetId, edge: e };
        }
      }
    }

    // 4. Glass platforms
    for (const { id, surface } of [...this.islands].reverse()) {
      if (this.ctx.isPointInPath(surface, (x * this.canvas.width) / this.width, (y * this.canvas.height) / this.height)) {
        return { id, edge: null };
      }
    }

    return { id: null, edge: null };
  }

  private frame = (now: number): void => {
    if (this.disposed) return;
    const dt = Math.min(0.09, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    this.controls.dampingFactor = this.reducedMotion ? 1 : 1 - Math.exp(-13 * dt);
    const animatingFlight = this.flight !== null;

    if (this.flight) {
      const f = this.flight;
      const u = f.duration ? clamp((now - f.start) / f.duration, 0, 1) : 1;
      const ease = u * u * (3 - 2 * u);
      this.controls.target.lerpVectors(f.origin, f.target, ease);
      const q = new Quaternion().setFromUnitVectors(
        f.dir.clone().normalize(),
        f.end.clone().normalize(),
      );
      this.camera.position
        .copy(f.dir)
        .applyQuaternion(new Quaternion().slerp(q, ease))
        .add(this.controls.target);
      this.camera.zoom = mix(f.oldZoom, f.mag, ease);
      this.camera.updateProjectionMatrix();
      if (u === 1) this.flight = null;
      this.dirty = true;
    }

    if (this.controls.autoRotate && !this.reducedMotion) {
      this.dirty = true;
    }

    this.controls.update(dt);
    this.camera.updateMatrixWorld();

    const glide = (val: number, to: number, lambda: number): number =>
      Math.abs(val - to) < 0.05 || this.reducedMotion
        ? to
        : mix(val, to, 1 - Math.exp(-lambda * dt));

    // Smooth mode morphing (fold & glass)
    const nextFold =
      Math.abs(this.fold - (this.store.mode === 'features' ? 1 : 0)) < 0.002 || this.reducedMotion
        ? this.store.mode === 'features'
          ? 1
          : 0
        : mix(this.fold, this.store.mode === 'features' ? 1 : 0, 1 - Math.exp(-11 * dt));
    const nextGlass =
      Math.abs(this.glass - (this.store.mode === 'conversations' ? 0 : 1)) < 0.002 || this.reducedMotion
        ? this.store.mode === 'conversations'
          ? 0
          : 1
        : mix(this.glass, this.store.mode === 'conversations' ? 0 : 1, 1 - Math.exp(-11 * dt));

    if (nextFold !== this.fold || nextGlass !== this.glass) {
      this.fold = nextFold;
      this.glass = nextGlass;
      this.dirty = true;
    }

    // Smooth dynamic elevation transitions when promoting / decaying / killing nodes
    const entities: MapEntity[] = [
      ...this.store.graph.features,
      ...this.store.graph.conversations,
    ];
    for (const ent of entities) {
      const target = this.store.getElevationOffset(ent);
      const cur = this.elevationOffsets.get(ent.id) ?? target;
      const next = glide(cur, target, 8);
      if (next !== cur) {
        this.elevationOffsets.set(ent.id, next);
        this.dirty = true;
      }
    }

    if (this.dirty || animatingFlight || (!this.reducedMotion && now - this.lastPainted > 40)) {
      this.draw(now);
      this.dirty = false;
      this.lastPainted = now;
    }

    this.rafId = requestAnimationFrame(this.frame);
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerPress = { x: e.clientX, y: e.clientY, id: e.pointerId, button: e.button };
    this.hoveredEdge = null;
    this.store.setHovered(null);
    this.dirty = true;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.buttons || this.flight || this.store.playing || e.pointerType === 'touch') return;
    const hit = this.hitTest(e.offsetX, e.offsetY);
    this.canvas.style.cursor = hit.id ? 'pointer' : 'grab';

    if (hit.edge && hit.id) {
      this.hoveredEdge = { edge: hit.edge, x: e.offsetX, y: e.offsetY };
      // Keep station hover null when specifically highlighting an edge tooltip
      this.store.setHovered(null);
      this.dirty = true;
    } else {
      if (this.hoveredEdge) {
        this.hoveredEdge = null;
        this.dirty = true;
      }
      this.store.setHovered(hit.id);
    }
  };

  private onPointerLeave = (): void => {
    this.hoveredEdge = null;
    this.store.setHovered(null);
    this.dirty = true;
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (
      this.pointerPress &&
      this.pointerPress.id === e.pointerId &&
      this.pointerPress.button === 0 &&
      Math.hypot(this.pointerPress.x - e.clientX, this.pointerPress.y - e.clientY) < 5
    ) {
      const hit = this.hitTest(e.offsetX, e.offsetY);
      if (this.previewMode) {
        if (hit.id && this.onPreviewSelect) {
          this.onPreviewSelect(hit.id);
        }
      } else if (hit.id) {
        this.store.setSelected(hit.id);
      } else if (this.store.selectedId) {
        this.store.setSelected(null);
      }
    }
    this.pointerPress = null;
  };

  private onVisibilityChange = (): void => {
    this.isPageVisible = !document.hidden;
    this.updateLoopState();
  };

  private onMotionChange = (e: MediaQueryListEvent): void => {
    this.reducedMotion = e.matches;
    if (this.previewMode) {
      this.controls.autoRotate = !this.reducedMotion;
    }
    this.dirty = true;
  };

  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.motionMedia.addEventListener('change', this.onMotionChange);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unsubscribeStore();
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.motionMedia.removeEventListener('change', this.onMotionChange);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.controls.dispose();
  }
}
