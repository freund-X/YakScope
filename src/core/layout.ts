import type {
  ConversationEntity,
  FeatureEntity,
  ProjectMindGraph,
  Vec2Tuple,
  Vec3Tuple,
} from '../types.js';

const LANDSCAPE_X_MIN = 110;
const LANDSCAPE_X_MAX = 1090;
const LANDSCAPE_Y_MIN = 96;
const LANDSCAPE_Y_MAX = 468;

const PORTRAIT_X_MIN = 135;
const PORTRAIT_X_MAX = 465;
const PORTRAIT_Y_MIN = 128;
const PORTRAIT_Y_MAX = 720;

const MIN_STATION_SEP = 84;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function hashId(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededUnit(input: string, salt = 0): number {
  return (hashId(`${input}:${salt}`) % 10000) / 10000;
}

function isValidLandscapePoint(p: Vec3Tuple | undefined): boolean {
  if (!p || p.length !== 3) return false;
  return (
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    Number.isFinite(p[2]) &&
    p[0] >= 30 &&
    p[0] <= 1170 &&
    p[1] >= 30 &&
    p[1] <= 530 &&
    p[2] >= -40 &&
    p[2] <= 200
  );
}

function isValidPortraitPoint(p: Vec3Tuple | undefined): boolean {
  if (!p || p.length !== 3) return false;
  return (
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    Number.isFinite(p[2]) &&
    p[0] >= 40 &&
    p[0] <= 560 &&
    p[1] >= 40 &&
    p[1] <= 820
  );
}

function elevationForEntity(
  role: string,
  status: string,
  promotedDay?: number,
): number {
  if (status === 'killed') return 30;
  if (status === 'dormant') return 52;
  if (promotedDay !== undefined) return 118;
  if (role === 'pillar' || status === 'shipped') return 102;
  if (role === 'spike') return 56;
  if (role === 'decision') return 88;
  if (role === 'bugfix') return 68;
  return 76;
}

function featureCentroidDay(
  f: FeatureEntity,
  members: ConversationEntity[],
): number {
  if (members.length === 0) return Number.MAX_SAFE_INTEGER;
  const minDay = Math.min(...members.map((m) => m.createdDay));
  return minDay + (f.role === 'pillar' ? -0.25 : 0);
}

function gridCoords(
  count: number,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  cols: number,
): Array<[number, number]> {
  if (count <= 0) return [];
  if (count === 1) return [[(xMin + xMax) / 2, (yMin + yMax) / 2]];

  const actualCols = Math.min(cols, count);
  const rows = Math.ceil(count / actualCols);
  const xSpan = xMax - xMin;
  const ySpan = yMax - yMin;

  const points: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / actualCols);
    const col = i % actualCols;
    const itemsInRow =
      row === rows - 1 ? count - row * actualCols : actualCols;

    const tx = itemsInRow === 1 ? 0.5 : col / (itemsInRow - 1);
    const ty = rows === 1 ? 0.5 : row / (rows - 1);

    // Slight stagger on alternating rows for architectural isometric balance
    const stagger =
      rows > 1 && itemsInRow > 1 && row % 2 === 1 ? Math.min(28, xSpan * 0.04) : 0;

    points.push([
      clamp(xMin + tx * xSpan + stagger, xMin, xMax),
      clamp(yMin + ty * ySpan, yMin, yMax),
    ]);
  }
  return points;
}

function relaxPoints(
  items: Array<{ id: string; x: number; y: number; fixed: boolean }>,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  minSep: number,
): void {
  for (let iter = 0; iter < 18; iter++) {
    let moved = false;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist >= minSep) continue;

        if (dist < 0.01) {
          const angle = seededUnit(`${a.id}-${b.id}`, iter) * Math.PI * 2;
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          dist = 1;
        }
        const push = (minSep - dist) * 0.55;
        const ux = dx / dist;
        const uy = dy / dist;

        if (!a.fixed && !b.fixed) {
          a.x = clamp(a.x - ux * push, xMin, xMax);
          a.y = clamp(a.y - uy * push, yMin, yMax);
          b.x = clamp(b.x + ux * push, xMin, xMax);
          b.y = clamp(b.y + uy * push, yMin, yMax);
        } else if (!a.fixed) {
          a.x = clamp(a.x - ux * push * 1.9, xMin, xMax);
          a.y = clamp(a.y - uy * push * 1.9, yMin, yMax);
        } else if (!b.fixed) {
          b.x = clamp(b.x + ux * push * 1.9, xMin, xMax);
          b.y = clamp(b.y + uy * push * 1.9, yMin, yMax);
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/**
 * Computes deterministic, non-overlapping isometric coordinates (landscape & portrait)
 * while preserving manually positioned nodes and existing valid sample coordinates.
 */
export function computeAutoLayout(graph: ProjectMindGraph): ProjectMindGraph {
  const out: ProjectMindGraph = structuredClone(graph);
  const membersByFeature = new Map<string, ConversationEntity[]>();

  for (const f of out.features) {
    membersByFeature.set(f.id, []);
  }
  for (const c of out.conversations) {
    if (c.featureId && membersByFeature.has(c.featureId)) {
      membersByFeature.get(c.featureId)!.push(c);
    }
  }

  // Sort features chronologically (stable tiebreak by id)
  const orderedFeatures = [...out.features].sort((a, b) => {
    const da = featureCentroidDay(a, membersByFeature.get(a.id) ?? []);
    const db = featureCentroidDay(b, membersByFeature.get(b.id) ?? []);
    if (da !== db) return da - db;
    return a.id.localeCompare(b.id);
  });

  const landCols =
    orderedFeatures.length <= 3 ? orderedFeatures.length : orderedFeatures.length <= 6 ? 3 : 4;
  const portCols = orderedFeatures.length <= 1 ? 1 : 2;

  const landXMin =
    orderedFeatures.length === 1
      ? 600
      : orderedFeatures.length === 2
        ? 360
        : orderedFeatures.length === 3
          ? 240
          : LANDSCAPE_X_MIN + 70;
  const landXMax =
    orderedFeatures.length === 1
      ? 600
      : orderedFeatures.length === 2
        ? 840
        : orderedFeatures.length === 3
          ? 960
          : LANDSCAPE_X_MAX - 70;

  const landSlots = gridCoords(
    orderedFeatures.length,
    landXMin,
    landXMax,
    LANDSCAPE_Y_MIN + 46,
    LANDSCAPE_Y_MAX - 46,
    Math.max(1, landCols),
  );
  const portSlots = gridCoords(
    orderedFeatures.length,
    PORTRAIT_X_MIN + 15,
    PORTRAIT_X_MAX - 15,
    PORTRAIT_Y_MIN + 20,
    PORTRAIT_Y_MAX - 30,
    portCols,
  );

  // Track whether each feature needed fresh placement
  const featurePlaced = new Map<string, boolean>();
  const featureAnchors = new Map<string, { x: number; y: number; h: number }>();

  for (let i = 0; i < orderedFeatures.length; i++) {
    const f = orderedFeatures[i];
    const hasManual = f.manualAnchor === true && isValidLandscapePoint(f.anchor);
    const hasExisting =
      !f.autoGenerated && isValidLandscapePoint(f.anchor) && !(f.anchor[0] === 0 && f.anchor[1] === 0);
    const h = hasManual
      ? f.anchor[2]
      : elevationForEntity(f.role, f.status, f.promotedDay);

    if (hasManual || hasExisting) {
      featurePlaced.set(f.id, false);
      featureAnchors.set(f.id, { x: f.anchor[0], y: f.anchor[1], h: f.anchor[2] });
    } else {
      const [sx, sy] = landSlots[i];
      const jx = orderedFeatures.length <= 2 ? 0 : (seededUnit(f.id, 1) - 0.5) * 24;
      const jy = orderedFeatures.length <= 2 ? 0 : (seededUnit(f.id, 2) - 0.5) * 20;
      const ax = Math.round(clamp(sx + jx, LANDSCAPE_X_MIN, LANDSCAPE_X_MAX));
      const ay = Math.round(clamp(sy + jy, LANDSCAPE_Y_MIN, LANDSCAPE_Y_MAX));
      f.anchor = [ax, ay, h];
      featurePlaced.set(f.id, true);
      featureAnchors.set(f.id, { x: ax, y: ay, h });
    }

    if (
      f.autoGenerated && !hasManual ||
      !isValidPortraitPoint(f.portraitAnchor) ||
      (f.portraitAnchor?.[0] === 0 && f.portraitAnchor?.[1] === 0)
    ) {
      const [px, py] = portSlots[i];
      f.portraitAnchor = [Math.round(px), Math.round(py), f.anchor[2]];
    }

    const needLandOffset =
      !f.labelOffset || (f.labelOffset[0] === 0 && f.labelOffset[1] === 0);
    if (needLandOffset) {
      const ySign = f.anchor[1] > 300 ? 1 : -1;
      const off: Vec2Tuple = [
        Math.round((seededUnit(f.id, 3) - 0.5) * 26),
        ySign * 68,
      ];
      f.labelOffset = off;
    }

    const needPortOffset =
      !f.portraitLabelOffset ||
      (f.portraitLabelOffset[0] === 0 && f.portraitLabelOffset[1] === 0);
    if (needPortOffset) {
      const ySign = (f.portraitAnchor?.[1] ?? 400) > 450 ? 1 : -1;
      f.portraitLabelOffset = [0, ySign * 62];
    }
  }

  // Place conversations inside each feature platform
  const landRelax: Array<{ id: string; x: number; y: number; fixed: boolean; ref: ConversationEntity }> = [];
  const portRelax: Array<{ id: string; x: number; y: number; fixed: boolean; ref: ConversationEntity }> = [];

  for (const f of orderedFeatures) {
    const members = (membersByFeature.get(f.id) ?? []).sort((a, b) => {
      if (a.createdDay !== b.createdDay) return a.createdDay - b.createdDay;
      return a.id.localeCompare(b.id);
    });
    const anchor = featureAnchors.get(f.id)!;
    const pAnchor = f.portraitAnchor ?? [300, 420, anchor.h];

    for (let i = 0; i < members.length; i++) {
      const c = members[i];
      const keep =
        c.manualPosition === true ||
        (!featurePlaced.get(f.id) &&
          isValidLandscapePoint(c.position) &&
          !(c.position[0] === 0 && c.position[1] === 0));

      const ch = keep
        ? c.position[2]
        : elevationForEntity(c.role, c.status, c.promotedDay);

      if (keep) {
        landRelax.push({ id: c.id, x: c.position[0], y: c.position[1], fixed: true, ref: c });
      } else {
        const count = members.length;
        const radius = count <= 1 ? 0 : count <= 3 ? 68 : count <= 6 ? 98 : 126;
        let ringRadius = radius;
        let angle = 0;
        if (count >= 7) {
          const innerCount = Math.floor(count / 3);
          const outerCount = count - innerCount;
          if (i < innerCount) {
            ringRadius = radius * 0.56;
            angle =
              (i / innerCount) * Math.PI * 2 +
              (seededUnit(c.id, 4) - 0.5) * 0.2 -
              Math.PI * 0.5;
          } else {
            const outerIdx = i - innerCount;
            ringRadius = radius;
            angle =
              (outerIdx / outerCount) * Math.PI * 2 +
              (seededUnit(c.id, 4) - 0.5) * 0.2 -
              Math.PI * 0.75;
          }
        } else if (count > 1) {
          angle =
            (i / count) * Math.PI * 2 +
            (seededUnit(c.id, 4) - 0.5) * 0.25 -
            Math.PI * 0.75;
        }
        const x = clamp(anchor.x + Math.cos(angle) * ringRadius, 70, 1130);
        const y = clamp(anchor.y + Math.sin(angle) * ringRadius * 0.66, 70, 495);
        c.position = [Math.round(x), Math.round(y), ch];
        landRelax.push({ id: c.id, x: c.position[0], y: c.position[1], fixed: false, ref: c });
      }

      const keepPortrait =
        isValidPortraitPoint(c.portraitPosition) &&
        !(c.portraitPosition?.[0] === 0 && c.portraitPosition?.[1] === 0);
      if (keepPortrait && c.portraitPosition) {
        portRelax.push({ id: c.id, x: c.portraitPosition[0], y: c.portraitPosition[1], fixed: true, ref: c });
      } else {
        const dx = (c.position[0] - anchor.x) * 0.78;
        const dy = (c.position[1] - anchor.y) * 0.92;
        const px = clamp(pAnchor[0] + dx, 68, 530);
        const py = clamp(pAnchor[1] + dy, 75, 785);
        c.portraitPosition = [Math.round(px), Math.round(py), c.position[2]];
        portRelax.push({ id: c.id, x: c.portraitPosition[0], y: c.portraitPosition[1], fixed: false, ref: c });
      }
    }
  }

  // Place standalone conversations (featureId === null)
  const standalones = out.conversations
    .filter((c) => !c.featureId || !membersByFeature.has(c.featureId))
    .sort((a, b) => {
      if (a.createdDay !== b.createdDay) return a.createdDay - b.createdDay;
      return a.id.localeCompare(b.id);
    });

  const convById = new Map(out.conversations.map((c) => [c.id, c]));
  const standaloneSlots = gridCoords(
    standalones.length,
    120,
    1080,
    430,
    485,
    Math.max(1, Math.min(standalones.length, 6)),
  );

  for (let i = 0; i < standalones.length; i++) {
    const c = standalones[i];
    const keep =
      c.manualPosition === true ||
      (isValidLandscapePoint(c.position) && !(c.position[0] === 0 && c.position[1] === 0));

    if (!keep) {
      const parentEdge = out.edges.find((e) => e.to === c.id && e.type === 'lineage');
      const parent = parentEdge ? convById.get(parentEdge.from) : undefined;
      const ch = elevationForEntity(c.role, c.status, c.promotedDay);
      if (parent && isValidLandscapePoint(parent.position)) {
        const angle = seededUnit(c.id, 7) * Math.PI * 2;
        c.position = [
          Math.round(clamp(parent.position[0] + Math.cos(angle) * 92, 70, 1130)),
          Math.round(clamp(parent.position[1] + Math.sin(angle) * 62, 70, 495)),
          ch,
        ];
      } else {
        const [sx, sy] = standaloneSlots[i] ?? [600, 460];
        c.position = [Math.round(sx), Math.round(sy), ch];
      }
    }
    landRelax.push({ id: c.id, x: c.position[0], y: c.position[1], fixed: keep, ref: c });

    if (!isValidPortraitPoint(c.portraitPosition)) {
      const px = clamp(120 + ((c.position[0] - 70) / 1060) * 360, 72, 528);
      const py = clamp(120 + ((c.position[1] - 70) / 425) * 640, 82, 775);
      c.portraitPosition = [Math.round(px), Math.round(py), c.position[2]];
    }
    portRelax.push({
      id: c.id,
      x: c.portraitPosition![0],
      y: c.portraitPosition![1],
      fixed: false,
      ref: c,
    });
  }

  relaxPoints(landRelax, 65, 1135, 65, 500, MIN_STATION_SEP);
  for (const item of landRelax) {
    if (!item.fixed) {
      item.ref.position = [Math.round(item.x), Math.round(item.y), item.ref.position[2]];
    }
  }

  relaxPoints(portRelax, 62, 535, 72, 785, 58);
  for (const item of portRelax) {
    if (!item.fixed) {
      item.ref.portraitPosition = [Math.round(item.x), Math.round(item.y), item.ref.position[2]];
    }
  }

  return out;
}
