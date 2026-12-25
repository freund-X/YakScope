export type NodeRole = 'pillar' | 'feature' | 'spike' | 'decision' | 'bugfix';
export type LegendRole = NodeRole | 'ghost';

export type StoredStatus = 'shipped' | 'active' | 'dormant' | 'killed';
export type EffectiveStatus =
  | 'hidden'
  | 'shipped'
  | 'active'
  | 'dormant'
  | 'ghost'
  | 'killed';

export type SourceTool = 'antigravity' | 'claude-code' | 'codex';
export type ViewGranularity = 'hybrid' | 'conversations' | 'features';

export type EdgeKind =
  | 'lineage'
  | 'shared-code'
  | 'depends-on'
  | 'tangent'
  | 'pruned-tether';

export type Vec3Tuple = [number, number, number];
export type Vec2Tuple = [number, number];

export interface DecayConfig {
  dormantAfterDays: number;
  ghostAfterDays: number;
  requireUnmergedBranch: boolean;
}

export interface ProjectMindConfig {
  version: string;
  projectName: string;
  projectTagline: string;
  storageMode: 'repo' | 'local';
  defaultViewMode: ViewGranularity;
  decay: DecayConfig;
}

export interface FeatureEntity {
  id: string;
  title: string;
  role: NodeRole;
  status: StoredStatus;
  summary: string;
  earlySummary?: string;
  promotedDay?: number;
  killedDay?: number;
  tombstone: string | null;
  anchor: Vec3Tuple;
  portraitAnchor?: Vec3Tuple;
  labelOffset: Vec2Tuple;
  portraitLabelOffset?: Vec2Tuple;
}

export interface ConversationEntity {
  id: string;
  title: string;
  featureId: string | null;
  role: NodeRole;
  status: StoredStatus;
  sourceTool: SourceTool;
  createdDay: number;
  lastTouchedDay: number;
  promotedDay?: number;
  killedDay?: number;
  revivedDay?: number;
  gitBranch: string;
  merged: boolean;
  wasMerged?: boolean;
  commitsCount: number;
  filesTouched: string[];
  summary: string;
  earlySummary?: string;
  keyDecisions: string[];
  tombstone: string | null;
  isCurrent: boolean;
  position: Vec3Tuple;
  portraitPosition?: Vec3Tuple;
}

export interface TransitEdge {
  from: string;
  to: string;
  type: EdgeKind;
  weight: number;
  bend?: number;
  files?: string[];
}

export interface ProjectMindGraph {
  schemaVersion: string;
  projectName: string;
  maxDay: number;
  features: FeatureEntity[];
  conversations: ConversationEntity[];
  edges: TransitEdge[];
}

export type MapEntity = FeatureEntity | ConversationEntity;

export function isFeatureEntity(entity: MapEntity): entity is FeatureEntity {
  return !('featureId' in entity);
}

export function isConversationEntity(
  entity: MapEntity,
): entity is ConversationEntity {
  return 'featureId' in entity;
}

export const ROLE_COLORS: Record<LegendRole, string> = {
  pillar: '#f6c56e',
  feature: '#63dff5',
  spike: '#b295ff',
  decision: '#55dfb4',
  bugfix: '#ff847b',
  ghost: '#8895ad',
};

export const ROLE_LABELS: Record<LegendRole, string> = {
  pillar: 'Roadmap pillar',
  feature: 'Feature',
  spike: 'Experiment',
  decision: 'Architecture',
  bugfix: 'Bugfix',
  ghost: 'Killed / ghosted',
};

export const LEGEND_SHORT_LABELS: Record<LegendRole, string> = {
  pillar: 'Roadmap',
  feature: 'Feature',
  spike: 'Experiment',
  decision: 'Decision',
  bugfix: 'Bugfix',
  ghost: 'Killed / ghosted',
};

export const ALL_LEGEND_ROLES: LegendRole[] = [
  'pillar',
  'feature',
  'spike',
  'decision',
  'bugfix',
  'ghost',
];

export const TOOL_LABELS: Record<SourceTool, string> = {
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

export const EDGE_LABELS: Record<EdgeKind, string> = {
  lineage: 'Lineage',
  'shared-code': 'Shared code',
  'depends-on': 'Dependency',
  tangent: 'Tangent',
  'pruned-tether': 'Pruned tether',
};

export const STATUS_LABELS: Record<Exclude<EffectiveStatus, 'hidden'>, string> = {
  ghost: 'Auto-ghosted',
  active: 'Active',
  killed: 'Killed',
  dormant: 'Dormant',
  shipped: 'Shipped',
};
