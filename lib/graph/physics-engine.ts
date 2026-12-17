/**
 * Real-Time Continuous Multi-Force Physics Engine, Critically Damped Camera Controller,
 * Trimmed Quadratic Bezier Filament Geometry, and Screen-Space AABB Label Collision Solver.
 *
 * Pure TypeScript (zero DOM dependency) so it runs identically in browser rAF loops
 * and Node.js unit tests / scale benchmarks without mutating CanonicalCorpusModel.
 */

import * as d3 from 'd3';
import {
  CANONICAL_LAYOUT_SEED,
  resolveNodeVisualSpec,
  type CanonicalCorpusModel,
  type CanonicalEdge,
  type CanonicalNode,
  type DeterministicLayoutState,
  type LayoutNodePosition,
} from './model';
import { sanitizeMetric } from './sanitize';
import {
  extractNodeYear,
  getDialecticalTierIndex,
  getRadialShellIndex,
  type GraphLayoutPreset,
} from './analytics-workbench';

export type LabelDisplayMode = 'auto' | 'all' | 'minimal';
export type PhysicsStatus = 'SIMULATING' | 'EQUILIBRIUM' | 'PAUSED';

export interface PhysicsNodeState extends d3.SimulationNodeDatum {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx: number | null;
  fy: number | null;
  radius: number;
  isHub: boolean;
  isOrphan: boolean;
  degree: number;
  betweenness: number;
  communityId: number;
  depth: number;
  pinned: boolean;
  nodeType: string;
  radialShell: 0 | 1 | 2 | 3;
  dialecticalTier: 0 | 1 | 2 | 3 | 4;
  eraYear: number | null;
  temporalX: number;
  bandOffset: number;
}

export interface PhysicsLinkState extends d3.SimulationLinkDatum<PhysicsNodeState> {
  id: string;
  source: string | PhysicsNodeState;
  target: string | PhysicsNodeState;
  sourceId: string;
  targetId: string;
  kind: string;
  origin: 'explicit' | 'inferred';
  confidence: number;
  parallelIndex: number;
  parallelCount: number;
  parallelOffset: number;
  phaseOffset: number;
}

export interface PhysicsTelemetry {
  status: PhysicsStatus;
  alpha: number;
  fps: number;
  nodeCount: number;
  edgeCount: number;
  tickCount: number;
  pinnedCount: number;
}

export interface PhysicsEngineOptions {
  seed?: number;
  resolution?: number;
  reducedMotion?: boolean;
  layoutPreset?: GraphLayoutPreset;
  initialHints?: Record<string, { x: number; y: number }>;
}

export interface TrimmedBezierGeometry {
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  startAngle: number;
  endAngle: number;
  midX: number;
  midY: number;
  dist: number;
}

export interface ParallelEdgeMeta {
  parallelIndex: number;
  parallelCount: number;
  parallelOffset: number;
  phaseOffset: number;
}

export interface LabelCandidateInput {
  id: string;
  text: string;
  sx: number;
  sy: number;
  width: number;
  height: number;
  priority: number;
  isActive: boolean;
  isCollapsedPill: boolean;
  isHub: boolean;
  forceShow: boolean;
}

export interface PlacedLabelBox {
  id: string;
  text: string;
  sx: number;
  sy: number;
  box: { x0: number; y0: number; x1: number; y1: number };
  priority: number;
  isActive: boolean;
  isCollapsedPill: boolean;
}

export interface CameraTransformState {
  x: number;
  y: number;
  k: number;
}

/**
 * Deterministic hash in [0, 1) for stable particle phase offsets per edge ID.
 */
function deterministicPhase(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

/**
 * Computes symmetric perpendicular curvature offsets (±18px to ±42px) for parallel
 * or bidirectional edges sharing the same unordered endpoint pair so filaments never collide.
 */
export function computeParallelEdgeOffsets(
  edges: readonly CanonicalEdge[],
): Map<string, ParallelEdgeMeta> {
  const groups = new Map<string, CanonicalEdge[]>();
  for (const e of edges) {
    const lo = e.source < e.target ? e.source : e.target;
    const hi = e.source < e.target ? e.target : e.source;
    const pairKey = `${lo}||${hi}`;
    const bucket = groups.get(pairKey) ?? [];
    bucket.push(e);
    groups.set(pairKey, bucket);
  }

  const out = new Map<string, ParallelEdgeMeta>();
  for (const bucket of groups.values()) {
    const count = bucket.length;
    bucket.forEach((edge, idx) => {
      let parallelOffset = 0;
      if (count > 1) {
        const centered = idx - (count - 1) / 2;
        const magnitude = Math.min(42, 22 + Math.abs(centered) * 14);
        const sign = centered >= 0 ? 1 : -1;
        // Flip normal sign when edge runs in reverse lexical direction so A->B and B->A separate oppositely
        const dirSign = edge.source < edge.target ? 1 : -1;
        parallelOffset = Number((sign * dirSign * magnitude).toFixed(2));
      } else {
        // Gentle organic arc for single edges: explicit arches slightly one way, latent slightly opposite
        parallelOffset = edge.origin === 'inferred' ? -20 : 18;
      }

      out.set(edge.id, {
        parallelIndex: idx,
        parallelCount: count,
        parallelOffset,
        phaseOffset: deterministicPhase(edge.id),
      });
    });
  }

  return out;
}

/**
 * Computes quadratic Bezier filament geometry trimmed cleanly outside source and target orb cores.
 */
export function computeTrimmedBezierGeometry(
  sx: number,
  sy: number,
  sourceRadius: number,
  tx: number,
  ty: number,
  targetRadius: number,
  parallelOffset = 18,
  startMargin = 4,
  endMargin = 6,
): TrimmedBezierGeometry {
  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;

  // Clamp arc curvature proportionally for very short edges so loops never invert
  const maxSafeArc = Math.max(12, Math.min(44, dist * 0.24));
  const clampedOffset = Math.max(-maxSafeArc, Math.min(maxSafeArc, parallelOffset));
  const cx = (sx + tx) * 0.5 + nx * clampedOffset;
  const cy = (sy + ty) * 0.5 + ny * clampedOffset;

  const startAngle = Math.atan2(cy - sy, cx - sx);
  const endAngle = Math.atan2(ty - cy, tx - cx);

  const trimStart = Math.min(dist * 0.32, sourceRadius + startMargin);
  const trimEnd = Math.min(dist * 0.34, targetRadius + endMargin);

  const x0 = sx + Math.cos(startAngle) * trimStart;
  const y0 = sy + Math.sin(startAngle) * trimStart;
  const x1 = tx - Math.cos(endAngle) * trimEnd;
  const y1 = ty - Math.sin(endAngle) * trimEnd;

  const midX = 0.25 * x0 + 0.5 * cx + 0.25 * x1;
  const midY = 0.25 * y0 + 0.5 * cy + 0.25 * y1;

  return {
    x0,
    y0,
    cx,
    cy,
    x1,
    y1,
    startAngle,
    endAngle,
    midX,
    midY,
    dist,
  };
}

/**
 * Evaluates a point on quadratic Bezier curve B(t) = (1-t)^2 P0 + 2(1-t)t C + t^2 P1.
 */
export function evaluateQuadraticBezier(
  geom: Pick<TrimmedBezierGeometry, 'x0' | 'y0' | 'cx' | 'cy' | 'x1' | 'y1'>,
  t: number,
): { x: number; y: number } {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  const inv = 1 - clamped;
  return {
    x: inv * inv * geom.x0 + 2 * inv * clamped * geom.cx + clamped * clamped * geom.x1,
    y: inv * inv * geom.y0 + 2 * inv * clamped * geom.cy + clamped * clamped * geom.y1,
  };
}

/**
 * Fast screen-space AABB collision solver sorted by strict visual priority.
 * Supports all 3 HD label modes: 'auto', 'all', 'minimal'.
 */
export function solveScreenSpaceLabels(
  candidates: readonly LabelCandidateInput[],
  options: {
    mode: LabelDisplayMode;
    zoom: number;
    maxLabels?: number;
    padX?: number;
    padY?: number;
  },
): PlacedLabelBox[] {
  const { mode, zoom } = options;
  const padX = options.padX ?? 4;
  const padY = options.padY ?? 3;
  const maxLabels =
    options.maxLabels ?? (mode === 'all' ? 320 : mode === 'minimal' ? 40 : 140);

  const sorted = [...candidates].sort(
    (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
  );

  const placed: PlacedLabelBox[] = [];

  for (const item of sorted) {
    if (mode === 'minimal' && !item.forceShow && !item.isActive && !item.isCollapsedPill && !item.isHub) {
      continue;
    }
    if (mode === 'auto' && zoom < 0.44 && !item.forceShow && !item.isActive && !item.isCollapsedPill && !item.isHub) {
      continue;
    }
    if (placed.length >= maxLabels && !item.forceShow && !item.isActive) {
      continue;
    }

    const halfW = item.width * 0.5;
    const halfH = item.height * 0.5;

    // Allow subtle vertical micro-nudge for priority labels (or in 'all' mode) to avoid overlap
    const nudges = item.forceShow || item.isActive || mode === 'all' ? [0, -18, 18, -32, 32] : [0];
    let chosen: PlacedLabelBox | null = null;

    for (const dy of nudges) {
      const cy = item.sy + dy;
      const box = {
        x0: item.sx - halfW,
        y0: cy - halfH,
        x1: item.sx + halfW,
        y1: cy + halfH,
      };
      const overlaps = placed.some(
        (p) =>
          !(
            box.x1 < p.box.x0 - padX ||
            box.x0 > p.box.x1 + padX ||
            box.y1 < p.box.y0 - padY ||
            box.y0 > p.box.y1 + padY
          ),
      );
      if (!overlaps) {
        chosen = {
          id: item.id,
          text: item.text,
          sx: item.sx,
          sy: cy,
          box,
          priority: item.priority,
          isActive: item.isActive,
          isCollapsedPill: item.isCollapsedPill,
        };
        break;
      }
    }

    // Never drop the actively selected/hovered/search-active label even in extreme density
    if (!chosen && item.forceShow) {
      chosen = {
        id: item.id,
        text: item.text,
        sx: item.sx,
        sy: item.sy,
        box: {
          x0: item.sx - halfW,
          y0: item.sy - halfH,
          x1: item.sx + halfW,
          y1: item.sy + halfH,
        },
        priority: item.priority,
        isActive: item.isActive,
        isCollapsedPill: item.isCollapsedPill,
      };
    }

    if (chosen) {
      placed.push(chosen);
    }
  }

  return placed;
}

/**
 * Critically damped exponential camera interpolation controller.
 * Smoothly flies to targets (node click, Fit Map, Re-Center, search jump) while
 * yielding immediately (`cancel()`) on any user wheel or drag input.
 */
export class CameraSpringController {
  public current: CameraTransformState;
  private target: CameraTransformState | null = null;
  private dampingRate: number;

  constructor(initial: CameraTransformState = { x: 0, y: 0, k: 1 }, dampingRate = 10.5) {
    this.current = { ...initial };
    this.dampingRate = dampingRate;
  }

  public setTarget(next: CameraTransformState, immediate = false): void {
    const clean: CameraTransformState = {
      x: sanitizeMetric(next.x, this.current.x),
      y: sanitizeMetric(next.y, this.current.y),
      k: sanitizeMetric(next.k, this.current.k, 0.08, 6.5),
    };
    if (immediate) {
      this.current = clean;
      this.target = null;
    } else {
      this.target = clean;
    }
  }

  public jumpTo(next: CameraTransformState): void {
    this.setTarget(next, true);
  }

  public cancel(): void {
    this.target = null;
  }

  public isAnimating(): boolean {
    return this.target !== null;
  }

  /**
   * Advances camera toward target by `dtSeconds`. Returns true if camera moved.
   */
  public step(dtSeconds: number): boolean {
    if (!this.target) return false;
    const dt = Math.min(0.05, Math.max(0.001, dtSeconds));
    const factor = 1 - Math.exp(-this.dampingRate * dt);

    const dx = this.target.x - this.current.x;
    const dy = this.target.y - this.current.y;
    const dk = this.target.k - this.current.k;

    if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25 && Math.abs(dk) < 0.001) {
      this.current = { ...this.target };
      this.target = null;
      return true;
    }

    this.current = {
      x: this.current.x + dx * factor,
      y: this.current.y + dy * factor,
      k: this.current.k + dk * factor,
    };
    return true;
  }
}

/**
 * Continuous multi-force physics engine built over d3-force + Velocity-Verlet dynamics.
 * Features degree-weighted Barnes-Hut repulsion, epistemic Hooke springs, adaptive collision
 * restitution, Louvain community gravitational wells, orphan halo orbit stabilization,
 * elastic drag-and-propagate reheating, and synchronous reduced-motion settling.
 */
export class CosmicPhysicsEngine {
  public readonly seed: number;
  public readonly nodes: PhysicsNodeState[];
  public readonly links: PhysicsLinkState[];
  public readonly nodeById: Map<string, PhysicsNodeState>;
  public readonly linkMetaById: Map<string, ParallelEdgeMeta>;

  private simulation: d3.Simulation<PhysicsNodeState, PhysicsLinkState>;
  private quadtree: d3.Quadtree<PhysicsNodeState>;
  private quadtreeDirty = true;
  private resolution: number;
  private layoutPreset: GraphLayoutPreset;
  private paused = false;
  private tickCount = 0;
  private galaxyRadius: number;
  private lastFps = 60;

  constructor(model: CanonicalCorpusModel, options: PhysicsEngineOptions = {}) {
    this.seed = sanitizeMetric(options.seed, CANONICAL_LAYOUT_SEED, 0.0001, 0.9999);
    this.resolution = sanitizeMetric(options.resolution, 1.0, 0.4, 2.0);
    this.layoutPreset = options.layoutPreset ?? 'force';
    const rng = d3.randomLcg(this.seed);

    const n = model.nodes.length;
    const sortedNodes = [...model.nodes].sort((a, b) => a.id.localeCompare(b.id));
    const maxDegree = Math.max(1, ...sortedNodes.map((nd) => nd.degree));
    const isLarge = n > 600;
    const isMassive = n > 1400;

    this.galaxyRadius = n <= 80 ? 220 : n <= 300 ? 340 : Math.sqrt(n) * 28;

    const computeRadius = (nd: CanonicalNode): { radius: number; isHub: boolean } => {
      const spec = resolveNodeVisualSpec(nd.nodeType);
      const scaleBoost = Math.sqrt(Math.max(0, nd.degree) / maxDegree) * (isLarge ? 5.5 : 10.5);
      const radius = sanitizeMetric(
        spec.baseRadius * (isMassive ? 0.62 : isLarge ? 0.78 : 1) + scaleBoost,
        9,
        4.5,
        24,
      );
      const isHub = Boolean(
        nd.id === model.rootId ||
          nd.degree >= Math.max(4, maxDegree * 0.45) ||
          (spec.isHubCandidate && nd.degree >= 3),
      );
      return { radius, isHub };
    };

    // Deterministic seeded initial positions centered around world origin (0, 0)
    const communities = Array.from(new Set(sortedNodes.map((nd) => nd.communityId))).sort(
      (a, b) => a - b,
    );
    const commCount = Math.max(1, communities.length);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const commCenters = new Map<number, { x: number; y: number }>();

    communities.forEach((cid, idx) => {
      if (commCount === 1) {
        commCenters.set(cid, { x: 0, y: 0 });
      } else {
        const angle = (idx / commCount) * Math.PI * 2 - Math.PI / 2;
        const r = this.galaxyRadius * (0.44 + (idx % 2) * 0.18);
        commCenters.set(cid, {
          x: Math.cos(angle) * r * 1.15,
          y: Math.sin(angle) * r * 0.88,
        });
      }
    });

    // Optional BFS depth map for Markdown document outlines
    const depthById = new Map<string, number>();
    if (model.mode === 'markdown_document' && model.rootId) {
      const queue: Array<{ id: string; depth: number }> = [{ id: model.rootId, depth: 0 }];
      depthById.set(model.rootId, 0);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const node = model.byId.get(cur.id);
        if (!node) continue;
        for (const childId of node.childrenIds) {
          if (!depthById.has(childId)) {
            depthById.set(childId, cur.depth + 1);
            queue.push({ id: childId, depth: cur.depth + 1 });
          }
        }
      }
    }

    const commCounters = new Map<number, number>();
    let orphanIdx = 0;

    // Precompute temporal X targets for smooth Temporal Lineage layout
    const yearById = new Map<string, number | null>();
    const validYears: number[] = [];
    for (const nd of sortedNodes) {
      const yr = extractNodeYear(nd);
      yearById.set(nd.id, yr);
      if (yr !== null) validYears.push(yr);
    }
    const minYear = validYears.length > 0 ? Math.min(...validYears) : 1800;
    const maxYear = validYears.length > 0 ? Math.max(...validYears) : 2026;
    const yearSpan = Math.max(1, maxYear - minYear);
    const undatedNodes = sortedNodes.filter((nd) => yearById.get(nd.id) === null);
    const undatedIndexById = new Map<string, number>();
    undatedNodes.forEach((nd, i) => undatedIndexById.set(nd.id, i));
    const undatedCount = Math.max(1, undatedNodes.length);

    this.nodes = sortedNodes.map((nd, sortedIdx) => {
      const { radius, isHub } = computeRadius(nd);
      const depth = depthById.get(nd.id) ?? (nd.id === model.rootId ? 0 : 1);
      const rankInComm = commCounters.get(nd.communityId) ?? 0;
      commCounters.set(nd.communityId, rankInComm + 1);

      let initX = 0;
      let initY = 0;
      const hint = options.initialHints?.[nd.id];

      if (model.mode === 'markdown_document' && model.rootId) {
        if (nd.id === model.rootId) {
          initX = 0;
          initY = 0;
        } else {
          const angle = rankInComm * goldenAngle + (rng() - 0.5) * 0.18;
          const ringR = depth * 110 + Math.sqrt(rankInComm + 1) * 16;
          initX = Math.cos(angle) * ringR;
          initY = Math.sin(angle) * ringR * 0.85;
        }
      } else if (nd.isOrphan) {
        const oAngle = orphanIdx * goldenAngle + (rng() - 0.5) * 0.15;
        orphanIdx++;
        const haloR = Math.max(250, this.galaxyRadius * 1.14) + (rng() - 0.5) * 32;
        initX = Math.cos(oAngle) * haloR * 1.12;
        initY = Math.sin(oAngle) * haloR * 0.86;
      } else if (hint && n <= 200) {
        // Re-center legacy hint coords around (0, 0)
        initX = (hint.x - 500) * 0.85;
        initY = (hint.y - 300) * 0.85;
      } else {
        const center = commCenters.get(nd.communityId) ?? { x: 0, y: 0 };
        const localAngle = rankInComm * goldenAngle + (rng() - 0.5) * 0.25;
        const spread = Math.sqrt(rankInComm + 0.5) * (isLarge ? 20 : 34);
        initX = center.x + Math.cos(localAngle) * spread;
        initY = center.y + Math.sin(localAngle) * spread * 0.9;
      }

      const eraYear = yearById.get(nd.id) ?? null;
      const halfSpan = Math.max(260, this.galaxyRadius * 1.35);
      let temporalX = 0;
      if (eraYear !== null) {
        const frac = validYears.length > 1 ? (eraYear - minYear) / yearSpan : 0.5;
        temporalX = (frac - 0.5) * 2 * halfSpan;
      } else {
        const uIdx = undatedIndexById.get(nd.id) ?? 0;
        const frac = undatedCount > 1 ? uIdx / (undatedCount - 1) : 0.5;
        temporalX = (frac - 0.5) * 2 * (halfSpan * 0.88);
      }

      return {
        id: nd.id,
        x: sanitizeMetric(initX, 0),
        y: sanitizeMetric(initY, 0),
        vx: 0,
        vy: 0,
        fx: null,
        fy: null,
        radius,
        isHub,
        isOrphan: nd.isOrphan,
        degree: nd.degree,
        betweenness: nd.betweenness,
        communityId: nd.communityId,
        depth,
        pinned: false,
        nodeType: nd.nodeType,
        radialShell: getRadialShellIndex(nd.nodeType),
        dialecticalTier: getDialecticalTierIndex(nd.nodeType),
        eraYear,
        temporalX: sanitizeMetric(temporalX, 0),
        bandOffset: ((sortedIdx % 7) - 3) * 16,
      };
    });

    this.nodeById = new Map(this.nodes.map((nd) => [nd.id, nd]));
    this.linkMetaById = computeParallelEdgeOffsets(model.edges);

    this.links = model.edges
      .filter((e) => this.nodeById.has(e.source) && this.nodeById.has(e.target))
      .map((e) => {
        const meta = this.linkMetaById.get(e.id) ?? {
          parallelIndex: 0,
          parallelCount: 1,
          parallelOffset: 18,
          phaseOffset: 0.25,
        };
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          sourceId: e.source,
          targetId: e.target,
          kind: e.kind,
          origin: e.origin,
          confidence: sanitizeMetric(e.confidence, 0.75, 0.1, 1),
          ...meta,
        };
      });

    // Build custom Multi-Topology Continuous Target Force (Force, Radial, Dialectical, Temporal)
    const topologyAndCommunityForce = (alpha: number) => {
      const preset = this.layoutPreset;
      if (preset === 'force') {
        const sums = new Map<number, { sx: number; sy: number; count: number }>();
        for (const nd of this.nodes) {
          if (nd.isOrphan) continue;
          const acc = sums.get(nd.communityId) ?? { sx: 0, sy: 0, count: 0 };
          acc.sx += nd.x;
          acc.sy += nd.y;
          acc.count += 1;
          sums.set(nd.communityId, acc);
        }

        const wellStrength = (isLarge ? 0.028 : 0.055) * this.resolution * alpha;
        const orphanTargetR = Math.max(255, this.galaxyRadius * 1.15);
        const orphanPull = 0.08 * alpha;

        for (const nd of this.nodes) {
          if (nd.fx !== null || nd.fy !== null) continue;
          if (nd.isOrphan) {
            const r = Math.hypot(nd.x, nd.y) || 1;
            const dr = orphanTargetR - r;
            nd.vx += (nd.x / r) * dr * orphanPull;
            nd.vy += (nd.y / r) * dr * orphanPull;
          } else {
            const acc = sums.get(nd.communityId);
            if (acc && acc.count > 1) {
              const cx = acc.sx / acc.count;
              const cy = acc.sy / acc.count;
              nd.vx += (cx - nd.x) * wellStrength;
              nd.vy += (cy - nd.y) * wellStrength;
            }
          }
        }
        return;
      }

      if (preset === 'radial') {
        const shellRadii = [
          28,
          Math.max(115, this.galaxyRadius * 0.56),
          Math.max(200, this.galaxyRadius * 0.96),
          Math.max(280, this.galaxyRadius * 1.32),
        ];
        const pull = 0.2 * alpha;
        for (const nd of this.nodes) {
          if (nd.fx !== null || nd.fy !== null) continue;
          const targetR = nd.isOrphan
            ? Math.max(310, this.galaxyRadius * 1.46)
            : shellRadii[nd.radialShell];
          const r = Math.hypot(nd.x, nd.y) || 1;
          if (targetR <= 32 && nd.radialShell === 0) {
            nd.vx += -nd.x * pull * 1.2;
            nd.vy += -nd.y * pull * 1.2;
          } else {
            const dr = targetR - r;
            nd.vx += (nd.x / r) * dr * pull;
            nd.vy += (nd.y / r) * dr * pull;
          }
        }
        return;
      }

      if (preset === 'dialectical') {
        // 2D Canvas +Y points down, so tier 4 (Synthesis) sits at top zenith (-Y) and tier 0 (Texts) at bottom (+Y)
        const tierStep = Math.max(82, this.galaxyRadius * 0.4);
        const yPull = 0.26 * alpha;
        for (const nd of this.nodes) {
          if (nd.fx !== null || nd.fy !== null) continue;
          const targetY = (2 - nd.dialecticalTier) * tierStep;
          nd.vy += (targetY - nd.y) * yPull;
        }
        return;
      }

      if (preset === 'temporal') {
        // Historical year along X-axis; undated timeless concepts on parallel upper reference band
        const xPull = 0.24 * alpha;
        const yPull = 0.2 * alpha;
        const bandGap = Math.max(110, this.galaxyRadius * 0.52);
        for (const nd of this.nodes) {
          if (nd.fx !== null || nd.fy !== null) continue;
          nd.vx += (nd.temporalX - nd.x) * xPull;
          const targetY = nd.eraYear !== null ? bandGap * 0.55 + nd.bandOffset : -bandGap * 0.95;
          nd.vy += (targetY - nd.y) * yPull;
        }
      }
    };

    const chargeForce = d3
      .forceManyBody<PhysicsNodeState>()
      .theta(isMassive ? 1.35 : isLarge ? 1.05 : 0.85)
      .distanceMax(isMassive ? 145 : isLarge ? 260 : 1200)
      .strength((d) => {
        if (isMassive) return -(65 + Math.sqrt(Math.max(1, d.degree)) * 22);
        if (isLarge) return -(120 + Math.sqrt(Math.max(1, d.degree)) * 45);
        return -(240 + Math.sqrt(Math.max(1, d.degree)) * 95 + d.betweenness * 220);
      });

    const linkForce = d3
      .forceLink<PhysicsNodeState, PhysicsLinkState>(this.links)
      .id((d) => d.id)
      .distance((l) => {
        if (l.origin === 'explicit') {
          return isLarge ? 56 : 70 + (1 - l.confidence) * 26;
        }
        return isLarge ? 102 : 140 + (1 - l.confidence) * 32;
      })
      .strength((l) => {
        if (l.origin === 'explicit') {
          return Math.min(0.85, 0.55 + l.confidence * 0.3);
        }
        return Math.min(0.25, 0.12 + l.confidence * 0.12);
      });

    const collideForce = d3
      .forceCollide<PhysicsNodeState>()
      .radius((d) => (isMassive ? d.radius * 1.45 + 4 : d.radius * 2.15 + 10))
      .strength(0.88)
      .iterations(isLarge ? 1 : 2);

    this.simulation = d3
      .forceSimulation<PhysicsNodeState, PhysicsLinkState>(this.nodes)
      .randomSource(rng)
      .velocityDecay(0.36)
      .alphaDecay(0.022)
      .alphaMin(0.0015)
      .force('charge', chargeForce)
      .force('link', linkForce)
      .force('collide', collideForce)
      .force('communityWell', topologyAndCommunityForce)
      .force(
        'centerX',
        d3.forceX<PhysicsNodeState>(0).strength((d) =>
          this.layoutPreset === 'temporal' ? 0 : d.isOrphan ? 0.004 : 0.035,
        ),
      )
      .force(
        'centerY',
        d3.forceY<PhysicsNodeState>(0).strength((d) =>
          this.layoutPreset === 'dialectical' || this.layoutPreset === 'temporal'
            ? 0
            : d.isOrphan
              ? 0.004
              : 0.035,
        ),
      )
      .stop();

    this.quadtree = this.buildQuadtree();

    // Warm-start: for reducedMotion settle synchronously to static equilibrium;
    // otherwise pre-tick a gentle initial burst so first paint is already legible and visibly alive.
    if (options.reducedMotion) {
      this.settleSynchronously(n > 600 ? 45 : 180);
    } else if (n > 0) {
      const warmTicks = n <= 120 ? 36 : n <= 600 ? 18 : 6;
      for (let i = 0; i < warmTicks; i++) {
        this.simulation.tick();
        this.tickCount++;
      }
      this.clampNonFinite();
      this.quadtreeDirty = true;
    }
  }

  private clampNonFinite(): void {
    const limit = Math.max(2400, this.galaxyRadius * 5);
    for (const nd of this.nodes) {
      if (!Number.isFinite(nd.x)) nd.x = 0;
      if (!Number.isFinite(nd.y)) nd.y = 0;
      if (!Number.isFinite(nd.vx)) nd.vx = 0;
      if (!Number.isFinite(nd.vy)) nd.vy = 0;
      if (nd.x < -limit) nd.x = -limit;
      else if (nd.x > limit) nd.x = limit;
      if (nd.y < -limit) nd.y = -limit;
      else if (nd.y > limit) nd.y = limit;
    }
  }

  private buildQuadtree(): d3.Quadtree<PhysicsNodeState> {
    this.quadtreeDirty = false;
    return d3
      .quadtree<PhysicsNodeState>()
      .x((d) => d.x)
      .y((d) => d.y)
      .addAll(this.nodes);
  }

  public getQuadtree(): d3.Quadtree<PhysicsNodeState> {
    if (this.quadtreeDirty) {
      this.quadtree = this.buildQuadtree();
    }
    return this.quadtree;
  }

  public setResolution(res: number): void {
    const next = sanitizeMetric(res, 1.0, 0.4, 2.0);
    if (Math.abs(next - this.resolution) > 0.01) {
      this.resolution = next;
      if (!this.paused) {
        this.simulation.alpha(Math.max(this.simulation.alpha(), 0.35));
      }
    }
  }

  public getLayoutPreset(): GraphLayoutPreset {
    return this.layoutPreset;
  }

  public setLayoutPreset(preset: GraphLayoutPreset): void {
    if (this.layoutPreset === preset) return;
    this.layoutPreset = preset;
    if (!this.paused) {
      this.simulation.alpha(Math.max(this.simulation.alpha(), 0.68));
    }
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public pause(): void {
    this.paused = true;
  }

  public play(): void {
    this.paused = false;
    if (this.simulation.alpha() <= this.simulation.alphaMin()) {
      this.simulation.alpha(0.32);
    }
  }

  public togglePlayPause(): boolean {
    if (this.paused) {
      this.play();
    } else {
      this.pause();
    }
    return this.paused;
  }

  public reheat(alpha = 0.65): void {
    this.paused = false;
    this.simulation.alpha(sanitizeMetric(alpha, 0.65, 0.05, 1.0));
  }

  public settleSynchronously(ticks = 180): PhysicsTelemetry {
    const count = Math.max(1, Math.min(300, Math.round(ticks)));
    for (let i = 0; i < count; i++) {
      this.simulation.tick();
      this.tickCount++;
    }
    this.clampNonFinite();
    this.simulation.alpha(0);
    this.quadtreeDirty = true;
    return this.getTelemetry();
  }

  public tick(steps = 1, measuredFps?: number): PhysicsTelemetry {
    if (measuredFps !== undefined && Number.isFinite(measuredFps)) {
      this.lastFps = Math.round(measuredFps);
    }
    if (!this.paused && this.simulation.alpha() > this.simulation.alphaMin()) {
      for (let i = 0; i < steps; i++) {
        this.simulation.tick();
        this.tickCount++;
      }
      this.clampNonFinite();
      this.quadtreeDirty = true;
    }
    return this.getTelemetry();
  }

  public startDrag(nodeId: string, wx: number, wy: number): void {
    const nd = this.nodeById.get(nodeId);
    if (!nd) return;
    nd.fx = sanitizeMetric(wx, nd.x);
    nd.fy = sanitizeMetric(wy, nd.y);
    nd.x = nd.fx;
    nd.y = nd.fy;
    if (!this.paused) {
      this.simulation.alphaTarget(0.28);
      if (this.simulation.alpha() < 0.25) {
        this.simulation.alpha(0.32);
      }
    }
    this.quadtreeDirty = true;
  }

  public moveDrag(nodeId: string, wx: number, wy: number): void {
    const nd = this.nodeById.get(nodeId);
    if (!nd) return;
    nd.fx = sanitizeMetric(wx, nd.x);
    nd.fy = sanitizeMetric(wy, nd.y);
    nd.x = nd.fx;
    nd.y = nd.fy;
    this.quadtreeDirty = true;
  }

  public endDrag(nodeId: string, keepPinned: boolean): void {
    const nd = this.nodeById.get(nodeId);
    this.simulation.alphaTarget(0);
    if (!nd) return;
    if (keepPinned) {
      nd.pinned = true;
      nd.fx = nd.x;
      nd.fy = nd.y;
    } else {
      nd.pinned = false;
      nd.fx = null;
      nd.fy = null;
    }
    this.quadtreeDirty = true;
  }

  public togglePin(nodeId: string): boolean {
    const nd = this.nodeById.get(nodeId);
    if (!nd) return false;
    nd.pinned = !nd.pinned;
    if (nd.pinned) {
      nd.fx = nd.x;
      nd.fy = nd.y;
    } else {
      nd.fx = null;
      nd.fy = null;
      if (!this.paused) this.simulation.alpha(Math.max(this.simulation.alpha(), 0.22));
    }
    return nd.pinned;
  }

  public unpinAll(): void {
    for (const nd of this.nodes) {
      nd.pinned = false;
      nd.fx = null;
      nd.fy = null;
    }
    if (!this.paused) {
      this.simulation.alpha(Math.max(this.simulation.alpha(), 0.35));
    }
  }

  public findNodeAt(wx: number, wy: number, maxSearchRadius = 42): PhysicsNodeState | null {
    const qt = this.getQuadtree();
    const candidate = qt.find(wx, wy, maxSearchRadius);
    if (!candidate) return null;
    const hitRadius = Math.max(candidate.radius + 7, 15);
    return Math.hypot(candidate.x - wx, candidate.y - wy) <= hitRadius ? candidate : null;
  }

  public getBounds(visibleIds?: ReadonlySet<string>): {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  } {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const nd of this.nodes) {
      if (visibleIds && !visibleIds.has(nd.id)) continue;
      if (nd.x - nd.radius < minX) minX = nd.x - nd.radius;
      if (nd.x + nd.radius > maxX) maxX = nd.x + nd.radius;
      if (nd.y - nd.radius < minY) minY = nd.y - nd.radius;
      if (nd.y + nd.radius > maxY) maxY = nd.y + nd.radius;
    }
    if (!Number.isFinite(minX)) {
      return { minX: -200, maxX: 200, minY: -150, maxY: 150 };
    }
    return { minX, maxX, minY, maxY };
  }

  public getStatus(): PhysicsStatus {
    if (this.paused) return 'PAUSED';
    return this.simulation.alpha() > this.simulation.alphaMin() ? 'SIMULATING' : 'EQUILIBRIUM';
  }

  public getAlpha(): number {
    return Number(this.simulation.alpha().toFixed(4));
  }

  public getTelemetry(): PhysicsTelemetry {
    let pinnedCount = 0;
    for (const nd of this.nodes) {
      if (nd.pinned) pinnedCount++;
    }
    return {
      status: this.getStatus(),
      alpha: this.getAlpha(),
      fps: this.lastFps,
      nodeCount: this.nodes.length,
      edgeCount: this.links.length,
      tickCount: this.tickCount,
      pinnedCount,
    };
  }

  /**
   * Captures a read-only DeterministicLayoutState snapshot from current live coordinates
   * for clean SVG/JSON exports and directional keyboard navigation.
   */
  public toLayoutSnapshot(): DeterministicLayoutState {
    const t0 = performance.now();
    const positions = new Map<string, LayoutNodePosition>();
    const list: LayoutNodePosition[] = [];
    for (const nd of this.nodes) {
      const p: LayoutNodePosition = {
        id: nd.id,
        x: Number(nd.x.toFixed(2)),
        y: Number(nd.y.toFixed(2)),
        radius: nd.radius,
        isHub: nd.isHub,
      };
      positions.set(nd.id, p);
      list.push(p);
    }
    const bounds = this.getBounds();
    const tq0 = performance.now();
    const quadtree = d3
      .quadtree<LayoutNodePosition>()
      .x((d) => d.x)
      .y((d) => d.y)
      .addAll(list);
    return {
      seed: this.seed,
      positions,
      bounds,
      quadtree,
      computeMs: Number((performance.now() - t0).toFixed(3)),
      quadtreeMs: Number((performance.now() - tq0).toFixed(3)),
    };
  }
}
