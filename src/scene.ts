import {
  CatmullRomCurve3,
  CubicBezierCurve3,
  OrthographicCamera,
  QuadraticBezierCurve3,
  Quaternion,
  Vector3,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { type ChangeReason, type ProjectMindStore } from './state';
import {
  EDGE_LABELS,
  ROLE_COLORS,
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
    this.camera.position.copy(this.homeDir);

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
    this.draw(performance.now());
    this.updateLoopState();
  }

  private onStoreChange(reason: ChangeReason): void {
    this.dirty = true;
    if (reason === 'selection' || reason === 'mode') {
      if (this.store.selectedId) {
        this.flyTo(this.store.selectedId);
      } else if (reason === 'selection') {
        this.flyTo(null);
      }
    }
    if (reason === 'timeline' || reason === 'decay' || reason === 'data') {
      // Ensure any newly branched conversation gets an initial elevation
      for (const c of this.store.graph.conversations) {
        if (!this.elevationOffsets.has(c.id)) {
          this.elevationOffsets.set(c.id, this.store.getElevationOffset(c));
        }
      }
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

    const bottomSafe = this.previewMode
      ? this.width < 700
        ? 98
        : 58
      : this.getBottomSafeInset() + (this.narrow ? 40 : 0);
    const topSafe = this.previewMode
      ? this.width < 700
        ? 255
        : 158
      : this.narrow
        ? 60
        : this.height < 520
          ? 36
          : 56;
    const usable = Math.max(100, this.height - bottomSafe - topSafe);

    this.baseScale = this.previewMode
      ? Math.min((this.width - (this.narrow ? 48 : 160)) / 1260, usable / 635)
      : this.narrow
        ? Math.min((this.width - 14) / 616, usable / 868)
        : Math.min((this.width - 52) / 1170, usable / 565);

    this.originX = this.previewMode && !this.narrow ? this.width * 0.57 : this.width / 2;
    this.originY = this.previewMode && !this.narrow ? topSafe + usable * 0.53 : topSafe + usable / 2;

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

  public flyTo(id: string | null, instant = false, zoomFactor?: number): void {
    const obj = this.store.getEntity(id);
    const target = obj ? this.worldPos(obj) : new Vector3();
    const mag = zoomFactor ?? (!obj ? 1 : this.narrow ? 1.24 : 1.32);
    const endDir =
      obj || zoomFactor
        ? this.camera.position.clone().sub(this.controls.target)
        : this.homeDir.clone();

    if (zoomFactor) {
      target.copy(this.controls.target);
    }

    if (obj) {
      const dx = this.narrow ? 0 : -Math.min(194, this.width * 0.23);
      const dy = this.narrow
        ? this.height * 0.197 - this.originY
        : (this.height - 80) / 2 - this.originY;
      target.add(
        new Vector3(
          -dx / (mag * this.baseScale),
          dy / (mag * this.baseScale),
          0,
        ).applyQuaternion(this.camera.quaternion),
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
      duration: instant || this.reducedMotion ? 0 : zoomFactor ? 210 : 540,
    };
    this.dirty = true;
    this.ensureLoopAwake();
  }

  public zoomBy(multiplier: number): void {
    this.flyTo(null, false, clamp(this.camera.zoom * multiplier, 0.42, 3.6));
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

  private drawUnderlay(): void {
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

    if (weak) {
      const lift = clamp(len * 0.29, 34, 168);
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

  private drawRail(
    e: TransitEdge,
    A: StationPoint,
    B: StationPoint,
    alpha: number,
    hot: boolean,
    time: number,
  ): void {
    const ctx = this.ctx;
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

    let ca = gone ? ROLE_COLORS.ghost : this.store.getColor(featA ?? A.n);
    let cb = gone ? ROLE_COLORS.ghost : this.store.getColor(featB ?? B.n);
    if (e.type === 'shared-code') {
      ca = '#99cbdc';
      cb = '#99cbdc';
    }

    const fileMatch =
      this.store.highlightedFile !== null &&
      e.files?.includes(this.store.highlightedFile);
    if (fileMatch) {
      ca = '#55dfb4';
      cb = '#55dfb4';
    }

    const strongShared = e.type === 'shared-code' && e.weight > 0.8 && !gone;
    const g = this.linGrad(A, B, ca, cb);
    const w =
      Math.max(0.85, (strongShared ? 2.5 : weak ? 1.25 : 3.2) * e.weight * this.scale) *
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
      if (strongShared || fileMatch) {
        ctx.globalAlpha = alpha * 0.14;
        this.stroke(p, g, w + 7);
        ctx.globalAlpha = fileMatch ? 0.95 : alpha * 0.68;
        dash = [7, 4];
      } else {
        ctx.globalAlpha *= hot ? 0.95 : gone ? 0.68 : 0.54;
      }
      this.stroke(p, g, Math.max(1, w), dash);

      if (!gone && e.type === 'shared-code') {
        const q = pts[Math.floor(pts.length / 2)];
        this.ellipse(
          q.x,
          q.y,
          strongShared || fileMatch ? 4.2 : 2.8,
          strongShared || fileMatch ? 4.2 : 2.8,
          '#182431',
          ca,
          1.15,
        );
        if (strongShared || fileMatch) {
          this.ellipse(q.x, q.y, 1.7, 1.7, ca);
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

  private drawStation(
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

  private overlaps(r: LabelBox): boolean {
    return this.boxes.some(
      (b) =>
        r.x < b.x + b.w + 4 &&
        r.x + r.w > b.x - 4 &&
        r.y < b.y + b.h + 4 &&
        r.y + r.h > b.y - 4,
    );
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

    const ctx = this.ctx;
    ctx.save();
    ctx.font = uiFont(size, major || beacon ? 650 : 550);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const w = ctx.measureText(text).width + (beacon ? 33 : major ? 26 : 20);
    const h = beacon ? 23 : major ? 27 : 25;
    let x = clamp(cx - w / 2, 5, this.width - w - 5);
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
    const maxY = this.store.selectedId && this.narrow ? this.height * 0.4 : this.height;
    const fits = () => !this.overlaps(r) && !obstructed() && r.y > 4 && r.y + h < maxY - 4;

    if (!beacon) {
      const pt = this.points.get(id);
      if (pt) {
        const jump = Math.max(30, this.scale * 34);
        const candidates: [number, number][] = major
          ? [
              [x, y],
              [x, y - 26],
              [x, y + 27],
              [x, y - 54],
              [x, y + 56],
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
          r.x = clamp(left, 4, this.width - w - 4);
          r.y = top;
          if (fits()) {
            placed = true;
            break;
          }
        }
        const focusId = this.store.hoveredId ?? this.store.selectedId;
        if (!placed && id !== focusId && !(major && !hasFocus && !(this.previewMode && this.narrow))) {
          ctx.restore();
          return;
        }
        if (!placed) {
          r.x = x;
          r.y = y;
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
        const base = y + h;
        const bot = pt.y;
        const beam = this.linGrad(
          { x: cx, y: base },
          { x: cx, y: bot },
          '#66e8ff08',
          '#66e8ff5c',
        );
        this.fill(
          this.path(
            [
              { x: cx - 3.5, y: base },
              { x: cx + 3.5, y: base },
              { x: pt.x + 8, y: bot },
              { x: pt.x - 8, y: bot },
            ],
            true,
          ),
          beam,
        );
        this.stroke(
          this.path([
            { x: cx, y: base },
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
              { x: cx - 5, y: base - 1 },
              { x: cx + 5, y: base - 1 },
              { x: cx, y: base + 5 },
            ],
            true,
          ),
          '#7beaff',
        );
        this.ellipse(x + 15, y + h / 2, 4.4, 4.4, null, '#0a3847', 1.3);
        this.ellipse(x + 15, y + h / 2, 1.8, 1.8, '#0a3847');
        ctx.fillStyle = '#092430';
        ctx.fillText(text, x + w / 2 + 7, y + h / 2 + 0.5);
      }
    } else if (major) {
      const dead = this.store.isDead(n);
      const st = this.store.getEffectiveStatus(n);
      const promoted =
        isFeatureEntity(n) &&
        n.promotedDay !== undefined &&
        n.promotedDay <= this.store.day;
      ctx.shadowBlur = 7;
      ctx.shadowColor = '#000000';
      ctx.fillStyle = dead ? '#aab4c6' : '#f1f5fb';
      ctx.fillText(text, x + w / 2 + 10, y + h / 2);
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
    } else {
      this.roundRect(x, y, w, h, 6, '#101620f5', ink(col, 0.62));
      ctx.fillStyle = '#f0f4fa';
      ctx.fillText(text, x + w / 2, y + h / 2);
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
    this.roundRect(tx, ty, w, h, 7, '#0f141ff2', '#ffffff2e', 1);
    ctx.fillStyle = '#e6ecf6';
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

    this.drawUnderlay();

    const fs = this.store.graph.features.filter((f) => this.store.isVisible(f));
    const ns = this.store.graph.conversations.filter((c) => this.store.isVisible(c));
    const focus = this.store.hoveredId ?? this.store.selectedId;
    const hasFocus = focus !== null;
    const near = focus ? this.store.getRelated(focus) : new Map<string, TransitEdge>();
    const lit = new Set<string>(focus ? [focus, ...near.keys()] : []);
    if (focus && this.store.getFeature(focus)) {
      this.store.getMembers(focus).forEach((m) => lit.add(m.id));
    }

    const isLit = (n: MapEntity): boolean => {
      if (!focus) return true;
      if (lit.has(n.id)) return true;
      if (isFeatureEntity(n)) {
        return this.store.getMembers(n.id).some((m) => lit.has(m.id));
      }
      return this.store.mode === 'features' && n.featureId !== null && lit.has(n.featureId);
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
      this.drawRail(e, A, B, edgeWeight * (!hasFocus || hot ? 1 : 0.13), hot, time);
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

    // 5. Focused conversation labels (1-hop anti-clutter)
    if (focus) {
      for (const id of [focus, ...near.keys()]) {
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
    }

    // 6. Feature region labels
    const selConv = this.store.selectedId ? this.store.getConversation(this.store.selectedId) : undefined;
    if (this.store.mode !== 'conversations' && !(this.narrow && selConv)) {
      for (const f of fs) {
        const pt = this.points.get(f.id);
        if (!pt) continue;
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
